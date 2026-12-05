import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool, withTenantContext } from '../src/db.js';
import { createWriteOffs, openCases } from '../src/lib/missing-engine.js';
import { operationsContext, type OperationsContext, type TestSite } from './operations-helpers.js';

describe('RFIDAMS Disposals API (request, two approvals, collection, leaving the register)', () => {
  let t: OperationsContext;
  let dxb: TestSite;
  let auh: TestSite;
  let today: string;

  beforeAll(async () => {
    t = await operationsContext();
    dxb = await t.site('DXB');
    auh = await t.site('AUH');
    today = (await pool.query<{ d: string }>(`SELECT current_date::text AS d`)).rows[0].d;
  }, 60_000);

  afterAll(async () => {
    await t.close();
  });

  const body = (assetIds: string[], extra: Record<string, unknown> = {}) => ({ assetIds, method: 'scrap', reasonCode: 'end_of_life', note: 'Test request', ...extra });
  const create = async (assetIds: string[], extra: Record<string, unknown> = {}, cookie = t.sara) => {
    const r = await t.post('/api/operations/disposals', body(assetIds, extra), cookie);
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  const detail = async (id: string, cookie = t.sara) => (await t.get(`/api/operations/disposals/${id}`, cookie)).json();
  const decide = (id: string, cookie: string, extra: Record<string, unknown> = { decision: 'approved' }) => t.post(`/api/operations/disposals/${id}/decision`, extra, cookie);
  const approveBoth = async (id: string) => {
    expect((await decide(id, t.omar)).json().status).toBe('pending_approval');
    expect((await decide(id, t.leena)).json().status).toBe('approved');
  };
  const markMissing = (assetId: string) =>
    withTenantContext({ companyId: t.companyId, userId: t.userId, scopeAll: true }, (c) =>
      openCases(c, { companyId: t.companyId, userId: t.userId }, [assetId], { sessionId: null, at: new Date(), createdBy: t.userId }),
    );
  const upload = (cookie: string, content: Buffer) => {
    const boundary = 'opsboundary';
    const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="photo.png"\r\nContent-Type: image/png\r\n\r\n`), content, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    return t.app.inject({ method: 'POST', url: '/api/files', headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
  };

  it('refuses requests that break a rule', async () => {
    const a = await t.taggedAsset(dxb);
    const other = await t.taggedAsset(auh);
    const bad = async (payload: unknown, status: number, text: RegExp, cookie = t.sara) => {
      const r = await t.post('/api/operations/disposals', payload, cookie);
      expect(r.statusCode, r.body).toBe(status);
      expect(r.json().error).toMatch(text);
    };
    await bad(body([]), 400, /at least one asset/);
    await bad(body([a.id], { method: 'write_off' }), 400, /how the assets leave/);
    await bad(body([a.id], { reasonCode: 'nope' }), 400, /disposal reason/);
    await bad(body([a.id, other.id]), 400, /one request per branch/);
    await bad(body([other.id]), 409, /outside your branches/, t.omar);
    await bad(body([a.id], { method: 'sale', saleValue: -1 }), 400, /negative/);
    // Finance approves but does not request
    expect((await t.post('/api/operations/disposals', body([a.id]), t.leena)).statusCode).toBe(403);

    const lost = await t.taggedAsset(dxb);
    await markMissing(lost.id);
    await bad(body([lost.id]), 409, /is missing/);

    // An asset already on a transfer cannot also be disposed
    const tr = await t.post('/api/operations/transfers', { fromBranchId: dxb.branchId, toBranchId: auh.branchId, toLocationId: auh.roomId, reasonCode: 'reallocation', selectionMode: 'register', assetIds: [a.id] });
    expect(tr.statusCode).toBe(201);
    await bad(body([a.id]), 409, /on a transfer/);
  }, 60_000);

  it('goes Branch Manager, then Finance, then leaves the register when collected', async () => {
    const a = await t.taggedAsset(dxb);
    const b = await t.taggedAsset(dxb);
    const employee = await t.employee(dxb.branchId);
    await pool.query(`UPDATE app.assets SET custodian_employee_id = $2 WHERE id = $1`, [a.id, employee.id]);
    const schedule = await t.post('/api/operations/maintenance/schedules', { targetType: 'asset', targetId: a.id, kind: 'inspection', everyMonths: 3 });
    expect(schedule.statusCode, schedule.body).toBe(201);
    t.scheduleIds.push(schedule.json().id);
    expect((await pool.query(`SELECT 1 FROM app.maintenance_due WHERE asset_id = $1`, [a.id])).rowCount).toBe(1);

    const before = (await t.get('/api/operations/disposals')).json();
    const id = await create([a.id, b.id], { method: 'sale', saleValue: 250 });
    expect((await t.assetRow(a.id)).lock).toBe('disposal');
    let d = await detail(id);
    expect(d).toMatchObject({ statusLabel: 'Waiting for Branch Manager', methodLabel: 'Sale', bookValue: 2000, saleValue: 250, can: { complete: false, cancel: true } });
    expect(d.code).toMatch(/^DS-\d{4}$/);
    expect(d.steps.map((s: { role: string }) => s.role)).toEqual(['Branch Manager', 'Finance']);

    const list = (await t.get(`/api/operations/disposals?q=${d.code}`)).json();
    expect(list.total).toBe(1);
    expect(list.rows[0]).toMatchObject({ assetCount: 2, assets: '2 × Operations test asset', requestedRole: 'Company Admin' });
    expect(list.kpis.waiting).toBe(before.kpis.waiting + 1);
    expect(list.kpis.waitingValue).toBeCloseTo(before.kpis.waitingValue + 2000, 2);
    expect(list.chain).toEqual(['Branch Manager', 'Finance']);

    // Held while open; nobody approves their own; steps go in order
    expect((await t.post('/api/operations/disposals', body([a.id]))).json().error).toMatch(/disposal request/);
    expect((await t.post(`/api/assets/${a.id}/soft-delete`, { reason: 'Test delete' })).statusCode).toBe(409);
    const self = await decide(id, t.sara);
    expect(self.statusCode).toBe(403);
    expect(self.json().error).toMatch(/made this request/);
    const early = await decide(id, t.leena);
    expect(early.statusCode).toBe(403);
    expect(early.json().error).toMatch(/waiting for Branch Manager/);
    expect((await t.post(`/api/operations/disposals/${id}/complete`, { collectedOn: today, collectedBy: 'Buyer' })).statusCode).toBe(409);

    expect((await decide(id, t.omar)).json().status).toBe('pending_approval');
    expect((await detail(id)).statusLabel).toBe('Waiting for Finance');
    expect((await decide(id, t.omar)).statusCode).toBe(403);
    expect((await decide(id, t.leena)).json().status).toBe('approved');
    expect((await decide(id, t.leena)).statusCode).toBe(409);
    expect(await detail(id)).toMatchObject({ statusLabel: 'Approved', can: { complete: true, decide: false } });
    expect((await t.assetRow(a.id)).status).toBe('in_use');

    expect((await t.post(`/api/operations/disposals/${id}/collection`, { collectionDate: today })).statusCode).toBe(200);
    expect((await detail(id)).collectionDate).toBe(today);

    const future = await t.post(`/api/operations/disposals/${id}/complete`, { collectedOn: '2099-01-01', collectedBy: 'Buyer' });
    expect(future.statusCode).toBe(400);
    expect((await t.post(`/api/operations/disposals/${id}/complete`, { collectedOn: today, collectedBy: '' })).statusCode).toBe(400);
    const done = await t.post(`/api/operations/disposals/${id}/complete`, { collectedOn: today, collectedBy: 'Recycler LLC', saleValue: 300 });
    expect(done.statusCode, done.body).toBe(200);
    expect((await t.post(`/api/operations/disposals/${id}/complete`, { collectedOn: today, collectedBy: 'Recycler LLC' })).statusCode).toBe(409);

    d = await detail(id);
    expect(d).toMatchObject({ statusLabel: 'Disposed', saleValue: 300, collectedBy: 'Recycler LLC', can: { cancel: false, complete: false } });
    const row = await t.assetRow(a.id);
    expect(row).toMatchObject({ status: 'disposed', lock: null, custodian_employee_id: null });
    const kept = (await pool.query(`SELECT is_active, disposed_at, tag_state::text, current_epc, (SELECT count(*)::int FROM app.asset_tags g WHERE g.asset_id = x.id AND g.state = 'active') AS active_tags,
        (SELECT count(*)::int FROM app.maintenance_due m WHERE m.asset_id = x.id) AS due,
        (SELECT count(*)::int FROM app.asset_history h WHERE h.asset_id = x.id AND h.event_type IN ('disposal_requested', 'disposed')) AS events
      FROM app.assets x WHERE id = $1`, [a.id])).rows[0];
    expect(kept).toMatchObject({ is_active: true, tag_state: 'voided', current_epc: null, active_tags: 0, due: 0, events: 2 });
    expect(kept.disposed_at).not.toBeNull();

    const after = (await t.get('/api/operations/disposals?status=completed')).json();
    expect(after.kpis.disposedThisYear).toBe(before.kpis.disposedThisYear + 2);
    expect(after.kpis.recovered).toBeCloseTo(before.kpis.recovered + 300, 2);
    const csv = await t.get('/api/operations/export?tab=disposals&status=completed');
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain(d.code);
  }, 90_000);

  it('releases the assets on reject and on cancel', async () => {
    const a = await t.taggedAsset(dxb);
    const first = await create([a.id]);
    expect((await decide(first, t.omar, { decision: 'rejected' })).statusCode).toBe(400);
    expect((await decide(first, t.omar, { decision: 'rejected', comment: 'Still usable' })).json().status).toBe('rejected');
    expect(await detail(first)).toMatchObject({ statusLabel: 'Rejected', closedReason: 'Still usable', can: { cancel: false } });
    expect((await t.assetRow(a.id)).lock).toBeNull();

    const second = await create([a.id]);
    await approveBoth(second);
    const noReason = await t.post(`/api/operations/disposals/${second}/cancel`, {});
    expect(noReason.statusCode).toBe(400);
    expect((await t.post(`/api/operations/disposals/${second}/cancel`, { reason: 'Collector cancelled' })).statusCode).toBe(200);
    expect(await detail(second)).toMatchObject({ statusLabel: 'Cancelled', closedReason: 'Collector cancelled' });
    expect((await t.assetRow(a.id))).toMatchObject({ lock: null, status: 'in_use' });
  }, 60_000);

  it('lets a Company Admin stand in only when the only Branch Manager asked', async () => {
    const a = await t.taggedAsset(dxb);
    const id = await create([a.id], {}, t.omar);
    expect((await decide(id, t.omar)).statusCode).toBe(403);
    expect((await decide(id, t.sara)).statusCode).toBe(200);
    // The same person cannot take the second step
    expect((await decide(id, t.sara)).statusCode).toBe(403);
    expect((await decide(id, t.leena)).json().status).toBe('approved');
  }, 60_000);

  it('will not let a missing asset leave, and a write-off cancels the open request', async () => {
    const a = await t.taggedAsset(dxb);
    const id = await create([a.id]);
    await markMissing(a.id);
    const r = await decide(id, t.omar);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/reported missing/);

    const caseId = (await pool.query<{ id: string }>(`SELECT id FROM app.missing_cases WHERE asset_id = $1`, [a.id])).rows[0].id;
    const wo = await withTenantContext({ companyId: t.companyId, userId: t.userId, scopeAll: true }, (c) =>
      createWriteOffs(c, { companyId: t.companyId, userId: t.userId }, { caseIds: [caseId], reasonCode: 'lost_unrecoverable', note: 'Test' }),
    );
    for (const cookie of [t.omar, t.leena]) {
      const step = await t.post(`/api/missing/writeoffs/${wo[0].id}/decision`, { decision: 'approved' }, cookie);
      expect(step.statusCode, step.body).toBe(200);
    }
    expect(await detail(id)).toMatchObject({ status: 'cancelled' });
    expect((await detail(id)).closedReason).toContain(wo[0].code);
    expect((await t.assetRow(a.id))).toMatchObject({ status: 'disposed', lock: null });
  }, 60_000);

  it('keeps requests inside the branch and evidence files to their uploader', async () => {
    const a = await t.taggedAsset(auh);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const up = await upload(t.sara, png);
    expect(up.statusCode, up.body).toBe(201);
    const stolen = await t.post('/api/operations/disposals', body([(await t.taggedAsset(dxb)).id], { fileIds: [up.json().id] }), t.omar);
    expect(stolen.statusCode).toBe(400);

    const id = await create([a.id], { fileIds: [up.json().id] });
    const d = await detail(id);
    expect(d.files).toHaveLength(1);
    const file = await t.get(`/api/operations/disposals/${id}/files/${up.json().id}`);
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.equals(png)).toBe(true);

    // Dubai's Branch Manager sees nothing of an Abu Dhabi request
    expect((await t.get(`/api/operations/disposals/${id}`, t.omar)).statusCode).toBe(404);
    expect((await decide(id, t.omar)).statusCode).toBe(404);
    expect((await t.get(`/api/operations/disposals?q=${d.code}`, t.omar)).json().total).toBe(0);
    expect((await upload(t.leena, png)).statusCode).toBe(403);
  }, 60_000);
});
