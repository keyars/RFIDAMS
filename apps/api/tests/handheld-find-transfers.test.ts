import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';
import { signHandheldCalls } from './handheld-helpers.js';

/** M6 Find missing & Transfers handheld API tests against live PostgreSQL. */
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

describe('RFIDAMS M6 Find missing & Transfers handheld API', () => {
  let app: FastifyInstance;
  let restore: () => Promise<void>;
  let sara = '';
  let dxbId = '';
  let auhId = '';
  let dxbRoom = '';
  let dxbRoom2 = '';
  let auhRoom = '';
  let deviceId = '';
  let catId = '';
  const createdAssets: string[] = [];
  const createdTransfers: string[] = [];
  const createdCases: string[] = [];

  const hh = () => ({ cookie: sara, 'x-device-id': deviceId });
  const hget = (url: string) => app.inject({ method: 'GET', url, headers: hh() });
  const hpost = (url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, payload: payload as object, headers: hh() });
  const wget = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: sara } });
  const wpost = (url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, payload: payload as object, headers: { cookie: sara } });

  const makeAsset = async (suffix: string, branchId = dxbId, locationId = dxbRoom) => {
    const r = await wpost('/api/assets', { name: `FindTrf ${suffix}`, categoryId: catId, branchId, locationId, status: 'in_use' });
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().asset.id as string;
    createdAssets.push(id);
    return { id, code: r.json().asset.assetCode as string };
  };

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restore = signHandheldCalls(app);
    sara = await login(app, DEV_ACCOUNTS[0]);
    const lk = (await wget('/api/assets/lookups')).json();
    dxbId = lk.branches.find((b: { code: string }) => b.code === 'DXB').id;
    auhId = lk.branches.find((b: { code: string }) => b.code !== 'DXB').id;
    catId = lk.categories[0].id;
    const dxbRoot = lk.locations.find((l: { branchId: string; path: string }) => l.branchId === dxbId && !l.path.includes('.'));
    const auhRoot = lk.locations.find((l: { branchId: string; path: string }) => l.branchId === auhId && !l.path.includes('.'));
    const tag = Date.now().toString(36).toUpperCase();
    dxbRoom = (await wpost('/api/locations', { parentId: dxbRoot.id, type: 'room', code: `FT1-${tag}`, name: `FT Room 1 ${tag}`, createTag: false })).json().location.id;
    dxbRoom2 = (await wpost('/api/locations', { parentId: dxbRoot.id, type: 'room', code: `FT2-${tag}`, name: `FT Room 2 ${tag}`, createTag: false })).json().location.id;
    auhRoom = (await wpost('/api/locations', { parentId: auhRoot.id, type: 'room', code: `FT3-${tag}`, name: `FT AUH ${tag}`, createTag: false })).json().location.id;
    deviceId = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' AND branch_id = $1 ORDER BY name LIMIT 1`, [dxbId])).rows[0]!.id;
    await pool.query(`UPDATE app.devices SET settings_override = settings_override - 'allowedBranchIds' WHERE id = $1`, [deviceId]);
  }, 120_000);

  afterAll(async () => {
    if (createdTransfers.length) {
      await pool.query(`DELETE FROM app.transfer_items WHERE transfer_id = ANY($1::uuid[])`, [createdTransfers]).catch(() => {});
      await pool.query(`DELETE FROM app.transfers WHERE id = ANY($1::uuid[])`, [createdTransfers]).catch(() => {});
    }
    if (createdCases.length) {
      await pool.query(`DELETE FROM app.missing_cases WHERE id = ANY($1::uuid[])`, [createdCases]).catch(() => {});
    }
    if (createdAssets.length) {
      await pool.query(`DELETE FROM app.asset_tags WHERE asset_id = ANY($1::uuid[])`, [createdAssets]).catch(() => {});
      await pool.query(`UPDATE app.assets SET is_active = false, status = 'in_use', missing_since = NULL WHERE id = ANY($1::uuid[])`, [createdAssets]).catch(() => {});
    }
    await pool.query(`UPDATE app.locations SET is_active = false WHERE id = ANY($1::uuid[])`, [[dxbRoom, dxbRoom2, auhRoom].filter(Boolean)]).catch(() => {});
    await restore();
    await app.close();
  });

  it('logs a not-found search note and recovers a missing asset with location move, condition, and idempotency', async () => {
    const a = await makeAsset('MISS-1');
    const compId = (await pool.query<{ company_id: string }>(`SELECT company_id FROM app.assets WHERE id = $1`, [a.id])).rows[0]!.company_id;
    await pool.query(`UPDATE app.assets SET status = 'missing', missing_since = now() - interval '5 days' WHERE id = $1`, [a.id]);
    const mc = (await pool.query<{ id: string }>(
      `INSERT INTO app.missing_cases (company_id, asset_id, last_seen_location_id, status, missing_since, previous_status)
       VALUES ($1, $2, $3, 'missing', now() - interval '5 days', 'in_use') RETURNING id`,
      [compId, a.id, dxbRoom],
    )).rows[0]!.id;
    createdCases.push(mc);

    // 1. Not found here note (idempotent on clientOpId)
    const nfOp = randomUUID();
    const nf1 = await hpost(`/api/handheld/missing/${a.id}/not-found`, { locationId: dxbRoom, note: 'Checked all shelves', clientOpId: nfOp });
    expect(nf1.statusCode, nf1.body).toBe(200);
    expect(nf1.json()).toMatchObject({ ok: true, assetId: a.id });
    const nf2 = await hpost(`/api/handheld/missing/${a.id}/not-found`, { locationId: dxbRoom, note: 'Checked all shelves', clientOpId: nfOp });
    expect(nf2.statusCode).toBe(200);

    // 2. Recover in dxbRoom2 with moveToLocation + damaged condition + idempotent retry
    const recOp = randomUUID();
    const rec1 = await hpost(`/api/handheld/missing/${a.id}/recover`, {
      recoveryMethod: 'signal_finder',
      locationId: dxbRoom2,
      moveToLocation: true,
      condition: 'damaged',
      note: 'Found behind rack with cracked bezel',
      rssi: -48,
      clientOpId: recOp,
    });
    expect(rec1.statusCode, rec1.body).toBe(200);
    expect(rec1.json()).toMatchObject({ ok: true, recovered: true, moved: true, condition: 'damaged' });

    const rec2 = await hpost(`/api/handheld/missing/${a.id}/recover`, {
      recoveryMethod: 'signal_finder',
      locationId: dxbRoom2,
      moveToLocation: true,
      condition: 'damaged',
      note: 'Found behind rack with cracked bezel',
      clientOpId: recOp,
    });
    expect(rec2.statusCode).toBe(200);

    const row = (await pool.query<{ status: string; location_id: string; condition: string; missing_since: Date | null }>(
      `SELECT status::text, location_id, condition::text, missing_since FROM app.assets WHERE id = $1`,
      [a.id],
    )).rows[0]!;
    expect(row).toMatchObject({ status: 'in_use', location_id: dxbRoom2, condition: 'damaged', missing_since: null });
    const caseRow = (await pool.query<{ status: string; recovery_note: string | null }>(`SELECT status::text, recovery_note FROM app.missing_cases WHERE id = $1`, [mc])).rows[0]!;
    expect(caseRow.status).toBe('recovered');
    expect(caseRow.recovery_note).toContain('Signal finder');
  });

  it('lists transfers by working branch, supports transfer detail, dispatch by assetIds, partial receive with damage, and completing remaining items', async () => {
    const a1 = await makeAsset('TRF-1');
    const a2 = await makeAsset('TRF-2');
    const compId = (await pool.query<{ company_id: string }>(`SELECT company_id FROM app.assets WHERE id = $1`, [a1.id])).rows[0]!.company_id;
    const saraId = (await pool.query<{ id: string }>(`SELECT id FROM app.users WHERE email = $1`, [DEV_ACCOUNTS[0].email])).rows[0]!.id;
    const trfCode = `TRF-T${Date.now().toString(36).toUpperCase().slice(-5)}`;
    const trfId = (await pool.query<{ id: string }>(
      `INSERT INTO app.transfers (company_id, transfer_code, from_branch_id, to_branch_id, status, selection_mode, item_count, requested_by, created_by, updated_by)
       VALUES ($1, $2, $3, $4, 'approved', 'register', 2, $5, $5, $5) RETURNING id`,
      [compId, trfCode, dxbId, auhId, saraId],
    )).rows[0]!.id;
    createdTransfers.push(trfId);
    for (const aid of [a1.id, a2.id]) {
      await pool.query(
        `INSERT INTO app.transfer_items (company_id, transfer_id, asset_id, is_open, previous_status, created_by)
         VALUES ($1, $2, $3, true, 'in_use', $4)`,
        [compId, trfId, aid, saraId],
      );
    }

    // Outgoing visible in DXB, detail returns both items with assetId
    const outList = await hget(`/api/handheld/transfers?branch=${dxbId}`);
    expect(outList.statusCode, outList.body).toBe(200);
    const outTrf = outList.json().transfers.find((x: { id: string }) => x.id === trfId);
    expect(outTrf).toMatchObject({ id: trfId, direction: 'out', status: 'approved' });
    expect(outTrf.items).toHaveLength(2);

    const det = await hget(`/api/handheld/transfers/${trfId}?branch=${dxbId}`);
    expect(det.statusCode, det.body).toBe(200);
    expect(det.json().transfer.items.map((i: { assetId: string }) => i.assetId).sort()).toEqual([a1.id, a2.id].sort());

    // Dispatch both by assetIds (untagged / QR verified) with clientOpId
    const dispOp = randomUUID();
    const d1 = await hpost(`/api/handheld/transfers/${trfId}/dispatch?branch=${dxbId}`, { assetIds: [a1.id, a2.id], carrierNote: 'Van 4', clientOpId: dispOp });
    expect(d1.statusCode, d1.body).toBe(200);
    expect(d1.json()).toMatchObject({ status: 'in_transit', sent: 2 });

    // Incoming now visible in AUH working branch
    const inList = await hget(`/api/handheld/transfers?branch=${auhId}`);
    expect(inList.statusCode, inList.body).toBe(200);
    expect(inList.json().transfers.some((x: { id: string; direction: string }) => x.id === trfId && x.direction === 'in')).toBe(true);

    // Partial receive: a1 arrives damaged, a2 still missing -> partially_received
    const r1 = await hpost(`/api/handheld/transfers/${trfId}/receive?branch=${auhId}`, {
      assetIds: [a1.id],
      damagedAssetIds: [a1.id],
      toLocationId: auhRoom,
      clientOpId: randomUUID(),
    });
    expect(r1.statusCode, r1.body).toBe(200);
    expect(r1.json()).toMatchObject({ status: 'partially_received', received: 1 });

    // Remaining item a2 arrives -> received
    const r2 = await hpost(`/api/handheld/transfers/${trfId}/receive?branch=${auhId}`, {
      assetIds: [a2.id],
      toLocationId: auhRoom,
      clientOpId: randomUUID(),
    });
    expect(r2.statusCode, r2.body).toBe(200);
    expect(r2.json()).toMatchObject({ status: 'received', received: 1 });

    // Now visible under direction 'done' in AUH
    const doneList = await hget(`/api/handheld/transfers?branch=${auhId}`);
    expect(doneList.json().transfers.some((x: { id: string; direction: string }) => x.id === trfId && x.direction === 'done')).toBe(true);
  });
});
