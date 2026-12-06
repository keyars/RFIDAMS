import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { toCsvRow } from '../lib/csv.js';
import { branchesInView, idParam, likeTerm, parse, requireBranch, tenant, viewBranch } from '../lib/operations-http.js';
import {
  BRANCH_ACCESS_SQL, endAllSessions, getSecurityRules, holdsAdminPermissions, LOGIN_ID_RE, logUser, newLink, pinProblem, randomPin, requireAnotherAdmin, requireCanGrant,
  setUserBranches, SIGNS_IN, signsOnHandheld, signsOnWeb, suggestLoginId, USER_STATE_SQL,
} from '../lib/users.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import { hashPassword } from '../security/crypto.js';
import { holdersOf } from '../lib/event-notices.js';
import { notify } from '../lib/notify.js';
import { isFresh } from '../lib/two-factor.js';

/**
 * Web side of Users. Users, roles and sessions are filtered by company only in the database,
 * so every query here narrows to the person's branches itself.
 */

const PAGE = 50;
const STATES = ['active', 'locked', 'disabled', 'invited'] as const;
const uuid = z.string().uuid();
const listSchema = z.object({
  branchId: z.string().optional(),
  roleId: uuid.optional(),
  state: z.enum(STATES).optional(),
  signsIn: z.enum(SIGNS_IN).optional(),
  twoStep: z.enum(['on', 'off']).optional(),
  q: z.string().trim().max(60).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});
const nameSchema = z.string().trim().min(2, 'Enter the full name.').max(100);
const loginIdSchema = z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9._-]{2,29}$/, 'The user ID uses 3 to 30 lower-case letters, numbers, dots, dashes or underscores, and starts with a letter.');
const reasonSchema = z.object({ reason: z.string().trim().min(3, 'Give a reason.').max(300) });
const createSchema = z.object({
  fullName: nameSchema,
  email: z.string().trim().toLowerCase().email('Enter a valid email.').max(200).optional(),
  loginId: loginIdSchema.optional(),
  roleId: uuid,
  branchIds: z.array(uuid).max(100).default([]),
  employeeId: uuid.nullable().optional(),
});
const editSchema = z.object({
  fullName: nameSchema.optional(),
  roleId: uuid.optional(),
  signsIn: z.enum(SIGNS_IN).optional(),
  branchIds: z.array(uuid).max(100).optional(),
  loginId: loginIdSchema.optional(),
  employeeId: uuid.nullable().optional(),
});

interface UserRow {
  id: string;
  full_name: string;
  email: string | null;
  login_id: string | null;
  role_id: string;
  role_name: string;
  colour: string | null;
  data_scope: string;
  signs_in_on: (typeof SIGNS_IN)[number];
  state: (typeof STATES)[number];
  mfa_enabled: boolean;
  has_pin: boolean;
  has_password: boolean;
  last_active_at: Date | null;
  last_login_at: Date | null;
  device_name: string | null;
  branches: Array<{ id: string; name: string }> | null;
  employee_id: string | null;
}

const USER_SELECT = `
  SELECT u.id, u.full_name, u.email, u.login_id, u.role_id, r.name AS role_name, r.colour, r.data_scope::text, u.signs_in_on::text, ${USER_STATE_SQL('u')} AS state,
         u.mfa_enabled, (u.pin_hash IS NOT NULL) AS has_pin, (u.password_hash IS NOT NULL) AS has_password, u.last_active_at, u.last_login_at, dev.name AS device_name,
         ${BRANCH_ACCESS_SQL} AS branches, u.employee_id
    FROM app.users u
    JOIN app.roles r ON r.id = u.role_id
    LEFT JOIN LATERAL (SELECT d.name FROM app.devices d WHERE d.current_user_id = u.id LIMIT 1) dev ON true`;

const view = (r: UserRow) => ({
  id: r.id, name: r.full_name, email: r.email, loginId: r.login_id, roleId: r.role_id, role: r.role_name, roleColour: r.colour, signsIn: r.signs_in_on, state: r.state,
  twoStep: r.mfa_enabled, pinSet: r.has_pin, lastActiveAt: r.last_active_at, device: r.device_name, branches: r.branches, allBranches: r.branches === null,
});

/** People who can work in the given branches. Null branches means no limit. */
function where(branches: string[] | null, f: Partial<z.infer<typeof listSchema>> = {}) {
  const params: unknown[] = [];
  const p = (v: unknown) => `$${params.push(v)}`;
  const clauses: string[] = [];
  if (branches) clauses.push(`(r.data_scope = 'all_branches' OR EXISTS (SELECT 1 FROM app.user_scopes s WHERE s.user_id = u.id AND (s.scope_all OR s.branch_id = ANY(${p(branches)}::uuid[]))))`);
  if (f.roleId) clauses.push(`u.role_id = ${p(f.roleId)}`);
  if (f.state) clauses.push(`${USER_STATE_SQL('u')} = ${p(f.state)}`);
  if (f.twoStep) clauses.push(`u.mfa_enabled = ${f.twoStep === 'on'}`);
  if (f.signsIn) clauses.push(`u.signs_in_on = ${p(f.signsIn)}::app.sign_in_client`);
  if (f.q) {
    const t = p(likeTerm(f.q));
    clauses.push(`(u.full_name ILIKE ${t} OR u.email::text ILIKE ${t} OR u.login_id ILIKE ${t})`);
  }
  return { sql: clauses.join(' AND ') || 'true', params };
}

/** The user, only if the person may see them. */
async function loadUser(client: PoolClient, auth: AuthSessionContext, id: string, lock = false): Promise<UserRow> {
  const w = where(auth.scopeAll ? null : auth.branchIds);
  const r = (await client.query<UserRow>(`${USER_SELECT} WHERE u.id = $${w.params.length + 1} AND ${w.sql}${lock ? ' FOR UPDATE OF u' : ''}`, [...w.params, id])).rows[0];
  if (!r) throw new AuditHttpError(404, 'User not found.');
  return r;
}

async function checkBranches(client: PoolClient, auth: AuthSessionContext, ids: string[]) {
  for (const b of ids) requireBranch(auth, b);
  if (ids.length === 0) return;
  const n = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.branches WHERE id = ANY($1::uuid[]) AND is_active`, [ids])).rows[0].n;
  if (n !== new Set(ids).size) throw new AuditHttpError(400, 'One of the branches does not exist.');
}

async function roleFor(client: PoolClient, id: string) {
  const r = (await client.query<{ id: string; name: string; data_scope: string }>(`SELECT id, name, data_scope::text FROM app.roles WHERE id = $1`, [id])).rows[0];
  if (!r) throw new AuditHttpError(400, 'Choose a role.');
  return r;
}

async function currentBranchIds(client: PoolClient, userId: string): Promise<string[]> {
  return (await client.query<{ branch_id: string }>(`SELECT branch_id FROM app.user_scopes WHERE user_id = $1 AND branch_id IS NOT NULL`, [userId])).rows.map((r) => r.branch_id);
}

async function linkEmployee(client: PoolClient, userId: string, employeeId: string | null) {
  if (employeeId) {
    const e = (await client.query<{ user_id: string | null }>(`SELECT user_id FROM app.employees WHERE id = $1 AND is_active FOR UPDATE`, [employeeId])).rows[0];
    if (!e) throw new AuditHttpError(400, 'That employee does not exist.');
    if (e.user_id && e.user_id !== userId) throw new AuditHttpError(409, 'That employee is already linked to another user.');
  }
  await client.query(`UPDATE app.employees SET user_id = NULL WHERE user_id = $1`, [userId]);
  if (employeeId) await client.query(`UPDATE app.employees SET user_id = $2 WHERE id = $1`, [employeeId, userId]);
  await client.query(`UPDATE app.users SET employee_id = $2 WHERE id = $1`, [userId, employeeId]);
}

export async function registerUserRoutes(app: FastifyInstance) {
  const read = { preHandler: [requireAuth, requirePermission('user.read')] };
  const manage = { preHandler: [requireAuth, requirePermission('user.manage')] };
  const run = <T>(request: FastifyRequest, fn: (client: PoolClient, auth: AuthSessionContext) => Promise<T>) => withTenantContext(tenant(request.auth!), (client) => fn(client, request.auth!));
  const who = (auth: AuthSessionContext, request: FastifyRequest) => ({ companyId: auth.companyId, userId: auth.userId, ip: request.ip });
  const notSelf = (auth: AuthSessionContext, id: string, message: string) => {
    if (auth.userId === id) throw new AuditHttpError(409, message);
  };

  app.get('/api/users', read, async (request) => {
    const f = parse(listSchema, request.query);
    return run(request, async (client, auth) => {
      const w = where(branchesInView(auth, viewBranch(f)), f);
      const total = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.users u JOIN app.roles r ON r.id = u.role_id WHERE ${w.sql}`, w.params)).rows[0].n;
      const rows = (await client.query<UserRow>(`${USER_SELECT} WHERE ${w.sql} ORDER BY u.full_name, u.id LIMIT ${PAGE} OFFSET ${(f.page - 1) * PAGE}`, w.params)).rows;
      return { rows: rows.map(view), total, page: f.page, pageSize: PAGE };
    });
  });

  app.get('/api/users/summary', read, async (request) =>
    run(request, async (client, auth) => {
      const branches = branchesInView(auth, viewBranch(request.query));
      const w = where(branches);
      const t = (
        await client.query<Record<string, number>>(
          `SELECT count(*)::int AS total, count(*) FILTER (WHERE s = 'active')::int AS active, count(*) FILTER (WHERE s = 'locked')::int AS locked,
                  count(*) FILTER (WHERE s = 'disabled')::int AS disabled, count(*) FILTER (WHERE s = 'invited')::int AS invited
             FROM (SELECT ${USER_STATE_SQL('u')} AS s FROM app.users u JOIN app.roles r ON r.id = u.role_id WHERE ${w.sql}) x`,
          w.params,
        )
      ).rows[0];
      const pendingInvites = auth.permissions.includes('user.manage')
        ? (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.invites WHERE status = 'pending' AND expires_at > now()`)).rows[0].n
        : 0;
      const roles = (await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.roles ORDER BY name`)).rows;
      const branchList = (
        await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.branches WHERE is_active AND ($1::uuid[] IS NULL OR id = ANY($1)) ORDER BY name`, [auth.scopeAll ? null : auth.branchIds])
      ).rows;
      const has = (k: string) => auth.permissions.includes(k);
      return { ...t, invites: pendingInvites, roles, branches: branchList, can: { manage: has('user.manage'), roles: has('role.manage') } };
    }),
  );

  app.get('/api/users/options', manage, async (request) =>
    run(request, async (client, auth) => {
      const roles = (
        await client.query<{ id: string; name: string; data_scope: string; colour: string | null; missing: number }>(
          `SELECT r.id, r.name, r.data_scope::text, r.colour,
                  (SELECT count(*)::int FROM app.role_permissions rp WHERE rp.role_id = r.id AND NOT (rp.permission_key = ANY($1::text[]))) AS missing
             FROM app.roles r ORDER BY r.is_system DESC, r.name`,
          [auth.permissions],
        )
      ).rows;
      const branches = (await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.branches WHERE is_active AND ($1::uuid[] IS NULL OR id = ANY($1)) ORDER BY name`, [auth.scopeAll ? null : auth.branchIds])).rows;
      const rules = await getSecurityRules(client);
      return { roles: roles.map((r) => ({ id: r.id, name: r.name, dataScope: r.data_scope, colour: r.colour, assignable: r.missing === 0 })), branches, pinLength: rules.pinLength, passwordMinLength: rules.passwordMinLength };
    }),
  );

  app.get('/api/users/employees', manage, async (request) => {
    const q = String((request.query as { q?: string }).q ?? '').trim().slice(0, 60);
    return run(request, async (client) => {
      const rows = (
        await client.query<{ id: string; employee_code: string; full_name: string; job_title: string | null }>(
          `SELECT id, employee_code, full_name, job_title FROM app.employees WHERE is_active AND user_id IS NULL AND ($1 = '' OR full_name ILIKE $2 OR employee_code ILIKE $2) ORDER BY full_name LIMIT 20`,
          [q, likeTerm(q)],
        )
      ).rows;
      return { employees: rows.map((e) => ({ id: e.id, code: e.employee_code, name: e.full_name, title: e.job_title })) };
    });
  });

  app.get('/api/users/export', read, async (request, reply) => {
    const f = parse(listSchema, request.query);
    const csv = await run(request, async (client, auth) => {
      const w = where(branchesInView(auth, viewBranch(f)), f);
      const rows = (await client.query<UserRow>(`${USER_SELECT} WHERE ${w.sql} ORDER BY u.full_name, u.id LIMIT 5000`, w.params)).rows;
      return [
        toCsvRow(['Name', 'Email', 'User ID', 'Role', 'Branch access', 'Signs in on', 'Two-step', 'PIN', 'Status', 'Last active']),
        ...rows.map((r) => toCsvRow([r.full_name, r.email ?? '', r.login_id ?? '', r.role_name, r.branches === null ? 'All branches' : r.branches.map((b) => b.name).join('; '), r.signs_in_on, r.mfa_enabled ? 'On' : 'Off', r.has_pin ? 'Set' : 'Not set', r.state, r.last_active_at?.toISOString() ?? ''])),
      ].join('\n');
    });
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="users-${new Date().toISOString().slice(0, 10)}.csv"`).send(csv);
  });

  app.get('/api/users/:id', read, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = await loadUser(client, auth, id);
      const d = (
        await client.query<{ pin_set_at: Date | null; pin_must_change: boolean; mfa_enrolled_at: Date | null; mfa_last_used_at: Date | null; mfa_locked_until: Date | null; mfa_recovery_left: number; password_changed_at: Date | null; created_at: Date; created_by_name: string | null; failed_attempts: number; locked_until: Date | null; deactivated_reason: string | null; emp_code: string | null; emp_name: string | null; handheld_fails: number }>(
          `SELECT u.pin_set_at, u.pin_must_change, u.mfa_enrolled_at, u.mfa_last_used_at, u.mfa_locked_until, (SELECT count(*)::int FROM app.mfa_recovery_codes rc WHERE rc.user_id = u.id AND rc.used_at IS NULL) AS mfa_recovery_left, u.password_changed_at, u.created_at, c.full_name AS created_by_name, u.failed_attempts, u.locked_until, u.deactivated_reason,
                  e.employee_code AS emp_code, e.full_name AS emp_name,
                  (SELECT count(*)::int FROM app.login_attempts a WHERE a.client = 'handheld' AND NOT a.success AND a.identifier_hash = encode(sha256(upper(u.login_id)::bytea), 'hex') AND a.attempted_at > GREATEST(now() - interval '24 hours', COALESCE(u.attempts_cleared_at, '-infinity'))) AS handheld_fails
             FROM app.users u LEFT JOIN app.users c ON c.id = u.created_by LEFT JOIN app.employees e ON e.id = u.employee_id WHERE u.id = $1`,
          [id],
        )
      ).rows[0];
      const rules = await getSecurityRules(client);
      return {
        ...view(r),
        isSelf: auth.userId === id,
        hasPassword: r.has_password,
        passwordChangedAt: d.password_changed_at,
        twoStepEnrolledAt: d.mfa_enrolled_at,
        twoStepLastUsedAt: d.mfa_last_used_at,
        twoStepLockedUntil: d.mfa_locked_until && new Date(d.mfa_locked_until).getTime() > Date.now() ? d.mfa_locked_until : null,
        recoveryCodesLeft: d.mfa_recovery_left,
        pinSetAt: d.pin_set_at,
        pinMustChange: d.pin_must_change,
        lastSignInAt: r.last_login_at,
        webFailedAttempts: d.failed_attempts,
        handheldFailedToday: d.handheld_fails,
        attemptLimit: rules.lockoutAttempts,
        lockedUntil: d.locked_until,
        deactivatedReason: d.deactivated_reason,
        addedAt: d.created_at,
        addedBy: d.created_by_name,
        employee: r.employee_id ? { id: r.employee_id, code: d.emp_code, name: d.emp_name } : null,
        dataScope: r.data_scope,
        branchIds: (r.branches ?? []).map((b) => b.id),
      };
    });
  });

  app.get('/api/users/:id/sessions', read, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      await loadUser(client, auth, id);
      const rows = (
        await client.query<{ id: string; client: string; created_at: Date; last_seen_at: Date; ip: string | null; user_agent: string | null; device_name: string | null; model: string | null; branch: string | null }>(
          `SELECT s.id, s.client::text, s.created_at, s.last_seen_at, host(s.ip) AS ip, s.user_agent, d.name AS device_name, d.model, b.name AS branch
             FROM app.sessions s LEFT JOIN app.devices d ON d.id = s.device_id LEFT JOIN app.branches b ON b.id = d.branch_id
            WHERE s.user_id = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND s.mfa_passed_at IS NOT NULL
            ORDER BY s.last_seen_at DESC LIMIT 50`,
          [id],
        )
      ).rows;
      return {
        sessions: rows.map((s) => ({
          id: s.id, client: s.client, since: s.created_at, lastSeenAt: s.last_seen_at, ip: s.ip, device: s.device_name, model: s.model, branch: s.branch,
          browser: s.user_agent ? /Edg\//.test(s.user_agent) ? 'Edge' : /Chrome\//.test(s.user_agent) ? 'Chrome' : /Firefox\//.test(s.user_agent) ? 'Firefox' : /Safari\//.test(s.user_agent) ? 'Safari' : 'Browser' : null,
          current: s.id === auth.sessionId,
        })),
      };
    });
  });

  app.get('/api/users/:id/activity', read, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      await loadUser(client, auth, id);
      const rows = (
        await client.query<{ id: string; occurred_at: Date; action: string; summary: string; actor: string | null }>(
          `SELECT l.id, l.occurred_at, l.action, l.summary, a.full_name AS actor FROM app.activity_log l LEFT JOIN app.users a ON a.id = l.actor_user_id
            WHERE l.entity_type = 'user' AND l.entity_id = $1 AND l.module = 'users' AND l.action NOT IN ('user.sign_in', 'user.sign_out') ORDER BY l.occurred_at DESC, l.seq DESC LIMIT 20`,
          [id],
        )
      ).rows;
      return { items: rows.map((r) => ({ id: r.id, at: r.occurred_at, action: r.action, text: r.summary, by: r.actor })) };
    });
  });

  /** What a person leaves behind when deactivated. Counted live. */
  app.get('/api/users/:id/impact', manage, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = await loadUser(client, auth, id);
      const n = async (sql: string, p: unknown[]) => (await client.query<{ n: number }>(sql, p)).rows[0].n;
      return {
        checkedOut: r.employee_id ? await n(`SELECT count(*)::int AS n FROM app.checkouts WHERE employee_id = $1 AND checked_in_at IS NULL AND status <> 'lost'`, [r.employee_id]) : 0,
        employeeLinked: Boolean(r.employee_id),
        auditTasks: await n(`SELECT count(*)::int AS n FROM app.audit_tasks WHERE assigned_user_id = $1 AND status IN ('not_started', 'in_progress', 'on_hold', 'to_review', 're_audit')`, [id]),
        sessions: await n(`SELECT count(*)::int AS n FROM app.sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()`, [id]),
        isAdmin: await holdsAdminPermissions(client, r.role_id),
      };
    });
  });

  // ---- Create a handheld-only user with a one-time PIN ----
  app.post('/api/users', manage, async (request, reply) => {
    const b = parse(createSchema, request.body);
    const out = await run(request, async (client, auth) => {
      const role = await roleFor(client, b.roleId);
      await requireCanGrant(client, auth, role.id);
      if (role.data_scope !== 'all_branches' && b.branchIds.length === 0) throw new AuditHttpError(400, 'Choose at least one branch.');
      await checkBranches(client, auth, b.branchIds);
      const rules = await getSecurityRules(client);
      const loginId = b.loginId ?? (await suggestLoginId(client, b.fullName));
      if (!LOGIN_ID_RE.test(loginId)) throw new AuditHttpError(400, 'The user ID is not valid.');
      if ((await client.query(`SELECT 1 FROM app.users WHERE login_id = $1 UNION ALL SELECT 1 FROM app.invites WHERE login_id = $1 AND status = 'pending'`, [loginId])).rowCount) throw new AuditHttpError(409, `The user ID ${loginId} is already used.`);
      if (b.email && (await client.query(`SELECT 1 FROM app.users WHERE email = $1 UNION ALL SELECT 1 FROM app.invites WHERE email = $1 AND status = 'pending'`, [b.email])).rowCount) throw new AuditHttpError(409, 'That email is already used.');
      const pin = randomPin(rules.pinLength);
      const id = (
        await client.query<{ id: string }>(
          `INSERT INTO app.users (company_id, full_name, email, login_id, role_id, signs_in_on, status, pin_hash, pin_set_at, pin_must_change, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, 'handheld', 'active', $6, now(), true, $7, $7) RETURNING id`,
          [auth.companyId, b.fullName, b.email ?? null, loginId, b.roleId, await hashPassword(pin), auth.userId],
        )
      ).rows[0].id;
      await setUserBranches(client, auth.companyId, id, role.data_scope === 'all_branches' ? [] : b.branchIds, auth.userId);
      if (b.employeeId) await linkEmployee(client, id, b.employeeId);
      await logUser(client, who(auth, request), 'user.created', `${b.fullName} added as ${role.name} with a one-time PIN (user ID ${loginId})`, { id });
      return { id, loginId, pin };
    });
    return reply.status(201).send(out);
  });

  // ---- Change a user ----
  app.patch('/api/users/:id', manage, async (request) => {
    const id = idParam(request.params);
    const b = parse(editSchema, request.body);
    return run(request, async (client, auth) => {
      const u = await loadUser(client, auth, id, true);
      const changes: string[] = [];
      let roleId = u.role_id;
      let scope = u.data_scope;

      if (b.roleId && b.roleId !== u.role_id) {
        notSelf(auth, id, 'You cannot change your own role.');
        const role = await roleFor(client, b.roleId);
        await requireCanGrant(client, auth, role.id);
        if ((await holdsAdminPermissions(client, u.role_id)) && !(await holdsAdminPermissions(client, role.id))) await requireAnotherAdmin(client, auth.companyId, id, 'At least one Company Admin must remain. Make someone else an admin first.');
        roleId = role.id;
        scope = role.data_scope;
        changes.push(`role ${u.role_name} → ${role.name}`);
      }
      const nextBranches = b.branchIds ?? (await currentBranchIds(client, id));
      if (scope !== 'all_branches' && nextBranches.length === 0) throw new AuditHttpError(400, 'Choose at least one branch.');
      if (b.branchIds) {
        await checkBranches(client, auth, b.branchIds);
        const before = new Set(await currentBranchIds(client, id));
        if (b.branchIds.length !== before.size || b.branchIds.some((x) => !before.has(x))) changes.push('branch access');
      }

      const signs = b.signsIn ?? u.signs_in_on;
      if (b.signsIn && b.signsIn !== u.signs_in_on) {
        if (auth.userId === id && !signsOnWeb(b.signsIn)) throw new AuditHttpError(409, 'You cannot remove your own web sign-in.');
        if (signsOnWeb(b.signsIn) && !u.email) throw new AuditHttpError(400, 'Add a work email before allowing web sign-in.');
        changes.push(`signs in on ${b.signsIn}`);
      }
      const loginId = b.loginId ?? u.login_id;
      if (signsOnHandheld(signs) && !loginId) throw new AuditHttpError(400, 'Handheld sign-in needs a user ID.');
      if (b.loginId && b.loginId !== u.login_id) {
        if ((await client.query(`SELECT 1 FROM app.users WHERE login_id = $1 AND id <> $2`, [b.loginId, id])).rowCount) throw new AuditHttpError(409, `The user ID ${b.loginId} is already used.`);
        changes.push('user ID');
      }
      if (b.fullName && b.fullName !== u.full_name) changes.push('name');

      await client.query(
        `UPDATE app.users SET full_name = COALESCE($2, full_name), role_id = $3, signs_in_on = $4::app.sign_in_client, login_id = $5, updated_by = $6 WHERE id = $1`,
        [id, b.fullName ?? null, roleId, signs, loginId, auth.userId],
      );
      if (b.branchIds || scope === 'all_branches') await setUserBranches(client, auth.companyId, id, scope === 'all_branches' ? [] : nextBranches, auth.userId);
      if (b.employeeId !== undefined && b.employeeId !== u.employee_id) {
        await linkEmployee(client, id, b.employeeId);
        changes.push('employee');
      }
      // Moving off a sign-in method ends it at once
      if (b.signsIn && b.signsIn !== u.signs_in_on) {
        if (!signsOnWeb(b.signsIn)) await endAllSessions(client, id, 'Web sign-in removed', 'web');
        if (!signsOnHandheld(b.signsIn)) await endAllSessions(client, id, 'Handheld sign-in removed', 'handheld');
      }
      if (changes.length) await logUser(client, who(auth, request), 'user.updated', `${u.full_name}: ${changes.join(', ')} changed`, { id });
      return { ok: true };
    });
  });

  // ---- Status changes ----
  app.post('/api/users/:id/deactivate', manage, async (request) => {
    const id = idParam(request.params);
    const b = parse(reasonSchema, request.body);
    return run(request, async (client, auth) => {
      notSelf(auth, id, 'You cannot deactivate yourself.');
      const u = await loadUser(client, auth, id, true);
      if (u.state === 'disabled') throw new AuditHttpError(409, 'This user is already deactivated.');
      if (await holdsAdminPermissions(client, u.role_id)) await requireAnotherAdmin(client, auth.companyId, id, 'At least one Company Admin must remain. Make someone else an admin first.');
      await client.query(`UPDATE app.users SET status = 'disabled', deactivated_reason = $2, updated_by = $3 WHERE id = $1`, [id, b.reason, auth.userId]);
      await endAllSessions(client, id, 'User deactivated');
      await logUser(client, who(auth, request), 'user.deactivated', `${u.full_name} deactivated: ${b.reason}`, { id });
      return { ok: true };
    });
  });

  app.post('/api/users/:id/reactivate', manage, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      const u = await loadUser(client, auth, id, true);
      if (u.state !== 'disabled') throw new AuditHttpError(409, 'Only a deactivated user can be reactivated.');
      const signed = u.has_password || u.has_pin;
      await client.query(`UPDATE app.users SET status = $2::app.user_status, deactivated_reason = NULL, failed_attempts = 0, locked_until = NULL, updated_by = $3 WHERE id = $1`, [id, signed ? 'active' : 'invited', auth.userId]);
      await logUser(client, who(auth, request), 'user.reactivated', `${u.full_name} reactivated`, { id });
      return { ok: true, needsLink: !signed };
    }),
  );

  app.post('/api/users/:id/unlock', manage, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      const u = await loadUser(client, auth, id, true);
      if (u.state === 'disabled') throw new AuditHttpError(409, 'Reactivate the user first.');
      await client.query(`UPDATE app.users SET status = 'active', failed_attempts = 0, locked_until = NULL, attempts_cleared_at = now(), updated_by = $2 WHERE id = $1`, [id, auth.userId]);
      await logUser(client, who(auth, request), 'user.unlocked', `${u.full_name} unlocked`, { id });
      return { ok: true };
    }),
  );

  // ---- Sign-in actions ----
  app.post('/api/users/:id/reset-mfa', manage, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      notSelf(auth, id, 'You cannot reset your own two-step. Use My security.');
      // A reset removes someone's second lock, so the administrator proves their own phone first
      if (!(await isFresh(client, auth.sessionId))) throw new AuditHttpError(403, 'Type a fresh code from your authenticator app to continue.', { code: 'MFA_FRESH_REQUIRED' });
      const u = await loadUser(client, auth, id, true);
      if (!signsOnWeb(u.signs_in_on)) throw new AuditHttpError(409, 'This user does not sign in on the web.');
      await client.query(`UPDATE app.users SET mfa_enabled = false, mfa_secret_enc = NULL, mfa_enrolled_at = NULL, mfa_last_step = NULL, mfa_failed_attempts = 0, mfa_locked_until = NULL, updated_by = $2 WHERE id = $1`, [id, auth.userId]);
      await notify(client, auth.companyId, 'mfa_changed', [id], 'Your two-step sign-in was reset', `${auth.fullName} reset it. You set it up again at your next sign-in.`, {}, {});
      await notify(client, auth.companyId, 'mfa_admin_change', await holdersOf(client, 'user.manage', null), `${u.full_name}'s two-step was reset`, `${auth.fullName} reset it.`, { link: `/users/${id}` }, { exceptUserId: auth.userId });
      await client.query(`DELETE FROM app.mfa_recovery_codes WHERE user_id = $1`, [id]);
      await endAllSessions(client, id, 'Two-step reset', 'web');
      await logUser(client, who(auth, request), 'user.mfa_reset', `Two-step reset for ${u.full_name}. They set it up again at their next sign-in`, { id });
      return { ok: true };
    }),
  );

  app.post('/api/users/:id/unlock-mfa', manage, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      const u = await loadUser(client, auth, id, true);
      await client.query(`UPDATE app.users SET mfa_failed_attempts = 0, mfa_locked_until = NULL, updated_by = $2 WHERE id = $1`, [id, auth.userId]);
      await logUser(client, who(auth, request), 'user.mfa_unlocked', `Unlocked two-step sign-in for ${u.full_name}`, { id });
      return { ok: true };
    }),
  );

  app.post('/api/users/:id/reset-pin', manage, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      const u = await loadUser(client, auth, id, true);
      if (!signsOnHandheld(u.signs_in_on)) throw new AuditHttpError(409, 'This user does not sign in on a handheld.');
      if (u.state === 'disabled') throw new AuditHttpError(409, 'Reactivate the user first.');
      const rules = await getSecurityRules(client);
      const pin = randomPin(rules.pinLength);
      await client.query(
        `UPDATE app.users SET pin_hash = $2, pin_set_at = now(), pin_must_change = true, failed_attempts = 0, attempts_cleared_at = now(), status = CASE WHEN status = 'locked' THEN 'active'::app.user_status ELSE status END, updated_by = $3 WHERE id = $1`,
        [id, await hashPassword(pin), auth.userId],
      );
      await endAllSessions(client, id, 'PIN reset', 'handheld');
      await logUser(client, who(auth, request), 'user.pin_reset', `PIN reset for ${u.full_name}. They must choose a new one at their next sign-in`, { id });
      return { pin, loginId: u.login_id };
    }),
  );

  app.post('/api/users/:id/reset-password-link', manage, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      const u = await loadUser(client, auth, id, true);
      if (!signsOnWeb(u.signs_in_on)) throw new AuditHttpError(409, 'This user does not sign in on the web.');
      if (u.state === 'disabled') throw new AuditHttpError(409, 'Reactivate the user first.');
      await client.query(`UPDATE app.password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [id]);
      const link = newLink('/reset');
      const expires = (
        await client.query<{ e: Date }>(
          `INSERT INTO app.password_resets (company_id, user_id, token_hash, expires_at, requested_ip, created_by) VALUES ($1, $2, $3, now() + interval '30 minutes', $4::inet, $5) RETURNING expires_at AS e`,
          [auth.companyId, id, link.hash, request.ip, auth.userId],
        )
      ).rows[0].e;
      await logUser(client, who(auth, request), 'user.reset_link_created', `Password reset link made for ${u.full_name} (valid 30 minutes)`, { id });
      return { link: link.url, expiresAt: expires };
    }),
  );

  // ---- Sessions ----
  app.post('/api/users/:id/sessions/:sid/revoke', manage, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      const sid = idParam(request.params, 'sid');
      const u = await loadUser(client, auth, id);
      const s = (await client.query<{ device_id: string | null }>(`UPDATE app.sessions SET revoked_at = now(), revoked_reason = 'Signed out by an administrator' WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING device_id`, [sid, id])).rows[0];
      if (!s) throw new AuditHttpError(404, 'That sign-in has already ended.');
      await client.query(`UPDATE app.refresh_tokens SET revoked_at = now() WHERE session_id = $1 AND revoked_at IS NULL`, [sid]);
      if (s.device_id) await client.query(`UPDATE app.devices SET current_user_id = NULL WHERE id = $1 AND current_user_id = $2`, [s.device_id, id]);
      await logUser(client, who(auth, request), 'user.session_revoked', `A sign-in of ${u.full_name} was ended`, { id });
      return { ok: true };
    }),
  );

  app.post('/api/users/:id/sessions/revoke-all', manage, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      const u = await loadUser(client, auth, id);
      await endAllSessions(client, id, 'Signed out by an administrator');
      await logUser(client, who(auth, request), 'user.sessions_revoked', `All sign-ins of ${u.full_name} were ended`, { id });
      return { ok: true, you: auth.userId === id };
    }),
  );
}
