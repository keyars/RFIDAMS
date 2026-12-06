import type { PoolClient } from 'pg';
import { config } from '../config.js';
import { decryptSecret, encryptSecret, generateRecoveryCodes, matchTotpStep, normalizeRecoveryCode, sha256Hex } from '../security/crypto.js';
import { notify } from './notify.js';
import { holdersOf } from './event-notices.js';
import type { Policy } from './settings.js';

/** How long a typed code keeps risky actions open */
export const FRESH_MINUTES = 5;
/** Below this many unused recovery codes the person is warned */
export const RECOVERY_LOW = 3;
export const RECOVERY_COUNT = 10;

/**
 * A code is good once. The only exception is for local development: accounts whose address ends in a domain listed in
 * MFA_REPEAT_OK_DOMAINS (the seeded demo people) may reuse a code, so automated tests can sign in many times a minute.
 * Never honoured in production.
 */
function repeatAllowed(email: string | null): boolean {
  if (config.isProd || !email) return false;
  const domains = (process.env.MFA_REPEAT_OK_DOMAINS ?? '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  return domains.some((d) => email.toLowerCase().endsWith(`@${d}`));
}

export type CodeFailure = 'bad' | 'used' | 'locked' | 'not_set';
export interface CodeResult {
  ok: boolean;
  reason?: CodeFailure;
  method?: 'app' | 'recovery';
  lockedUntil?: Date;
  /** Wrong codes allowed before the lock */
  attemptsLeft?: number;
  /** Wrong codes in a row (for the clock hint) */
  failedInRow?: number;
  recoveryLeft?: number;
}

interface Ctx { companyId: string; userId: string; ip: string | null }

async function log(client: PoolClient, c: Ctx, action: string, summary: string, actor: string | null = c.userId, entity: string = c.userId) {
  await client.query(
    `INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary)
     VALUES ($1, $2, $3::inet, 'security', 'users', $4, 'user', $5, $6)`,
    [c.companyId, actor, c.ip, action, entity, summary],
  );
}

export async function recoveryLeft(client: PoolClient, userId: string): Promise<number> {
  return Number((await client.query<{ n: string }>(`SELECT count(*) AS n FROM app.mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL`, [userId])).rows[0].n);
}

/**
 * Checks one code from an authenticator app or one recovery code.
 * An app code is good once (its 30-second step is remembered); wrong codes are counted and, past the limit, lock two-step sign-in for a while.
 * Everything is recorded in the activity log and the people concerned are told.
 */
export async function checkCode(client: PoolClient, c: Ctx, code: string, recovery: boolean, policy: Policy): Promise<CodeResult> {
  const u = (await client.query<{ full_name: string; email: string | null; mfa_secret_enc: Buffer | null; mfa_last_step: string | null; mfa_failed_attempts: number; mfa_locked_until: Date | null }>(
    `SELECT full_name, email::text AS email, mfa_secret_enc, mfa_last_step, mfa_failed_attempts, mfa_locked_until FROM app.users WHERE id = $1 FOR UPDATE`, [c.userId])).rows[0];
  if (!u || !u.mfa_secret_enc) return { ok: false, reason: 'not_set' };
  if (u.mfa_locked_until && new Date(u.mfa_locked_until).getTime() > Date.now()) return { ok: false, reason: 'locked', lockedUntil: u.mfa_locked_until };

  let ok = false;
  let used = false;
  let step: number | null = null;
  if (recovery) {
    if (policy.mfaRecoveryEnabled) {
      ok = (await client.query(`UPDATE app.mfa_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL`, [c.userId, sha256Hex(normalizeRecoveryCode(code))])).rowCount === 1;
    }
  } else {
    step = matchTotpStep(decryptSecret(u.mfa_secret_enc), code, policy.mfaWindowSteps);
    if (step !== null) {
      // A code that was already accepted, or an older one, is not accepted again
      if (u.mfa_last_step !== null && step <= Number(u.mfa_last_step) && !repeatAllowed(u.email)) used = true; else ok = true;
    }
  }

  if (ok) {
    await client.query(`UPDATE app.users SET mfa_failed_attempts = 0, mfa_locked_until = NULL, mfa_last_used_at = now(), mfa_last_step = CASE WHEN $2::bigint IS NULL THEN mfa_last_step ELSE $2 END WHERE id = $1`, [c.userId, step]);
    if (!recovery) return { ok: true, method: 'app' };
    const left = await recoveryLeft(client, c.userId);
    await log(client, c, 'user.mfa_recovery_used', `Signed in with a recovery code (${left} left)`);
    await notify(client, c.companyId, 'mfa_recovery_used', [c.userId], 'A recovery code was used', `Someone signed in to your account with one of your recovery codes. ${left} left. If this was not you, change your password and make new codes.`, { link: '/my-security' });
    if (left < RECOVERY_LOW) {
      await notify(client, c.companyId, 'mfa_recovery_low', [c.userId], 'You are running low on recovery codes', `${left} left. Make a new set in My security.`, { link: '/my-security' }, { dedupeKey: `mfa_recovery_low:${c.userId}:${left}` });
    }
    return { ok: true, method: 'recovery', recoveryLeft: left };
  }
  if (used) return { ok: false, reason: 'used' };

  // A wrong code
  const failed = u.mfa_failed_attempts + 1;
  const lock = failed >= policy.mfaLockoutAttempts;
  await client.query(
    `UPDATE app.users SET mfa_failed_attempts = $2, mfa_locked_until = CASE WHEN $3 THEN now() + make_interval(mins => $4) ELSE mfa_locked_until END WHERE id = $1`,
    [c.userId, lock ? 0 : failed, lock, policy.mfaLockoutMinutes],
  );
  if (lock) {
    await log(client, c, 'user.mfa_locked', `Two-step sign-in locked for ${policy.mfaLockoutMinutes} minutes after ${failed} wrong codes`);
    await notify(client, c.companyId, 'mfa_locked', [c.userId], 'Two-step sign-in was locked', `Too many wrong codes. It opens again in ${policy.mfaLockoutMinutes} minutes. If this was not you, change your password.`, { link: '/my-security' }, { dedupeKey: `mfa_locked:${c.userId}:${Math.floor(Date.now() / 60_000)}` });
    await notify(client, c.companyId, 'user_locked', await holdersOf(client, 'user.manage', null), `${u.full_name} was locked out of two-step`, `Locked for ${policy.mfaLockoutMinutes} minutes after ${failed} wrong codes. You can unlock them from Users.`, { link: `/users/${c.userId}` }, { dedupeKey: `mfa_locked_admin:${c.userId}:${Math.floor(Date.now() / 60_000)}` });
    const lockedUntil = (await client.query<{ t: Date }>(`SELECT mfa_locked_until AS t FROM app.users WHERE id = $1`, [c.userId])).rows[0].t;
    return { ok: false, reason: 'locked', lockedUntil };
  }
  await log(client, c, 'user.mfa_failed', `Wrong ${recovery ? 'recovery' : 'two-step'} code (${failed} of ${policy.mfaLockoutAttempts})`);
  return { ok: false, reason: 'bad', attemptsLeft: policy.mfaLockoutAttempts - failed, failedInRow: failed };
}

/**
 * Saves a confirmed secret. With `newCodes` a fresh set of recovery codes replaces the old one and is returned (shown once).
 * `how` says what happened for the activity log: first set-up, or a change of phone.
 */
export async function saveSecret(client: PoolClient, c: Ctx, secretBase32: string, how: 'enrolled' | 'changed', newCodes: boolean, step: number | null): Promise<string[] | null> {
  await client.query(
    `UPDATE app.users SET mfa_enabled = true, mfa_secret_enc = $2, mfa_enrolled_at = CASE WHEN $3 THEN now() ELSE coalesce(mfa_enrolled_at, now()) END,
            mfa_failed_attempts = 0, mfa_locked_until = NULL, mfa_last_used_at = now(), mfa_last_step = $4 WHERE id = $1`,
    [c.userId, encryptSecret(secretBase32), how === 'enrolled', step],
  );
  let codes: string[] | null = null;
  if (newCodes) codes = await replaceRecoveryCodes(client, c);
  await log(client, c, how === 'enrolled' ? 'user.mfa_enrolled' : 'user.mfa_changed',
    how === 'enrolled' ? `Turned on two-step sign-in${codes ? ` and made ${codes.length} recovery codes` : ''}` : 'Moved two-step sign-in to a new phone');
  if (how === 'changed') {
    await notify(client, c.companyId, 'mfa_changed', [c.userId], 'Your two-step sign-in moved to a new phone', 'If this was not you, change your password and ask an administrator to reset two-step.', { link: '/my-security' });
  }
  return codes;
}

export async function replaceRecoveryCodes(client: PoolClient, c: Ctx): Promise<string[]> {
  const codes = generateRecoveryCodes(RECOVERY_COUNT);
  await client.query(`DELETE FROM app.mfa_recovery_codes WHERE user_id = $1`, [c.userId]);
  for (const rc of codes) {
    await client.query(`INSERT INTO app.mfa_recovery_codes (company_id, user_id, code_hash) VALUES ($1, $2, $3)`, [c.companyId, c.userId, sha256Hex(rc)]);
  }
  return codes;
}

/** A code was just typed in this session: risky actions are open for a few minutes */
export async function markFresh(client: PoolClient, sessionId: string): Promise<Date> {
  return (await client.query<{ t: Date }>(`UPDATE app.sessions SET mfa_fresh_until = now() + make_interval(mins => $2) WHERE id = $1 RETURNING mfa_fresh_until AS t`, [sessionId, FRESH_MINUTES])).rows[0].t;
}

export async function isFresh(client: PoolClient, sessionId: string): Promise<boolean> {
  return (await client.query(`SELECT 1 FROM app.sessions WHERE id = $1 AND mfa_fresh_until > now()`, [sessionId])).rowCount === 1;
}

/** People who manage users or settings: two-step is "required" of them under the admins-only rule */
export async function isAdministrator(client: PoolClient, userId: string): Promise<boolean> {
  return (await client.query(`SELECT 1 FROM app.role_permissions p JOIN app.users u ON u.role_id = p.role_id WHERE u.id = $1 AND p.permission_key IN ('settings.manage', 'user.manage', 'role.manage') LIMIT 1`, [userId])).rowCount === 1;
}

/**
 * Does this person have to use two-step now?
 * `grace` means it is required but they are still inside the days allowed for new people.
 */
export async function requirementFor(client: PoolClient, userId: string, policy: Policy): Promise<'required' | 'optional' | 'grace'> {
  if (policy.mfa === 'optional') return 'optional';
  if (policy.mfa === 'required_admins' && !(await isAdministrator(client, userId))) return 'optional';
  if (policy.mfaGraceDays > 0) {
    const r = await client.query(`SELECT 1 FROM app.users WHERE id = $1 AND created_at + make_interval(days => $2) > now()`, [userId, policy.mfaGraceDays]);
    if (r.rowCount === 1) return 'grace';
  }
  return 'required';
}
