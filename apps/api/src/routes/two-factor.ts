import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { withTenantContext } from '../db.js';
import { requireAuth, type AuthSessionContext } from '../middleware/auth.js';
import { holdersOf } from '../lib/event-notices.js';
import { notify } from '../lib/notify.js';
import { securityPolicy } from '../lib/settings.js';
import { FRESH_MINUTES, checkCode, isAdministrator, isFresh, markFresh, recoveryLeft, replaceRecoveryCodes, requirementFor, saveSecret, type CodeResult } from '../lib/two-factor.js';
import { buildOtpAuthUrl, formatManualKey, generateTotpSecret, matchTotpStep, signJwt, verifyJwt, verifyPassword } from '../security/crypto.js';

const PENDING_TTL_SECONDS = 10 * 60;
interface Pending extends Record<string, unknown> { typ: 'mfa_pending'; uid: string; sid: string; secret: string; mode: 'enrol' | 'change' }

const codeBody = z.object({ code: z.string().trim().regex(/^\d{3}\s?\d{3}$/, 'Enter the 6 digits from your authenticator app.') });
const disableBody = z.object({ password: z.string().min(1).max(200) });

export async function registerTwoFactorRoutes(app: FastifyInstance) {
  const auth = { preHandler: [requireAuth] };
  const fail = (reply: FastifyReply, status: number, error: string, extra: Record<string, unknown> = {}) => reply.status(status).send({ error, ...extra });
  // Only the signed-in person's own row is touched in these routes
  const own = (a: AuthSessionContext) => ({ companyId: a.companyId, userId: a.userId, scopeAll: true });
  const ctx = (a: AuthSessionContext, request: FastifyRequest) => ({ companyId: a.companyId, userId: a.userId, ip: request.ip || null });
  const needFresh = (reply: FastifyReply) => fail(reply, 403, 'Type a fresh code from your authenticator app to continue.', { code: 'MFA_FRESH_REQUIRED' });

  /**
 * Turns a refused code into the answer the screen shows.
 * A wrong code is 422, never 401: the browser client treats any 401 as an expired session and signs the person out.
 */
  function refuse(reply: FastifyReply, r: CodeResult) {
    if (r.reason === 'locked') {
      const mins = r.lockedUntil ? Math.max(1, Math.ceil((new Date(r.lockedUntil).getTime() - Date.now()) / 60_000)) : 1;
      return fail(reply, 423, `Too many wrong codes. Two-step sign-in is locked for ${mins} more ${mins === 1 ? 'minute' : 'minutes'}.`, { code: 'MFA_LOCKED', lockedMinutes: mins });
    }
    if (r.reason === 'used') return fail(reply, 422, 'That code was already used. Wait for the next one on your phone.', { code: 'MFA_USED' });
    if (r.reason === 'not_set') return fail(reply, 409, 'Two-step sign-in is not turned on.', { code: 'MFA_NOT_SET' });
    return fail(reply, 422, 'That 6-digit code is incorrect or expired.', { code: 'MFA_INVALID', attemptsLeft: r.attemptsLeft, clockHint: (r.failedInRow ?? 0) >= 2 });
  }

  function setPending(reply: FastifyReply, p: Omit<Pending, 'typ'>) {
    reply.setCookie(config.cookieNames.mfaPending, signJwt({ typ: 'mfa_pending', ...p }, PENDING_TTL_SECONDS), {
      httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/api/auth', maxAge: PENDING_TTL_SECONDS,
    });
  }
  const readPending = (request: FastifyRequest, a: AuthSessionContext) => {
    const p = verifyJwt<Pending>(request.cookies[config.cookieNames.mfaPending]);
    return p && p.typ === 'mfa_pending' && p.uid === a.userId && p.sid === a.sessionId ? p : null;
  };

  // ---- Status of the signed-in person's own two-step ----
  app.get('/api/auth/mfa', auth, async (request) => {
    const a = request.auth!;
    const policy = await securityPolicy(a.companyId);
    return withTenantContext(own(a), async (client) => {
      const u = (await client.query<{ mfa_enabled: boolean; mfa_enrolled_at: Date | null; mfa_last_used_at: Date | null; mfa_locked_until: Date | null; created_at: Date }>(
        `SELECT mfa_enabled, mfa_enrolled_at, mfa_last_used_at, mfa_locked_until, created_at FROM app.users WHERE id = $1`, [a.userId])).rows[0];
      const sess = (await client.query<{ f: Date | null }>(`SELECT mfa_fresh_until AS f FROM app.sessions WHERE id = $1`, [a.sessionId])).rows[0];
      const requirement = await requirementFor(client, a.userId, policy);
      const left = u.mfa_enabled ? await recoveryLeft(client, a.userId) : 0;
      const freshUntil = sess?.f && new Date(sess.f).getTime() > Date.now() ? sess.f : null;
      return {
        enabled: u.mfa_enabled,
        enrolledAt: u.mfa_enrolled_at,
        lastUsedAt: u.mfa_last_used_at,
        lockedUntil: u.mfa_locked_until && new Date(u.mfa_locked_until).getTime() > Date.now() ? u.mfa_locked_until : null,
        recoveryLeft: left,
        recoveryEnabled: policy.mfaRecoveryEnabled,
        requirement,
        graceEndsAt: requirement === 'grace' ? new Date(new Date(u.created_at).getTime() + policy.mfaGraceDays * 86_400_000) : null,
        canTurnOff: requirement !== 'required',
        issuer: policy.mfaIssuer,
        freshUntil,
        freshMinutes: FRESH_MINUTES,
      };
    });
  });

  // ---- A fresh code before something risky ----
  app.post('/api/auth/mfa/step-up', auth, async (request, reply) => {
    const a = request.auth!;
    const body = codeBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400, 'Enter the 6 digits from your authenticator app.');
    const policy = await securityPolicy(a.companyId);
    const out = await withTenantContext(own(a), async (client) => {
      const r = await checkCode(client, ctx(a, request), body.data.code, false, policy);
      return { r, until: r.ok ? await markFresh(client, a.sessionId) : null };
    });
    if (!out.r.ok) return refuse(reply, out.r);
    return { freshUntil: out.until, freshMinutes: FRESH_MINUTES };
  });

  // ---- Turn on, or move to a new phone: start (a new secret waits in a signed cookie until a code from it is typed) ----
  app.post('/api/auth/mfa/change/start', auth, async (request, reply) => {
    const a = request.auth!;
    const policy = await securityPolicy(a.companyId);
    const state = await withTenantContext(own(a), async (client) => ({
      enabled: (await client.query<{ mfa_enabled: boolean }>(`SELECT mfa_enabled FROM app.users WHERE id = $1`, [a.userId])).rows[0].mfa_enabled,
      fresh: await isFresh(client, a.sessionId),
    }));
    if (state.enabled && !state.fresh) return needFresh(reply);
    const secret = generateTotpSecret();
    setPending(reply, { uid: a.userId, sid: a.sessionId, secret, mode: state.enabled ? 'change' : 'enrol' });
    return { mode: state.enabled ? 'change' : 'enrol', email: a.email, issuer: policy.mfaIssuer, otpauthUrl: buildOtpAuthUrl(secret, a.email, policy.mfaIssuer), manualKey: formatManualKey(secret) };
  });

  app.post('/api/auth/mfa/change/confirm', auth, async (request, reply) => {
    const a = request.auth!;
    const body = codeBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400, 'Enter the 6 digits from your authenticator app.');
    const pending = readPending(request, a);
    if (!pending) return fail(reply, 409, 'Start again: the set-up took too long or was opened in another window.', { code: 'MFA_PENDING_GONE' });
    const policy = await securityPolicy(a.companyId);
    const step = matchTotpStep(pending.secret, body.data.code, policy.mfaWindowSteps);
    if (step === null) return fail(reply, 422, 'That 6-digit code did not match. Try the current code.', { code: 'MFA_INVALID', clockHint: true });
    const out = await withTenantContext(own(a), async (client) => {
      // The move is allowed only while the earlier proof is still fresh (or when turning it on for the first time)
      const enabled = (await client.query<{ mfa_enabled: boolean }>(`SELECT mfa_enabled FROM app.users WHERE id = $1 FOR UPDATE`, [a.userId])).rows[0].mfa_enabled;
      if (enabled && !(await isFresh(client, a.sessionId))) return null;
      const codes = await saveSecret(client, ctx(a, request), pending.secret, enabled ? 'changed' : 'enrolled', !enabled && policy.mfaRecoveryEnabled, step);
      await markFresh(client, a.sessionId);
      return { codes };
    });
    if (!out) return needFresh(reply);
    reply.clearCookie(config.cookieNames.mfaPending, { path: '/api/auth' });
    return { mode: pending.mode, recoveryCodes: out.codes ?? [] };
  });

  // ---- A new set of recovery codes; the old set stops working at once ----
  app.post('/api/auth/mfa/recovery/regenerate', auth, async (request, reply) => {
    const a = request.auth!;
    const policy = await securityPolicy(a.companyId);
    if (!policy.mfaRecoveryEnabled) return fail(reply, 409, 'Recovery codes are switched off for your company.');
    const codes = await withTenantContext(own(a), async (client) => {
      const on = (await client.query<{ mfa_enabled: boolean }>(`SELECT mfa_enabled FROM app.users WHERE id = $1`, [a.userId])).rows[0].mfa_enabled;
      if (!on || !(await isFresh(client, a.sessionId))) return on ? 'fresh' : 'off';
      const made = await replaceRecoveryCodes(client, ctx(a, request));
      await client.query(
        `INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary)
         VALUES ($1, $2, $3::inet, 'security', 'users', 'user.mfa_recovery_regenerated', 'user', $2, $4)`,
        [a.companyId, a.userId, request.ip || null, `Made ${made.length} new recovery codes; the old ones no longer work`],
      );
      await notify(client, a.companyId, 'mfa_changed', [a.userId], 'You made new recovery codes', 'Your old recovery codes no longer work. If this was not you, change your password.', { link: '/my-security' });
      return made;
    });
    if (codes === 'fresh') return needFresh(reply);
    if (codes === 'off') return fail(reply, 409, 'Two-step sign-in is not turned on.');
    return { recoveryCodes: codes };
  });

  // ---- Turn off (only where the company does not require it) ----
  app.post('/api/auth/mfa/disable', auth, async (request, reply) => {
    const a = request.auth!;
    const body = disableBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400, 'Type your password to turn two-step off.');
    const policy = await securityPolicy(a.companyId);
    const res = await withTenantContext(own(a), async (client) => {
      if ((await requirementFor(client, a.userId, policy)) === 'required') return 'required';
      if (!(await isFresh(client, a.sessionId))) return 'fresh';
      const row = (await client.query<{ password_hash: string | null; mfa_enabled: boolean }>(`SELECT password_hash, mfa_enabled FROM app.users WHERE id = $1`, [a.userId])).rows[0];
      if (!row.mfa_enabled) return 'off';
      if (!(await verifyPassword(row.password_hash, body.data.password))) return 'password';
      await client.query(`UPDATE app.users SET mfa_enabled = false, mfa_secret_enc = NULL, mfa_enrolled_at = NULL, mfa_last_step = NULL, mfa_failed_attempts = 0, mfa_locked_until = NULL WHERE id = $1`, [a.userId]);
      await client.query(`DELETE FROM app.mfa_recovery_codes WHERE user_id = $1`, [a.userId]);
      await client.query(
        `INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary)
         VALUES ($1, $2, $3::inet, 'security', 'users', 'user.mfa_disabled', 'user', $2, 'Turned off two-step sign-in')`,
        [a.companyId, a.userId, request.ip || null],
      );
      await notify(client, a.companyId, 'mfa_changed', [a.userId], 'Two-step sign-in was turned off', 'If this was not you, change your password now.', { link: '/my-security' });
      if (await isAdministrator(client, a.userId)) {
        await notify(client, a.companyId, 'mfa_admin_change', await holdersOf(client, 'user.manage', null), `${a.fullName} turned off two-step`, 'An administrator removed their own two-step sign-in.', { link: `/users/${a.userId}` }, { exceptUserId: a.userId });
      }
      return 'ok';
    });
    if (res === 'required') return fail(reply, 403, 'Your company requires two-step sign-in, so it cannot be turned off.');
    if (res === 'fresh') return needFresh(reply);
    if (res === 'off') return fail(reply, 409, 'Two-step sign-in is not turned on.');
    if (res === 'password') return fail(reply, 422, 'That password is not correct.', { code: 'BAD_PASSWORD' });
    return { ok: true };
  });

  // ---- Where am I signed in ----
  app.get('/api/auth/sessions', auth, async (request) => {
    const a = request.auth!;
    return withTenantContext(own(a), async (client) => {
      const rows = (await client.query(
        `SELECT id, ip::text AS ip, user_agent, created_at, last_seen_at FROM app.sessions
          WHERE user_id = $1 AND client = 'web' AND revoked_at IS NULL AND expires_at > now() AND mfa_passed_at IS NOT NULL
          ORDER BY last_seen_at DESC LIMIT 50`, [a.userId])).rows;
      return { items: rows.map((r) => ({ id: r.id, ip: r.ip, device: describeAgent(r.user_agent), createdAt: r.created_at, lastSeenAt: r.last_seen_at, current: r.id === a.sessionId })) };
    });
  });

  const endSessions = (client: import('pg').PoolClient, where: string, params: unknown[], reason: string) =>
    client.query(`UPDATE app.refresh_tokens SET revoked_at = now() WHERE revoked_at IS NULL AND session_id IN (SELECT id FROM app.sessions WHERE ${where})`, params)
      .then(() => client.query(`UPDATE app.sessions SET revoked_at = now(), revoked_reason = '${reason}' WHERE ${where} RETURNING id`, params));

  app.delete('/api/auth/sessions/:id', auth, async (request, reply) => {
    const a = request.auth!;
    const id = z.string().uuid().safeParse((request.params as { id: string }).id);
    if (!id.success) return fail(reply, 404, 'That session was not found.');
    if (id.data === a.sessionId) return fail(reply, 409, 'This is the session you are using. Use Sign out instead.');
    const n = await withTenantContext(own(a), async (client) => (await endSessions(client, `id = $1 AND user_id = $2 AND revoked_at IS NULL`, [id.data, a.userId], 'Ended from My security')).rowCount);
    return n ? { ok: true } : fail(reply, 404, 'That session was not found.');
  });

  app.post('/api/auth/sessions/revoke-others', auth, async (request) => {
    const a = request.auth!;
    const n = await withTenantContext(own(a), async (client) => {
      const r = await endSessions(client, `user_id = $1 AND id <> $2 AND client = 'web' AND revoked_at IS NULL`, [a.userId, a.sessionId], 'Signed out everywhere else');
      await client.query(
        `INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary)
         VALUES ($1, $2, $3::inet, 'security', 'users', 'user.sessions_ended', 'user', $2, $4)`,
        [a.companyId, a.userId, request.ip || null, `Signed out of ${r.rowCount} other ${r.rowCount === 1 ? 'session' : 'sessions'}`],
      );
      return r.rowCount ?? 0;
    });
    return { ended: n };
  });

  // ---- The person's own recent sign-ins (and refused ones) ----
  app.get('/api/auth/sign-ins', auth, async (request) => {
    const a = request.auth!;
    return withTenantContext(own(a), async (client) => {
      const rows = (await client.query(
        `SELECT occurred_at AS created_at, action, summary, ip::text AS ip FROM app.activity_log
          WHERE actor_user_id = $1 AND action IN ('user.sign_in', 'user.sign_in_failed', 'user.locked', 'user.mfa_failed', 'user.mfa_locked', 'user.mfa_recovery_used')
          ORDER BY occurred_at DESC LIMIT 20`, [a.userId])).rows;
      return { items: rows.map((r) => ({ at: r.created_at, ok: r.action === 'user.sign_in' || r.action === 'user.mfa_recovery_used', what: r.summary, ip: r.ip })) };
    });
  });
}

/** "Chrome on macOS" from a browser's own description; unknown ones say so */
export function describeAgent(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'unknown system';
  return `${browser} on ${os}`;
}
