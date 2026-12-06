import { randomInt } from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from '../config.js';
import type { AuthSessionContext } from '../middleware/auth.js';
import { generateOpaqueToken, sha256Hex } from '../security/crypto.js';
import { AuditHttpError } from './audit-engine.js';

/** Shared by the Users, Roles and Invites routes and the sign-in routes. */

export interface SecurityRules {
  passwordMinLength: number;
  lockoutAttempts: number;
  lockoutMinutes: number;
  pinLength: number;
}

/** Company settings win; the fixed values apply only when a setting is missing. */
export async function getSecurityRules(client: PoolClient): Promise<SecurityRules> {
  const s = (await client.query<{ s: { web?: Record<string, number>; handheld?: Record<string, number> } | null }>(`SELECT settings->'security' AS s FROM app.companies LIMIT 1`)).rows[0]?.s ?? {};
  const num = (v: unknown, fallback: number, min: number, max: number) => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : fallback);
  return {
    passwordMinLength: num(s.web?.password_min_length, 12, 8, 128),
    lockoutAttempts: num(s.web?.lockout_attempts, config.maxFailedAttempts, 3, 20),
    lockoutMinutes: num(s.web?.lockout_minutes, config.lockoutMinutes, 1, 1440),
    pinLength: num(s.handheld?.pin_length, 6, 4, 12),
  };
}

const COMMON = new Set(['password', 'password1', 'passw0rd', 'qwerty', 'letmein', 'welcome', 'admin', 'iloveyou', 'monkey', 'dragon', 'abc123', '123456', '12345678', '123456789', '111111', 'changeme']);

/** Length from settings, no well-known passwords, nothing built from the person's own name or email. */
export function passwordProblem(password: string, rules: SecurityRules, who: { email?: string | null; name?: string | null }): string | null {
  if (password.length < rules.passwordMinLength) return `Use at least ${rules.passwordMinLength} characters.`;
  if (password.length > 128) return 'Use at most 128 characters.';
  const flat = password.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (COMMON.has(flat) || [...COMMON].some((c) => c.length >= 6 && flat.startsWith(c) && flat.length <= c.length + 4)) return 'That password is too common. Choose another.';
  if (/^(.)\1+$/.test(password) || /^(0123|1234|abcd|qwer)/i.test(flat) && new Set(flat).size < 8) return 'Choose a password that is not a simple pattern.';
  const local = who.email?.split('@')[0]?.toLowerCase().replace(/[^a-z0-9]/g, '') ?? '';
  if (local.length >= 4 && flat.includes(local)) return 'The password must not contain your email.';
  const name = (who.name ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (name.length >= 5 && flat.includes(name)) return 'The password must not contain your name.';
  return null;
}

/** A PIN of the required length that is not a run or a repeat. */
export function pinProblem(pin: string, rules: SecurityRules): string | null {
  if (!new RegExp(`^\\d{${rules.pinLength}}$`).test(pin)) return `The PIN must be ${rules.pinLength} digits.`;
  if (/^(\d)\1+$/.test(pin)) return 'Do not use the same digit repeated.';
  const asc = '0123456789012345678901234567890';
  if (asc.includes(pin) || [...asc].reverse().join('').includes(pin)) return 'Do not use a run of digits.';
  return null;
}

export function randomPin(length: number): string {
  for (;;) {
    const pin = Array.from({ length }, () => randomInt(0, 10)).join('');
    if (!pinProblem(pin, { passwordMinLength: 12, lockoutAttempts: 5, lockoutMinutes: 15, pinLength: length })) return pin;
  }
}

export const newLink = (path: string) => {
  const token = generateOpaqueToken(32);
  return { token, hash: sha256Hex(token), url: `${config.webOrigin}${path}/${token}` };
};

/** Ends every sign-in a person has: web and handheld sessions and their refresh tokens. */
export async function endAllSessions(client: PoolClient, userId: string, reason: string, only?: 'web' | 'handheld') {
  await client.query(
    `UPDATE app.refresh_tokens SET revoked_at = now()
      WHERE revoked_at IS NULL AND session_id IN (SELECT id FROM app.sessions WHERE user_id = $1 AND revoked_at IS NULL AND ($2::text IS NULL OR client::text = $2))`,
    [userId, only ?? null],
  );
  await client.query(`UPDATE app.sessions SET revoked_at = now(), revoked_reason = $3 WHERE user_id = $1 AND revoked_at IS NULL AND ($2::text IS NULL OR client::text = $2)`, [userId, only ?? null, reason]);
  if (only !== 'web') await client.query(`UPDATE app.devices SET current_user_id = NULL WHERE current_user_id = $1`, [userId]);
}

/** The people who can still run the company. Checked inside the same transaction as the change. */
export async function requireAnotherAdmin(client: PoolClient, companyId: string, leavingUserId: string, message = 'At least one Company Admin must remain.') {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`admins:${companyId}`]);
  const n = (
    await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.users u
         JOIN app.role_permissions a ON a.role_id = u.role_id AND a.permission_key = 'user.manage'
         JOIN app.role_permissions b ON b.role_id = u.role_id AND b.permission_key = 'role.manage'
        WHERE u.status = 'active' AND u.id <> $1`,
      [leavingUserId],
    )
  ).rows[0].n;
  if (n < 1) throw new AuditHttpError(409, message);
}

export async function holdsAdminPermissions(client: PoolClient, roleId: string): Promise<boolean> {
  return (await client.query(`SELECT 1 FROM app.role_permissions WHERE role_id = $1 AND permission_key IN ('user.manage', 'role.manage') HAVING count(*) = 2`, [roleId])).rowCount === 1;
}

/** A role can be given only by someone who holds every permission in it. */
export async function requireCanGrant(client: PoolClient, auth: AuthSessionContext, roleId: string) {
  const missing = (
    await client.query<{ label: string }>(
      `SELECT p.label FROM app.role_permissions rp JOIN app.permissions p ON p.key = rp.permission_key WHERE rp.role_id = $1 AND NOT (rp.permission_key = ANY($2::text[]))`,
      [roleId, auth.permissions],
    )
  ).rows;
  if (missing.length) throw new AuditHttpError(403, `You cannot give a role that includes "${missing[0].label}", because you do not have it yourself.`);
}

/** Branches a user can work in, as [{id, name}]. Null means every branch (company-wide role or scope). */
export const BRANCH_ACCESS_SQL = `
  CASE WHEN r.data_scope = 'all_branches' OR EXISTS (SELECT 1 FROM app.user_scopes s WHERE s.user_id = u.id AND s.scope_all) THEN NULL
       ELSE COALESCE((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name) ORDER BY b.name) FROM app.user_scopes s JOIN app.branches b ON b.id = s.branch_id WHERE s.user_id = u.id), '[]'::jsonb) END`;

/** The user's status as shown: a lock that has run out is not shown. */
export const USER_STATE_SQL = (u = 'u') => `(CASE
  WHEN ${u}.status = 'disabled' THEN 'disabled'
  WHEN ${u}.status = 'invited' THEN 'invited'
  WHEN (${u}.status = 'locked' AND (${u}.locked_until IS NULL OR ${u}.locked_until > now())) OR (${u}.status = 'active' AND ${u}.locked_until > now()) THEN 'locked'
  ELSE 'active' END)`;

export async function logUser(
  client: PoolClient,
  who: { companyId: string; userId: string | null; ip?: string | null },
  action: string,
  summary: string,
  entity: { type?: 'user' | 'role' | 'invite'; id: string | null; branchId?: string | null },
) {
  await client.query(
    `INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, branch_id, summary)
     VALUES ($1, $2, $3::inet, 'security', 'users', $4, $5, $6, $7, $8)`,
    [who.companyId, who.userId, who.ip ?? null, action, entity.type ?? 'user', entity.id, entity.branchId ?? null, summary],
  );
}

/** Branch ids given to a user. Replaces what is there. */
export async function setUserBranches(client: PoolClient, companyId: string, userId: string, branchIds: string[], by: string | null) {
  await client.query(`DELETE FROM app.user_scopes WHERE user_id = $1`, [userId]);
  for (const b of new Set(branchIds)) {
    await client.query(`INSERT INTO app.user_scopes (company_id, user_id, branch_id, created_by, updated_by) VALUES ($1, $2, $3, $4, $4)`, [companyId, userId, b, by]);
  }
}

/** Suggested handheld user ID from a name: first initial and last name, made unique. */
export async function suggestLoginId(client: PoolClient, fullName: string): Promise<string> {
  const parts = fullName.toLowerCase().replace(/[^a-z\s'-]/g, '').replace(/['-]/g, '').trim().split(/\s+/).filter(Boolean);
  let base = (parts.length > 1 ? parts[0][0] + parts[parts.length - 1] : parts[0] ?? 'user').slice(0, 24) || 'user';
  if (base.length < 3) base = `${base}user`;
  for (let i = 0; i < 100; i++) {
    const candidate = i === 0 ? base : `${base}${i + 1}`;
    const taken = await client.query(`SELECT 1 FROM app.users WHERE login_id = $1 UNION ALL SELECT 1 FROM app.invites WHERE login_id = $1 AND status = 'pending'`, [candidate]);
    if (!taken.rowCount) return candidate;
  }
  return `${base}${randomInt(1000, 9999)}`;
}

export const LOGIN_ID_RE = /^[a-z][a-z0-9._-]{2,29}$/;

export const SIGNS_IN = ['web', 'handheld', 'both'] as const;
export const signsOnHandheld = (v: string) => v === 'handheld' || v === 'both';
export const signsOnWeb = (v: string) => v === 'web' || v === 'both';

/** Before a role loses its admin permissions: someone outside it must still hold them. */
export async function requireAdminsOutsideRole(client: PoolClient, companyId: string, roleId: string) {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`admins:${companyId}`]);
  const n = (
    await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.users u
         JOIN app.role_permissions a ON a.role_id = u.role_id AND a.permission_key = 'user.manage'
         JOIN app.role_permissions b ON b.role_id = u.role_id AND b.permission_key = 'role.manage'
        WHERE u.status = 'active' AND u.role_id <> $1`,
      [roleId],
    )
  ).rows[0].n;
  if (n < 1) throw new AuditHttpError(409, 'At least one Company Admin must remain. Another role with user and role management must have an active user first.');
}

export const ROLE_COLOURS = ['#1F5EFF', '#0D9488', '#D97706', '#EA580C', '#059669', '#4338CA', '#7C3AED', '#475569', '#DB2777', '#0284C7'];
