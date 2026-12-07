import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { pool, withTenantContext } from '../src/db.js';
import { openCases } from '../src/lib/missing-engine.js';
import { operationsContext, type OperationsContext, type TestSite } from './operations-helpers.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==';
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('RFIDAMS Check-outs and clearance API', () => {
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

  const checkOut = (badge: string, epcs: string[], extra: Record<string, unknown> = {}, device = dxb.deviceId) =>
    t.hh(device, '/api/handheld/checkouts', { badge, epcs, signature: PNG, clientRef: randomUUID(), ...extra });
  const checkIn = (epcs: string[], extra: Record<string, unknown> = {}, device = dxb.deviceId) => t.hh(device, '/api/handheld/checkins', { epcs, ...extra });
  const row = async (assetId: string) =>
    (await pool.query(`SELECT id, status::text, close_method, signature_file_id, to_char(due_at, 'YYYY-MM-DD') AS due FROM app.checkouts WHERE asset_id = $1 ORDER BY created_at DESC LIMIT 1`, [assetId])).rows[0];
  const listed = async (code: string) => (await t.get(`/api/operations/checkouts?q=${code}`)).json();
  const markMissing = (id: string) =>
    withTenantContext({ companyId: t.companyId, userId: t.userId, scopeAll: true }, (c) =>
      openCases(c, { companyId: t.companyId, userId: t.userId }, [id], { sessionId: null, at: new Date(Date.now() - 3600_000), createdBy: t.userId }),
    );

  it('checks out with badge and signature, holds the asset, and gives back status and custodian on return', async () => {
    const emp = await t.employee(dxb.branchId);
    const a = await t.taggedAsset(dxb, { status: 'in_store' });
    const clientRef = randomUUID();
    const first = await checkOut(emp.badge, [a.epc], { clientRef });
    expect(first.statusCode).toBe(201);
    expect(first.json().codes).toHaveLength(1);
    expect(first.json().dueDate).toBe(day(14));
    expect((await checkOut(emp.badge, [a.epc], { clientRef })).json()).toMatchObject({ repeated: true });
    expect(await t.assetRow(a.id)).toMatchObject({ status: 'checked_out', custodian_employee_id: emp.id, lock: 'checkout' });
    expect((await row(a.id)).signature_file_id).not.toBeNull();

    // Held: no second check-out, no transfer, no custodian edit
    expect((await checkOut(emp.badge, [a.epc])).statusCode).toBe(409);
    const tr = await t.post('/api/operations/transfers', { fromBranchId: dxb.branchId, toBranchId: auh.branchId, reasonCode: 'reallocation', selectionMode: 'register', assetIds: [a.id] });
    expect(tr.json().error).toMatch(/checked out/);
    expect((await t.put(`/api/assets/${a.id}`, { custodianEmployeeId: null })).statusCode).toBe(409);

    const held = await t.hh(dxb.deviceId, `/api/handheld/checkouts?badge=${emp.badge}`);
    expect(held.json().held).toHaveLength(1);

    expect((await checkIn([a.epc], {}, auh.deviceId)).statusCode).toBe(409);
    expect((await checkIn([a.epc], { toLocationId: auh.roomId })).statusCode).toBe(409);
    const back = await checkIn([a.epc]);
    expect(back.json().returned).toHaveLength(1);
    expect((await checkIn([a.epc])).json()).toMatchObject({ returned: [], notCheckedOut: [expect.any(String)] });
    expect(await t.assetRow(a.id)).toMatchObject({ status: 'in_store', custodian_employee_id: null, lock: null });
    expect(await row(a.id)).toMatchObject({ status: 'returned', close_method: 'scan' });
    const events = (await pool.query(`SELECT event_type::text FROM app.asset_history WHERE asset_id = $1 AND event_type IN ('checked_out', 'checked_in')`, [a.id])).rows;
    expect(events).toHaveLength(2);
  }, 90_000);

  it('refuses check-outs that break a rule and rolls the whole upload back', async () => {
    const emp = await t.employee(dxb.branchId);
    const gone = await t.employee(dxb.branchId, day(-3));
    const ok = await t.taggedAsset(dxb);
    const away = await t.taggedAsset(auh);
    const lost = await t.taggedAsset(dxb);
    await markMissing(lost.id);
    expect((await checkOut('nobody', [ok.epc])).statusCode).toBe(404);
    expect((await checkOut(gone.badge, [ok.epc])).json().error).toMatch(/left/);
    expect((await checkOut(emp.badge, [ok.epc], { dueDate: day(-1) })).statusCode).toBe(400);
    expect((await checkOut(emp.badge, [ok.epc], { signature: '' })).statusCode).toBe(400);
    expect((await checkOut(emp.badge, [ok.epc], { signature: Buffer.from('not an image').toString('base64') })).statusCode).toBe(415);
    expect((await checkOut(emp.badge, [ok.epc, away.epc])).statusCode).toBe(409);
    expect((await checkOut(emp.badge, [ok.epc, lost.epc])).json().error).toMatch(/is missing/);
    expect((await checkOut(emp.badge, [ok.epc, 'E2801160600CDEADBEEF0000'])).statusCode).toBe(409);
    expect(await t.assetRow(ok.id)).toMatchObject({ status: 'in_use', lock: null });

    // Two handhelds at once: exactly one wins
    const both = await Promise.all([checkOut(emp.badge, [ok.epc]), checkOut(emp.badge, [ok.epc])]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
  }, 90_000);

  it('works out overdue and due soon, and lets the web extend, remind and close without a scan', async () => {
    const emp = await t.employee(dxb.branchId);
    const a = await t.taggedAsset(dxb);
    const code = (await checkOut(emp.badge, [a.epc], { dueDate: day(2) })).json().codes[0] as string;
    let list = await listed(code);
    expect(list.rows[0]).toMatchObject({ statusLabel: 'Due soon', signed: true, employeeCode: emp.code });
    const id = list.rows[0].id as string;

    await pool.query(`UPDATE app.checkouts SET checked_out_at = now() - interval '10 days', due_at = now() - interval '4 days' WHERE id = $1`, [id]);
    list = await listed(code);
    expect(list.rows[0].statusLabel).toBe('Overdue');
    expect(list.kpis.overdue).toBeGreaterThan(0);
    expect((await row(a.id)).status).toBe('checked_out'); // overdue is never stored

    expect((await t.post(`/api/operations/checkouts/${id}/remind`, {}, t.leena)).statusCode).toBe(403);
    expect((await t.post(`/api/operations/checkouts/${id}/remind`, {})).json().recipients).toBeGreaterThan(0);
    expect((await t.post(`/api/operations/checkouts/${id}/extend`, { dueDate: day(-1) })).statusCode).toBe(400);
    expect((await t.post(`/api/operations/checkouts/${id}/extend`, { dueDate: day(30) })).statusCode).toBe(200);
    expect((await listed(code)).rows[0]).toMatchObject({ statusLabel: 'Checked out', remindedAt: null });

    expect((await t.post(`/api/operations/checkouts/${id}/close`, { note: '' })).statusCode).toBe(400);
    expect((await t.post(`/api/operations/checkouts/${id}/close`, { note: 'Handed in, tag unreadable' })).statusCode).toBe(200);
    expect((await t.post(`/api/operations/checkouts/${id}/close`, { note: 'again' })).statusCode).toBe(409);
    expect(await row(a.id)).toMatchObject({ status: 'returned', close_method: 'without_scan' });
    expect((await t.assetRow(a.id)).status).toBe('in_use');

    const csv = await t.get('/api/operations/export?tab=check-outs&q=' + emp.code);
    expect(csv.headers['content-type']).toContain('text/csv');
  }, 90_000);

  it('recovers a missing checked-out asset when it is scanned back, and flags damage', async () => {
    const emp = await t.employee(dxb.branchId);
    const a = await t.taggedAsset(dxb);
    expect((await checkOut(emp.badge, [a.epc])).statusCode).toBe(201);
    await markMissing(a.id);
    const back = await checkIn([a.epc], { damagedEpcs: [a.epc] });
    expect(back.json()).toMatchObject({ damaged: [expect.any(String)] });
    expect(await t.assetRow(a.id)).toMatchObject({ status: 'in_use', condition: 'damaged', lock: null });
    expect((await pool.query(`SELECT status::text FROM app.missing_cases WHERE asset_id = $1`, [a.id])).rows[0].status).toBe('recovered');
  }, 90_000);

  it('clears a leaver only when nothing is held', async () => {
    const emp = await t.employee(dxb.branchId, day(5));
    const out = await t.taggedAsset(dxb);
    const custody = await t.taggedAsset(dxb, { custodianEmployeeId: emp.id });
    expect((await checkOut(emp.badge, [out.epc])).statusCode).toBe(201);

    const list = (await t.get(`/api/operations/checkouts?q=${emp.code}`)).json();
    expect(list.rows[0].statusLabel).toBe('Leaving');
    expect((await t.get(`/api/operations/employees?q=${emp.code}`)).json().employees).toHaveLength(1);

    let c = (await t.get(`/api/operations/clearances/${emp.id}`)).json();
    expect(c.held).toBe(2);
    expect(c.items.map((i: { how: string }) => i.how).sort()).toEqual(['checked_out', 'custodian']);
    expect(c.can.signOff).toBe(false);
    expect((await t.post(`/api/operations/clearances/${emp.id}/sign-off`, {})).statusCode).toBe(409);
    expect((await t.post(`/api/operations/clearances/${emp.id}/remind`, {})).statusCode).toBe(200);
    expect((await t.get(`/api/operations/clearances/${emp.id}`)).json().remindedAt).not.toBeNull();

    await checkIn([out.epc]);
    expect((await t.put(`/api/assets/${custody.id}`, { custodianEmployeeId: null })).statusCode).toBe(200);
    c = (await t.get(`/api/operations/clearances/${emp.id}`)).json();
    expect(c).toMatchObject({ held: 0, can: { signOff: true } });
    expect(c.items.map((i: { how: string }) => i.how)).toEqual(['returned']);
    expect((await t.post(`/api/operations/clearances/${emp.id}/sign-off`, {})).statusCode).toBe(200);
    expect((await t.get(`/api/operations/clearances/${emp.id}`)).json().clearedAt).not.toBeNull();
  }, 90_000);

  it('moves assets inside a branch only', async () => {
    const other = await t.site('DXB');
    const a = await t.taggedAsset(dxb);
    expect((await t.hh(dxb.deviceId, '/api/handheld/moves', { epcs: [a.epc], toLocationId: auh.roomId })).statusCode).toBe(400);
    const r = await t.hh(dxb.deviceId, '/api/handheld/moves', { epcs: [a.epc], toLocationId: other.roomId, reasonCode: 'office_relocation' });
    expect(r.json().moved).toBe(1);
    expect((await t.assetRow(a.id)).location_id).toBe(other.roomId);
    expect((await t.hh(dxb.deviceId, '/api/handheld/moves', { epcs: [a.epc], toLocationId: other.roomId })).json().moved).toBe(0);
  }, 60_000);
  it('moves, checks out and checks in an asset that has no tag, by its id', async () => {
    const other = await t.site('DXB');
    const emp = await t.employee(dxb.branchId);
    const made = await t.post('/api/assets', { name: 'Untagged asset', categoryId: t.categoryId, branchId: dxb.branchId, locationId: dxb.roomId, quantity: 1, cost: 10, status: 'in_use' });
    expect(made.statusCode).toBe(201);
    const id = made.json().created[0].id as string;
    t.assetIds.push(id);
    // nothing chosen is refused
    expect((await t.hh(dxb.deviceId, '/api/handheld/moves', { toLocationId: other.roomId })).statusCode).toBe(400);
    expect((await t.hh(dxb.deviceId, '/api/handheld/moves', { assetIds: [id], toLocationId: other.roomId })).json().moved).toBe(1);
    expect((await t.assetRow(id)).location_id).toBe(other.roomId);
    expect((await t.hh(dxb.deviceId, '/api/handheld/moves', { assetIds: [randomUUID()], toLocationId: other.roomId })).json().unknown).toHaveLength(1);

    const clientRef = randomUUID();
    const out = await t.hh(dxb.deviceId, '/api/handheld/checkouts', { badge: emp.badge, assetIds: [id], signature: PNG, clientRef });
    expect(out.statusCode).toBe(201);
    expect((await t.hh(dxb.deviceId, '/api/handheld/checkouts', { badge: emp.badge, assetIds: [id], signature: PNG, clientRef })).json().repeated).toBe(true);
    expect(await t.assetRow(id)).toMatchObject({ status: 'checked_out', custodian_employee_id: emp.id });
    const back = await t.hh(dxb.deviceId, '/api/handheld/checkins', { assetIds: [id], damagedAssetIds: [id] });
    expect(back.json().returned).toHaveLength(1);
    expect((await t.assetRow(id)).condition).toBe('damaged');
  }, 60_000);
});
