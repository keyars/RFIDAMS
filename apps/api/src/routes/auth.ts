import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { withAppApi, withTenantContext } from '../db.js';
import { loadSessionContext, requireAuth } from '../middleware/auth.js';
import { getSecurityRules } from '../lib/users.js';
import { ipAllowed, securityPolicy } from '../lib/settings.js';
import { FRESH_MINUTES, checkCode, requirementFor, saveSecret } from '../lib/two-factor.js';
import { notify } from '../lib/notify.js';
import { holdersOf } from '../lib/event-notices.js';
import {
  buildOtpAuthUrl,
  decryptSecret,
  encryptSecret,
  formatManualKey,
  generateOpaqueToken,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  sha256Hex,
  signJwt,
  verifyJwt,
  verifyPassword,
  matchTotpStep,
} from '../security/crypto.js';

interface MfaChallengePayload extends Record<string, unknown> {
  typ: 'mfa_challenge';
  uid: string;
  cid: string;
  mode: 'verify' | 'setup';
  email: string;
  rememberMe?: boolean;
  pendingSecret?: string;
}

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
  rememberMe: z.boolean().optional().default(false),
});

const mfaVerifySchema = z.object({
  code: z.string().trim().min(6).max(32),
  useRecoveryCode: z.boolean().optional().default(false),
});

const mfaSetupConfirmSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app'),
});

const forgotSchema = z.object({
  email: z.string().trim().email(),
});

function setAuthCookies(
  reply: FastifyReply,
  accessJwt: string,
  refreshOpaque: string,
  refreshMaxAgeSeconds: number,
) {
  const base = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.isProd,
  };
  reply.setCookie(config.cookieNames.access, accessJwt, {
    ...base,
    path: '/',
    maxAge: config.accessTokenTtlSeconds,
  });
  reply.setCookie(config.cookieNames.refresh, refreshOpaque, {
    ...base,
    path: '/api/auth',
    maxAge: Math.max(60, Math.floor(refreshMaxAgeSeconds)),
  });
  reply.clearCookie(config.cookieNames.mfaChallenge, { path: '/api/auth' });
}

function clearAuthCookies(reply: FastifyReply) {
  reply.clearCookie(config.cookieNames.access, { path: '/' });
  reply.clearCookie(config.cookieNames.refresh, { path: '/api/auth' });
  reply.clearCookie(config.cookieNames.mfaChallenge, { path: '/api/auth' });
  reply.clearCookie(config.cookieNames.mfaPending, { path: '/api/auth' });
}

function setMfaChallengeCookie(reply: FastifyReply, payload: MfaChallengePayload) {
  const token = signJwt(payload, config.mfaChallengeTtlSeconds);
  reply.setCookie(config.cookieNames.mfaChallenge, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    path: '/api/auth',
    maxAge: config.mfaChallengeTtlSeconds,
  });
}

function getClientIp(request: FastifyRequest): string | null {
  const ip = request.ip;
  return ip && ip.length > 0 ? ip : null;
}

async function issueSessionAndCookies(
  reply: FastifyReply,
  request: FastifyRequest,
  companyId: string,
  userId: string,
  email: string,
  actionSummary: string,
  rememberMe = false,
  /** A code was typed to get here, so risky actions are open for a few minutes */
  fresh = false,
) {
  const ip = getClientIp(request);
  const userAgent = request.headers['user-agent'] ?? null;
  const refreshRaw = generateOpaqueToken(32);
  const refreshHash = sha256Hex(refreshRaw);
  const familyId = crypto.randomUUID();
  const sessionTtlSeconds = rememberMe
    ? config.rememberMeTtlDays * 24 * 60 * 60
    : config.standardSessionTtlHours * 60 * 60;

  const sessionId = await withTenantContext(
    { companyId, userId, scopeAll: true },
    async (client) => {
      const sessRes = await client.query<{ id: string }>(
        `INSERT INTO app.sessions (
           company_id, user_id, client, last_seen_at, expires_at, ip, user_agent, mfa_passed_at, mfa_fresh_until
         ) VALUES (
           $1, $2, 'web', now(), now() + make_interval(secs => $3), $4::inet, $5, now(),
           CASE WHEN $6::boolean THEN now() + make_interval(mins => $7) END
         ) RETURNING id`,
        [companyId, userId, sessionTtlSeconds, ip, userAgent, fresh, FRESH_MINUTES],
      );
      const sid = sessRes.rows[0].id;

      await client.query(
        `INSERT INTO app.refresh_tokens (
           company_id, session_id, token_hash, family_id, issued_at, expires_at
         ) VALUES (
           $1, $2, $3, $4, now(), now() + make_interval(secs => $5)
         )`,
        [companyId, sid, refreshHash, familyId, sessionTtlSeconds],
      );

      await client.query(
        `UPDATE app.users
            SET failed_attempts = 0, locked_until = NULL, last_login_at = now(), last_active_at = now()
          WHERE id = $1`,
        [userId],
      );

      await client.query(
        `INSERT INTO app.login_attempts (company_id, identifier_hash, client, ip, success)
         VALUES ($1, $2, 'web', $3::inet, true)`,
        [companyId, sha256Hex(email.toLowerCase()), ip],
      );

      await client.query(
        `INSERT INTO app.activity_log (
           company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
         ) VALUES ($1, $2, $3::inet, 'sign_in', 'users', 'user.sign_in', 'user', $2, $4)`,
        [
          companyId,
          userId,
          ip,
          rememberMe ? `${actionSummary} (Remember me enabled)` : actionSummary,
        ],
      );

      return sid;
    },
  );

  const accessJwt = signJwt(
    { typ: 'access', sid: sessionId, uid: userId, cid: companyId },
    config.accessTokenTtlSeconds,
  );
  setAuthCookies(reply, accessJwt, refreshRaw, sessionTtlSeconds);

  const ctx = await loadSessionContext(sessionId);
  return { sessionId, ctx, rememberMe };
}

export async function registerAuthRoutes(app: FastifyInstance) {
  // ---- 0. GET /api/auth/demo-orgs (Public list of multi-industry organizations for Login selector) ----
  app.get('/api/auth/demo-orgs', async (_request, reply) => {
    const rows = await withAppApi(async (client) => {
      const res = await client.query<{
        id: string;
        code: string;
        name: string;
        industry_type: string;
        industry_config: Record<string, unknown> | null;
        admin_email: string;
        asset_count: number;
        roles: Array<{ roleName: string; email: string; loginId: string; fullName: string }> | null;
      }>(`SELECT * FROM app.public_list_demo_orgs()`);
      return res.rows;
    });

    return reply.send({
      organizations: rows.map((r) => {
        const cfg = r.industry_config ?? {};
        return {
          id: r.id,
          code: r.code,
          name: r.name,
          industryType: r.industry_type,
          industryLabel: String(cfg.industryLabel ?? r.industry_type),
          shortLabel: String(cfg.shortLabel ?? cfg.industryLabel ?? r.industry_type),
          colour: String(cfg.colour ?? '#006A71'),
          tagline: String(cfg.tagline ?? ''),
          adminEmail: r.admin_email,
          assetCount: Number(r.asset_count ?? 0),
          roles: Array.isArray(r.roles) ? r.roles : [],
        };
      }),
    });
  });

  // ---- 1. POST /api/auth/login (Step 1: email + Argon2id password) ----
  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Enter a valid work email and password.' });
    }

    const email = parsed.data.email.toLowerCase();
    const password = parsed.data.password;
    const ip = getClientIp(request);
    const identifierHash = sha256Hex(email);

    const user = await withAppApi(async (client) => {
      const res = await client.query<{
        id: string;
        company_id: string;
        full_name: string;
        email: string;
        role_id: string;
        role_name: string;
        signs_in_on: 'web' | 'handheld' | 'both';
        status: 'invited' | 'active' | 'locked' | 'disabled';
        password_hash: string | null;
        mfa_enabled: boolean;
        mfa_secret_enc: Buffer | null;
        failed_attempts: number;
        locked_until: Date | null;
      }>(`SELECT * FROM app.auth_find_web_user($1)`, [email]);
      return res.rows[0] ?? null;
    });

    if (!user) {
      await withAppApi(async (client) => {
        await client.query(
          `INSERT INTO app.login_attempts (company_id, identifier_hash, client, ip, success, failure_reason)
           VALUES (NULL, $1, 'web', $2::inet, false, 'bad_password')`,
          [identifierHash, ip],
        );
      });
      return reply.status(401).send({
        error: 'Email or password is incorrect.',
        code: 'INVALID_CREDENTIALS',
      });
    }

    // Check web client eligibility (handheld-only accounts cannot sign in to web admin)
    if (user.signs_in_on === 'handheld') {
      await withTenantContext({ companyId: user.company_id, scopeAll: true }, async (client) => {
        await client.query(
          `INSERT INTO app.login_attempts (company_id, identifier_hash, client, ip, success, failure_reason)
           VALUES ($1, $2, 'web', $3::inet, false, 'handheld_only')`,
          [user.company_id, identifierHash, ip],
        );
      });
      return reply.status(403).send({
        error: 'This account is configured for Chainway handheld sign-in only.',
        code: 'HANDHELD_ONLY',
      });
    }

    // Check disabled/invited status
    if (user.status === 'disabled' || user.status === 'invited') {
      return reply.status(403).send({
        error:
          user.status === 'disabled'
            ? 'This account has been deactivated. Contact your Company Admin.'
            : 'Please accept your invitation link before signing in.',
        code: 'ACCOUNT_INACTIVE',
      });
    }

    // Company network rule
    if (!ipAllowed(ip, (await securityPolicy(user.company_id)).allowedIps)) {
      return reply.status(403).send({ error: 'Your network address is not allowed to sign in.', code: 'IP_BLOCKED' });
    }

    // Check temporary lockout
    const now = Date.now();
    // A lock with an end time that has passed is over; one without an end time is an administrator's lock
    const lockActive = user.locked_until ? new Date(user.locked_until).getTime() > now : user.status === 'locked';
    if (lockActive) {
      await withTenantContext({ companyId: user.company_id, scopeAll: true }, async (client) => {
        await client.query(
          `INSERT INTO app.login_attempts (company_id, identifier_hash, client, ip, success, failure_reason)
           VALUES ($1, $2, 'web', $3::inet, false, 'locked')`,
          [user.company_id, identifierHash, ip],
        );
      });
      return reply.status(423).send({
        error: user.locked_until ? 'Account is locked after too many wrong attempts. Try again later or ask an administrator.' : 'This account is locked. Ask an administrator to unlock it.',
        code: 'ACCOUNT_LOCKED',
        locked: true,
        attemptsLeft: 0,
      });
    }

    const valid = await verifyPassword(user.password_hash, password);
    if (!valid) {
      const rules = await withTenantContext({ companyId: user.company_id, scopeAll: true }, (c) => getSecurityRules(c));
      // After a lock has run out the count starts again
      const base = user.locked_until && new Date(user.locked_until).getTime() <= now ? 0 : user.failed_attempts;
      const nextAttempts = base + 1;
      const shouldLock = nextAttempts >= rules.lockoutAttempts;
      const attemptsLeft = Math.max(0, rules.lockoutAttempts - nextAttempts);

      await withTenantContext({ companyId: user.company_id, scopeAll: true }, async (client) => {
        await client.query(
          `UPDATE app.users
              SET failed_attempts = $2,
                  locked_until = CASE WHEN $3 THEN now() + make_interval(mins => $4) ELSE NULL END
            WHERE id = $1`,
          [user.id, nextAttempts, shouldLock, rules.lockoutMinutes],
        );
        await client.query(
          `INSERT INTO app.login_attempts (company_id, identifier_hash, client, ip, success, failure_reason)
           VALUES ($1, $2, 'web', $3::inet, false, $4)`,
          [user.company_id, identifierHash, ip, shouldLock ? 'locked' : 'bad_password'],
        );
        await client.query(
          `INSERT INTO app.activity_log (
             company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
           ) VALUES ($1, $2, $3::inet, 'security', 'users', $4, 'user', $2, $5)`,
          [
            user.company_id,
            user.id,
            ip,
            shouldLock ? 'user.locked' : 'user.sign_in_failed',
            shouldLock
              ? `Account locked for ${rules.lockoutMinutes} minutes after ${nextAttempts} failed web sign-in attempts`
              : `Failed web sign-in attempt (${attemptsLeft} attempts remaining)`,
          ],
        );
        if (shouldLock) {
          const who = (await client.query<{ full_name: string }>(`SELECT full_name FROM app.users WHERE id = $1`, [user.id])).rows[0]?.full_name ?? 'Someone';
          await notify(client, user.company_id, 'user_locked', await holdersOf(client, 'user.manage', null), `${who} was locked out`, `Locked for ${rules.lockoutMinutes} minutes after ${nextAttempts} wrong passwords. Unlock them from Users if needed.`, { link: `/users/${user.id}` }, { dedupeKey: `user_locked:${user.id}:${Math.floor(now / 60_000)}` });
        }
      });

      return reply.status(shouldLock ? 423 : 401).send({
        error: shouldLock
          ? `Account is locked for ${rules.lockoutMinutes} minutes after ${rules.lockoutAttempts} wrong attempts.`
          : `Email or password is incorrect. ${attemptsLeft} attempts left before the account is locked for ${rules.lockoutMinutes} minutes.`,
        code: shouldLock ? 'ACCOUNT_LOCKED' : 'INVALID_CREDENTIALS',
        locked: shouldLock,
        attemptsLeft,
      });
    }

    // Password valid! Issue short-lived pre-MFA challenge cookie (cannot access app routes!)
    const needsSetup = !user.mfa_enabled || !user.mfa_secret_enc;
    // Who must use two-step is the company's choice (Settings > Security): everyone, administrators only, or nobody
    if (needsSetup) {
      const policy = await securityPolicy(user.company_id);
      const need = await withTenantContext({ companyId: user.company_id, scopeAll: true }, (client) => requirementFor(client, user.id, policy));
      if (need !== 'required') {
        const why = need === 'grace' ? 'two-step not yet required for this new person' : 'two-step not required for this person';
        const { ctx } = await issueSessionAndCookies(reply, request, user.company_id, user.id, user.email, `Signed in to web admin with password only (${why})`, Boolean(parsed.data.rememberMe));
        return reply.send({ next: 'signed_in', user: ctx, email: user.email, fullName: user.full_name });
      }
    }
    setMfaChallengeCookie(reply, {
      typ: 'mfa_challenge',
      uid: user.id,
      cid: user.company_id,
      mode: needsSetup ? 'setup' : 'verify',
      email: user.email,
      rememberMe: parsed.data.rememberMe,
    });

    return reply.send({
      next: needsSetup ? 'mfa_setup' : 'mfa_verify',
      email: user.email,
      fullName: user.full_name,
      // Whether the code screen offers recovery codes at all
      recoveryEnabled: (await securityPolicy(user.company_id)).mfaRecoveryEnabled,
    });
  });

  // ---- 2. POST /api/auth/mfa/setup/start (Generate fresh TOTP secret for first-time setup) ----
  app.post('/api/auth/mfa/setup/start', async (request, reply) => {
    const challenge = verifyJwt<MfaChallengePayload>(
      request.cookies[config.cookieNames.mfaChallenge],
    );
    if (!challenge || challenge.typ !== 'mfa_challenge' || challenge.mode !== 'setup') {
      return reply.status(401).send({ error: 'Sign in with your email and password first.' });
    }

    const secret = challenge.pendingSecret || generateTotpSecret();
    setMfaChallengeCookie(reply, {
      ...challenge,
      pendingSecret: secret,
    });

    return reply.send({
      email: challenge.email,
      otpauthUrl: buildOtpAuthUrl(secret, challenge.email, (await securityPolicy(challenge.cid)).mfaIssuer),
      issuer: (await securityPolicy(challenge.cid)).mfaIssuer,
      manualKey: formatManualKey(secret),
    });
  });

  // ---- 3. POST /api/auth/mfa/setup/confirm (Verify TOTP, persist encrypted secret + 10 hashed recovery codes, create session) ----
  app.post('/api/auth/mfa/setup/confirm', async (request, reply) => {
    const challenge = verifyJwt<MfaChallengePayload>(
      request.cookies[config.cookieNames.mfaChallenge],
    );
    if (
      !challenge ||
      challenge.typ !== 'mfa_challenge' ||
      challenge.mode !== 'setup' ||
      !challenge.pendingSecret
    ) {
      return reply.status(401).send({ error: 'Start two-step setup again.' });
    }

    const parsed = mfaSetupConfirmSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Enter the 6-digit code from your authenticator app.' });
    }

    const policy = await securityPolicy(challenge.cid);
    const step = matchTotpStep(challenge.pendingSecret, parsed.data.code, policy.mfaWindowSteps);
    if (step === null) {
      return reply.status(401).send({ error: 'That 6-digit code did not match. Try the current code.', code: 'MFA_INVALID', clockHint: true });
    }

    const ip = getClientIp(request);
    // The code that proved the phone is spent, so it cannot be used again straight away to sign in
    const recoveryCodes = await withTenantContext(
      { companyId: challenge.cid, userId: challenge.uid, scopeAll: true },
      (client) => saveSecret(client, { companyId: challenge.cid, userId: challenge.uid, ip }, challenge.pendingSecret!, 'enrolled', policy.mfaRecoveryEnabled, step),
    );

    const { ctx } = await issueSessionAndCookies(
      reply,
      request,
      challenge.cid,
      challenge.uid,
      challenge.email,
      'Signed in to web admin after two-step verification setup',
      Boolean(challenge.rememberMe),
      true,
    );

    return reply.send({
      recoveryCodes: recoveryCodes ?? [], // Shown ONCE; only SHA-256 hashes are persisted
      user: ctx,
      rememberMe: Boolean(challenge.rememberMe),
    });
  });

  // ---- 4. POST /api/auth/mfa/verify (Step 2: verify 6-digit TOTP or single-use recovery code) ----
  app.post('/api/auth/mfa/verify', async (request, reply) => {
    const challenge = verifyJwt<MfaChallengePayload>(
      request.cookies[config.cookieNames.mfaChallenge],
    );
    if (!challenge || challenge.typ !== 'mfa_challenge' || challenge.mode !== 'verify') {
      return reply.status(401).send({ error: 'Sign in with your email and password first.' });
    }

    const parsed = mfaVerifySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Enter a valid verification code.' });
    }

    const ip = getClientIp(request);
    const { code, useRecoveryCode } = parsed.data;
    const policy = await securityPolicy(challenge.cid);

    const result = await withTenantContext(
      { companyId: challenge.cid, userId: challenge.uid, scopeAll: true },
      async (client) => {
        const r = await checkCode(client, { companyId: challenge.cid, userId: challenge.uid, ip }, code, useRecoveryCode, policy);
        if (!r.ok) {
          await client.query(
            `INSERT INTO app.login_attempts (company_id, identifier_hash, client, ip, success, failure_reason)
             VALUES ($1, $2, 'web', $3::inet, false, 'mfa_failed')`,
            [challenge.cid, sha256Hex(challenge.email.toLowerCase()), ip],
          );
        }
        return r;
      },
    );

    if (!result.ok) {
      const mins = result.lockedUntil ? Math.max(1, Math.ceil((new Date(result.lockedUntil).getTime() - Date.now()) / 60_000)) : 0;
      if (result.reason === 'locked') {
        return reply.status(423).send({ error: `Too many wrong codes. Two-step sign-in is locked for ${mins} more ${mins === 1 ? 'minute' : 'minutes'}.`, code: 'MFA_LOCKED', lockedMinutes: mins });
      }
      if (result.reason === 'used') {
        return reply.status(401).send({ error: 'That code was already used. Wait for the next one on your phone.', code: 'MFA_USED' });
      }
      return reply.status(401).send({
        error: useRecoveryCode
          ? 'That recovery code is invalid or has already been used.'
          : 'That 6-digit code is incorrect or expired.',
        code: 'MFA_INVALID',
        attemptsLeft: result.attemptsLeft,
        clockHint: !useRecoveryCode && (result.failedInRow ?? 0) >= 2,
      });
    }
    const methodLabel = result.method === 'recovery' ? 'single-use recovery code' : 'two-step authenticator code';

    const { ctx } = await issueSessionAndCookies(
      reply,
      request,
      challenge.cid,
      challenge.uid,
      challenge.email,
      `Signed in to web admin with ${methodLabel}`,
      Boolean(challenge.rememberMe),
      true,
    );

    return reply.send({ user: ctx, rememberMe: Boolean(challenge.rememberMe), recoveryLeft: result.recoveryLeft ?? null });
  });

  // ---- 5. POST /api/auth/refresh (Rotate refresh token; detect reuse & revoke family) ----
  app.post('/api/auth/refresh', async (request, reply) => {
    const refreshRaw = request.cookies[config.cookieNames.refresh];
    if (!refreshRaw) {
      clearAuthCookies(reply);
      return reply.status(401).send({ error: 'Refresh token missing' });
    }

    const tokenHash = sha256Hex(refreshRaw);
    const ip = getClientIp(request);

    const found = await withAppApi(async (client) => {
      const res = await client.query<{
        token_id: string;
        company_id: string;
        session_id: string;
        user_id: string;
        family_id: string;
        expires_at: Date;
        used_at: Date | null;
        revoked_at: Date | null;
      }>(`SELECT * FROM app.auth_find_refresh_token($1)`, [tokenHash]);
      return res.rows[0] ?? null;
    });

    if (!found) {
      clearAuthCookies(reply);
      return reply.status(401).send({ error: 'Invalid refresh token' });
    }

    // Reuse detection: if an already-used token is replayed, revoke the entire family + session!
    if (found.used_at || found.revoked_at) {
      await withTenantContext(
        { companyId: found.company_id, userId: found.user_id, scopeAll: true },
        async (client) => {
          await client.query(
            `UPDATE app.refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL`,
            [found.family_id],
          );
          await client.query(
            `UPDATE app.sessions SET revoked_at = now(), revoked_reason = 'refresh_token_reuse' WHERE id = $1 AND revoked_at IS NULL`,
            [found.session_id],
          );
          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3::inet, 'security', 'users', 'session.revoked_reuse', 'session', $4, 'Revoked web session after refresh token replay detected')`,
            [found.company_id, found.user_id, ip, found.session_id],
          );
        },
      );
      clearAuthCookies(reply);
      return reply.status(401).send({ error: 'Session revoked due to token reuse' });
    }

    if (new Date(found.expires_at).getTime() <= Date.now()) {
      clearAuthCookies(reply);
      return reply.status(401).send({ error: 'Refresh token expired' });
    }

    const ctx = await loadSessionContext(found.session_id);
    if (!ctx) {
      clearAuthCookies(reply);
      return reply.status(401).send({ error: 'Session revoked or inactive' });
    }

    const nextRefreshRaw = generateOpaqueToken(32);
    const nextRefreshHash = sha256Hex(nextRefreshRaw);
    const rememberMeSeconds = config.rememberMeTtlDays * 24 * 60 * 60;

    const { nextMaxAgeSeconds, isRememberMe } = await withTenantContext(
      { companyId: found.company_id, userId: found.user_id, scopeAll: true },
      async (client) => {
        const sessMeta = await client.query<{ created_at: Date; expires_at: Date }>(
          `SELECT created_at, expires_at FROM app.sessions WHERE id = $1`,
          [found.session_id],
        );
        const sRow = sessMeta.rows[0];
        const spanMs = sRow
          ? new Date(sRow.expires_at).getTime() - new Date(sRow.created_at).getTime()
          : 0;
        const longLived = spanMs > 30 * 24 * 60 * 60 * 1000;

        await client.query(`UPDATE app.refresh_tokens SET used_at = now() WHERE id = $1`, [
          found.token_id,
        ]);

        if (longLived) {
          // Remember Me session: slide expiry forward by 365 days on every refresh until manual logout
          await client.query(
            `UPDATE app.sessions
                SET last_seen_at = now(),
                    expires_at = now() + make_interval(secs => $2)
              WHERE id = $1`,
            [found.session_id, rememberMeSeconds],
          );
          await client.query(
            `INSERT INTO app.refresh_tokens (
               company_id, session_id, token_hash, family_id, issued_at, expires_at
             ) VALUES ($1, $2, $3, $4, now(), now() + make_interval(secs => $5))`,
            [
              found.company_id,
              found.session_id,
              nextRefreshHash,
              found.family_id,
              rememberMeSeconds,
            ],
          );
          return { nextMaxAgeSeconds: rememberMeSeconds, isRememberMe: true };
        }

        const remainingSeconds = sRow
          ? Math.max(60, Math.floor((new Date(sRow.expires_at).getTime() - Date.now()) / 1000))
          : config.standardSessionTtlHours * 60 * 60;

        await client.query(`UPDATE app.sessions SET last_seen_at = now() WHERE id = $1`, [
          found.session_id,
        ]);
        await client.query(
          `INSERT INTO app.refresh_tokens (
             company_id, session_id, token_hash, family_id, issued_at, expires_at
           ) VALUES ($1, $2, $3, $4, now(), now() + make_interval(secs => $5))`,
          [
            found.company_id,
            found.session_id,
            nextRefreshHash,
            found.family_id,
            remainingSeconds,
          ],
        );
        return { nextMaxAgeSeconds: remainingSeconds, isRememberMe: false };
      },
    );

    const accessJwt = signJwt(
      { typ: 'access', sid: found.session_id, uid: found.user_id, cid: found.company_id },
      config.accessTokenTtlSeconds,
    );
    setAuthCookies(reply, accessJwt, nextRefreshRaw, nextMaxAgeSeconds);

    return reply.send({ user: ctx, rememberMe: isRememberMe });
  });

  // ---- 6. GET /api/auth/me (Protected: returns live user, permissions, and branches) ----
  app.get('/api/auth/me', { preHandler: requireAuth }, async (request) => {
    const auth = request.auth!;
    const branches = await withTenantContext(
      {
        companyId: auth.companyId,
        userId: auth.userId,
        scopeAll: auth.scopeAll,
        scopePaths: auth.scopePaths,
      },
      async (client) => {
        if (auth.scopeAll) {
          const res = await client.query<{ id: string; code: string; name: string }>(
            `SELECT id, code, name FROM app.branches WHERE is_active = true ORDER BY name ASC`,
          );
          return res.rows;
        }
        const res = await client.query<{ id: string; code: string; name: string }>(
          `SELECT id, code, name
             FROM app.branches
            WHERE is_active = true AND id = ANY($1::uuid[])
            ORDER BY name ASC`,
          [auth.branchIds],
        );
        return res.rows;
      },
    );

    return {
      user: auth,
      branches,
    };
  });

  // ---- 7. POST /api/auth/logout (Revoke session & refresh tokens, clear cookies) ----
  app.post('/api/auth/logout', async (request, reply) => {
    const accessToken = request.cookies[config.cookieNames.access];
    const refreshRaw = request.cookies[config.cookieNames.refresh];
    const payload = verifyJwt<{ typ: string; sid: string; uid: string; cid: string }>(accessToken);
    const ip = getClientIp(request);

    let sessionToRevoke: { sid: string; uid: string; cid: string } | null =
      payload?.typ === 'access' && payload.sid && payload.cid
        ? { sid: payload.sid, uid: payload.uid, cid: payload.cid }
        : null;

    // Even if access cookie already expired, still revoke the session & refresh family via refresh cookie
    if (!sessionToRevoke && refreshRaw) {
      const found = await withAppApi(async (client) => {
        const res = await client.query<{
          company_id: string;
          session_id: string;
          user_id: string;
        }>(`SELECT company_id, session_id, user_id FROM app.auth_find_refresh_token($1)`, [
          sha256Hex(refreshRaw),
        ]);
        return res.rows[0] ?? null;
      });
      if (found) {
        sessionToRevoke = {
          sid: found.session_id,
          uid: found.user_id,
          cid: found.company_id,
        };
      }
    }

    if (sessionToRevoke) {
      await withTenantContext(
        { companyId: sessionToRevoke.cid, userId: sessionToRevoke.uid, scopeAll: true },
        async (client) => {
          await client.query(
            `UPDATE app.sessions SET revoked_at = now(), revoked_reason = 'user_logout' WHERE id = $1 AND revoked_at IS NULL`,
            [sessionToRevoke.sid],
          );
          await client.query(
            `UPDATE app.refresh_tokens SET revoked_at = now() WHERE session_id = $1 AND revoked_at IS NULL`,
            [sessionToRevoke.sid],
          );
          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3::inet, 'sign_in', 'users', 'user.sign_out', 'session', $4, 'Signed out of web admin')`,
            [sessionToRevoke.cid, sessionToRevoke.uid, ip, sessionToRevoke.sid],
          );
        },
      );
    }

    clearAuthCookies(reply);
    return reply.send({ ok: true });
  });

  // ---- 8. POST /api/auth/forgot-password (Uniform response; stores hashed token in app.password_resets) ----
  app.post('/api/auth/forgot-password', async (request, reply) => {
    const parsed = forgotSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Enter a valid work email.' });
    }

    const email = parsed.data.email.toLowerCase();
    const ip = getClientIp(request);

    const user = await withAppApi(async (client) => {
      const res = await client.query<{ id: string; company_id: string; status: string }>(
        `SELECT id, company_id, status FROM app.auth_find_web_user($1)`,
        [email],
      );
      return res.rows[0] ?? null;
    });

    if (user && user.status === 'active') {
      await withTenantContext(
        { companyId: user.company_id, userId: user.id, scopeAll: true },
        async (client) => {
          // No email is sent: the people who manage users are told, and send a link from the Users page
          const who = (await client.query<{ full_name: string }>(`SELECT full_name FROM app.users WHERE id = $1`, [user.id])).rows[0];
          const admins = (await client.query<{ id: string }>(`SELECT u.id FROM app.users u JOIN app.role_permissions p ON p.role_id = u.role_id AND p.permission_key = 'user.manage' WHERE u.status = 'active'`)).rows.map((r) => r.id);
          await notify(client, user.company_id, 'user_reset_requested', admins, `${who?.full_name ?? 'A user'} asked for a password reset`, 'Open their profile and send a reset link.', { link: `/users/${user.id}` });
          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3::inet, 'security', 'users', 'user.password_reset_requested', 'user', $2, 'Requested password reset link')`,
            [user.company_id, user.id, ip],
          );
        },
      );
    }

    // Always uniform response to prevent email enumeration
    return reply.send({
      ok: true,
      message: 'If an account exists for that email, your administrator has been told. They will send you a reset link.',
    });
  });
}
