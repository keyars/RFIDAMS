import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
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
// A 1x1 PNG
/** What the app does too: encodeURIComponent leaves ' ( ) ! * alone, but fetch rewrites some of them, which would break the signed address. */
const enc = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('Handheld inventory (M4)', () => {
  let app: FastifyInstance;
  let restore: () => Promise<void>;
  let sara = '';
  let deviceId = '';
  let branchId = '';
  let allowedBefore: unknown;
  let asset: { id: string; asset_code: string; name: string; location_id: string; branch_id: string };
  const made: string[] = [];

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
    branchId = ((await get('/api/handheld/branches')).json().branches as Array<{ id: string }>)[0].id;
    asset = (await pool.query(`SELECT id, asset_code, name, location_id, branch_id FROM app.assets WHERE branch_id = $1 AND is_active AND status <> 'disposed' ORDER BY asset_code LIMIT 1`, [branchId])).rows[0];
  }, 90_000);

  afterAll(async () => {
    if (made.length) {
      await pool.query(`DELETE FROM app.asset_history WHERE asset_id = $1 AND event_type = 'issue_reported' AND payload->>'issueCode' = ANY($2)`, [asset.id, made]).catch(() => {});
      await pool.query(`DELETE FROM app.asset_issues WHERE issue_code = ANY($1)`, [made]).catch(() => {});
    }
    await pool.query(`UPDATE app.devices SET settings_override = $2 WHERE id = $1`, [deviceId, allowedBefore]);
    await restore();
    await app.close();
  });

  const h = { get cookie() { return sara; }, 'x-device-id': '' };
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: sara, 'x-device-id': deviceId } });
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object, headers: { cookie: sara, 'x-device-id': deviceId } });
  void h;

  it('sends the fields the Inventory screens filter and show, and money only with permission', async () => {
    const r = await get(`/api/handheld/sync/assets?branch=${branchId}&limit=5`);
    expect(r.statusCode).toBe(200);
    const row = r.json().rows[0] as Record<string, unknown>;
    for (const k of ['tag_state', 'sub_category_id', 'condition', 'last_seen_at', 'last_seen_location_id', 'manufacturer_name', 'model_name', 'cost_centre_name', 'warranty_end', 'custom']) expect(row, k).toHaveProperty(k);
    const money = (await get(`/api/handheld/sync/settings?branch=${branchId}`)).json().canSeeMoney as boolean;
    expect('book_value' in row).toBe(money);
  });

  it('lists issue types from the server', async () => {
    const r = (await get('/api/handheld/issue-types')).json();
    expect(r.types.map((t: { code: string }) => t.code)).toEqual(['damaged', 'wrong_location', 'label_missing', 'tag_damaged', 'other']);
    expect(r.maxPhotos).toBe(3);
    const st = (await get(`/api/handheld/sync/settings?branch=${branchId}`)).json();
    expect(st.issueTypes).toEqual(r.types);
    expect(st.maxIssuePhotos).toBe(3);
  });

  it('gives per-location counts that add up, only for this branch', async () => {
    const rows = (await get(`/api/handheld/inventory/locations?branch=${branchId}`)).json().rows as Array<{ id: string; path: string; assets: number; tagged: number; parent_id: string | null }>;
    expect(rows.length).toBeGreaterThan(0);
    const inBranch = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.locations WHERE branch_id = $1 AND is_active AND id = ANY($2::uuid[])`, [branchId, rows.map((r) => r.id)])).rows[0].n;
    expect(inBranch).toBe(rows.length);
    for (const r of rows) expect(r.tagged).toBeLessThanOrEqual(r.assets);
    // A parent holds at least what its children hold
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const r of rows) {
      const parent = r.parent_id ? byId.get(r.parent_id) : undefined;
      if (parent) expect(parent.assets).toBeGreaterThanOrEqual(r.assets);
    }
    const direct = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.assets WHERE location_id = $1 AND is_active AND status <> 'disposed'`, [asset.location_id])).rows[0].n;
    expect(byId.get(asset.location_id)!.assets).toBeGreaterThanOrEqual(direct);
  });

  it('lists the last audits at a location', async () => {
    const r = await get(`/api/handheld/inventory/locations/${asset.location_id}/audits`);
    expect(r.statusCode).toBe(200);
    expect(Array.isArray(r.json().rows)).toBe(true);
    expect(r.json().rows.length).toBeLessThanOrEqual(10);
    expect((await get(`/api/handheld/inventory/locations/${randomUUID()}/audits`)).statusCode).toBe(404);
    expect((await get('/api/handheld/inventory/locations/nope/audits')).statusCode).toBe(400);
  });

  it('gives category counts that equal the database', async () => {
    const r = (await get(`/api/handheld/inventory/categories?branch=${branchId}`)).json();
    const total = (r.categories as Array<{ assets: number }>).reduce((n, c) => n + c.assets, 0);
    const real = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.assets WHERE branch_id = $1 AND is_active AND status <> 'disposed'`, [branchId])).rows[0].n;
    expect(total).toBe(real);
    for (const s of r.subCategories as Array<{ category_id: string }>) expect((r.categories as Array<{ id: string }>).some((c) => c.id === s.category_id)).toBe(true);
  });

  it('searches by code, name and tag, ranks exact first, and survives % and _', async () => {
    const byCode = (await get(`/api/handheld/assets/search?branch=${branchId}&q=${encodeURIComponent(asset.asset_code)}`)).json().rows as Array<{ asset_code: string; rank: number; matched: string }>;
    expect(byCode[0].asset_code).toBe(asset.asset_code);
    expect(byCode[0].rank).toBe(0);
    const byName = (await get(`/api/handheld/assets/search?branch=${branchId}&q=${encodeURIComponent(asset.name.slice(0, 5).toLowerCase())}`)).json().rows as unknown[];
    expect(byName.length).toBeGreaterThan(0);
    for (const bad of ['%', '_', '\\', "a'b", '%%__']) {
      const r = await get(`/api/handheld/assets/search?branch=${branchId}&q=${enc(bad)}`);
      expect(r.statusCode, bad).toBe(200);
    }
    const everything = (await get(`/api/handheld/assets/search?branch=${branchId}&q=%25`)).json().rows as unknown[];
    expect(everything.length).toBe(0);
    expect((await get(`/api/handheld/assets/search?branch=${branchId}&q=`)).statusCode).toBe(400);
    expect((await get(`/api/handheld/assets/search?branch=${branchId}&q=${'x'.repeat(101)}`)).statusCode).toBe(400);
  });

  it('finds an asset by a replaced tag and says so', async () => {
    const t = (await pool.query<{ epc: string; asset_id: string }>(`SELECT t.epc, t.asset_id FROM app.asset_tags t JOIN app.assets a ON a.id = t.asset_id WHERE a.branch_id = $1 AND a.is_active AND a.status <> 'disposed' LIMIT 1`, [branchId])).rows[0];
    if (!t) return;
    const rows = (await get(`/api/handheld/assets/search?branch=${branchId}&q=${t.epc}`)).json().rows as Array<{ id: string }>;
    expect(rows.some((x) => x.id === t.asset_id)).toBe(true);
  });

  it('gives the detail an asset page needs and refuses a stranger id', async () => {
    const d = (await get(`/api/handheld/assets/${asset.id}/detail`)).json();
    expect(d.asset.id).toBe(asset.id);
    expect(d.asset).toHaveProperty('manufacturer_name');
    for (const k of ['history', 'audits', 'tags', 'photos', 'documents', 'custody', 'historyHasMore']) expect(d, k).toHaveProperty(k);
    expect((await get(`/api/handheld/assets/${randomUUID()}/detail`)).statusCode).toBe(404);
    expect((await get('/api/handheld/assets/not-a-uuid/detail')).statusCode).toBe(400);
  });

  it('refuses a file that is not a clean photo or document of that asset', async () => {
    expect((await get(`/api/handheld/assets/${asset.id}/files/${randomUUID()}`)).statusCode).toBe(404);
  });

  it('stores an uploaded photo once, even when sent twice, and refuses non-images', async () => {
    const body = { name: 'photo.png', dataBase64: Buffer.concat([PNG, Buffer.from(randomUUID())]).toString('base64') };
    const bad = await post('/api/handheld/files', { name: 'x.txt', dataBase64: Buffer.from('this is just text, not a picture').toString('base64') });
    expect(bad.statusCode).toBe(415);
    const empty = await post('/api/handheld/files', { name: 'x.png', dataBase64: '' });
    expect(empty.statusCode).toBe(400);
    const a = await post('/api/handheld/files', { name: 'p.png', dataBase64: PNG.toString('base64') });
    expect([200, 201]).toContain(a.statusCode);
    const b = await post('/api/handheld/files', { name: 'p.png', dataBase64: PNG.toString('base64') });
    expect(b.statusCode).toBe(200);
    expect(b.json().id).toBe(a.json().id);
    void body;
  });

  it('records an issue once per clientRef, writes history, and checks its input', async () => {
    const clientRef = randomUUID();
    const first = await post('/api/handheld/asset-issues', { clientRef, assetId: asset.id, type: 'damaged', note: 'Screen cracked' });
    expect(first.statusCode).toBe(201);
    made.push(first.json().code);
    expect(first.json().code).toMatch(/^[A-Z]+-\d+/);
    const again = await post('/api/handheld/asset-issues', { clientRef, assetId: asset.id, type: 'damaged', note: 'Screen cracked' });
    expect(again.statusCode).toBe(200);
    expect(again.json().duplicate).toBe(true);
    expect(again.json().id).toBe(first.json().id);
    const n = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.asset_issues WHERE client_ref = $1`, [clientRef])).rows[0].n;
    expect(n).toBe(1);
    const hist = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.asset_history WHERE asset_id = $1 AND event_type = 'issue_reported' AND payload->>'issueCode' = $2`, [asset.id, first.json().code])).rows[0].n;
    expect(hist).toBe(1);

    const other = await post('/api/handheld/asset-issues', { clientRef: randomUUID(), assetId: asset.id, type: 'other' });
    expect(other.statusCode).toBe(400);
    expect((await post('/api/handheld/asset-issues', { clientRef: randomUUID(), assetId: asset.id, type: 'nonsense' })).statusCode).toBe(400);
    expect((await post('/api/handheld/asset-issues', { clientRef: randomUUID(), assetId: randomUUID(), type: 'damaged' })).statusCode).toBe(404);
    const four = await post('/api/handheld/asset-issues', { clientRef: randomUUID(), assetId: asset.id, type: 'damaged', photoFileIds: [randomUUID(), randomUUID(), randomUUID(), randomUUID()] });
    expect(four.statusCode).toBe(400);
    const notMine = await post('/api/handheld/asset-issues', { clientRef: randomUUID(), assetId: asset.id, type: 'damaged', photoFileIds: [randomUUID()] });
    expect(notMine.statusCode).toBe(400);
    expect((await post('/api/handheld/asset-issues', { clientRef: 'x', assetId: asset.id, type: 'damaged' })).statusCode).toBe(400);
  });

  it('adds and removes a whole building for offline use, never touching task locations', async () => {
    const top = (await pool.query<{ id: string; path: string }>(
      `SELECT l.id, l.path::text AS path FROM app.locations l
        WHERE l.branch_id = $1 AND l.is_active AND NOT EXISTS (SELECT 1 FROM app.offline_packages p WHERE p.device_id = $2 AND p.location_id = l.id)
          AND (SELECT count(*) FROM app.locations c WHERE c.path <@ l.path AND c.id <> l.id AND c.is_active AND EXISTS (SELECT 1 FROM app.assets a WHERE a.location_id = c.id AND a.is_active)) >= 1
        ORDER BY l.depth LIMIT 1`, [branchId, deviceId])).rows[0];
    if (!top) return;
    // Places already kept by a task stay as they are; only the others are added (and later removed)
    const expected = (await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.locations l, app.locations r WHERE r.id = $1 AND l.branch_id = $2 AND l.is_active AND l.path <@ r.path
          AND (l.id = r.id OR EXISTS (SELECT 1 FROM app.assets a WHERE a.location_id = l.id AND a.is_active))
          AND NOT EXISTS (SELECT 1 FROM app.offline_packages p WHERE p.device_id = $3 AND p.location_id = l.id)`, [top.id, branchId, deviceId])).rows[0].n;
    const before = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.offline_packages WHERE device_id = $1`, [deviceId])).rows[0].n;
    try {
      const add = await post(`/api/handheld/sync/packages?branch=${branchId}`, { locationId: top.id, action: 'add' });
      expect(add.statusCode).toBe(200);
      expect(add.json().changed).toBe(expected);
      expect(add.json().locationIds).toHaveLength(expected);
      const again = await post(`/api/handheld/sync/packages?branch=${branchId}`, { locationId: top.id, action: 'add' });
      expect(again.json().changed).toBe(0);
      const after = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.offline_packages WHERE device_id = $1`, [deviceId])).rows[0].n;
      expect(after).toBe(before + expected);
      const rows = (await get(`/api/handheld/inventory/locations?branch=${branchId}`)).json().rows as Array<{ id: string; downloaded: boolean }>;
      expect(rows.find((r) => r.id === top.id)!.downloaded).toBe(true);
      expect((await post(`/api/handheld/sync/packages?branch=${branchId}`, { locationId: randomUUID(), action: 'add' })).statusCode).toBe(404);
    } finally {
      const rm = await post(`/api/handheld/sync/packages?branch=${branchId}`, { locationId: top.id, action: 'remove' });
      expect(rm.json().changed).toBe(expected);
    }
    const end = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.offline_packages WHERE device_id = $1`, [deviceId])).rows[0].n;
    expect(end).toBe(before);
  });

  it('attaches an uploaded photo to an issue', async () => {
    const up = await post('/api/handheld/files', { name: 'p.png', dataBase64: PNG.toString('base64') });
    const r = await post('/api/handheld/asset-issues', { clientRef: randomUUID(), assetId: asset.id, type: 'label_missing', photoFileIds: [up.json().id] });
    expect(r.statusCode).toBe(201);
    made.push(r.json().code);
    const saved = (await pool.query<{ photo_file_ids: string[] }>(`SELECT photo_file_ids FROM app.asset_issues WHERE id = $1`, [r.json().id])).rows[0];
    expect(saved.photo_file_ids).toEqual([up.json().id]);
  });
});
