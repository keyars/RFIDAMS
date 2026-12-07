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
const login = async (app: FastifyInstance, a: (typeof DEV_ACCOUNTS)[number]) => {
  const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: a.email, password: DEV_PASSWORD } });
  const r2 = await app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { cookie: jar(r1) }, payload: { code: generateTotpCode(a.totpSecret!) } });
  return jar(r2);
};

describe('RFIDAMS M9 Sync center API (packages & conflicts)', () => {
  let app: FastifyInstance;
  let restore: () => Promise<void>;
  let sara = '';
  let dxbId = '';
  let deviceId = '';
  let locId = '';
  const createdBatches: string[] = [];

  const hh = () => ({ cookie: sara, 'x-device-id': deviceId });
  const hget = (url: string) => app.inject({ method: 'GET', url, headers: hh() });
  const hpost = (url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, payload: payload as object, headers: hh() });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restore = signHandheldCalls(app);
    sara = await login(app, DEV_ACCOUNTS[0]);
    const lk = (await app.inject({ method: 'GET', url: '/api/assets/lookups', headers: { cookie: sara } })).json();
    dxbId = lk.branches.find((b: { code: string }) => b.code === 'DXB').id;
    locId = lk.locations.find((l: { branchId: string; path: string }) => l.branchId === dxbId && l.path.includes('.')).id;
    deviceId = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' AND branch_id = $1 ORDER BY name LIMIT 1`, [dxbId])).rows[0]!.id;
    await pool.query(`UPDATE app.devices SET settings_override = settings_override - 'allowedBranchIds' WHERE id = $1`, [deviceId]);
  }, 120_000);

  afterAll(async () => {
    if (createdBatches.length) {
      await pool.query(`DELETE FROM app.sync_conflicts WHERE batch_id IN (SELECT id FROM app.sync_batches WHERE client_batch_id = ANY($1::uuid[]))`, [createdBatches]).catch(() => {});
      await pool.query(`DELETE FROM app.sync_batches WHERE client_batch_id = ANY($1::uuid[])`, [createdBatches]).catch(() => {});
    }
    await pool.query(`DELETE FROM app.offline_packages WHERE device_id = $1 AND location_id = $2 AND reason = 'manual'`, [deviceId, locId]).catch(() => {});
    await restore();
    await app.close();
  });

  it('lists offline packages (manual + task) and removes manual locations cleanly', async () => {
    const add = await hpost(`/api/handheld/sync/packages?branch=${dxbId}`, { locationId: locId, action: 'add' });
    expect(add.statusCode, add.body).toBe(200);

    const list = await hget(`/api/handheld/sync/packages?branch=${dxbId}`);
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().packages.some((p: { locationId: string }) => p.locationId === locId)).toBe(true);

    const rem = await hpost(`/api/handheld/sync/packages?branch=${dxbId}`, { locationId: locId, action: 'remove' });
    expect(rem.statusCode).toBe(200);
  });

  it('records and lists sync conflicts idempotently across all 3 resolutions', async () => {
    const entityId = randomUUID();
    for (const [resolution, expected] of [
      ['keep_mine', 'client_wins'],
      ['keep_server', 'server_wins'],
      ['send_to_admin', 'manual'],
    ] as const) {
      const cid = randomUUID();
      createdBatches.push(cid);
      const r1 = await hpost(`/api/handheld/sync/conflicts?branch=${dxbId}`, {
        clientConflictId: cid,
        entityType: 'asset',
        entityId,
        kind: 'asset_move',
        clientPayload: { toLocationId: locId },
        serverReason: 'Asset moved on web while offline.',
        resolution,
        note: resolution === 'send_to_admin' ? 'Please verify room' : undefined,
      });
      expect(r1.statusCode, r1.body).toBe(200);
      expect(r1.json()).toMatchObject({ ok: true, resolution: expected, repeated: false });

      // Idempotent retry
      const r2 = await hpost(`/api/handheld/sync/conflicts?branch=${dxbId}`, {
        clientConflictId: cid,
        entityType: 'asset',
        entityId,
        kind: 'asset_move',
        clientPayload: { toLocationId: locId },
        serverReason: 'Asset moved on web while offline.',
        resolution,
      });
      expect(r2.statusCode).toBe(200);
      expect(r2.json()).toMatchObject({ ok: true, repeated: true });
    }

    const listed = await hget(`/api/handheld/sync/conflicts?branch=${dxbId}`);
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json().conflicts.length).toBeGreaterThanOrEqual(3);
  });
});
