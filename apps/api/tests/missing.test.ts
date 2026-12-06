import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool, withTenantContext } from '../src/db.js';
import { openCases } from '../src/lib/missing-engine.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';
import { signHandheldCalls } from './handheld-helpers.js';

function cookies(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return arr.map((l) => String(l).split(';')[0]).filter((p) => !p.endsWith('=')).join('; ');
}

async function login(app: FastifyInstance, index: number) {
  const acc = DEV_ACCOUNTS[index];
  const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: acc.email, password: DEV_PASSWORD } });
  expect(r1.statusCode).toBe(200);
  const r2 = await app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { cookie: cookies(r1) }, payload: { code: generateTotpCode(acc.totpSecret!) } });
  expect(r2.statusCode).toBe(200);
  return cookies(r2);
}

let restoreHandhelds: () => Promise<void>;

describe('RFIDAMS Missing API (sightings, recovery, watchlists, write-off approvals, rules)', () => {
  let app: FastifyInstance;
  let sara = ''; // Company Admin
  let omar = ''; // Branch Manager, Dubai HQ
  let leena = ''; // Finance
  let companyId = '';
  let saraId = '';
  let dxbDevice = '';
  let dxbRoom = '';
  let auhRoom = '';
  let categoryId = '';
  const assetIds: string[] = [];
  const locationIds: string[] = [];
  const watchlistIds: string[] = [];

  const get = (url: string, cookie = sara) => app.inject({ method: 'GET', url, headers: { cookie } });
  const post = (url: string, payload: unknown, cookie = sara) => app.inject({ method: 'POST', url, headers: { cookie }, payload: payload as object });
  const hh = (url: string, payload?: unknown) => app.inject({ method: payload ? 'POST' : 'GET', url, headers: { cookie: sara, 'x-device-id': dxbDevice }, payload: payload as object });

  async function makeRoom(branchCode: string) {
    const lk = (await get('/api/assets/lookups')).json();
    const branch = lk.branches.find((b: { code: string }) => b.code === branchCode);
    const root = lk.locations.find((l: { branchId: string; path: string }) => l.branchId === branch.id && !l.path.includes('.'));
    const code = `MIS${branchCode}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const r = await post('/api/locations', { parentId: root.id, type: 'room', code, name: `Missing test ${code}`, createTag: false });
    expect(r.statusCode).toBe(201);
    locationIds.push(r.json().location.id);
    categoryId = lk.categories[0].id;
    return { id: r.json().location.id as string, branchId: branch.id as string };
  }

  /** A tagged asset with an open missing case. */
  async function missingAsset(branchCode: 'DXB' | 'AUH', opts: { status?: string; since?: Date } = {}) {
    const lk = (await get('/api/assets/lookups')).json();
    const branch = lk.branches.find((b: { code: string }) => b.code === branchCode);
    const locationId = branchCode === 'DXB' ? dxbRoom : auhRoom;
    const r = await post('/api/assets', { name: 'Missing test asset', categoryId, branchId: branch.id, locationId, quantity: 1, cost: 1000, status: opts.status ?? 'in_use' });
    expect(r.statusCode).toBe(201);
    const id = r.json().created[0].id as string;
    assetIds.push(id);
    const epc = `E2801160600B${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
    const device = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' AND branch_id = $1 ORDER BY name LIMIT 1`, [branch.id])).rows[0].id;
    const bind = await app.inject({ method: 'POST', url: '/api/handheld/tags/bind', headers: { cookie: sara, 'x-device-id': device }, payload: { assetId: id, epc, method: 'scan_to_bind' } });
    expect(bind.statusCode).toBe(201);
    await withTenantContext({ companyId, userId: saraId, scopeAll: true }, (client) =>
      openCases(client, { companyId, userId: saraId }, [id], { sessionId: null, at: opts.since ?? new Date(Date.now() - 3 * 86_400_000), createdBy: saraId }),
    );
    const caseId = (await pool.query<{ id: string }>(`SELECT id FROM app.missing_cases WHERE asset_id = $1 AND status = 'missing'`, [id])).rows[0].id;
    return { id, epc, caseId };
  }

  const state = async (assetId: string) =>
    (
      await pool.query<{ asset: string; missing_since: Date | null; status: string; method: string | null }>(
        `SELECT a.status AS asset, a.missing_since, mc.status::text AS status, mc.recovered_method::text AS method
           FROM app.assets a JOIN app.missing_cases mc ON mc.asset_id = a.id WHERE a.id = $1 ORDER BY mc.created_at DESC LIMIT 1`,
        [assetId],
      )
    ).rows[0];

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restoreHandhelds = signHandheldCalls(app);
    sara = await login(app, 0);
    omar = await login(app, 1);
    leena = await login(app, 2);
    const u = (await pool.query<{ id: string; company_id: string }>(`SELECT id, company_id FROM app.users WHERE email = $1`, [DEV_ACCOUNTS[0].email])).rows[0];
    saraId = u.id;
    companyId = u.company_id;
    const dxb = await makeRoom('DXB');
    dxbRoom = dxb.id;
    auhRoom = (await makeRoom('AUH')).id;
    dxbDevice = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' AND branch_id = $1 ORDER BY name LIMIT 1`, [dxb.branchId])).rows[0].id;
  }, 60_000);

  afterAll(async () => {
    const disposals = (await pool.query<{ id: string }>(`SELECT id FROM app.disposals WHERE asset_ids && $1::uuid[]`, [assetIds])).rows.map((r) => r.id);
    await pool.query(`DELETE FROM app.missing_cases WHERE asset_id = ANY($1::uuid[])`, [assetIds]);
    await pool.query(`DELETE FROM app.approvals WHERE entity_id = ANY($1::uuid[])`, [disposals]);
    await pool.query(`DELETE FROM app.disposals WHERE id = ANY($1::uuid[])`, [disposals]);
    await pool.query(`DELETE FROM app.asset_tags WHERE asset_id = ANY($1::uuid[])`, [assetIds]);
    // Hit history is append-only, so a list with hits stays (stopped)
    await pool.query(`UPDATE app.watchlists SET is_active = false WHERE id = ANY($1::uuid[])`, [watchlistIds]);
    await pool.query(`DELETE FROM app.watchlists w WHERE w.id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM app.watchlist_hits h WHERE h.watchlist_id = w.id)`, [watchlistIds]);
    await pool.query(
      `UPDATE app.assets SET is_active = false, status = 'in_use', missing_since = NULL, disposed_at = NULL, tag_state = 'not_tagged', current_epc = NULL,
              custom = custom || '{"_softDelete":{"reason":"missing.test cleanup"}}'::jsonb WHERE id = ANY($1::uuid[])`,
      [assetIds],
    );
    await pool.query(`UPDATE app.audit_tasks SET status = 'cancelled', cancel_reason = 'test cleanup' WHERE location_id = ANY($1::uuid[]) AND status = 'not_started'`, [locationIds]);
    await pool.query(`UPDATE app.locations SET is_active = false WHERE id = ANY($1::uuid[])`, [locationIds]);
    await restoreHandhelds();
    await app.close();
    await pool.end();
  });

  it('does not let anyone set or clear Missing by hand', async () => {
    const a = await missingAsset('DXB');
    expect((await app.inject({ method: 'PUT', url: `/api/assets/${a.id}`, headers: { cookie: sara }, payload: { status: 'in_use' } })).statusCode).toBe(409);
    expect((await post('/api/assets/bulk-update', { ids: [a.id], status: 'in_store' })).statusCode).toBe(409);
    const lk = (await get('/api/assets/lookups')).json();
    const dxb = lk.branches.find((b: { code: string }) => b.code === 'DXB');
    expect((await post('/api/assets', { name: 'x', categoryId, branchId: dxb.id, locationId: dxbRoom, status: 'missing' })).statusCode).toBe(409);
  }, 60_000);

  it('recovers from a handheld read, restores the previous status and ignores late offline reads', async () => {
    const a = await missingAsset('DXB', { status: 'in_store' });
    expect((await state(a.id)).asset).toBe('missing');

    const old = await hh('/api/handheld/sightings', { reads: [{ epc: a.epc, seenAt: new Date(Date.now() - 10 * 86_400_000).toISOString() }] });
    expect(old.statusCode).toBe(200);
    expect(old.json().recovered).toBe(0);

    const now = await hh('/api/handheld/sightings', { locationId: dxbRoom, source: 'find', reads: [{ epc: a.epc }] });
    expect(now.json().recovered).toBe(1);
    expect(now.json().alerts[0]).toMatchObject({ kind: 'recovered' });
    const s = await state(a.id);
    expect(s).toMatchObject({ asset: 'in_store', status: 'recovered', method: 'lookup_scan', missing_since: null });

    const list = (await get('/api/missing/recovered?pageSize=200')).json();
    expect(list.items.find((x: { assetId: string }) => x.assetId === a.id)).toMatchObject({ how: 'Find', daysMissing: 3 });
  }, 60_000);

  it('recognises an asset from another branch during an audit instead of calling it an unknown tag', async () => {
    const a = await missingAsset('AUH');
    const start = await hh('/api/handheld/audit-sessions', { locationId: dxbRoom, clientSessionId: randomUUID() });
    expect(start.statusCode).toBe(201);
    const sid = start.json().id;
    const reads = await hh(`/api/handheld/audit-sessions/${sid}/reads`, { reads: [{ epc: a.epc }] });
    expect(reads.json().batch).toMatchObject({ found_from_lost: 1, unknown: 0 });
    expect(await state(a.id)).toMatchObject({ status: 'recovered', method: 'audit_scan' });
    await hh(`/api/handheld/audit-sessions/${sid}/abandon`, { reason: 'test' });
  }, 60_000);

  it('runs a filter watchlist: matches itself, one hit per handheld, recovery counted as Watchlist', async () => {
    const a = await missingAsset('DXB');
    const created = await post('/api/missing/watchlists', { name: 'Missing test filter', mode: 'filter', filter: { locationIds: [dxbRoom], minBookValue: 500 }, stopAfterDays: 7 });
    expect(created.statusCode).toBe(201);
    watchlistIds.push(created.json().id);
    expect(created.json().assets).toBeGreaterThanOrEqual(1);

    const pushed = (await hh('/api/handheld/watchlist')).json().items;
    expect(pushed.some((x: { epc: string }) => x.epc === a.epc)).toBe(true);
    const row = (await get(`/api/missing/cases?q=${(await pool.query(`SELECT asset_code FROM app.assets WHERE id=$1`, [a.id])).rows[0].asset_code}`)).json().items[0];
    expect(row.status).toBe('on_watchlist');

    const first = (await hh('/api/handheld/sightings', { locationId: dxbRoom, reads: [{ epc: a.epc }] })).json();
    expect(first.watchlistHits).toBeGreaterThanOrEqual(1);
    expect(first.alerts[0].kind).toBe('watchlist');
    expect(await state(a.id)).toMatchObject({ status: 'recovered', method: 'watchlist_hit' });
    const hits = () => pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.watchlist_hits WHERE watchlist_id = $1 AND asset_id = $2`, [created.json().id, a.id]);
    await hh('/api/handheld/sightings', { reads: [{ epc: a.epc }] });
    expect((await hits()).rows[0].n).toBe(1);

    const card = (await get('/api/missing/watchlists')).json().items.find((x: { id: string }) => x.id === created.json().id);
    expect(card).toMatchObject({ status: 'Active', found: 1 });
    expect((await get('/api/missing/summary')).json().hits.some((h: { assetId: string; recovered: boolean }) => h.assetId === a.id && h.recovered)).toBe(true);
    expect((await post(`/api/missing/watchlists/${created.json().id}/stop`, {})).statusCode).toBe(200);
  }, 60_000);

  it('keeps branch-limited users to their branches and hides book value without permission', async () => {
    const auh = await missingAsset('AUH');
    expect((await post('/api/missing/cases/re-audit', { caseIds: [auh.caseId] }, omar)).statusCode).toBe(409);
    expect((await post('/api/missing/writeoffs', { caseIds: [auh.caseId], reasonCode: 'theft_reported' }, omar)).statusCode).toBe(409);
    const list = (await get('/api/missing/cases?pageSize=200', omar)).json();
    expect(list.items.some((x: { id: string }) => x.id === auh.caseId)).toBe(false);
    expect(list.items.every((x: { bookValue: number | null }) => x.bookValue === null)).toBe(true);
    const lk = (await get('/api/assets/lookups')).json();
    const auhBranch = lk.branches.find((b: { code: string }) => b.code === 'AUH').id;
    expect((await post('/api/missing/watchlists', { name: 'Not mine', mode: 'filter', filter: { branchIds: [auhBranch] } }, omar)).statusCode).toBe(403);
    expect((await post('/api/missing/watchlists', { name: 'x2', mode: 'assets', assetIds: [auh.id] }, omar)).statusCode).toBe(403);
  }, 60_000);

  it('plans a re-audit once per location', async () => {
    const a = await missingAsset('DXB');
    const r = await post('/api/missing/cases/re-audit', { caseIds: [a.caseId] });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ tasksCreated: 1, tasksReused: 0 });
    const again = await post('/api/missing/cases/re-audit', { caseIds: [a.caseId] });
    expect(again.json()).toMatchObject({ tasksCreated: 0, tasksReused: 1 });
    const code = (await pool.query(`SELECT asset_code FROM app.assets WHERE id=$1`, [a.id])).rows[0].asset_code;
    expect((await get(`/api/missing/cases?q=${code}`)).json().items[0].status).toBe('reaudit_planned');
  }, 60_000);

  it('writes an asset off only after two different approvers, then flags it if it is read again', async () => {
    const a = await missingAsset('DXB');
    const preview = (await post('/api/missing/writeoffs/preview', { caseIds: [a.caseId] })).json();
    expect(preview.groups[0].chain).toEqual(['Branch Manager', 'Finance']);
    expect(preview.warnings[0]).toMatch(/fewer than 30 days/);

    const req = await post('/api/missing/writeoffs', { caseIds: [a.caseId], reasonCode: 'theft_reported', note: 'CCTV reviewed' });
    expect(req.statusCode).toBe(201);
    const { id, code, value } = req.json().requests[0];
    expect(code).toMatch(/^WO-\d{4}$/);
    expect(value).toBe(1000);
    expect((await post('/api/missing/writeoffs', { caseIds: [a.caseId], reasonCode: 'theft_reported' })).statusCode).toBe(409);

    const decide = (cookie: string, decision = 'approved', comment?: string) => post(`/api/missing/writeoffs/${id}/decision`, { decision, comment }, cookie);
    expect((await decide(sara)).statusCode).toBe(403); // own request
    expect((await decide(leena)).statusCode).toBe(403); // not Finance's turn
    const step1 = await decide(omar);
    expect(step1.statusCode).toBe(200);
    expect(step1.json().status).toBe('pending_approval');
    expect((await decide(omar)).statusCode).toBe(403);
    const row = (await get('/api/missing/writeoffs', leena)).json().items.find((x: { id: string }) => x.id === id);
    expect(row).toMatchObject({ statusLabel: 'Waiting for Finance', canDecide: true, bookValue: 1000 });
    const step2 = await decide(leena);
    expect(step2.json().status).toBe('completed');
    expect(await state(a.id)).toMatchObject({ asset: 'disposed', status: 'written_off' });

    const seen = (await hh('/api/handheld/sightings', { reads: [{ epc: a.epc }] })).json();
    expect(seen.alerts[0].kind).toBe('written_off');
    expect((await state(a.id)).asset).toBe('disposed');
  }, 60_000);

  it('releases cases on rejection and cancels a request when the asset turns up', async () => {
    const a = await missingAsset('DXB');
    const first = (await post('/api/missing/writeoffs', { caseIds: [a.caseId], reasonCode: 'lost_unrecoverable' })).json().requests[0];
    expect((await post(`/api/missing/writeoffs/${first.id}/decision`, { decision: 'rejected' }, omar)).statusCode).toBe(400);
    expect((await post(`/api/missing/writeoffs/${first.id}/decision`, { decision: 'rejected', comment: 'Search the store again' }, omar)).statusCode).toBe(200);
    expect((await state(a.id)).status).toBe('missing');

    const second = (await post('/api/missing/writeoffs', { caseIds: [a.caseId], reasonCode: 'lost_unrecoverable' })).json().requests[0];
    await hh('/api/handheld/sightings', { reads: [{ epc: a.epc }] });
    const d = await pool.query<{ status: string }>(`SELECT status::text FROM app.disposals WHERE id = $1`, [second.id]);
    expect(d.rows[0].status).toBe('cancelled');
    expect((await state(a.id)).status).toBe('recovered');
    expect((await post(`/api/missing/writeoffs/${second.id}/decision`, { decision: 'approved' }, omar)).statusCode).toBe(409);
  }, 60_000);

  it('recovers by hand with a note, exports CSV, and applies changed rules everywhere', async () => {
    const a = await missingAsset('DXB');
    expect((await post('/api/missing/cases/recover', { caseIds: [a.caseId], note: '' })).statusCode).toBe(400);
    expect((await post('/api/missing/cases/recover', { caseIds: [a.caseId], note: 'Found in the manager office' })).json().recovered).toBe(1);

    const csv = await get('/api/missing/export?tab=recovered');
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('Found in the manager office');

    const before = (await get('/api/missing/options')).json();
    const rules = {
      ageBucketDays: before.settings.ageBucketDays,
      writeoffSuggestAfterDays: before.settings.writeoffSuggestAfterDays,
      defaultWatchDays: before.settings.defaultWatchDays,
      hitDedupeMinutes: before.settings.hitDedupeMinutes,
      liveRefreshSeconds: before.settings.liveRefreshSeconds,
      approvalRoleIds: before.chain.map((c: { roleId: string }) => c.roleId),
    };
    const put = (payload: object, cookie = sara) => app.inject({ method: 'PUT', url: '/api/missing/rules', headers: { cookie }, payload });
    expect((await put(rules, omar)).statusCode).toBe(403);
    try {
      expect((await put({ ...rules, ageBucketDays: [14, 60] })).statusCode).toBe(200);
      const summary = (await get('/api/missing/summary')).json();
      expect(summary.ages.map((x: { key: string }) => x.key)).toEqual(['0-14', '15-60', '60-plus']);
      expect(summary.ages.reduce((s: number, x: { count: number }) => s + x.count, 0)).toBe(summary.kpis.missingNow);
      const dash = (await get('/api/dashboard')).json();
      expect(dash.aging.map((x: { name: string }) => x.name)).toEqual(['0–14 days', '15–60 days', 'Over 60 days']);
      const assets = await get('/api/assets?view=missing&missingAge=15-60');
      expect(assets.statusCode).toBe(200);
    } finally {
      const restored = await put(rules);
      expect(restored.statusCode, restored.body).toBe(200);
    }
  }, 60_000);
});
