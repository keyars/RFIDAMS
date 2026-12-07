import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';
import { useLockRule } from './lock-rule.js';

function parseSetCookies(res: { headers: Record<string, unknown> }): Record<string, string> {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const jar: Record<string, string> = {};
  for (const line of arr) {
    const [pair] = String(line).split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) {
      jar[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
  }
  return jar;
}

function cookieHeader(jar: Record<string, string>): string {
  return Object.entries(jar)
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

describe('RFIDAMS Auth API Security Suite', () => {
  let app: FastifyInstance;

  let restoreLock: () => Promise<void> = async () => {};

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    // These tests check the default rule: locked after 5 wrong attempts
    restoreLock = await useLockRule(5);
  });

  afterAll(async () => {
    await restoreLock();
    await app.close();
    await pool.end();
  });

  it('rejects unauthenticated GET /api/auth/me with 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(res.statusCode).toBe(401);
  });

  it('blocks handheld-only user (Ravi Menon) from web sign-in with 403', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'ravi.menon@company.example', password: DEV_PASSWORD },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('HANDHELD_ONLY');
  });

  it('locks out account after 5 wrong password attempts and resets after test', async () => {
    const email = 'omar.haddad@company.example';
    // Ensure clean starting counter
    await pool.query(`UPDATE app.users SET failed_attempts = 0, locked_until = NULL WHERE email = $1`, [email]);

    try {
      for (let i = 1; i <= 4; i++) {
        const r = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          payload: { email, password: 'WrongPassword123!' },
        });
        expect(r.statusCode).toBe(401);
        expect(r.json().attemptsLeft).toBe(5 - i);
      }

      const fifth = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password: 'WrongPassword123!' },
      });
      expect(fifth.statusCode).toBe(423);
      expect(fifth.json().locked).toBe(true);

      // Even with correct password, locked account stays blocked
      const whileLocked = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password: DEV_PASSWORD },
      });
      expect(whileLocked.statusCode).toBe(423);
    } finally {
      await pool.query(`UPDATE app.users SET failed_attempts = 0, locked_until = NULL WHERE email = $1`, [email]);
    }
  });

  it('completes full Login -> TOTP 2FA -> /me -> Refresh Rotation -> Reuse Detection -> Logout', async () => {
    const sara = DEV_ACCOUNTS[0];

    // 1. Step 1: password verified -> pre-MFA challenge cookie ONLY (cannot access /me yet!)
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: sara.email, password: DEV_PASSWORD },
    });
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.json().next).toBe('mfa_verify');
    const jar1 = parseSetCookies(loginRes);
    expect(jar1.rfid_mfa_challenge).toBeTruthy();
    expect(jar1.rfid_access).toBeUndefined();

    // Pre-MFA cookie must NOT authorize /api/auth/me
    const preMfaMe = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: cookieHeader(jar1) },
    });
    expect(preMfaMe.statusCode).toBe(401);

    // 2. Step 2: Wrong TOTP code rejected
    const badMfa = await app.inject({
      method: 'POST',
      url: '/api/auth/mfa/verify',
      headers: { cookie: cookieHeader(jar1) },
      payload: { code: '000000' },
    });
    expect(badMfa.statusCode).toBe(401);

    // 3. Step 2: Valid RFC 6238 TOTP code succeeds -> sets HttpOnly access + refresh cookies
    const validTotp = generateTotpCode(sara.totpSecret!);
    const okMfa = await app.inject({
      method: 'POST',
      url: '/api/auth/mfa/verify',
      headers: { cookie: cookieHeader(jar1) },
      payload: { code: validTotp },
    });
    expect(okMfa.statusCode).toBe(200);
    const jar2 = parseSetCookies(okMfa);
    expect(jar2.rfid_access).toBeTruthy();
    expect(jar2.rfid_refresh).toBeTruthy();

    // 4. Protected /api/auth/me returns Sara Thomas with real DB permissions & 6 branches
    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: cookieHeader(jar2) },
    });
    expect(meRes.statusCode).toBe(200);
    const meBody = meRes.json();
    expect(meBody.user.email).toBe(sara.email);
    expect(meBody.user.roleName).toBe('Company Admin');
    expect(meBody.user.permissions).toContain('asset.view_financial');
    expect(meBody.branches.length).toBe(6);

    // 5. Refresh rotation issues a NEW refresh token
    const refresh1 = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: cookieHeader(jar2) },
    });
    expect(refresh1.statusCode).toBe(200);
    const jar3 = parseSetCookies(refresh1);
    expect(jar3.rfid_refresh).toBeTruthy();
    expect(jar3.rfid_refresh).not.toBe(jar2.rfid_refresh);

    // 6. Replaying old refresh token (jar2) triggers reuse detection and revokes the session!
    const replay = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: cookieHeader(jar2) },
    });
    expect(replay.statusCode).toBe(401);

    // Even the rotated access token from jar3 is now revoked!
    const afterReuseMe = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: cookieHeader(jar3) },
    });
    expect(afterReuseMe.statusCode).toBe(401);
  });

  it('completes first-time 2FA setup (QR -> confirm -> 10 shown-once recovery codes -> single-use redemption) & logout', async () => {
    const email = 'amina.almansoori@company.example';
    // Reset Amina to pre-MFA state
    await pool.query(
      `UPDATE app.users SET mfa_enabled = false, mfa_secret_enc = NULL, mfa_enrolled_at = NULL WHERE email = $1`,
      [email],
    );

    try {
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password: DEV_PASSWORD },
      });
      expect(loginRes.statusCode).toBe(200);
      expect(loginRes.json().next).toBe('mfa_setup');
      const jar1 = parseSetCookies(loginRes);

      const startRes = await app.inject({
        method: 'POST',
        url: '/api/auth/mfa/setup/start',
        headers: { cookie: cookieHeader(jar1) },
      });
      expect(startRes.statusCode).toBe(200);
      const { manualKey, otpauthUrl } = startRes.json();
      expect(otpauthUrl).toContain('otpauth://totp/');
      const jar2 = parseSetCookies(startRes);

      const code = generateTotpCode(manualKey.replace(/\s+/g, ''));
      const confirmRes = await app.inject({
        method: 'POST',
        url: '/api/auth/mfa/setup/confirm',
        headers: { cookie: cookieHeader(jar2) },
        payload: { code },
      });
      expect(confirmRes.statusCode).toBe(200);
      const { recoveryCodes } = confirmRes.json();
      expect(recoveryCodes).toHaveLength(10);
      const jar3 = parseSetCookies(confirmRes);

      // Logout revokes session
      const logoutRes = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { cookie: cookieHeader(jar3) },
      });
      expect(logoutRes.statusCode).toBe(200);

      const meAfterLogout = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { cookie: cookieHeader(jar3) },
      });
      expect(meAfterLogout.statusCode).toBe(401);

      // Sign in again and redeem recoveryCodes[0] once (must succeed once, fail second time)
      const login2 = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password: DEV_PASSWORD },
      });
      expect(login2.json().next).toBe('mfa_verify');
      const jar4 = parseSetCookies(login2);

      const useRc1 = await app.inject({
        method: 'POST',
        url: '/api/auth/mfa/verify',
        headers: { cookie: cookieHeader(jar4) },
        payload: { code: recoveryCodes[0], useRecoveryCode: true },
      });
      expect(useRc1.statusCode).toBe(200);

      // Try to reuse the exact same recovery code -> MUST fail
      const login3 = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password: DEV_PASSWORD },
      });
      const jar5 = parseSetCookies(login3);
      const reuseRc1 = await app.inject({
        method: 'POST',
        url: '/api/auth/mfa/verify',
        headers: { cookie: cookieHeader(jar5) },
        payload: { code: recoveryCodes[0], useRecoveryCode: true },
      });
      expect(reuseRc1.statusCode).toBe(401);
    } finally {
      // Leave Amina in first-time setup state for manual UI testing
      await pool.query(
        `UPDATE app.users SET mfa_enabled = false, mfa_secret_enc = NULL, mfa_enrolled_at = NULL WHERE email = $1`,
        [email],
      );
      await pool.query(
        `DELETE FROM app.mfa_recovery_codes WHERE user_id = (SELECT id FROM app.users WHERE email = $1)`,
        [email],
      );
    }
  });

  it('issues 365-day sliding Remember Me sessions and revokes via refresh cookie on manual logout', async () => {
    const sara = DEV_ACCOUNTS[0];

    // 1. Standard session (rememberMe = false) -> 8-hour Max-Age (28800s)
    const stdLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: sara.email, password: DEV_PASSWORD, rememberMe: false },
    });
    expect(stdLogin.statusCode).toBe(200);
    const stdMfa = await app.inject({
      method: 'POST',
      url: '/api/auth/mfa/verify',
      headers: { cookie: cookieHeader(parseSetCookies(stdLogin)) },
      payload: { code: generateTotpCode(sara.totpSecret!) },
    });
    expect(stdMfa.statusCode).toBe(200);
    expect(stdMfa.json().rememberMe).toBe(false);
    const stdSetCookies = Array.isArray(stdMfa.headers['set-cookie'])
      ? stdMfa.headers['set-cookie'].join('\n')
      : String(stdMfa.headers['set-cookie'] ?? '');
    expect(stdSetCookies).toContain('Max-Age=28800');

    // 2. Remember Me session (rememberMe = true) -> 365-day Max-Age (31536000s)
    const remLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: sara.email, password: DEV_PASSWORD, rememberMe: true },
    });
    expect(remLogin.statusCode).toBe(200);
    const remMfa = await app.inject({
      method: 'POST',
      url: '/api/auth/mfa/verify',
      headers: { cookie: cookieHeader(parseSetCookies(remLogin)) },
      payload: { code: generateTotpCode(sara.totpSecret!) },
    });
    expect(remMfa.statusCode).toBe(200);
    expect(remMfa.json().rememberMe).toBe(true);
    const remSetCookies = Array.isArray(remMfa.headers['set-cookie'])
      ? remMfa.headers['set-cookie'].join('\n')
      : String(remMfa.headers['set-cookie'] ?? '');
    expect(remSetCookies).toContain('Max-Age=31536000');

    // 3. Refresh slides Remember Me session forward with 365-day Max-Age
    const remJar = parseSetCookies(remMfa);
    const remRef = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: cookieHeader({ rfid_refresh: remJar.rfid_refresh }) },
    });
    expect(remRef.statusCode).toBe(200);
    expect(remRef.json().rememberMe).toBe(true);
    const remRefCookies = Array.isArray(remRef.headers['set-cookie'])
      ? remRef.headers['set-cookie'].join('\n')
      : String(remRef.headers['set-cookie'] ?? '');
    expect(remRefCookies).toContain('Max-Age=31536000');

    // 4. Logout with ONLY refresh cookie (simulating expired access cookie) still revokes session
    const nextJar = parseSetCookies(remRef);
    const outRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: cookieHeader({ rfid_refresh: nextJar.rfid_refresh }) },
    });
    expect(outRes.statusCode).toBe(200);

    // Subsequent refresh MUST fail with 401
    const afterOut = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie: cookieHeader({ rfid_refresh: nextJar.rfid_refresh }) },
    });
    expect(afterOut.statusCode).toBe(401);
  });
});
