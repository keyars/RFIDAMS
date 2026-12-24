import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { withAppApi, withTenantContext } from '../db.js';
import { ipAllowed, securityPolicy } from '../lib/settings.js';
import { verifyJwt } from '../security/crypto.js';

export interface AuthSessionContext {
  sessionId: string;
  companyId: string;
  companyName: string;
  industryType: string;
  industryConfig: Record<string, unknown>;
  userId: string;
  fullName: string;
  email: string;
  roleId: string;
  roleName: string;
  dataScope: 'all_branches' | 'own_branches' | 'own_locations';
  scopeAll: boolean;
  scopePaths: string[];
  branchIds: string[];
  permissions: string[];
  mfaVerified: boolean;
}

interface AccessJwtPayload extends Record<string, unknown> {
  typ: 'access';
  sid: string;
  uid: string;
  cid: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthSessionContext;
  }
}

export async function loadSessionContext(sessionId: string): Promise<AuthSessionContext | null> {
  const sess = await withAppApi(async (client) => {
    const res = await client.query<{
      session_id: string;
      company_id: string;
      user_id: string;
      expires_at: Date;
      mfa_passed_at: Date | null;
      revoked_at: Date | null;
    }>(`SELECT * FROM app.auth_find_session($1)`, [sessionId]);
    return res.rows[0] ?? null;
  });

  if (!sess || sess.revoked_at || !sess.mfa_passed_at || new Date(sess.expires_at).getTime() <= Date.now()) {
    return null;
  }

  const ctx = await loadUserContext(sess.company_id, sess.user_id, sessionId);
  if (ctx) {
    // Quiet for longer than the company allows: the session ends
    const policy = await securityPolicy(sess.company_id);
    const idle = await withTenantContext({ companyId: sess.company_id, userId: sess.user_id, scopeAll: true }, async (client) => {
      const r = await client.query<{ idle: boolean }>(
        `UPDATE app.sessions SET last_seen_at = now() WHERE id = $1
         RETURNING (SELECT last_seen_at < now() - make_interval(mins => $2) FROM app.sessions WHERE id = $1) AS idle`,
        [sessionId, policy.idleMinutes],
      );
      if (r.rows[0]?.idle) {
        await client.query(`UPDATE app.sessions SET revoked_at = now(), revoked_reason = 'Signed out after being idle' WHERE id = $1`, [sessionId]);
        await client.query(`UPDATE app.refresh_tokens SET revoked_at = now() WHERE session_id = $1 AND revoked_at IS NULL`, [sessionId]);
        return true;
      }
      return false;
    });
    if (idle) return null;
  }
  return ctx;
}

/** A user's current role, permissions and branch scope. Used for requests and for background work on their behalf. */
export async function loadUserContext(companyId: string, userId: string, sessionId = ''): Promise<AuthSessionContext | null> {
  return withTenantContext(
    { companyId, userId, scopeAll: true },
    async (client) => {
      const userRes = await client.query<{
        id: string;
        company_id: string;
        company_name: string;
        industry_type: string | null;
        industry_config: Record<string, unknown> | null;
        full_name: string;
        email: string;
        role_id: string;
        role_name: string;
        data_scope: 'all_branches' | 'own_branches' | 'own_locations';
        status: string;
      }>(
        `SELECT u.id, u.company_id, c.name AS company_name, c.industry_type, c.industry_config,
                u.full_name, u.email,
                u.role_id, r.name AS role_name, r.data_scope, u.status
           FROM app.users u
           JOIN app.companies c ON c.id = u.company_id
           JOIN app.roles r ON r.id = u.role_id
          WHERE u.id = $1`,
        [userId],
      );
      const u = userRes.rows[0];
      if (!u || u.status !== 'active') return null;

      const permRes = await client.query<{ permission_key: string }>(
        `SELECT permission_key FROM app.role_permissions WHERE role_id = $1 ORDER BY permission_key`,
        [u.role_id],
      );

      const scopeRes = await client.query<{
        scope_all: boolean;
        branch_id: string | null;
        location_path: string | null;
      }>(
        `SELECT us.scope_all, us.branch_id,
                COALESCE(loc.path::text, br_root.path::text) AS location_path
           FROM app.user_scopes us
           LEFT JOIN app.locations loc ON loc.id = us.location_id
           LEFT JOIN app.branches b ON b.id = us.branch_id
           LEFT JOIN app.locations br_root ON br_root.id = b.location_root_id
          WHERE us.user_id = $1`,
        [u.id],
      );

      const scopeAll =
        u.data_scope === 'all_branches' || scopeRes.rows.some((r) => r.scope_all);
      const branchIds = scopeRes.rows
        .map((r) => r.branch_id)
        .filter((x): x is string => Boolean(x));
      const scopePaths = scopeRes.rows
        .map((r) => r.location_path)
        .filter((x): x is string => Boolean(x));

      return {
        sessionId,
        companyId: u.company_id,
        companyName: u.company_name,
        industryType: u.industry_type ?? 'general',
        industryConfig: u.industry_config ?? {},
        userId: u.id,
        fullName: u.full_name,
        email: u.email,
        roleId: u.role_id,
        roleName: u.role_name,
        dataScope: u.data_scope,
        scopeAll,
        scopePaths,
        branchIds,
        permissions: permRes.rows.map((r) => r.permission_key),
        mfaVerified: true,
      };
    },
  );
}

export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  const token = request.cookies[config.cookieNames.access];
  const payload = verifyJwt<AccessJwtPayload>(token);
  if (!payload || payload.typ !== 'access' || !payload.sid) {
    return reply.status(401).send({ error: 'Authentication required' });
  }

  const ctx = await loadSessionContext(payload.sid);
  if (!ctx || ctx.userId !== payload.uid || ctx.companyId !== payload.cid) {
    return reply.status(401).send({ error: 'Session expired or revoked' });
  }

  const policy = await securityPolicy(ctx.companyId);
  if (!ipAllowed(request.ip, policy.allowedIps)) {
    return reply.status(403).send({ error: 'Your network address is not allowed to use the web app.', code: 'IP_BLOCKED' });
  }
  request.auth = ctx;
}

export function requirePermission(permissionKey: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.auth) {
      return reply.status(401).send({ error: 'Authentication required' });
    }
    if (!request.auth.permissions.includes(permissionKey)) {
      return reply.status(403).send({ error: `Missing permission: ${permissionKey}` });
    }
  };
}
