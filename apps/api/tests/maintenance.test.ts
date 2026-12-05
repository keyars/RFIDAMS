import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { pool, withTenantContext } from '../src/db.js';
import { sendDueReminders } from '../src/lib/maintenance.js';
import { operationsContext, type OperationsContext, type TestSite } from './operations-helpers.js';

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('RFIDAMS Maintenance API (schedules, visits, records, files, contracts, reminders)', () => {
  let t: OperationsContext;
  let dxb: TestSite;
  let auh: TestSite;
  let vendorId: string;
  let subCategory: { id: string; categoryId: string };

  beforeAll(async () => {
    t = await operationsContext();
    dxb = await t.site('DXB');
    auh = await t.site('AUH');
    vendorId = (await pool.query(`SELECT id FROM app.vendors WHERE company_id = $1 AND is_active ORDER BY name LIMIT 1`, [t.companyId])).rows[0].id;
    // A sub-category of its own so counts are exact
    const categoryId = (await pool.query(`SELECT id FROM app.categories WHERE company_id = $1 ORDER BY code LIMIT 1`, [t.companyId])).rows[0].id;
    const code = `OPS${randomUUID().slice(0, 5).toUpperCase()}`;
    const id = (
      await pool.query(`INSERT INTO app.sub_categories (company_id, category_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id`, [t.companyId, categoryId, code, `Operations test ${code}`])
    ).rows[0].id;
    subCategory = { id, categoryId };
  }, 60_000);

  afterAll(async () => {
    await pool.query(`DELETE FROM app.maintenance_schedules WHERE target_id = $1`, [subCategory.id]);
    await pool.query(`UPDATE app.sub_categories SET is_active = false WHERE id = $1`, [subCategory.id]);
    await t.close();
  });

  const asset = (at: TestSite = dxb) => t.taggedAsset(at, { categoryId: subCategory.categoryId, subCategoryId: subCategory.id });
  const dueRows = async (scheduleId: string) =>
    (await pool.query(`SELECT asset_id, to_char(next_due_date, 'YYYY-MM-DD') AS due, to_char(last_done_date, 'YYYY-MM-DD') AS done FROM app.maintenance_due WHERE schedule_id = $1 ORDER BY next_due_date`, [scheduleId])).rows;
  const upload = async (content: Buffer, name: string, cookie = t.sara) => {
    const boundary = '----opstest';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return t.app.inject({ method: 'POST', url: '/api/files', headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
  };
  const schedule = async (extra: Record<string, unknown>, cookie = t.sara) =>
    t.post('/api/operations/maintenance/schedules', { kind: 'inspection', everyMonths: 3, certificateRequired: false, remindDaysBefore: 14, ...extra }, cookie);
  const view = async (assetId: string, cookie = t.sara) => (await t.get(`/api/operations/maintenance/assets/${assetId}`, cookie)).json();

  it('creates due dates for every matching asset, spreads them, and lets new assets join', async () => {
    const a = await asset();
    const b = await asset(auh);
    expect((await schedule({ targetType: 'sub_category', targetId: subCategory.id }, t.omar)).statusCode).toBe(403);
    const r = await schedule({ targetType: 'sub_category', targetId: subCategory.id });
    expect(r.statusCode).toBe(201);
    expect(r.json().assets).toBe(2);
    t.scheduleIds.push(r.json().id);
    expect((await schedule({ targetType: 'sub_category', targetId: subCategory.id })).statusCode).toBe(409);
    expect((await dueRows(r.json().id)).map((x) => x.due)).toEqual([day(0), day(1)]);

    const c = await asset();
    let rows = await dueRows(r.json().id);
    expect(rows).toHaveLength(3);
    expect(rows.find((x) => x.asset_id === c.id)!.due).toBe(day(91));
    expect((await t.post(`/api/assets/${c.id}/soft-delete`, { reason: 'Test delete' })).statusCode).toBe(200);
    expect(await dueRows(r.json().id)).toHaveLength(2);

    expect((await t.put(`/api/operations/maintenance/schedules/${r.json().id}`, { isActive: false })).statusCode).toBe(200);
    rows = await dueRows(r.json().id);
    expect(rows).toHaveLength(0);
    expect([a.id, b.id]).toHaveLength(2);
  }, 90_000);

  it('sends for service, requires the certificate, and sets the next due date', async () => {
    const a = await asset();
    const created = await schedule({ targetType: 'asset', targetId: a.id, certificateRequired: true, vendorId, firstDueOn: day(3), everyMonths: 6 });
    expect(created.statusCode).toBe(201);
    const scheduleId = created.json().id as string;
    t.scheduleIds.push(scheduleId);
    let list = (await t.get(`/api/operations/maintenance?q=${(await view(a.id)).asset.code}`)).json();
    expect(list.rows[0]).toMatchObject({ statusLabel: 'Due soon', schedule: 'Calibration · every 6 months'.replace('Calibration', 'Inspection') });

    const send = await t.post('/api/operations/maintenance/send', { assetId: a.id, scheduleId, kind: 'inspection', vendorId });
    expect(send.statusCode).toBe(201);
    expect(await t.assetRow(a.id)).toMatchObject({ status: 'under_repair', lock: 'service' });
    expect((await t.post('/api/operations/maintenance/send', { assetId: a.id, kind: 'inspection' })).statusCode).toBe(409);
    expect((await t.put(`/api/assets/${a.id}`, { status: 'in_use' })).statusCode).toBe(409);
    list = (await t.get(`/api/operations/maintenance?status=away&q=${(await view(a.id)).asset.code}`)).json();
    expect(list.rows[0]).toMatchObject({ statusLabel: 'Under maintenance' });

    const record = { assetId: a.id, scheduleId, kind: 'inspection', performedOn: day(0), cost: 450, whatWasDone: 'Full inspection' };
    const noCert = await t.post('/api/operations/maintenance/records', record);
    expect(noCert.statusCode).toBe(400);
    expect(noCert.json().error).toMatch(/certificate/);
    expect((await t.post('/api/operations/maintenance/records', { ...record, performedOn: day(1) })).statusCode).toBe(400);

    expect((await upload(Buffer.from('MZ not a document'), 'virus.pdf')).statusCode).toBe(415);
    expect((await upload(Buffer.concat([Buffer.from('%PDF'), Buffer.alloc(10 * 1024 * 1024)]), 'big.pdf')).statusCode).toBe(413);
    expect((await upload(Buffer.from('%PDF-1.4 test'), 'cert.pdf', t.leena)).statusCode).toBe(403);
    const file = await upload(Buffer.from('%PDF-1.4 test certificate'), '../../cert.pdf');
    expect(file.statusCode).toBe(201);
    expect(file.json().name).toBe('cert.pdf');

    const done = await t.post('/api/operations/maintenance/records', { ...record, certificateFileId: file.json().id });
    expect(done.statusCode).toBe(201);
    expect(done.json().nextDue).toBe(day(183));
    expect(await t.assetRow(a.id)).toMatchObject({ status: 'in_use', lock: null });
    expect(await dueRows(scheduleId)).toEqual([{ asset_id: a.id, due: day(183), done: day(0) }]);

    const v = await view(a.id);
    expect(v.history[0]).toMatchObject({ cost: 450, certificate: 'cert.pdf' });
    const got = await t.get(`/api/operations/maintenance/records/${v.history[0].id}/certificate`);
    expect(got.rawPayload.toString()).toContain('%PDF-1.4 test certificate');
    expect((await t.get(`/api/operations/maintenance/records/${v.history[0].id}/report`)).statusCode).toBe(404);
    expect((await t.get(`/api/operations/maintenance?status=done&q=${v.asset.code}`)).json().rows[0]).toMatchObject({ statusLabel: 'Done', due: day(0) });

    // An older record entered afterwards does not pull the date back
    await t.post('/api/operations/maintenance/records', { ...record, performedOn: day(-30), certificateFileId: file.json().id });
    expect((await dueRows(scheduleId))[0].due).toBe(day(183));
    expect((await t.get('/api/operations/maintenance', t.leena)).json().kpis.cost).toBeGreaterThanOrEqual(900);
  }, 120_000);

  it('cancels a visit and restores the earlier status, and refuses unavailable assets', async () => {
    const a = await t.taggedAsset(dxb, { status: 'in_store' });
    expect((await t.post('/api/operations/maintenance/send', { assetId: a.id, kind: 'corrective' })).statusCode).toBe(201);
    expect((await t.post('/api/operations/maintenance/cancel-visit', { assetId: a.id, reason: '' })).statusCode).toBe(400);
    expect((await t.post('/api/operations/maintenance/cancel-visit', { assetId: a.id, reason: 'Not needed' })).statusCode).toBe(200);
    expect(await t.assetRow(a.id)).toMatchObject({ status: 'in_store', lock: null });

    const moving = await t.taggedAsset(dxb);
    expect((await t.post('/api/operations/transfers', { fromBranchId: dxb.branchId, toBranchId: auh.branchId, reasonCode: 'reallocation', selectionMode: 'register', assetIds: [moving.id] })).statusCode).toBe(201);
    expect((await t.post('/api/operations/maintenance/send', { assetId: moving.id, kind: 'corrective' })).json().error).toMatch(/on a transfer/);

    const far = await t.taggedAsset(auh);
    expect((await t.post('/api/operations/maintenance/send', { assetId: far.id, kind: 'corrective' }, t.omar)).statusCode).toBe(409);
    expect((await t.get(`/api/operations/maintenance/assets/${far.id}`, t.omar)).statusCode).toBe(404);
    expect((await t.post('/api/operations/maintenance/send', { assetId: far.id, kind: 'corrective' }, t.leena)).statusCode).toBe(403);
  }, 90_000);

  it('keeps service contracts and warns about the ones ending soon', async () => {
    const body = { vendorId, name: `Operations test contract ${randomUUID().slice(0, 6)}`, startsOn: day(-300), endsOn: day(1), value: 12000 };
    expect((await t.post('/api/operations/maintenance/contracts', body, t.omar)).statusCode).toBe(403);
    expect((await t.post('/api/operations/maintenance/contracts', { ...body, startsOn: day(5) })).statusCode).toBe(400);
    const r = await t.post('/api/operations/maintenance/contracts', body);
    expect(r.statusCode).toBe(201);
    t.contractIds.push(r.json().id);
    const find = async () => (await t.get('/api/operations/maintenance')).json().contracts.find((c: { id: string }) => c.id === r.json().id);
    expect(await find()).toMatchObject({ expiringSoon: true, value: 12000 });
    expect((await t.put(`/api/operations/maintenance/contracts/${r.json().id}`, { ...body, isActive: false })).statusCode).toBe(200);
    expect(await find()).toBeUndefined();
  }, 60_000);

  it('sends each due reminder once', async () => {
    const a = await asset();
    const r = await schedule({ targetType: 'asset', targetId: a.id, firstDueOn: day(5), kind: 'preventive' });
    t.scheduleIds.push(r.json().id);
    const run = () => withTenantContext({ companyId: t.companyId, scopeAll: true }, (c) => sendDueReminders(c, t.companyId, 7));
    await run();
    expect((await pool.query(`SELECT to_char(reminded_for, 'YYYY-MM-DD') AS r FROM app.maintenance_due WHERE schedule_id = $1`, [r.json().id])).rows[0].r).toBe(day(5));
    expect(await run()).toEqual({ maintenance: 0, checkouts: 0 });
  }, 90_000);
});
