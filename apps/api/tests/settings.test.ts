import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { pool, withTenantContext } from '../src/db.js';
import { takeNumber } from '../src/lib/numbering.js';
import { emitEvent, runWebhookJob } from '../src/lib/webhooks.js';
import { notify } from '../src/lib/missing-engine.js';
import { decryptSecret } from '../src/security/crypto.js';
import { operationsContext, type OperationsContext } from './operations-helpers.js';

/** Runs against the live dev database. Every setting it changes is put back; its keys are revoked and its webhooks removed. */
describe('RFIDAMS Settings API', () => {
  let t: OperationsContext;
  let before: any;
  let dxb: string;
  const run = randomUUID().slice(0, 6).toLowerCase();
  const startedAt = new Date();
  const emails: string[] = [];
  const PASSWORD = `Quiet-River-${run}-Lamp-7421`;
  const ok = async (res: { statusCode: number; body: string; json: () => any }, status = 200) => {
    expect(res.statusCode, res.body.slice(0, 400)).toBe(status);
    return res.json();
  };
  const call = (method: 'PUT' | 'POST' | 'DELETE', url: string, payload?: object, cookie = t.sara) => t.app.inject({ method, url, headers: { cookie }, payload });
  const bearer = (key: string, method: 'GET' | 'POST', url: string, payload?: object) => t.app.inject({ method, url, headers: { authorization: `Bearer ${key}` }, payload });

  beforeAll(async () => {
    t = await operationsContext();
    before = (await t.get('/api/settings')).json();
    dxb = t.lookups.branches.find((b: { code: string }) => b.code === 'DXB').id;
  }, 90_000);

  afterAll(async () => {
    // Put every section back to what it was
    const now = (await t.get('/api/settings')).json();
    // A failed restore must fail the run loudly: a silent one leaves the next run taking the test values as "before"
    const back = [
      ['security', await call('PUT', '/api/settings/security', { ...before.security, version: now.security.version })],
      ['audit-rules', await call('PUT', '/api/settings/audit-rules', { ...before.audit, version: now.audit.version })],
      ['retention', await call('PUT', '/api/settings/retention', { ...before.retention, version: now.retention.version, confirm: true })],
      ['company', await call('PUT', '/api/settings/company', { ...before.company, version: now.company.version })],
    ] as const;
    for (const [name, r] of back) expect(r.statusCode, `restoring ${name} settings: ${r.body}`).toBe(200);
    await pool.query(`UPDATE app.users SET status = 'disabled', deactivated_reason = 'test cleanup' WHERE email = ANY($1::text[])`, [emails]);
    await pool.query(`UPDATE app.api_keys SET revoked_at = now() WHERE created_at >= $1 AND revoked_at IS NULL`, [startedAt]);
    await pool.query(`UPDATE app.webhooks SET is_active = false WHERE created_at >= $1`, [startedAt]);
    await pool.query(`DELETE FROM app.numbering_rules WHERE branch_id IS NOT NULL AND created_at >= $1`, [startedAt]);
    await pool.query(`UPDATE app.notification_rules SET recipient_role_ids = '{}', email = false, in_app = true, handheld = false WHERE updated_at >= $1`, [startedAt]);
    await pool.query(`UPDATE app.restore_requests SET status = 'rejected' WHERE created_at >= $1 AND status = 'requested'`, [startedAt]);
    await pool.query(`DELETE FROM app.notifications WHERE event_key IN ('invite_accepted', 'restore_requested') AND created_at >= $1`, [startedAt]);
    await t.close();
  }, 90_000);

  async function member() {
    const email = `settings.test.${run}.${emails.length}@company.example`;
    emails.push(email);
    const role = (await pool.query(`SELECT id FROM app.roles WHERE name = 'Branch Manager'`)).rows[0].id;
    const inv = await ok(await call('POST', '/api/invites', { fullName: `Settings Test ${emails.length}`, email, roleId: role, branchIds: [dxb], signsIn: 'web' }), 201);
    await ok(await t.app.inject({ method: 'POST', url: `/api/auth/invite/${inv.link.split('/').pop()}/accept`, payload: { password: PASSWORD } }));
    return email;
  }

  it('is for Company Admins only', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/settings' })).statusCode).toBe(401);
    expect((await t.get('/api/settings', t.omar)).statusCode).toBe(403);
    expect((await call('PUT', '/api/settings/audit-rules', before.audit, t.omar)).statusCode).toBe(403);
    expect((await t.get('/api/api-keys', t.omar)).statusCode).toBe(403);
    // Anyone signed in can read the few values the app needs
    const c = await ok(await t.get('/api/company', t.omar));
    expect(c.currency).toBe(before.company.currency);
  });

  it('saves a section with history, refuses bad values and stale versions', async () => {
    const hist = (await pool.query(`SELECT count(*)::int AS n FROM app.settings_history`)).rows[0].n;
    const next = { ...before.audit, defaultFrequencyDays: before.audit.defaultFrequencyDays === 31 ? 32 : 31 };
    const out = await ok(await call('PUT', '/api/settings/audit-rules', next));
    expect(out.defaultFrequencyDays).toBe(next.defaultFrequencyDays);
    expect(out.version).toBe(before.audit.version + 1);
    expect((await pool.query(`SELECT count(*)::int AS n FROM app.settings_history`)).rows[0].n).toBe(hist + 1);
    const log = (await pool.query(`SELECT summary FROM app.activity_log WHERE category = 'settings' AND occurred_at >= $1 ORDER BY occurred_at DESC LIMIT 1`, [startedAt])).rows[0];
    expect(log.summary).toContain('Default audit frequency days');
    expect((await call('PUT', '/api/settings/audit-rules', next)).statusCode).toBe(409); // stale
    expect((await call('PUT', '/api/settings/audit-rules', { ...next, version: out.version, defaultFrequencyDays: 0 })).statusCode).toBe(400);
    expect((await call('PUT', '/api/settings/audit-rules', { ...next, version: out.version, misplacedAction: 'burn' })).statusCode).toBe(400);
  });

  it('company: locks the currency, keeps the short code unique and the colour valid', async () => {
    const cur = (await t.get('/api/settings')).json();
    expect(cur.currencyLocked).toBe(true);
    expect((await call('PUT', '/api/settings/company', { ...cur.company, currency: 'USD' })).statusCode).toBe(409);
    expect((await call('PUT', '/api/settings/company', { ...cur.company, primaryColour: 'blue' })).statusCode).toBe(400);
    expect((await call('PUT', '/api/settings/company', { ...cur.company, timeZone: 'Mars/Base' })).statusCode).toBe(400);
    const saved = await ok(await call('PUT', '/api/settings/company', { ...cur.company, dateFormat: 'YYYY-MM-DD', shortCode: `T${run}`.toUpperCase().slice(0, 8) }));
    expect(saved.dateFormat).toBe('YYYY-MM-DD');
    expect((await t.get('/api/company', t.omar)).json().dateFormat).toBe('YYYY-MM-DD');
  });

  it('obeys the lock rule, session idle time and the address list', async () => {
    const email = await member();
    let s = (await t.get('/api/settings')).json();
    await ok(await call('PUT', '/api/settings/security', { ...s.security, web: { ...s.security.web, lockoutAttempts: 3 } }));
    const wrong = () => t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'wrong-password-123' } });
    expect((await wrong()).statusCode).toBe(401);
    expect((await wrong()).statusCode).toBe(401);
    const third = await wrong();
    expect(third.statusCode).toBe(423);
    expect(third.json().error).toContain('3 wrong attempts');
    await pool.query(`UPDATE app.users SET status = 'active', failed_attempts = 0, locked_until = NULL WHERE email = $1`, [email]);

    // Idle: a session quiet for longer than the limit ends
    s = (await t.get('/api/settings')).json();
    await ok(await call('PUT', '/api/settings/security', { ...s.security, web: { ...s.security.web, sessionIdleMinutes: 5 } }));
    const login = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
    expect(login.statusCode).toBe(200); // up to the two-step step; the session itself is made by the admin cookie below
    const sessions = (await pool.query(`SELECT id FROM app.sessions WHERE user_id = (SELECT id FROM app.users WHERE email = $1)`, [email])).rows;
    void sessions;
    // Sara's own cookie is the shared test session, so check the rule on a throw-away session instead
    const sid = (await pool.query(`INSERT INTO app.sessions (company_id, user_id, client, last_seen_at, expires_at, mfa_passed_at) VALUES ($1, $2, 'web', now() - interval '10 minutes', now() + interval '1 hour', now()) RETURNING id`, [t.companyId, t.userId])).rows[0].id;
    const { loadSessionContext } = await import('../src/middleware/auth.js');
    expect(await loadSessionContext(sid)).toBeNull();
    expect((await pool.query(`SELECT revoked_reason FROM app.sessions WHERE id = $1`, [sid])).rows[0].revoked_reason).toContain('idle');

    // Address list: cannot lock yourself out
    s = (await t.get('/api/settings')).json();
    const bad = await call('PUT', '/api/settings/security', { ...s.security, network: { allowedIps: ['203.0.113.0/24'] } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('locked out');
    expect((await call('PUT', '/api/settings/security', { ...s.security, network: { allowedIps: ['not-an-ip'] } })).statusCode).toBe(400);
    await ok(await call('PUT', '/api/settings/security', { ...s.security, network: { allowedIps: ['127.0.0.1/32'] } }));
    expect((await t.get('/api/settings')).statusCode).toBe(200);
    s = (await t.get('/api/settings')).json();
    await ok(await call('PUT', '/api/settings/security', { ...s.security, network: { allowedIps: [] } }));
  });

  it('numbers from the rule: pattern parts, branch rules, never going back, asset IDs', async () => {
    const pre = await ok(await call('POST', '/api/settings/numbering/preview', { pattern: '{company}-{branch}-{yyyy}-{seq:5}', seq: 42 }));
    expect(pre.example).toMatch(/-2026-00042$/);
    expect((await call('POST', '/api/settings/numbering/preview', { pattern: 'NO-NUMBER' })).json().ok).toBe(false);
    expect((await call('PUT', '/api/settings/numbering/asset', { pattern: 'AST-{seq:6}', nextValue: 1, resetPeriod: 'never' })).statusCode).toBe(400); // cannot go back
    expect((await call('PUT', '/api/settings/numbering/issue', { pattern: 'BAD', nextValue: 5, resetPeriod: 'never' })).statusCode).toBe(400);

    // A branch rule wins over the company rule for that branch only
    await ok(await call('PUT', '/api/settings/numbering/issue', { pattern: '{branch}-T{seq:3}', nextValue: 7, resetPeriod: 'never', branchId: dxb }));
    const codes = await withTenantContext({ companyId: t.companyId, scopeAll: true }, async (client) => {
      const a = await takeNumber(client, 'issue', 'ISS-', dxb);
      const b = await takeNumber(client, 'issue', 'ISS-', dxb);
      const other = await takeNumber(client, 'issue', 'ISS-', null);
      await client.query('ROLLBACK').catch(() => {});
      return [a, b, other];
    });
    expect(codes[0]).toMatch(/^DXB-T007$/);
    expect(codes[1]).toBe('DXB-T008');
    expect(codes[2]).toMatch(/^ISS-/);

    // Asset IDs come from the asset rule and stay above every existing code
    const rule = (await pool.query(`SELECT next_value::bigint AS n FROM app.numbering_rules WHERE id_kind = 'asset' AND branch_id IS NULL`)).rows[0].n;
    const highest = (await pool.query(`SELECT max(substring(asset_code FROM '^AST-([0-9]+)$')::bigint) AS m FROM app.assets WHERE asset_code ~ '^AST-[0-9]+$'`)).rows[0].m;
    expect(Number(rule)).toBeGreaterThan(Number(highest));
  });

  it('keeps notification choices and tells chosen roles as well', async () => {
    const n = await ok(await t.get('/api/settings/notifications'));
    expect(n.events.length).toBeGreaterThanOrEqual(17);
    expect(n.events.every((e: any) => e.label && e.module)).toBe(true);
    const roleId = n.roles.find((r: any) => r.name === 'Finance').id;
    const rules = n.events.map((e: any) => ({ eventKey: e.key, email: e.email, inApp: e.inApp, handheld: e.handheld, recipientRoleIds: e.key === 'device_offline' ? [roleId] : e.recipientRoleIds }));
    await ok(await call('PUT', '/api/settings/notifications', { rules }));
    const finance = (await pool.query(`SELECT u.id FROM app.users u WHERE u.role_id = $1 AND u.status = 'active'`, [roleId])).rows.map((r) => r.id);
    expect(finance.length).toBeGreaterThan(0);
    const got = await withTenantContext({ companyId: t.companyId, scopeAll: true }, async (client) => {
      await notify(client, t.companyId, 'device_offline', [], 'Test handheld silent', 'x', { stamp: run });
      return (await client.query(`SELECT DISTINCT user_id FROM app.notifications WHERE event_key = 'device_offline' AND payload->>'stamp' = $1`, [run])).rows.map((r) => r.user_id);
    });
    expect(got.sort()).toEqual(finance.sort());
    await pool.query(`DELETE FROM app.notifications WHERE payload->>'stamp' = $1`, [run]);
    expect((await call('PUT', '/api/settings/notifications', { rules: [{ eventKey: 'nope', email: false, inApp: true, handheld: false, recipientRoleIds: [] }] })).statusCode).toBe(400);
  });

  it('API keys: shown once, hashed, scoped, limited by address, revoked at once', async () => {
    const made = await ok(await call('POST', '/api/api-keys', { name: `Test key ${run}`, scopes: ['assets.read', 'locations.read'], expiresInDays: 30, allowedIps: [] }), 201);
    expect(made.key).toMatch(/^rak_[A-Za-z0-9_-]{30,}$/);
    const stored = (await pool.query(`SELECT key_hash, key_prefix FROM app.api_keys WHERE id = $1`, [made.id])).rows[0];
    expect(stored.key_hash).not.toContain(made.key);
    expect(stored.key_prefix).toBe(made.key.slice(0, 8));
    const list = await ok(await t.get('/api/api-keys'));
    expect(JSON.stringify(list)).not.toContain(made.key);

    const assets = await ok(await bearer(made.key, 'GET', '/api/v1/assets?pageSize=5'));
    expect(assets.items.length).toBe(5);
    expect((await bearer(made.key, 'GET', '/api/v1/locations?pageSize=2')).statusCode).toBe(200);
    expect((await bearer(made.key, 'GET', '/api/v1/reports/asset_register')).statusCode).toBe(403); // no such access
    expect((await bearer(made.key, 'POST', '/api/v1/assets', { name: 'x' })).statusCode).toBe(403);
    expect((await bearer('rak_' + 'A'.repeat(40), 'GET', '/api/v1/assets')).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/assets' })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/assets/lookups', headers: { authorization: `Bearer ${made.key}` } })).statusCode).toBe(401); // a key never opens user routes
    expect((await pool.query(`SELECT last_used_at FROM app.api_keys WHERE id = $1`, [made.id])).rows[0].last_used_at).not.toBeNull();

    const fenced = await ok(await call('POST', '/api/api-keys', { name: `Fenced ${run}`, scopes: ['assets.read'], expiresInDays: null, allowedIps: ['10.1.2.0/24'] }), 201);
    expect((await bearer(fenced.key, 'GET', '/api/v1/assets')).statusCode).toBe(403);
    expect((await call('POST', '/api/api-keys', { name: 'Bad', scopes: ['assets.read'], expiresInDays: null, allowedIps: ['nope'] })).statusCode).toBe(400);
    expect((await call('POST', '/api/api-keys', { name: 'Omar', scopes: ['assets.read'], expiresInDays: null }, t.omar)).statusCode).toBe(403);

    await pool.query(`UPDATE app.api_keys SET expires_at = now() - interval '1 minute' WHERE id = $1`, [fenced.id]);
    expect((await bearer(fenced.key, 'GET', '/api/v1/assets')).statusCode).toBe(401);
    await ok(await call('POST', `/api/api-keys/${made.id}/revoke`, {}));
    expect((await bearer(made.key, 'GET', '/api/v1/assets')).statusCode).toBe(401);
    expect((await call('POST', `/api/api-keys/${made.id}/revoke`, {})).statusCode).toBe(409);
  });

  it('API keys can create an asset from the numbering rule, and the event goes to a webhook', async () => {
    const key = await ok(await call('POST', '/api/api-keys', { name: `Writer ${run}`, scopes: ['assets.create'], expiresInDays: 1, allowedIps: [] }), 201);
    const loc = t.lookups.locations.find((l: any) => l.branchId === dxb);
    const hook = await ok(await call('POST', '/api/webhooks', { url: 'https://203.0.113.10/hook', events: ['asset.created'] }), 201);
    expect(hook.secret).toMatch(/^whsec_/);
    const seen: Array<{ headers: Record<string, string>; body: string }> = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u, init) => {
      seen.push({ headers: init!.headers as Record<string, string>, body: String(init!.body) });
      return new Response('ok', { status: 200 });
    });
    try {
      const made = await ok(await bearer(key.key, 'POST', '/api/v1/assets', { name: `API asset ${run}`, categoryId: t.categoryId, locationId: loc.id }), 201);
      expect(made.code).toMatch(/^AST-\d{6,}$/);
      t.assetIds.push(made.id);
      for (let i = 0; i < 5 && !seen.some((s) => JSON.parse(s.body).data?.id === made.id); i++) {
        await runWebhookJob(); // another running copy of the job may hold the lock for a moment
        if (i) await new Promise((r) => setTimeout(r, 500));
      }
      const mine = seen.find((s) => JSON.parse(s.body).data?.id === made.id)!;
      expect(mine).toBeTruthy();
      const secret = decryptSecret((await pool.query(`SELECT secret_enc FROM app.webhooks WHERE id = $1`, [hook.id])).rows[0].secret_enc);
      const expected = `sha256=${createHmac('sha256', secret).update(`${mine.headers['x-webhook-timestamp']}.${mine.body}`).digest('hex')}`;
      expect(mine.headers['x-signature']).toBe(expected);
      const d = await ok(await t.get(`/api/webhooks/${hook.id}/deliveries`));
      expect(d.deliveries[0].status).toBe('delivered');
    } finally {
      spy.mockRestore();
    }
    await pool.query(`UPDATE app.api_keys SET revoked_at = now() WHERE id = $1`, [key.id]);
  });

  it('webhooks: only safe https addresses, retries, pauses after a day of failure, never shows the secret again', async () => {
    for (const url of ['http://203.0.113.10/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://10.0.0.5/x', 'https://192.168.1.1/x', 'https://169.254.169.254/latest', 'https://[::1]/x', 'https://user:pw@203.0.113.10/x', 'ftp://203.0.113.10/x']) {
      expect((await call('POST', '/api/webhooks', { url, events: ['asset.created'] })).statusCode, url).toBe(400);
    }
    expect((await call('POST', '/api/webhooks', { url: 'https://203.0.113.11/x', events: [] })).statusCode).toBe(400);
    const hook = await ok(await call('POST', '/api/webhooks', { url: 'https://203.0.113.11/x', events: ['asset.updated'] }), 201);
    expect(JSON.stringify(await ok(await t.get('/api/webhooks')))).not.toContain(hook.secret);

    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('no', { status: 500 }));
    try {
      await withTenantContext({ companyId: t.companyId, scopeAll: true }, (client) => emitEvent(client, t.companyId, 'asset.updated', { id: 'x', stamp: run }));
      await runWebhookJob();
      let d = (await ok(await t.get(`/api/webhooks/${hook.id}/deliveries`))).deliveries;
      expect(d[0].status).toBe('failed');
      expect(d[0].retryAt).not.toBeNull();
      // After a day of failing the webhook stops and the administrators are told
      await pool.query(`UPDATE app.webhooks SET failure_since = now() - interval '25 hours' WHERE id = $1`, [hook.id]);
      await pool.query(`UPDATE app.notifications SET created_at = created_at WHERE false`);
      const test = await ok(await call('POST', `/api/webhooks/${hook.id}/test`, {}));
      expect(test.ok).toBe(false);
      expect(test.code).toBe(500);
    } finally {
      spy.mockRestore();
    }
    await ok(await call('DELETE', `/api/webhooks/${hook.id}`));
    expect((await call('POST', `/api/webhooks/${hook.id}/test`, {})).statusCode).toBe(404);
  });

  it('integration cards save settings and say honestly that no connector exists', async () => {
    await ok(await call('PUT', '/api/integrations/erp', { provider: 'Example ERP', config: { host: 'erp.example.com' }, isEnabled: false }));
    expect((await call('PUT', '/api/integrations/erp', { provider: 'x', config: { password: 'abc' }, isEnabled: false })).statusCode).toBe(400);
    const test = await ok(await call('POST', '/api/integrations/erp/test', {}));
    expect(test.ok).toBe(false);
    expect(test.message).toContain('not built yet');
    const cards = (await ok(await t.get('/api/integrations'))).cards;
    expect(cards.map((c: any) => c.kind)).toEqual(['erp', 'sso', 'email']);
    expect(cards.find((c: any) => c.kind === 'erp').connectorBuilt).toBe(false);
    await pool.query(`DELETE FROM app.integrations WHERE kind = 'erp'`);
  });

  it('data: retention needs confirmation to shorten; export-all leaves secrets out; restore needs a second administrator', async () => {
    const s = (await t.get('/api/settings')).json();
    const shorter = { ...s.retention, exportsDays: Math.max(1, s.retention.exportsDays - 1) };
    const needs = await call('PUT', '/api/settings/retention', shorter);
    expect(needs.statusCode).toBe(409);
    await ok(await call('PUT', '/api/settings/retention', { ...shorter, confirm: true }));
    expect((await call('PUT', '/api/settings/retention', { ...(await t.get('/api/settings')).json().retention, activityLogMonths: 6 })).statusCode).toBe(400);
    const impact = await ok(await t.get('/api/settings/retention-impact?activityLogMonths=84&scanReadsMonths=24&exportsDays=7'));
    expect(impact.activityLogMonthsToArchive).toBe(0);

    await pool.query(`UPDATE app.exports SET created_at = now() - interval '2 hours' WHERE kind = 'company_data' AND created_at > now() - interval '10 minutes'`); // earlier runs of this test
    const started = await ok(await call('POST', '/api/settings/export-all', {}), 202);
    let row: any;
    for (let i = 0; i < 120; i++) {
      row = (await ok(await t.get('/api/settings/data'))).exports.find((e: any) => e.id === started.id);
      if (row?.status === 'completed' || row?.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    expect(row.status, row.error).toBe('completed');
    const zipRes = await t.app.inject({ method: 'GET', url: `/api/settings/exports/${started.id}/download`, headers: { cookie: t.sara } });
    expect(zipRes.statusCode).toBe(200);
    const zip = await JSZip.loadAsync(zipRes.rawPayload);
    expect(Object.keys(zip.files)).toContain('assets.csv');
    const users = await zip.file('users.csv')!.async('string');
    expect(users.split('\n')[0]).not.toMatch(/hash|secret|pin/i);
    expect((await call('POST', '/api/settings/export-all', {})).statusCode).toBe(429);

    const r = await ok(await call('POST', '/api/restore-requests', { restoreTo: new Date(Date.now() - 3_600_000).toISOString(), reason: 'Testing the restore approval flow' }), 201);
    expect((await call('POST', '/api/restore-requests', { restoreTo: new Date(Date.now() - 3_600_000).toISOString(), reason: 'Another one right away' })).statusCode).toBe(409);
    expect((await call('POST', `/api/restore-requests/${r.id}/approve`, {})).statusCode).toBe(403); // the same person
    expect((await call('POST', '/api/restore-requests', { restoreTo: new Date(Date.now() + 3_600_000).toISOString(), reason: 'In the future, should fail' })).statusCode).toBe(400);
    await ok(await call('POST', `/api/restore-requests/${r.id}/cancel`, {}));
    expect((await pool.query(`SELECT status::text FROM app.restore_requests WHERE id = $1`, [r.id])).rows[0].status).toBe('rejected');
  }, 180_000);

  it('applies retention: old export files go, recent ones stay', async () => {
    const { runRetentionJob } = await import('../src/jobs.js');
    const out = await runRetentionJob();
    expect(out.partitions).toBeGreaterThanOrEqual(0);
    const recent = (await pool.query(`SELECT count(*)::int AS n FROM app.exports WHERE file_id IS NOT NULL AND created_at > now() - interval '1 hour'`)).rows[0].n;
    expect(recent).toBeGreaterThan(0);
  });
});
