import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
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
const newEpc = () => `E2${randomBytes(11).toString('hex').toUpperCase()}`;

describe('Handheld scan (M5): upload steps are safe to send twice', () => {
  let app: FastifyInstance;
  let restore: () => Promise<void>;
  let cookie = '';
  let deviceId = '';
  let allowedBefore: unknown;
  let branchId = '';
  let loc: { id: string; branch_id: string };
  let category = '';
  let tagged: Array<{ id: string; epc: string }> = [];
  const sessions: string[] = [];
  const assets: string[] = [];
  const epcs: string[] = [];

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restore = signHandheldCalls(app);
    const a = DEV_ACCOUNTS[0];
    const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: a.email, password: DEV_PASSWORD } });
    const r2 = await app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { cookie: jar(r1) }, payload: { code: generateTotpCode(a.totpSecret!) } });
    cookie = jar(r2);
    deviceId = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' ORDER BY name LIMIT 1`)).rows[0].id;
    allowedBefore = (await pool.query(`SELECT settings_override FROM app.devices WHERE id = $1`, [deviceId])).rows[0].settings_override;
    await pool.query(`UPDATE app.devices SET settings_override = settings_override - 'allowedBranchIds' WHERE id = $1`, [deviceId]);
    branchId = (await get('/api/handheld/branches')).json().branches[0].id;
    loc = (
      await pool.query(
        `SELECT l.id, l.branch_id FROM app.locations l JOIN app.assets a ON a.location_id = l.id JOIN app.asset_tags t ON t.asset_id = a.id AND t.state = 'active'
          WHERE l.branch_id = $1 AND a.is_active GROUP BY l.id HAVING count(*) >= 2 ORDER BY count(*) LIMIT 1`,
        [branchId],
      )
    ).rows[0];
    category = (await pool.query<{ id: string }>(`SELECT id FROM app.categories ORDER BY name LIMIT 1`)).rows[0].id;
    tagged = (
      await pool.query(`SELECT a.id, upper(t.epc) AS epc FROM app.assets a JOIN app.asset_tags t ON t.asset_id = a.id AND t.state = 'active' WHERE a.location_id = $1 AND a.is_active LIMIT 2`, [loc.id])
    ).rows;
  }, 90_000);

  afterAll(async () => {
    for (const id of sessions) {
      await pool.query(`DELETE FROM app.audit_results WHERE session_id = $1`, [id]).catch(() => {});
      await pool.query(`DELETE FROM app.scan_reads WHERE session_id = $1`, [id]).catch(() => {});
      await pool.query(`DELETE FROM app.scan_sessions WHERE id = $1`, [id]).catch(() => {});
    }
    for (const id of assets) {
      await pool.query(`DELETE FROM app.asset_tags WHERE asset_id = $1`, [id]).catch(() => {});
      await pool.query(`DELETE FROM app.asset_history WHERE asset_id = $1`, [id]).catch(() => {});
      await pool.query(`DELETE FROM app.activity_log WHERE entity_id = $1`, [id]).catch(() => {});
      await pool.query(`DELETE FROM app.assets WHERE id = $1`, [id]).catch(() => {});
    }
    await pool.query(`DELETE FROM app.unknown_tags WHERE epc = ANY($1)`, [epcs]).catch(() => {});
    await pool.query(`UPDATE app.devices SET settings_override = $2 WHERE id = $1`, [deviceId, allowedBefore]);
    await restore();
    await app.close();
  });

  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie, 'x-device-id': deviceId } });
  const post = (url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, payload: payload as object, headers: { cookie, 'x-device-id': deviceId } });

  it('replays a whole offline audit in order, twice, with the same result', async () => {
    const clientSessionId = randomUUID();
    const start = async () => post('/api/handheld/audit-sessions', { clientSessionId, locationId: loc.id });
    const s1 = await start();
    expect([200, 201]).toContain(s1.statusCode);
    const id = s1.json().id ?? s1.json().session?.id;
    sessions.push(id);
    expect((await start()).json().id ?? (await start()).json().session?.id).toBe(id);

    const stranger = newEpc();
    epcs.push(stranger);
    const reads = [
      { epc: tagged[0].epc, readCount: 4, rssi: -50 },
      // A-03: the tag did not answer, the counter read its label instead; the code is kept as proof
      { epc: tagged[1].epc, readCount: 2, rssi: -60, barcode: 'LABEL-0001' },
      { epc: stranger, readCount: 3, rssi: -70 },
    ];
    const first = await post(`/api/handheld/audit-sessions/${id}/reads`, { reads });
    expect(first.statusCode).toBe(200);
    const second = await post(`/api/handheld/audit-sessions/${id}/reads`, { reads });
    expect(second.statusCode).toBe(200);
    const rc = (await pool.query<{ read_count: number }>(`SELECT read_count FROM app.audit_results WHERE session_id = $1 AND epc = $2`, [id, tagged[0].epc])).rows[0].read_count;
    expect(rc).toBe(4);
    expect((await pool.query<{ barcode_value: string | null }>(`SELECT barcode_value FROM app.scan_reads WHERE session_id = $1 AND epc = $2`, [id, tagged[1].epc])).rows[0]?.barcode_value).toBe('LABEL-0001');
    expect((await pool.query<{ barcode_value: string | null }>(`SELECT barcode_value FROM app.scan_reads WHERE session_id = $1 AND epc = $2`, [id, tagged[0].epc])).rows[0]?.barcode_value).toBeNull();
    expect((await post(`/api/handheld/audit-sessions/${id}/reads`, { reads: [{ epc: tagged[2]?.epc ?? tagged[0].epc, readCount: 1, barcode: 'x'.repeat(121) }] })).statusCode).toBe(400);
    const unk = (await pool.query<{ read_count: number }>(`SELECT read_count FROM app.audit_results WHERE session_id = $1 AND epc = $2`, [id, stranger])).rows[0].read_count;
    expect(unk).toBe(3);
    expect((await pool.query(`SELECT 1 FROM app.audit_results WHERE session_id = $1 AND epc = $2`, [id, stranger])).rowCount).toBe(1);

    const fin = await post(`/api/handheld/audit-sessions/${id}/finish`);
    expect(fin.statusCode).toBe(200);
    expect((await post(`/api/handheld/audit-sessions/${id}/finish`)).statusCode).toBe(409);

    const res = (await get(`/api/handheld/audit-sessions/${id}/result`)).json();
    expect(res.status).toBe('on_hold');
    expect(res.found).toBeGreaterThanOrEqual(2);
    expect(res.unknown).toBe(1);
    expect(res.found + res.missing).toBeGreaterThanOrEqual(res.expected - 0);
    expect(res.pendingDecisions).toBeGreaterThan(0);

    // Not allowed to submit while decisions are pending
    expect((await post(`/api/handheld/audit-sessions/${id}/confirm`, {})).statusCode).toBe(409);
    const bulk = async () => post(`/api/handheld/audit-sessions/${id}/resolve`, { bulk: { result: 'unknown', action: 'ignored' } });
    expect((await bulk()).statusCode).toBe(200);
    expect((await bulk()).json().updated).toBe(0); // already decided: nothing changes the second time
    expect((await post(`/api/handheld/audit-sessions/${id}/abandon`, { reason: 'test' })).statusCode).toBe(200);
    expect((await get(`/api/handheld/audit-sessions/${randomUUID()}/result`)).statusCode).toBe(404);
  });

  it('creates an asset from an unknown tag once, binds the tag, and answers a repeat with the same asset', async () => {
    const epc = newEpc();
    epcs.push(epc);
    const body = { clientRef: randomUUID(), name: 'Scan test asset', categoryId: category, locationId: loc.id, epc };
    const a = await post('/api/handheld/assets', body);
    expect(a.statusCode).toBe(201);
    assets.push(a.json().id);
    const b = await post('/api/handheld/assets', body);
    expect(b.statusCode).toBe(200);
    expect(b.json()).toMatchObject({ id: a.json().id, code: a.json().code, duplicate: true });
    const row = (await pool.query(`SELECT tag_state::text AS tag_state, current_epc, client_ref::text FROM app.assets WHERE id = $1`, [a.json().id])).rows[0];
    expect(row).toMatchObject({ tag_state: 'tagged', current_epc: epc, client_ref: body.clientRef });
    expect((await pool.query(`SELECT 1 FROM app.asset_history WHERE asset_id = $1 AND event_type = 'created'`, [a.json().id])).rowCount).toBe(1);
    // The same tag cannot be given to another new asset
    const c = await post('/api/handheld/assets', { ...body, clientRef: randomUUID() });
    expect(c.statusCode).toBe(409);
    // Binding the same tag again is a success (a retry), a different tag is a conflict
    const again = await post('/api/handheld/tags/bind', { assetId: a.json().id, epc, method: 'scan_to_bind' });
    expect(again.statusCode).toBe(200);
    expect(again.json().alreadyBound).toBe(true);
    expect((await post('/api/handheld/tags/bind', { assetId: a.json().id, epc: newEpc(), method: 'scan_to_bind' })).statusCode).toBe(409);
  });

  it('checks the new-asset fields', async () => {
    expect((await post('/api/handheld/assets', { clientRef: randomUUID(), name: '', categoryId: category, locationId: loc.id })).statusCode).toBe(400);
    expect((await post('/api/handheld/assets', { clientRef: randomUUID(), name: 'x', categoryId: randomUUID(), locationId: loc.id })).statusCode).toBe(400);
    expect((await post('/api/handheld/assets', { clientRef: randomUUID(), name: 'x', categoryId: category, locationId: randomUUID() })).statusCode).toBe(400);
    expect((await post('/api/handheld/assets', { clientRef: 'nope', name: 'x', categoryId: category, locationId: loc.id })).statusCode).toBe(400);
    expect((await post('/api/handheld/assets', { clientRef: randomUUID(), name: 'x', categoryId: category, locationId: loc.id, epc: 'XYZ' })).statusCode).toBe(400);
  });

  it('reports an unknown tag, and a repeat does not make a second row', async () => {
    const epc = newEpc();
    epcs.push(epc);
    const one = await post('/api/handheld/unknown-tags', { epc, locationId: loc.id, note: 'Seen near the dock' });
    expect(one.statusCode).toBe(200);
    const two = await post('/api/handheld/unknown-tags', { epc: epc.toLowerCase(), locationId: loc.id });
    expect(two.statusCode).toBe(200);
    expect(two.json().id).toBe(one.json().id);
    const row = (await pool.query(`SELECT count(*)::int AS n, max(note) AS note, max(status) AS status FROM app.unknown_tags WHERE epc = $1`, [epc])).rows[0];
    expect(row).toMatchObject({ n: 1, note: 'Seen near the dock', status: 'open' });
    expect((await post('/api/handheld/unknown-tags', { epc: 'not hex' })).statusCode).toBe(400);
  });
});
