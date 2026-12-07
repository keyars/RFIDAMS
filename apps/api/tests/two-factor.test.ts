import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { clearPolicyCache } from '../src/lib/settings.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';

// In this file the demo people are held to the real rule: a code is good once
process.env.MFA_REPEAT_OK_DOMAINS = '';

type Jar = Record<string, string>;
const jarOf = (res: { headers: Record<string, unknown> }, into: Jar = {}): Jar => {
  const raw = res.headers['set-cookie'];
  for (const line of Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []) {
    const [pair] = String(line).split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) into[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return into;
};
const header = (j: Jar) => Object.entries(j).filter(([, v]) => v !== '').map(([k, v]) => `${k}=${v}`).join('; ');
const STEP = 30_000;
const codeAt = (secret: string, stepsAhead = 0) => generateTotpCode(secret, Date.now() + stepsAhead * STEP);

describe('Two-step sign-in', () => {
  let app: FastifyInstance;
  const amina = DEV_ACCOUNTS[3].email;
  const sara = DEV_ACCOUNTS[0];
  const omar = DEV_ACCOUNTS[1];
  let saved: Array<Record<string, unknown>> = [];
  let companyId = '';
  let settingsBefore: unknown;
  /** Every key the setWeb calls below change. Add to this list when a new setWeb key is used. */
  const TOUCHED = ['mfa', 'mfa_lockout_attempts', 'mfa_lockout_minutes', 'mfa_recovery_enabled', 'mfa_grace_days'];

  const post = (url: string, jar: Jar, payload?: unknown) => app.inject({ method: 'POST', url, headers: { cookie: header(jar) }, payload: payload as object });
  const get = (url: string, jar: Jar) => app.inject({ method: 'GET', url, headers: { cookie: header(jar) } });
  const login = async (email: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: DEV_PASSWORD } });
    expect(r.statusCode).toBe(200);
    return { next: r.json().next as string, jar: jarOf(r) };
  };
  /** Policy is changed straight in the database for these tests, then put back */
  const setWeb = async (patch: Record<string, unknown>) => {
    await pool.query(`UPDATE app.companies SET settings = jsonb_set(settings, '{security,web}', coalesce(settings #> '{security,web}', '{}'::jsonb) || $2::jsonb) WHERE id = $1`, [companyId, JSON.stringify(patch)]);
    clearPolicyCache();
  };
  /** Sara signs in with a code (the step another run may have used is forgotten first) */
  async function signInSara(): Promise<Jar> {
    await pool.query(`UPDATE app.users SET mfa_last_step = NULL WHERE email = $1`, [sara.email]);
    const s = await login(sara.email);
    const v = await post('/api/auth/mfa/verify', s.jar, { code: codeAt(sara.totpSecret) });
    expect(v.statusCode).toBe(200);
    return jarOf(v);
  }
  /** A fresh Amina: no two-step, with her sign-in counters cleared */
  const resetAmina = () => pool.query(`UPDATE app.users SET mfa_enabled = false, mfa_secret_enc = NULL, mfa_enrolled_at = NULL, mfa_last_step = NULL, mfa_failed_attempts = 0, mfa_locked_until = NULL, failed_attempts = 0, locked_until = NULL WHERE email = $1`, [amina]);
  /** Turns it on for Amina and returns the secret and a signed-in jar */
  async function enrolAmina() {
    await resetAmina();
    await pool.query(`DELETE FROM app.mfa_recovery_codes WHERE user_id = (SELECT id FROM app.users WHERE email = $1)`, [amina]);
    const { jar } = await login(amina);
    const startRes = await post('/api/auth/mfa/setup/start', jar);
    const start = startRes.json();
    const secret = String(start.manualKey).replace(/\s+/g, '');
    const done = await post('/api/auth/mfa/setup/confirm', jarOf(startRes, { ...jar }), { code: codeAt(secret) });
    expect(done.statusCode).toBe(200);
    return { secret, jar: jarOf(done), codes: done.json().recoveryCodes as string[], start };
  }

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    companyId = (await pool.query<{ id: string }>(`SELECT id FROM app.companies WHERE code = 'ACME-UAE'`)).rows[0].id;
    // Only the keys this file changes are kept and put back, so a rule another test or a person set meanwhile is not overwritten
    settingsBefore = (await pool.query(`SELECT (SELECT jsonb_object_agg(k, settings #> ARRAY['security', 'web', k]) FROM unnest($2::text[]) AS k WHERE settings #> ARRAY['security', 'web', k] IS NOT NULL) AS w FROM app.companies WHERE id = $1`, [companyId, TOUCHED])).rows[0].w;
    saved = (await pool.query(`SELECT id, mfa_enabled, mfa_secret_enc, mfa_enrolled_at FROM app.users WHERE email = ANY($1)`, [[omar.email, sara.email]])).rows;
  });

  afterAll(async () => {
    // Remove the keys this file set, then put back the ones that were there before
    await pool.query(`UPDATE app.companies SET settings = jsonb_set(settings, '{security,web}', (coalesce(settings #> '{security,web}', '{}'::jsonb) - $3::text[]) || coalesce($2::jsonb, '{}'::jsonb)) WHERE id = $1`, [companyId, settingsBefore === null ? null : JSON.stringify(settingsBefore), TOUCHED]);
    clearPolicyCache();
    for (const u of saved) await pool.query(`UPDATE app.users SET mfa_enabled = $2, mfa_secret_enc = $3, mfa_enrolled_at = $4, mfa_failed_attempts = 0, mfa_locked_until = NULL WHERE id = $1`, [u.id, u.mfa_enabled, u.mfa_secret_enc, u.mfa_enrolled_at]);
    await resetAmina(); // left ready for first-time set-up, as the seed leaves her
    await pool.query(`DELETE FROM app.mfa_recovery_codes WHERE user_id = (SELECT id FROM app.users WHERE email = $1)`, [amina]);
    await app.close();
    await pool.end();
  });

  it('set-up gives a link a phone can read, saves nothing for a wrong code, and a right code turns it on with 10 recovery codes', async () => {
    await resetAmina();
    const { next, jar } = await login(amina);
    expect(next).toBe('mfa_setup');
    const startRes = await post('/api/auth/mfa/setup/start', jar);
    const start = startRes.json();
    const url = new URL(start.otpauthUrl);
    expect(url.protocol).toBe('otpauth:');
    expect(url.hostname).toBe('totp');
    expect(url.searchParams.get('period')).toBe('30');
    expect(url.searchParams.get('digits')).toBe('6');
    const secret = String(start.manualKey).replace(/\s+/g, '');
    expect(url.searchParams.get('secret')).toBe(secret);
    // The name in the phone app comes from Settings (the company name unless one is set), and the address is in the label
    expect(start.issuer).toBeTruthy();
    expect(decodeURIComponent(url.pathname)).toContain(amina);
    expect(url.searchParams.get('issuer')).toBe(start.issuer);

    const jar2 = jarOf(startRes, { ...jar });
    const wrong = await post('/api/auth/mfa/setup/confirm', jar2, { code: '000000' });
    expect(wrong.statusCode).toBe(401);
    expect((await pool.query(`SELECT mfa_enabled FROM app.users WHERE email = $1`, [amina])).rows[0].mfa_enabled).toBe(false);

    const ok = await post('/api/auth/mfa/setup/confirm', jar2, { code: codeAt(secret) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().recoveryCodes).toHaveLength(10);
    const stored = (await pool.query(`SELECT count(*)::int AS n FROM app.mfa_recovery_codes WHERE user_id = (SELECT id FROM app.users WHERE email = $1) AND used_at IS NULL`, [amina])).rows[0].n;
    expect(stored).toBe(10);
    // Neither the secret nor a code is written to the activity text
    const text = (await pool.query(`SELECT string_agg(summary, ' ') AS t FROM app.activity_log WHERE actor_user_id = (SELECT id FROM app.users WHERE email = $1)`, [amina])).rows[0].t as string;
    expect(text).not.toContain(secret);
    for (const c of ok.json().recoveryCodes as string[]) expect(text).not.toContain(c);
  });

  it('a code works once: the same code, and an older one, are refused; the next one is accepted', async () => {
    const { secret } = await enrolAmina();
    // The set-up code is spent. A second sign-in in the same minute needs the next code
    const a = await login(amina);
    expect(a.next).toBe('mfa_verify');
    const same = await post('/api/auth/mfa/verify', a.jar, { code: codeAt(secret) });
    expect(same.statusCode).toBe(401);
    expect(same.json().code).toBe('MFA_USED');
    const next = await post('/api/auth/mfa/verify', a.jar, { code: codeAt(secret, 1) });
    expect(next.statusCode).toBe(200);
    // The code of the step before is now older than the last one accepted
    const b = await login(amina);
    const older = await post('/api/auth/mfa/verify', b.jar, { code: codeAt(secret, 0) });
    expect(older.statusCode).toBe(401);
    expect(older.json().code).toBe('MFA_USED');
    // A refused repeat is not counted as a wrong code
    expect((await pool.query(`SELECT mfa_failed_attempts AS n FROM app.users WHERE email = $1`, [amina])).rows[0].n).toBe(0);
  });

  it('wrong codes lock two-step sign-in, a right code is then refused, and an administrator can unlock', async () => {
    const { secret } = await enrolAmina();
    await setWeb({ mfa_lockout_attempts: 3, mfa_lockout_minutes: 10 });
    const a = await login(amina);
    const r1 = await post('/api/auth/mfa/verify', a.jar, { code: '111111' });
    expect(r1.statusCode).toBe(401);
    expect(r1.json().attemptsLeft).toBe(2);
    const r2 = await post('/api/auth/mfa/verify', a.jar, { code: '222222' });
    expect(r2.json().clockHint).toBe(true);
    const r3 = await post('/api/auth/mfa/verify', a.jar, { code: '333333' });
    expect(r3.statusCode).toBe(423);
    expect(r3.json().code).toBe('MFA_LOCKED');
    const whileLocked = await post('/api/auth/mfa/verify', a.jar, { code: codeAt(secret, 1) });
    expect(whileLocked.statusCode).toBe(423);
    expect((await pool.query(`SELECT count(*)::int AS n FROM app.activity_log WHERE action = 'user.mfa_locked' AND actor_user_id = (SELECT id FROM app.users WHERE email = $1) AND occurred_at > now() - interval '1 minute'`, [amina])).rows[0].n).toBeGreaterThan(0);

    // An administrator unlocks: first a reset/unlock needs their own fresh code, which signing in with a code gives
    const sj = await signInSara();
    const id = (await pool.query(`SELECT id FROM app.users WHERE email = $1`, [amina])).rows[0].id;
    const unlock = await post(`/api/users/${id}/unlock-mfa`, sj, {});
    expect(unlock.statusCode).toBe(200);
    const after = await post('/api/auth/mfa/verify', a.jar, { code: codeAt(secret, 1) });
    expect(after.statusCode).toBe(200);
    await setWeb({ mfa_lockout_attempts: 5, mfa_lockout_minutes: 15 });
  });

  it('a recovery code signs in once, the count drops, and a new set kills the old one', async () => {
    const { secret, codes, jar } = await enrolAmina();
    const a = await login(amina);
    const used = await post('/api/auth/mfa/verify', a.jar, { code: codes[0], useRecoveryCode: true });
    expect(used.statusCode).toBe(200);
    expect(used.json().recoveryLeft).toBe(9);
    const b = await login(amina);
    const again = await post('/api/auth/mfa/verify', b.jar, { code: codes[0], useRecoveryCode: true });
    expect(again.statusCode).toBe(401);

    // New codes need a fresh code; the session from the recovery sign-in is fresh because a code was used to get it
    const sj = jarOf(used);
    const status = (await get('/api/auth/mfa', sj)).json();
    expect(status.enabled).toBe(true);
    expect(status.recoveryLeft).toBe(9);
    const regen = await post('/api/auth/mfa/recovery/regenerate', sj, {});
    expect(regen.statusCode).toBe(200);
    const fresh = regen.json().recoveryCodes as string[];
    expect(fresh).toHaveLength(10);
    const c = await login(amina);
    const old = await post('/api/auth/mfa/verify', c.jar, { code: codes[1], useRecoveryCode: true });
    expect(old.statusCode).toBe(401);
    const good = await post('/api/auth/mfa/verify', c.jar, { code: fresh[0], useRecoveryCode: true });
    expect(good.statusCode).toBe(200);
    void secret; void jar;
  });

  it('moving to a new phone needs a fresh code, and the old phone works until the new one is confirmed', async () => {
    const { secret, jar } = await enrolAmina();
    // The session made at set-up is fresh. Make it stale on purpose
    await pool.query(`UPDATE app.sessions SET mfa_fresh_until = now() - interval '1 minute' WHERE user_id = (SELECT id FROM app.users WHERE email = $1)`, [amina]);
    const refused = await post('/api/auth/mfa/change/start', jar, {});
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('MFA_FRESH_REQUIRED');
    const stepUp = await post('/api/auth/mfa/step-up', jar, { code: codeAt(secret, 1) });
    expect(stepUp.statusCode).toBe(200);

    const start = await post('/api/auth/mfa/change/start', jar, {});
    expect(start.statusCode).toBe(200);
    expect(start.json().mode).toBe('change');
    const pj = jarOf(start, { ...jar });
    const newSecret = String(start.json().manualKey).replace(/\s+/g, '');
    expect(newSecret).not.toBe(secret);
    // A wrong code changes nothing: the old phone still signs in
    expect((await post('/api/auth/mfa/change/confirm', pj, { code: '000000' })).statusCode).toBe(422);
    // (Time passing is simulated by forgetting the step already used; the once-only rule has its own test above)
    await pool.query(`UPDATE app.users SET mfa_last_step = NULL WHERE email = $1`, [amina]);
    const stillOld = await login(amina);
    expect((await post('/api/auth/mfa/verify', stillOld.jar, { code: codeAt(secret, 1) })).statusCode).toBe(200);
    // The new one confirmed: the old phone stops working
    const ok = await post('/api/auth/mfa/change/confirm', pj, { code: codeAt(newSecret) });
    expect(ok.statusCode).toBe(200);
    await pool.query(`UPDATE app.users SET mfa_last_step = NULL WHERE email = $1`, [amina]);
    const after = await login(amina);
    expect((await post('/api/auth/mfa/verify', after.jar, { code: codeAt(secret, 1) })).statusCode).toBe(401);
    expect((await post('/api/auth/mfa/verify', after.jar, { code: codeAt(newSecret, 1) })).statusCode).toBe(200);
  });

  it('policy: optional lets a person in without two-step and lets them turn it on or off; required refuses turning off', async () => {
    await resetAmina();
    await setWeb({ mfa: 'optional' });
    const a = await login(amina);
    expect(a.next).toBe('signed_in');
    const status = (await get('/api/auth/mfa', a.jar)).json();
    expect(status.enabled).toBe(false);
    expect(status.canTurnOff).toBe(true);
    // Turn on from My security
    const start = await post('/api/auth/mfa/change/start', a.jar, {});
    expect(start.json().mode).toBe('enrol');
    const secret = String(start.json().manualKey).replace(/\s+/g, '');
    const done = await post('/api/auth/mfa/change/confirm', jarOf(start, { ...a.jar }), { code: codeAt(secret) });
    expect(done.statusCode).toBe(200);
    expect(done.json().recoveryCodes).toHaveLength(10);
    // Turn off: wrong password refused, right one accepted
    expect((await post('/api/auth/mfa/disable', a.jar, { password: 'nope-nope-nope' })).statusCode).toBe(422);
    expect((await post('/api/auth/mfa/disable', a.jar, { password: DEV_PASSWORD })).statusCode).toBe(200);
    expect((await get('/api/auth/mfa', a.jar)).json().enabled).toBe(false);

    await setWeb({ mfa: 'required_all' });
    const b = await login(amina);
    expect(b.next).toBe('mfa_setup');
    // With recovery codes switched off, none are made
    await setWeb({ mfa_recovery_enabled: false });
    const st = await post('/api/auth/mfa/setup/start', b.jar);
    const sec = String(st.json().manualKey).replace(/\s+/g, '');
    const fin = await post('/api/auth/mfa/setup/confirm', jarOf(st, { ...b.jar }), { code: codeAt(sec) });
    expect(fin.json().recoveryCodes).toHaveLength(0);
    expect((await post('/api/auth/mfa/disable', jarOf(fin), { password: DEV_PASSWORD })).statusCode).toBe(403);
    await setWeb({ mfa_recovery_enabled: true });
  });

  it('policy: administrators only leaves other people on a password alone, and a grace period does the same for new people', async () => {
    await pool.query(`UPDATE app.users SET mfa_enabled = false, mfa_secret_enc = NULL WHERE email = $1`, [omar.email]);
    await setWeb({ mfa: 'required_admins' });
    expect((await login(omar.email)).next).toBe('signed_in');
    await setWeb({ mfa: 'required_all', mfa_grace_days: 0 });
    expect((await login(omar.email)).next).toBe('mfa_setup');
    // A person added today, with 3 days of grace
    await pool.query(`UPDATE app.users SET created_at = now() WHERE email = $1`, [omar.email]);
    await setWeb({ mfa_grace_days: 3 });
    expect((await login(omar.email)).next).toBe('signed_in');
    await setWeb({ mfa_grace_days: 0 });
  });

  it('my security: sessions are listed, others can be ended, and a reset by an administrator needs their fresh code', async () => {
    const { jar } = await enrolAmina();
    const second = await login(amina);
    expect(second.next).toBe('mfa_verify');
    const list = (await get('/api/auth/sessions', jar)).json().items as Array<{ id: string; current: boolean; device: string }>;
    expect(list.filter((s) => s.current)).toHaveLength(1);
    expect((await post('/api/auth/sessions/revoke-others', jar, {})).json().ended).toBeGreaterThanOrEqual(0);
    const history = (await get('/api/auth/sign-ins', jar)).json().items as unknown[];
    expect(history.length).toBeGreaterThan(0);

    // Sara's session is fresh after her code; make it stale and the reset is refused
    const sj = await signInSara();
    await pool.query(`UPDATE app.sessions SET mfa_fresh_until = now() - interval '1 minute' WHERE user_id = (SELECT id FROM app.users WHERE email = $1)`, [sara.email]);
    const id = (await pool.query(`SELECT id FROM app.users WHERE email = $1`, [amina])).rows[0].id;
    const refused = await post(`/api/users/${id}/reset-mfa`, sj, {});
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('MFA_FRESH_REQUIRED');
    const selfId = (await pool.query(`SELECT id FROM app.users WHERE email = $1`, [sara.email])).rows[0].id;
    expect((await post(`/api/users/${selfId}/reset-mfa`, sj, {})).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('nothing is answered without signing in', async () => {
    for (const [m, u] of [['GET', '/api/auth/mfa'], ['POST', '/api/auth/mfa/step-up'], ['POST', '/api/auth/mfa/change/start'], ['POST', '/api/auth/mfa/disable'], ['GET', '/api/auth/sessions'], ['POST', '/api/auth/sessions/revoke-others']] as const) {
      expect((await app.inject({ method: m, url: u, payload: m === 'POST' ? {} : undefined })).statusCode).toBe(401);
    }
  });
});
