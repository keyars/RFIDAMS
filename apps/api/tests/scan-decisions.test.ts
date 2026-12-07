import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';
import { signHandheldCalls } from './handheld-helpers.js';

/** Every decision a counter can make on the handheld, sent to the real server and then approved by a reviewer: what happens to the register. */
const jar = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return arr.map((l) => String(l).split(';')[0]).filter((p) => !p.endsWith('=')).join('; ');
};
const login = async (app: FastifyInstance, a: (typeof DEV_ACCOUNTS)[number]) => {
  const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: a.email, password: DEV_PASSWORD } });
  const r2 = await app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { cookie: jar(r1) }, payload: { code: generateTotpCode(a.totpSecret!) } });
  return jar(r2);
};
const newEpc = () => `E2${randomBytes(11).toString('hex').toUpperCase()}`;

describe('audit decisions reach the register after approval', () => {
  let app: FastifyInstance;
  let restore: () => Promise<void>;
  let sara = '', omar = '', deviceId = '', branchId = '';
  let here = '', other = '';
  const rooms: string[] = [];
  const assets: Record<string, { id: string; epc: string | null }> = {};
  const made: string[] = [];
  const unknownEpcs: string[] = [];

  const hh = () => ({ cookie: sara, 'x-device-id': deviceId });
  const post = (url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, payload: payload as object, headers: hh() });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restore = signHandheldCalls(app);
    sara = await login(app, DEV_ACCOUNTS[0]);
    omar = await login(app, DEV_ACCOUNTS[1]);
    const lk = (await app.inject({ method: 'GET', url: '/api/assets/lookups', headers: { cookie: sara } })).json();
    const dxb = lk.branches.find((b: { code: string }) => b.code === 'DXB');
    branchId = dxb.id;
    const root = lk.locations.find((l: { branchId: string; path: string }) => l.branchId === dxb.id && !l.path.includes('.'));
    const room = async (label: string) => {
      const code = `DEC${label}-${Date.now().toString(36).toUpperCase()}`;
      const r = await app.inject({ method: 'POST', url: '/api/locations', headers: { cookie: sara }, payload: { parentId: root.id, type: 'room', code, name: `Decision test ${code}`, createTag: false } });
      expect(r.statusCode).toBe(201);
      rooms.push(r.json().location.id);
      return r.json().location.id as string;
    };
    here = await room('H'); other = await room('O');
    deviceId = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' AND branch_id = $1 ORDER BY name LIMIT 1`, [branchId])).rows[0].id;
    await pool.query(`UPDATE app.devices SET settings_override = settings_override - 'allowedBranchIds' WHERE id = $1`, [deviceId]);
    const mk = async (name: string, locationId: string, tagged: boolean) => {
      const r = await app.inject({ method: 'POST', url: '/api/assets', headers: { cookie: sara }, payload: { name, categoryId: lk.categories[0].id, branchId, locationId, quantity: 1 } });
      expect(r.statusCode).toBe(201);
      const id = (r.json().created as Array<{ id: string }>)[0].id;
      made.push(id);
      let epc: string | null = null;
      if (tagged) { epc = newEpc(); expect((await post('/api/handheld/tags/bind', { assetId: id, epc, method: 'scan_to_bind' })).statusCode).toBe(201); }
      return { id, epc };
    };
    assets.found = await mk('Dec found', here, true);
    assets.missing = await mk('Dec missing', here, true);
    assets.moveHere = await mk('Dec misplaced move', other, true);
    assets.flag = await mk('Dec misplaced flag', other, true);
    assets.lostFound = await mk('Dec lost found elsewhere-home', other, true);
    assets.lostStay = await mk('Dec lost found at home', other, true);
    assets.untagged = await mk('Dec untagged', here, false);
    for (const k of ['lostFound', 'lostStay']) {
      await pool.query(`UPDATE app.assets SET status = 'missing' WHERE id = $1`, [assets[k].id]);
      await pool.query(`INSERT INTO app.missing_cases (company_id, asset_id, missing_since, status) SELECT company_id, id, now() - interval '30 days', 'missing' FROM app.assets WHERE id = $1`, [assets[k].id]);
    }
  }, 120_000);

  afterAll(async () => {
    await pool.query(`DELETE FROM app.missing_cases WHERE asset_id = ANY($1::uuid[])`, [made]).catch(() => {});
    await pool.query(`DELETE FROM app.asset_tags WHERE asset_id = ANY($1::uuid[])`, [made]).catch(() => {});
    await pool.query(`UPDATE app.assets SET is_active = false, status = 'in_use', tag_state = 'not_tagged', current_epc = NULL, custom = custom || '{"_softDelete":{"reason":"decisions test cleanup"}}'::jsonb WHERE id = ANY($1::uuid[])`, [made]).catch(() => {});
    await pool.query(`DELETE FROM app.unknown_tags WHERE epc = ANY($1)`, [unknownEpcs]).catch(() => {});
    await pool.query(`UPDATE app.locations SET is_active = false WHERE id = ANY($1::uuid[])`, [rooms]).catch(() => {});
    await restore();
    await app.close();
  });

  it('sends every kind of decision, refuses a wrong one, and after approval the register matches the decisions', async () => {
    const strangerLinked = newEpc(), strangerIgnored = newEpc(), strangerReported = newEpc();
    unknownEpcs.push(strangerLinked, strangerIgnored, strangerReported);
    const start = await post('/api/handheld/audit-sessions', { clientSessionId: randomUUID(), locationId: here });
    const id = start.json().id as string;
    const reads = [assets.found, assets.moveHere, assets.flag, assets.lostFound, assets.lostStay].map((a) => ({ epc: a.epc!, rssi: -55 })).concat([strangerLinked, strangerIgnored, strangerReported].map((e) => ({ epc: e, rssi: -60 })));
    expect((await post(`/api/handheld/audit-sessions/${id}/reads`, { reads })).statusCode).toBe(200);
    const fin = await post(`/api/handheld/audit-sessions/${id}/finish`, { durationSeconds: 128 });
    expect(fin.json().report).toMatchObject({ found: 1, missing: 2, misplaced: 2, unknown: 3, foundFromLost: 2 }); // missing: Dec missing and Dec untagged
    expect((await pool.query(`SELECT duration_seconds FROM app.scan_sessions WHERE id = $1`, [id])).rows[0].duration_seconds).toBe(128);

    const rows = (await app.inject({ method: 'GET', url: `/api/handheld/audit-sessions/${id}/results`, headers: hh() })).json().rows as Array<{ id: string; result: string; asset_id: string | null; epc: string | null; asset_code: string | null; asset_name: string | null }>;
    const row = (k: string) => rows.find((r) => r.asset_id === assets[k]?.id)!;
    const unk = (e: string) => rows.find((r) => r.epc === e)!;
    expect(row('missing')).toMatchObject({ result: 'missing', asset_name: 'Dec missing' });
    expect(row('missing').asset_code).toBeTruthy();

    // Wrong decisions are refused by the database rules: nothing is half applied
    const bad = await post(`/api/handheld/audit-sessions/${id}/resolve`, { items: [{ resultId: row('missing').id, action: 'marked_found' }] });
    expect(bad.statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${id}/confirm`, headers: hh(), payload: {} })).statusCode).toBe(409);

    // A linked tag needs the tag on the asset first (the phone does this before resolving)
    expect((await post('/api/handheld/tags/bind', { assetId: assets.untagged.id, epc: strangerLinked, method: 'scan_to_bind', scanSessionId: id })).statusCode).toBe(201);
    const items = [
      { resultId: row('missing').id, action: 'confirmed_missing' },
      { resultId: (rows.find((r) => r.result === 'missing' && r.asset_id === assets.untagged.id))!.id, action: 'confirmed_missing' },
      { resultId: row('moveHere').id, action: 'department_changed', actionLocationId: here },
      { resultId: row('flag').id, action: 'flagged_to_return' },
      { resultId: row('lostFound').id, action: 'marked_found', actionLocationId: here },
      { resultId: row('lostStay').id, action: 'marked_found', actionLocationId: other },
      { resultId: unk(strangerLinked).id, action: 'linked_existing_asset', linkedAssetId: assets.untagged.id },
      { resultId: unk(strangerIgnored).id, action: 'ignored' },
      { resultId: unk(strangerReported).id, action: 'reported', note: 'Seen near the dock door' },
    ];
    const res = await post(`/api/handheld/audit-sessions/${id}/resolve`, { items });
    expect(res.statusCode).toBe(200);
    expect(res.json().pendingDecisions).toBe(0);
    // Sending the same decisions again changes nothing
    expect((await post(`/api/handheld/audit-sessions/${id}/resolve`, { items })).json().pendingDecisions).toBe(0);

    const u = (e: string) => pool.query(`SELECT status, note FROM app.unknown_tags WHERE epc = $1`, [e]).then((r) => r.rows[0]);
    expect(await u(strangerIgnored)).toMatchObject({ status: 'ignored' });
    expect(await u(strangerReported)).toMatchObject({ status: 'open', note: 'Seen near the dock door' });
    expect(await u(strangerLinked)).toMatchObject({ status: 'bound' });
    expect((await pool.query(`SELECT action_note FROM app.audit_results WHERE id = $1`, [unk(strangerReported).id])).rows[0].action_note).toBe('Seen near the dock door');

    const conf = await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${id}/confirm`, headers: hh(), payload: { note: 'all decided' } });
    expect(conf.statusCode).toBe(200);
    expect(conf.json().status).toBe('submitted');
    // Before approval the register has not changed
    const loc = async (k: string) => (await pool.query<{ location_id: string }>(`SELECT location_id FROM app.assets WHERE id = $1`, [assets[k].id])).rows[0].location_id;
    expect(await loc('moveHere')).toBe(other);

    expect((await app.inject({ method: 'POST', url: `/api/audits/sessions/${id}/approve`, headers: { cookie: sara }, payload: {} })).statusCode).toBe(403); // the counter cannot approve
    const ok = await app.inject({ method: 'POST', url: `/api/audits/sessions/${id}/approve`, headers: { cookie: omar }, payload: { comment: 'Checked every decision' } });
    expect(ok.statusCode).toBe(200);

    expect(await loc('moveHere')).toBe(here);          // department changed here: moved
    expect(await loc('flag')).toBe(other);             // flagged to return: stays at home
    expect(await loc('lostFound')).toBe(here);         // found with another department: moved there
    expect(await loc('lostStay')).toBe(other);         // found at its own home: not moved
    expect(await loc('found')).toBe(here);
    expect((await pool.query(`SELECT 1 FROM app.missing_cases WHERE asset_id = $1 AND status = 'missing'`, [assets.missing.id])).rowCount).toBe(1);
    expect((await pool.query<{ tag_state: string }>(`SELECT tag_state FROM app.assets WHERE id = $1`, [assets.untagged.id])).rows[0].tag_state).toBe('tagged');
    expect((await pool.query(`SELECT 1 FROM app.asset_history WHERE asset_id = $1 AND event_type = 'tag_bound'`, [assets.untagged.id])).rowCount).toBeGreaterThanOrEqual(1);
    expect((await pool.query(`SELECT status FROM app.scan_sessions WHERE id = $1`, [id])).rows[0].status).toBe('approved');
  }, 120_000);
});
