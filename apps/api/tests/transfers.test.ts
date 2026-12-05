import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { pool, withTenantContext } from '../src/db.js';
import { openCases } from '../src/lib/missing-engine.js';
import { operationsContext, type OperationsContext, type TestSite } from './operations-helpers.js';

describe('RFIDAMS Transfers API (request, approval, scan out and in, discrepancy)', () => {
  let t: OperationsContext;
  let dxb: TestSite;
  let auh: TestSite;

  beforeAll(async () => {
    t = await operationsContext();
    dxb = await t.site('DXB');
    auh = await t.site('AUH');
  }, 60_000);

  afterAll(async () => {
    await t.close();
  });

  const body = (assetIds: string[], extra: Record<string, unknown> = {}) => ({
    fromBranchId: dxb.branchId, toBranchId: auh.branchId, toLocationId: auh.roomId, reasonCode: 'reallocation', selectionMode: 'register', assetIds, ...extra,
  });
  const create = async (assetIds: string[], cookie = t.sara, extra: Record<string, unknown> = {}) => {
    const r = await t.post('/api/operations/transfers', body(assetIds, extra), cookie);
    expect(r.statusCode).toBe(201);
    return r.json().id as string;
  };
  const detail = async (id: string, cookie = t.sara) => (await t.get(`/api/operations/transfers/${id}`, cookie)).json();
  /** Requested by the Company Admin, approved by the Dubai Branch Manager. */
  const approved = async (assetIds: string[], extra: Record<string, unknown> = {}) => {
    const id = await create(assetIds, t.sara, extra);
    const r = await t.post(`/api/operations/transfers/${id}/decision`, { decision: 'approved' }, t.omar);
    expect(r.statusCode).toBe(200);
    return id;
  };
  const dispatch = (id: string, epcs: string[], device = dxb.deviceId) => t.hh(device, `/api/handheld/transfers/${id}/dispatch`, { epcs, carrierNote: 'Company van' });
  const receive = (id: string, epcs: string[], extra: Record<string, unknown> = {}, device = auh.deviceId) =>
    t.hh(device, `/api/handheld/transfers/${id}/receive`, { epcs, toLocationId: auh.roomId, ...extra });

  it('refuses requests that break a rule', async () => {
    const a = await t.taggedAsset(dxb);
    const bad = async (payload: unknown, status: number, text: RegExp) => {
      const r = await t.post('/api/operations/transfers', payload);
      expect(r.statusCode).toBe(status);
      expect(r.json().error).toMatch(text);
    };
    await bad(body([a.id], { toBranchId: dxb.branchId, toLocationId: null }), 400, /two different branches/);
    await bad(body([a.id], { reasonCode: 'nope' }), 400, /transfer reason/);
    await bad(body([]), 400, /at least one asset/);
    await bad(body([a.id], { toLocationId: dxb.roomId }), 400, /not in the receiving branch/);
    await bad(body([a.id], { fromBranchId: auh.branchId, toBranchId: dxb.branchId, toLocationId: dxb.roomId }), 409, /not in Abu Dhabi/);

    const lost = await t.taggedAsset(dxb);
    await withTenantContext({ companyId: t.companyId, userId: t.userId, scopeAll: true }, (c) =>
      openCases(c, { companyId: t.companyId, userId: t.userId }, [lost.id], { sessionId: null, at: new Date(), createdBy: t.userId }),
    );
    await bad(body([lost.id]), 409, /is missing/);

    // Finance cannot request; a branch manager cannot send from another branch
    expect((await t.post('/api/operations/transfers', body([a.id]), t.leena)).statusCode).toBe(403);
    expect((await t.post('/api/operations/transfers', body([a.id], { fromBranchId: auh.branchId, toBranchId: dxb.branchId, toLocationId: null }), t.omar)).statusCode).toBe(403);
  }, 60_000);

  it('holds the asset, needs a second person to approve, and releases it on cancel or reject', async () => {
    const a = await t.taggedAsset(dxb);
    const id = await create([a.id], t.omar);
    expect((await t.assetRow(a.id)).lock).toBe('transfer');
    expect(await detail(id)).toMatchObject({ statusLabel: 'Waiting approval', assetCount: 1, can: { decide: true, cancel: true } });

    // Held assets cannot start another operation, move or be deleted
    const again = await t.post('/api/operations/transfers', body([a.id]));
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatch(/on a transfer/);
    expect((await t.post(`/api/assets/${a.id}/soft-delete`, { reason: 'Test delete' })).statusCode).toBe(409);

    const self = await t.post(`/api/operations/transfers/${id}/decision`, { decision: 'approved' }, t.omar);
    expect(self.statusCode).toBe(403);
    expect(self.json().error).toMatch(/made this request/);
    expect((await dispatch(id, [a.epc])).statusCode).toBe(409);

    expect((await t.post(`/api/operations/transfers/${id}/decision`, { decision: 'rejected' })).statusCode).toBe(400);
    const no = await t.post(`/api/operations/transfers/${id}/decision`, { decision: 'rejected', comment: 'Not needed' });
    expect(no.json().status).toBe('cancelled');
    expect(await detail(id)).toMatchObject({ statusLabel: 'Rejected', closedReason: 'Not needed', can: { decide: false, cancel: false } });
    expect((await t.assetRow(a.id)).lock).toBeNull();

    const second = await create([a.id]);
    expect((await t.post(`/api/operations/transfers/${second}/cancel`, {})).statusCode).toBe(200);
    expect((await t.assetRow(a.id)).lock).toBeNull();
    expect((await t.post(`/api/operations/transfers/${second}/decision`, { decision: 'approved' }, t.omar)).statusCode).toBe(409);
  }, 60_000);

  it('lets only one of two simultaneous requests take an asset', async () => {
    const a = await t.taggedAsset(dxb);
    const results = await Promise.all([t.post('/api/operations/transfers', body([a.id])), t.post('/api/operations/transfers', body([a.id]))]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  }, 60_000);

  it('scans out and in, records what did not arrive, and resolves it', async () => {
    const [ok, damaged, lostA, lostB, lostC] = [await t.taggedAsset(dxb), await t.taggedAsset(dxb), await t.taggedAsset(dxb), await t.taggedAsset(dxb), await t.taggedAsset(dxb)];
    const listed = [ok, damaged, lostA, lostB, lostC];
    const extra = await t.taggedAsset(auh);
    const id = await approved(listed.map((x) => x.id));

    expect((await dispatch(id, [ok.epc], auh.deviceId)).statusCode).toBe(403);
    const wrong = await dispatch(id, [ok.epc, extra.epc]);
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().error).toMatch(/Not on TR-/);
    expect((await t.assetRow(ok.id)).status).toBe('in_use'); // rolled back

    const out = await dispatch(id, listed.map((x) => x.epc));
    expect(out.json()).toMatchObject({ status: 'in_transit', sent: 5, notSent: [] });
    expect((await dispatch(id, listed.map((x) => x.epc))).json()).toMatchObject({ repeated: true });
    expect(await t.assetRow(ok.id)).toMatchObject({ status: 'in_transit', branch_id: dxb.branchId });
    expect((await t.app.inject({ method: 'PUT', url: `/api/assets/${ok.id}`, headers: { cookie: t.sara }, payload: { status: 'in_use' } })).statusCode).toBe(409);

    const waiting = (await t.hh(auh.deviceId, '/api/handheld/transfers')).json().transfers.find((x: { id: string }) => x.id === id);
    expect(waiting).toMatchObject({ direction: 'in', assetCount: 5 });
    expect((await receive(id, [ok.epc], {}, dxb.deviceId)).statusCode).toBe(403);
    expect((await receive(id, [ok.epc], { toLocationId: dxb.roomId })).statusCode).toBe(400);

    const got = await receive(id, [ok.epc, damaged.epc, extra.epc], { damagedEpcs: [damaged.epc] });
    expect(got.json()).toMatchObject({ status: 'partially_received', received: 2 });
    expect(got.json().missing).toHaveLength(3);
    expect(got.json().extra).toHaveLength(1);
    expect((await receive(id, [ok.epc])).json()).toMatchObject({ repeated: true });

    expect(await t.assetRow(ok.id)).toMatchObject({ status: 'in_use', branch_id: auh.branchId, location_id: auh.roomId, lock: null });
    expect(await t.assetRow(damaged.id)).toMatchObject({ condition: 'damaged' });
    expect(await t.assetRow(lostA.id)).toMatchObject({ status: 'in_transit', branch_id: dxb.branchId, lock: 'transfer' });
    const moved = await pool.query(`SELECT 1 FROM app.movements WHERE asset_id = $1 AND ref_id = $2 AND source = 'transfer_receive'`, [ok.id, id]);
    expect(moved.rowCount).toBe(1);
    const watched = await pool.query(`SELECT 1 FROM app.watchlists WHERE name = 'Transfer discrepancies' AND $1 = ANY(asset_ids)`, [lostA.id]);
    expect(watched.rowCount).toBe(1);

    let d = await detail(id);
    expect(d).toMatchObject({ statusLabel: 'Partly received', dispatchedCount: 5, receivedCount: 2, notReceivedCount: 3, unresolvedCount: 5, carrierNote: 'Company van' });
    const note = await t.get(`/api/operations/transfers/${id}/delivery-note`);
    expect(note.headers['content-type']).toBe('application/pdf');
    expect(note.rawPayload.subarray(0, 4).toString()).toBe('%PDF');

    const itemOf = (assetId: string) => d.items.find((i: { assetId: string }) => i.assetId === assetId).id as string;
    const resolve = (itemIds: string[], resolution: string, noteText = 'Checked with the driver', cookie = t.sara) =>
      t.post(`/api/operations/transfers/${id}/resolve`, { itemIds, resolution, note: noteText }, cookie);
    expect((await resolve([itemOf(lostA.id)], 'declared_missing', '')).statusCode).toBe(400);
    expect((await resolve([itemOf(extra.id)], 'declared_missing')).statusCode).toBe(400);
    expect((await resolve([itemOf(lostA.id)], 'found_at_destination')).json()).toEqual({ resolved: 1 });
    expect(await t.assetRow(lostA.id)).toMatchObject({ status: 'in_use', branch_id: auh.branchId, lock: null });
    expect((await resolve([itemOf(lostA.id)], 'found_at_destination')).statusCode).toBe(409);
    expect((await resolve([itemOf(lostB.id)], 'returned_to_sender')).statusCode).toBe(200);
    expect(await t.assetRow(lostB.id)).toMatchObject({ status: 'in_use', branch_id: dxb.branchId, lock: null });
    expect((await resolve([itemOf(lostC.id)], 'declared_missing')).statusCode).toBe(200);
    expect(await t.assetRow(lostC.id)).toMatchObject({ status: 'missing', branch_id: dxb.branchId, lock: null });
    expect((await pool.query(`SELECT 1 FROM app.missing_cases WHERE asset_id = $1 AND status = 'missing'`, [lostC.id])).rowCount).toBe(1);
    expect((await resolve([itemOf(damaged.id), itemOf(extra.id)], 'found_at_destination')).statusCode).toBe(200);
    d = await detail(id);
    expect(d).toMatchObject({ status: 'partially_received', unresolvedCount: 0, discrepancyCount: 0, can: { resolve: false } });
    expect((await t.assetRow(extra.id)).branch_id).toBe(auh.branchId);
  }, 120_000);

  it('lets the handheld choose the assets at scan out', async () => {
    const a = await t.taggedAsset(dxb);
    const clientRef = randomUUID();
    const payload = { toBranchId: auh.branchId, reasonCode: 'project_deployment', clientRef };
    const first = await t.hh(dxb.deviceId, '/api/handheld/transfers', payload);
    expect(first.statusCode).toBe(201);
    const again = await t.hh(dxb.deviceId, '/api/handheld/transfers', payload);
    expect(again.json()).toMatchObject({ id: first.json().id, repeated: true });
    const id = first.json().id as string;
    t.transferIds.push(id);
    t.assetIds.push(a.id);
    expect(await detail(id)).toMatchObject({ statusLabel: 'Requested', assetCount: 0 });

    expect((await t.post(`/api/operations/transfers/${id}/decision`, { decision: 'approved' }, t.omar)).statusCode).toBe(200);
    const foreign = await t.taggedAsset(auh);
    expect((await dispatch(id, [a.epc, foreign.epc])).statusCode).toBe(409);
    expect((await dispatch(id, [a.epc])).json()).toMatchObject({ status: 'in_transit', sent: 1 });
    expect((await receive(id, [a.epc])).json()).toMatchObject({ status: 'received', received: 1, missing: [] });
    expect(await detail(id)).toMatchObject({ statusLabel: 'Received', assetCount: 1 });
  }, 90_000);

  it('recovers a missing asset that arrives on a transfer and leaves unlisted assets free', async () => {
    const sent = await t.taggedAsset(dxb);
    const stray = await t.taggedAsset(dxb);
    const left = await t.taggedAsset(dxb);
    const id = await approved([sent.id, left.id]);
    expect((await dispatch(id, [sent.epc])).json()).toMatchObject({ sent: 1 });
    expect((await t.assetRow(left.id)).lock).toBeNull(); // listed but not loaded
    expect((await t.assetRow(left.id)).status).toBe('in_use');
    await withTenantContext({ companyId: t.companyId, userId: t.userId, scopeAll: true }, (c) =>
      openCases(c, { companyId: t.companyId, userId: t.userId }, [stray.id], { sessionId: null, at: new Date(Date.now() - 86_400_000), createdBy: t.userId }),
    );
    expect((await receive(id, [sent.epc, stray.epc])).json()).toMatchObject({ status: 'received', received: 1 });
    const c = await pool.query(`SELECT status::text, recovered_method::text FROM app.missing_cases WHERE asset_id = $1`, [stray.id]);
    expect(c.rows[0]).toEqual({ status: 'recovered', recovered_method: 'transfer_receive' });
    expect((await t.assetRow(stray.id)).status).toBe('in_use');
  }, 90_000);

  it('counts, filters and shows transfers to both branches only', async () => {
    const a = await t.taggedAsset(auh);
    const r = await t.post('/api/operations/transfers', { fromBranchId: auh.branchId, toBranchId: dxb.branchId, reasonCode: 'reallocation', selectionMode: 'register', assetIds: [a.id] });
    const id = r.json().id as string;
    t.assetIds.push(a.id);
    // The Dubai manager sees it as the receiving branch but cannot approve or cancel it
    const seen = await detail(id, t.omar);
    expect(seen.can).toMatchObject({ decide: false, cancel: false });
    expect((await t.post(`/api/operations/transfers/${id}/decision`, { decision: 'approved' }, t.omar)).statusCode).toBe(403);

    const list = (await t.get(`/api/operations/transfers?status=requested&q=${encodeURIComponent(r.json().code)}`)).json();
    expect(list.total).toBe(1);
    const real = await pool.query(`SELECT count(*)::int AS n FROM app.transfers WHERE status = 'requested'`);
    expect(list.kpis.waiting).toBe(real.rows[0].n);
    const options = (await t.get('/api/operations/options', t.omar)).json();
    expect(options.branches.filter((b: { inScope: boolean }) => b.inScope)).toHaveLength(1);
    const pick = (await t.get(`/api/operations/pick-assets?branchId=${auh.branchId}&q=Operations+test`)).json();
    expect(pick.assets.map((x: { id: string }) => x.id)).not.toContain(a.id);
    expect((await t.get('/api/operations/summary')).json().counts.transfers).toBeGreaterThan(0);
    const csv = await t.get(`/api/operations/export?tab=transfers&q=${r.json().code}`);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body.trim().split('\r\n')).toHaveLength(2);
  }, 90_000);
});
