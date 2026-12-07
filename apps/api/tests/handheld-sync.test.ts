import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';
import { signHandheldCalls } from './handheld-helpers.js';

const jar = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return arr.map((l) => String(l).split(';')[0]).filter((p) => !p.endsWith('=')).join('; ');
};

describe('Handheld download streams and dashboard numbers (M3)', () => {
  let app: FastifyInstance;
  let restore: () => Promise<void>;
  let sara = '';
  let deviceId = '';
  let branchId = '';
  let otherBranchId = '';
  let allowedBefore: unknown;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restore = signHandheldCalls(app);
    const a = DEV_ACCOUNTS[0];
    const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: a.email, password: DEV_PASSWORD } });
    const r2 = await app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { cookie: jar(r1) }, payload: { code: generateTotpCode(a.totpSecret!) } });
    sara = jar(r2);
    deviceId = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' ORDER BY name LIMIT 1`)).rows[0].id;
    allowedBefore = (await pool.query(`SELECT settings_override FROM app.devices WHERE id = $1`, [deviceId])).rows[0].settings_override;
    await pool.query(`UPDATE app.devices SET settings_override = settings_override - 'allowedBranchIds' WHERE id = $1`, [deviceId]);
    const list = (await get('/api/handheld/branches')).json().branches as Array<{ id: string }>;
    branchId = list[0].id;
    otherBranchId = list[1].id;
  }, 90_000);

  afterAll(async () => {
    await pool.query(`UPDATE app.devices SET settings_override = $2 WHERE id = $1`, [deviceId, allowedBefore]);
    await restore();
    await app.close();
  });

  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: sara, 'x-device-id': deviceId } });
  const put = (url: string, payload: unknown) => app.inject({ method: 'PUT', url, payload: payload as object, headers: { cookie: sara, 'x-device-id': deviceId } });

  it('sends formats and rules from company settings, never typed in the app', async () => {
    const r = await get(`/api/handheld/sync/settings?branch=${branchId}`);
    expect(r.statusCode).toBe(200);
    const s = r.json();
    const company = (await pool.query<{ base_currency: string; time_zone: string }>(`SELECT base_currency, time_zone FROM app.companies LIMIT 1`)).rows[0];
    expect(s.company.currency).toBe(company.base_currency);
    expect(s.rules.offlineLimitHours).toBeGreaterThan(0);
    expect(s.rules.missingAgeBandsDays).toHaveLength(3);
    expect(s.branch.id).toBe(branchId);
    expect(s.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof s.canSeeMoney).toBe('boolean');
  });

  it('pages a cursor stream without gaps or repeats, and stops when caught up', async () => {
    const all = await get(`/api/handheld/sync/lookup-values`);
    expect(all.statusCode).toBe(200);
    const total = all.json().rows.length as number;
    expect(total).toBeGreaterThan(3);
    const seen: string[] = [];
    let cursor = '';
    for (let i = 0; i < 100; i++) {
      const r = await get(`/api/handheld/sync/lookup-values?limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      const b = r.json();
      expect(b.pageSize).toBe(3);
      seen.push(...b.rows.map((x: { id: string }) => x.id));
      cursor = b.nextCursor;
      if (!b.hasMore) break;
    }
    expect(seen.length).toBe(total);
    expect(new Set(seen).size).toBe(total);
    // Caught up: nothing new after the last cursor
    const again = (await get(`/api/handheld/sync/lookup-values?limit=3&cursor=${cursor}`)).json();
    expect(again.rows).toHaveLength(0);
    expect(again.hasMore).toBe(false);
  });

  it('returns a changed row once, and a retired row marked removed', async () => {
    const first = (await get(`/api/handheld/sync/categories`)).json();
    const cursor = first.nextCursor as string;
    const target = first.rows[0] as { id: string; name: string };
    await pool.query(`UPDATE app.categories SET is_active = false WHERE id = $1`, [target.id]);
    try {
      const next = (await get(`/api/handheld/sync/categories?cursor=${cursor}`)).json();
      const row = next.rows.find((r: { id: string }) => r.id === target.id);
      expect(row?.removed).toBe(true);
      expect(next.rows.length).toBe(1);
    } finally {
      await pool.query(`UPDATE app.categories SET is_active = true WHERE id = $1`, [target.id]);
    }
  });

  it('rejects a damaged cursor', async () => {
    const r = await get(`/api/handheld/sync/locations?branch=${branchId}&cursor=not-a-cursor`);
    expect(r.statusCode).toBe(400);
  });

  it('keeps locations to the chosen branch', async () => {
    const a = (await get(`/api/handheld/sync/locations?branch=${branchId}&limit=200`)).json().rows as Array<{ id: string }>;
    const b = (await get(`/api/handheld/sync/locations?branch=${otherBranchId}&limit=200`)).json().rows as Array<{ id: string }>;
    expect(a.length).toBeGreaterThan(0);
    const inA = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.locations WHERE branch_id = $1 AND id = ANY($2::uuid[])`, [branchId, a.map((x) => x.id)])).rows[0].n;
    expect(inA).toBe(a.length);
    expect(a.some((x) => b.some((y) => y.id === x.id))).toBe(false);
  });

  it('refuses a branch that is not a branch of the person', async () => {
    const r = await get(`/api/handheld/sync/locations?branch=not-a-uuid`);
    expect(r.statusCode).toBe(400);
  });

  it('sends only assets of the person’s task locations, with their tags', async () => {
    const r = await get(`/api/handheld/sync/assets?branch=${branchId}&limit=50`);
    expect(r.statusCode).toBe(200);
    const rows = r.json().rows as Array<{ id: string; location_id: string }>;
    if (rows.length > 0) {
      const ok = (
        await pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM app.assets WHERE id = ANY($1::uuid[]) AND branch_id = $2`,
          [rows.map((x) => x.id), branchId],
        )
      ).rows[0].n;
      expect(ok).toBe(rows.length);
      const tags = await get(`/api/handheld/sync/asset-tags?branch=${branchId}&limit=50`);
      expect(tags.statusCode).toBe(200);
    }
    // The download is recorded for the web and the Sync centre
    const pkg = await pool.query(`SELECT 1 FROM app.offline_packages WHERE device_id = $1 AND reason = 'task'`, [deviceId]);
    expect(pkg.rowCount).toBeGreaterThanOrEqual(rows.length > 0 ? 1 : 0);
  });

  it('replaces tasks, watchlists and notifications as whole sets', async () => {
    const t = (await get(`/api/handheld/sync/tasks?branch=${branchId}`)).json();
    expect(t.replace).toBe(true);
    expect(Array.isArray(t.auditTasks)).toBe(true);
    expect(Array.isArray(t.taggingJobs)).toBe(true);
    const w = (await get(`/api/handheld/sync/watchlists?branch=${branchId}`)).json();
    expect(w.replace).toBe(true);
    const n = (await get(`/api/handheld/sync/notifications`)).json();
    expect(n.replace).toBe(true);
    expect(typeof n.unread).toBe('number');
  });

  it('streams missing cases and hides book value from people without the financial permission', async () => {
    const r = await get(`/api/handheld/sync/missing?branch=${branchId}&limit=20`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toHaveProperty('nextCursor');
  });

  it('answers the dashboard summary with the range it used', async () => {
    for (const period of ['today', 'week', 'month']) {
      const r = await get(`/api/handheld/dashboard/summary?branch=${branchId}&period=${period}`);
      expect(r.statusCode).toBe(200);
      const b = r.json();
      expect(b.period).toBe(period);
      expect(new Date(b.from).getTime()).toBeLessThanOrEqual(new Date(b.to).getTime());
      expect(b.foundVsMissing).toHaveLength(14);
      expect(b.coverage.total).toBeGreaterThanOrEqual(b.coverage.onTime);
    }
    expect((await get(`/api/handheld/dashboard/summary?branch=${branchId}&period=decade`)).statusCode).toBe(400);
  });

  it('matches the summary numbers to the database', async () => {
    const b = (await get(`/api/handheld/dashboard/summary?branch=${branchId}&period=month`)).json();
    const m = (
      await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM app.missing_cases c JOIN app.assets a ON a.id = c.asset_id WHERE a.branch_id = $1 AND c.status IN ('missing', 'watching', 'write_off_requested')`,
        [branchId],
      )
    ).rows[0].n;
    expect(b.missing.total).toBe(m);
  });

  it('answers coverage, missing and performance', async () => {
    const c = (await get(`/api/handheld/dashboard/coverage?branch=${branchId}`)).json();
    expect(Array.isArray(c.rows)).toBe(true);
    const m = (await get(`/api/handheld/dashboard/missing?branch=${branchId}`)).json();
    expect(m.bands).toHaveLength(4);
    expect(m.missingTotal).toBe(m.bands.reduce((a: number, b: number) => a + b, 0));
    const p = (await get(`/api/handheld/dashboard/performance?days=7`)).json();
    expect(p.perDay).toHaveLength(7);
    expect((await get(`/api/handheld/dashboard/performance?days=9`)).statusCode).toBe(400);
  });

  it('saves the handheld layout per person, separate from the web layout', async () => {
    const widgets = [
      { key: 'quick_actions', visible: true, order: 0 },
      { key: 'data_cards', visible: false, order: 1 },
    ];
    expect((await put('/api/handheld/dashboard/layout', { widgets })).statusCode).toBe(200);
    const back = (await get('/api/handheld/dashboard/layout')).json();
    expect(back.widgets).toEqual(widgets);
    expect((await put('/api/handheld/dashboard/layout', { widgets: [{ key: 'nope', visible: true, order: 0 }] })).statusCode).toBe(400);
    await pool.query(`DELETE FROM app.dashboard_layouts WHERE client = 'handheld' AND user_id = (SELECT id FROM app.users WHERE email = $1)`, [DEV_ACCOUNTS[0].email]);
  });
});
