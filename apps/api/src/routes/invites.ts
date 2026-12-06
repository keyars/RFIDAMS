import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withAppApi, withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { notify } from '../lib/missing-engine.js';
import { idParam, parse, tenant } from '../lib/operations-http.js';
import {
  endAllSessions, getSecurityRules, logUser, LOGIN_ID_RE, newLink, passwordProblem, pinProblem, requireCanGrant, setUserBranches, SIGNS_IN, signsOnHandheld, signsOnWeb, suggestLoginId,
} from '../lib/users.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import { hashPassword, sha256Hex } from '../security/crypto.js';

const INVITE_HOURS = 72;

const inviteSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter the full name.').max(120),
  email: z.string().trim().toLowerCase().email('Enter a valid email.').max(200),
  roleId: z.string().uuid(),
  branchIds: z.array(z.string().uuid()).max(100).default([]),
  signsIn: z.enum(SIGNS_IN).default('web'),
  loginId: z.string().trim().toLowerCase().optional(),
});
const acceptSchema = z.object({ password: z.string().max(200).optional(), pin: z.string().max(12).optional() });
const resetSchema = z.object({ password: z.string().min(1).max(200) });

/** Failed tries per address on the pages people open without signing in. Good tries are not counted. */
const strikes = new Map<string, { n: number; at: number }>();
const WINDOW_MS = 10 * 60_000;
function limited(ip: string, max = 30) {
  const h = strikes.get(ip);
  return !!h && Date.now() - h.at <= WINDOW_MS && h.n >= max;
}
function strike(ip: string) {
  const now = Date.now();
  const h = strikes.get(ip);
  if (!h || now - h.at > WINDOW_MS) strikes.set(ip, { n: 1, at: now });
  else h.n += 1;
}
const NOT_VALID = 'This link is not valid any more. Ask your administrator for a new one.';

interface InviteRow {
  id: string; company_id: string; email: string; full_name: string | null; role_id: string; branch_ids: string[]; signs_in_on: string; login_id: string | null;
  status: string; expires_at: Date; invited_by: string;
}

export async function registerInviteRoutes(app: FastifyInstance) {
  const read = { preHandler: [requireAuth, requirePermission('user.read')] };
  const manage = { preHandler: [requireAuth, requirePermission('user.manage')] };
  const run = <T>(request: FastifyRequest, fn: (client: PoolClient, auth: AuthSessionContext) => Promise<T>) => withTenantContext(tenant(request.auth!), (client) => fn(client, request.auth!));
  const who = (auth: AuthSessionContext, request: FastifyRequest) => ({ companyId: auth.companyId, userId: auth.userId, ip: request.ip });
  const EFFECTIVE = `(CASE WHEN i.status = 'pending' AND i.expires_at <= now() THEN 'expired' ELSE i.status::text END)`;

  async function checkInvite(client: PoolClient, auth: AuthSessionContext, b: { roleId: string; branchIds: string[]; signsIn: string; loginId?: string | null }) {
    const role = (await client.query<{ name: string; data_scope: string }>(`SELECT name, data_scope::text FROM app.roles WHERE id = $1`, [b.roleId])).rows[0];
    if (!role) throw new AuditHttpError(400, 'Choose a role.');
    await requireCanGrant(client, auth, b.roleId);
    if (role.data_scope !== 'all_branches') {
      if (b.branchIds.length === 0) throw new AuditHttpError(400, 'Choose at least one branch.');
      const ok = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.branches WHERE id = ANY($1::uuid[])`, [b.branchIds])).rows[0].n;
      if (ok !== new Set(b.branchIds).size) throw new AuditHttpError(400, 'One of the branches was not found.');
      if (!auth.scopeAll) {
        const own = new Set(auth.branchIds);
        if (b.branchIds.some((x) => !own.has(x))) throw new AuditHttpError(403, 'You can only give access to your own branches.');
      }
    } else if (!auth.scopeAll) throw new AuditHttpError(403, 'Only someone with company-wide access can give a company-wide role.');
    return role;
  }

  app.get('/api/invites', read, async (request) =>
    run(request, async (client) => {
      const rows = (
        await client.query(
          `SELECT i.id, i.full_name, i.email, i.signs_in_on::text AS signs_in, i.login_id, i.expires_at, i.created_at, i.resent_at, i.resend_count, i.accepted_at, i.revoked_at,
                  ${EFFECTIVE} AS state, r.name AS role, r.colour AS role_colour, inv.full_name AS invited_by,
                  (SELECT COALESCE(jsonb_agg(b.name ORDER BY b.name), '[]'::jsonb) FROM app.branches b WHERE b.id = ANY(i.branch_ids)) AS branches
             FROM app.invites i JOIN app.roles r ON r.id = i.role_id JOIN app.users inv ON inv.id = i.invited_by
            ORDER BY CASE WHEN i.status = 'pending' AND i.expires_at > now() THEN 0 ELSE 1 END, i.created_at DESC LIMIT 200`,
        )
      ).rows;
      return {
        rows: rows.map((r) => ({
          id: r.id, name: r.full_name, email: r.email, signsIn: r.signs_in, loginId: r.login_id, state: r.state, role: r.role, roleColour: r.role_colour, branches: r.branches,
          invitedBy: r.invited_by, sentAt: r.created_at, expiresAt: r.expires_at, resentAt: r.resent_at, resendCount: r.resend_count, acceptedAt: r.accepted_at, revokedAt: r.revoked_at,
        })),
      };
    }),
  );

  app.post('/api/invites', manage, async (request, reply) => {
    const b = parse(inviteSchema, request.body);
    const out = await run(request, async (client, auth) => {
      const role = await checkInvite(client, auth, b);
      if (b.loginId && !LOGIN_ID_RE.test(b.loginId)) throw new AuditHttpError(400, 'User ID: 3–30 letters, numbers, dots, dashes; start with a letter.');
      const loginId = signsOnHandheld(b.signsIn) ? (b.loginId ?? (await suggestLoginId(client, b.fullName))) : null;
      if (loginId && ((await client.query(`SELECT 1 FROM app.users WHERE login_id = $1 UNION ALL SELECT 1 FROM app.invites WHERE login_id = $1 AND status = 'pending' AND expires_at > now()`, [loginId])).rowCount)) throw new AuditHttpError(409, 'That user ID is already taken.');
      // Old unaccepted invites for this email no longer count
      await client.query(`UPDATE app.invites SET status = 'expired' WHERE email = $1 AND status = 'pending' AND expires_at <= now()`, [b.email]);
      if ((await client.query(`SELECT 1 FROM app.users WHERE email = $1 AND status <> 'invited' UNION ALL SELECT 1 FROM app.invites WHERE email = $1 AND status = 'pending'`, [b.email])).rowCount) throw new AuditHttpError(409, 'That email is already used by a user or a pending invite.');
      const link = newLink('/invite');
      const row = (
        await client.query<{ id: string; expires_at: Date }>(
          `INSERT INTO app.invites (company_id, email, full_name, role_id, branch_ids, signs_in_on, login_id, token_hash, expires_at, invited_by, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5::uuid[], $6::app.sign_in_client, $7, $8, now() + make_interval(hours => $9), $10, $10, $10) RETURNING id, expires_at`,
          [auth.companyId, b.email, b.fullName, b.roleId, role.data_scope === 'all_branches' ? [] : [...new Set(b.branchIds)], b.signsIn, loginId, link.hash, INVITE_HOURS, auth.userId],
        )
      ).rows[0];
      await logUser(client, who(auth, request), 'invite.created', `Invited ${b.fullName} (${b.email}) as ${role.name}`, { type: 'invite', id: row.id });
      return { id: row.id, link: link.url, expiresAt: row.expires_at, loginId };
    });
    return reply.status(201).send(out);
  });

  app.post('/api/invites/:id/resend', manage, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const i = (await client.query<{ status: string; email: string; full_name: string | null; role_id: string }>(`SELECT status::text, email, full_name, role_id FROM app.invites WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!i) throw new AuditHttpError(404, 'Invite not found.');
      if (i.status === 'accepted') throw new AuditHttpError(409, 'This invite was already accepted.');
      if (i.status === 'revoked') throw new AuditHttpError(409, 'This invite was cancelled. Send a new one.');
      await requireCanGrant(client, auth, i.role_id);
      const link = newLink('/invite');
      const e = (await client.query<{ e: Date }>(`UPDATE app.invites SET token_hash = $2, status = 'pending', expires_at = now() + make_interval(hours => $3), resent_at = now(), resend_count = resend_count + 1, updated_by = $4 WHERE id = $1 RETURNING expires_at AS e`, [id, link.hash, INVITE_HOURS, auth.userId])).rows[0].e;
      await logUser(client, who(auth, request), 'invite.resent', `New invite link made for ${i.full_name ?? i.email}`, { type: 'invite', id });
      return { link: link.url, expiresAt: e };
    });
  });

  app.post('/api/invites/:id/revoke', manage, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const i = (await client.query<{ status: string; email: string; full_name: string | null }>(`SELECT status::text, email, full_name FROM app.invites WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!i) throw new AuditHttpError(404, 'Invite not found.');
      if (i.status === 'accepted') throw new AuditHttpError(409, 'This invite was already accepted.');
      await client.query(`UPDATE app.invites SET status = 'revoked', revoked_at = now(), revoked_by = $2, updated_by = $2 WHERE id = $1`, [id, auth.userId]);
      await logUser(client, who(auth, request), 'invite.revoked', `Invite for ${i.full_name ?? i.email} cancelled`, { type: 'invite', id });
      return { ok: true };
    });
  });

  // ---------- Pages opened by people who are not signed in ----------
  const inviteFor = async (client: PoolClient, token: string) => {
    const f = (await client.query<{ id: string; company_id: string }>(`SELECT id, company_id FROM app.auth_find_invite($1)`, [sha256Hex(token)])).rows[0];
    return f ?? null;
  };

  app.get('/api/auth/invite/:token', async (request, reply) => {
    if (limited(request.ip)) return reply.status(429).send({ error: 'Too many tries. Wait a few minutes.' });
    const token = String((request.params as { token: string }).token);
    const found = await withAppApi((c) => inviteFor(c, token));
    if (!found) { strike(request.ip); return reply.status(404).send({ error: NOT_VALID }); }
    return withTenantContext({ companyId: found.company_id, scopeAll: true }, async (client) => {
      const i = (
        await client.query<InviteRow & { role: string; company: string }>(
          `SELECT i.*, r.name AS role, c.name AS company FROM app.invites i JOIN app.roles r ON r.id = i.role_id JOIN app.companies c ON c.id = i.company_id WHERE i.id = $1`,
          [found.id],
        )
      ).rows[0];
      if (!i || i.status !== 'pending' || new Date(i.expires_at) <= new Date()) { strike(request.ip); return reply.status(410).send({ error: NOT_VALID }); }
      const rules = await getSecurityRules(client);
      return { name: i.full_name, email: i.email, role: i.role, company: i.company, signsIn: i.signs_in_on, loginId: i.login_id, expiresAt: i.expires_at, passwordMinLength: rules.passwordMinLength, pinLength: rules.pinLength };
    });
  });

  app.post('/api/auth/invite/:token/accept', async (request, reply) => {
    if (limited(request.ip, 15)) return reply.status(429).send({ error: 'Too many tries. Wait a few minutes.' });
    const token = String((request.params as { token: string }).token);
    const b = parse(acceptSchema, request.body);
    const found = await withAppApi((c) => inviteFor(c, token));
    if (!found) { strike(request.ip); return reply.status(404).send({ error: NOT_VALID }); }
    return withTenantContext({ companyId: found.company_id, scopeAll: true }, async (client) => {
      const i = (await client.query<InviteRow>(`SELECT * FROM app.invites WHERE id = $1 FOR UPDATE`, [found.id])).rows[0];
      if (!i || i.status !== 'pending' || new Date(i.expires_at) <= new Date()) { strike(request.ip); return reply.status(410).send({ error: NOT_VALID }); }
      const rules = await getSecurityRules(client);
      const web = signsOnWeb(i.signs_in_on);
      const hand = signsOnHandheld(i.signs_in_on);
      if (web) {
        if (!b.password) throw new AuditHttpError(400, 'Choose a password.');
        const p = passwordProblem(b.password, rules, { email: i.email, name: i.full_name });
        if (p) throw new AuditHttpError(400, p);
      }
      if (hand) {
        if (!b.pin) throw new AuditHttpError(400, 'Choose a PIN.');
        const p = pinProblem(b.pin, rules);
        if (p) throw new AuditHttpError(400, p);
      }
      const pw = web ? await hashPassword(b.password!) : null;
      const pin = hand ? await hashPassword(b.pin!) : null;
      const existing = (await client.query<{ id: string }>(`SELECT id FROM app.users WHERE email = $1 AND status = 'invited' FOR UPDATE`, [i.email])).rows[0];
      if (!existing && (await client.query(`SELECT 1 FROM app.users WHERE email = $1`, [i.email])).rowCount) { strike(request.ip); return reply.status(410).send({ error: NOT_VALID }); }
      let userId: string;
      if (existing) {
        userId = existing.id;
        await client.query(
          `UPDATE app.users SET status = 'active', role_id = $2, signs_in_on = $3::app.sign_in_client, login_id = COALESCE($4, login_id), password_hash = COALESCE($5, password_hash), password_changed_at = CASE WHEN $5::text IS NULL THEN password_changed_at ELSE now() END,
                  pin_hash = COALESCE($6, pin_hash), pin_set_at = CASE WHEN $6::text IS NULL THEN pin_set_at ELSE now() END, pin_must_change = false, failed_attempts = 0, locked_until = NULL WHERE id = $1`,
          [userId, i.role_id, i.signs_in_on, i.login_id, pw, pin],
        );
      } else {
        userId = (
          await client.query<{ id: string }>(
            `INSERT INTO app.users (company_id, full_name, email, login_id, role_id, signs_in_on, status, password_hash, password_changed_at, pin_hash, pin_set_at, created_by, updated_by)
             VALUES ($1, $2, $3, $4, $5, $6::app.sign_in_client, 'active', $7, CASE WHEN $7::text IS NULL THEN NULL ELSE now() END, $8, CASE WHEN $8::text IS NULL THEN NULL ELSE now() END, $9, $9) RETURNING id`,
            [i.company_id, i.full_name ?? i.email, i.email, i.login_id, i.role_id, i.signs_in_on, pw, pin, i.invited_by],
          )
        ).rows[0].id;
      }
      await setUserBranches(client, i.company_id, userId, i.branch_ids, i.invited_by);
      await client.query(`UPDATE app.invites SET status = 'accepted', accepted_user_id = $2, accepted_at = now() WHERE id = $1`, [i.id, userId]);
      await logUser(client, { companyId: i.company_id, userId, ip: request.ip }, 'invite.accepted', `${i.full_name ?? i.email} accepted the invite and set up their sign-in`, { id: userId });
      await notify(client, i.company_id, 'invite_accepted', [i.invited_by], `${i.full_name ?? i.email} joined`, 'They accepted your invite.', { link: `/users/${userId}` });
      return { ok: true };
    });
  });

  const resetFor = async (token: string) => {
    const f = await withAppApi(async (c) => (await c.query<{ id: string; company_id: string; user_id: string }>(`SELECT id, company_id, user_id FROM app.auth_find_reset($1)`, [sha256Hex(token)])).rows[0] ?? null);
    return f;
  };

  app.get('/api/auth/reset/:token', async (request, reply) => {
    if (limited(request.ip)) return reply.status(429).send({ error: 'Too many tries. Wait a few minutes.' });
    const f = await resetFor(String((request.params as { token: string }).token));
    if (!f) { strike(request.ip); return reply.status(404).send({ error: NOT_VALID }); }
    return withTenantContext({ companyId: f.company_id, scopeAll: true }, async (client) => {
      const r = (await client.query<{ email: string; full_name: string; ok: boolean }>(`SELECT u.email, u.full_name, (r.used_at IS NULL AND r.expires_at > now() AND u.status <> 'disabled') AS ok FROM app.password_resets r JOIN app.users u ON u.id = r.user_id WHERE r.id = $1`, [f.id])).rows[0];
      if (!r?.ok) { strike(request.ip); return reply.status(410).send({ error: NOT_VALID }); }
      const rules = await getSecurityRules(client);
      return { name: r.full_name, email: r.email, passwordMinLength: rules.passwordMinLength };
    });
  });

  app.post('/api/auth/reset/:token', async (request, reply) => {
    if (limited(request.ip, 15)) return reply.status(429).send({ error: 'Too many tries. Wait a few minutes.' });
    const b = parse(resetSchema, request.body);
    const f = await resetFor(String((request.params as { token: string }).token));
    if (!f) { strike(request.ip); return reply.status(404).send({ error: NOT_VALID }); }
    return withTenantContext({ companyId: f.company_id, scopeAll: true }, async (client) => {
      const r = (await client.query<{ used_at: Date | null; expires_at: Date }>(`SELECT used_at, expires_at FROM app.password_resets WHERE id = $1 FOR UPDATE`, [f.id])).rows[0];
      if (!r || r.used_at || new Date(r.expires_at) <= new Date()) { strike(request.ip); return reply.status(410).send({ error: NOT_VALID }); }
      const u = (await client.query<{ email: string; full_name: string; status: string }>(`SELECT email, full_name, status::text FROM app.users WHERE id = $1 FOR UPDATE`, [f.user_id])).rows[0];
      if (!u || u.status === 'disabled') { strike(request.ip); return reply.status(410).send({ error: NOT_VALID }); }
      const problem = passwordProblem(b.password, await getSecurityRules(client), { email: u.email, name: u.full_name });
      if (problem) throw new AuditHttpError(400, problem);
      await client.query(`UPDATE app.password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [f.user_id]);
      await client.query(
        `UPDATE app.users SET password_hash = $2, password_changed_at = now(), must_change_password = false, failed_attempts = 0, locked_until = NULL,
                status = CASE WHEN status = 'locked' THEN 'active'::app.user_status ELSE status END WHERE id = $1`,
        [f.user_id, await hashPassword(b.password)],
      );
      await endAllSessions(client, f.user_id, 'Password was reset', 'web');
      await logUser(client, { companyId: f.company_id, userId: f.user_id, ip: request.ip }, 'user.password_reset', `${u.full_name} set a new password from a reset link`, { id: f.user_id });
      return { ok: true };
    });
  });
}
