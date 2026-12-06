import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';
import { signHandheldCalls } from './handheld-helpers.js';

function parseSetCookies(res: { headers: Record<string, unknown> }): Record<string, string> {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const jar: Record<string, string> = {};
  for (const line of arr) {
    const [pair] = String(line).split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) jar[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return jar;
}
const cookieHeader = (jar: Record<string, string>) =>
  Object.entries(jar)
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

async function loginAs(app: FastifyInstance, email: string, totpSecret: string) {
  const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: DEV_PASSWORD } });
  expect(r1.statusCode).toBe(200);
  const r2 = await app.inject({
    method: 'POST',
    url: '/api/auth/mfa/verify',
    headers: { cookie: cookieHeader(parseSetCookies(r1)) },
    payload: { code: generateTotpCode(totpSecret) },
  });
  expect(r2.statusCode).toBe(200);
  return cookieHeader(parseSetCookies(r2));
}

let restoreHandhelds: () => Promise<void>;

describe('RFIDAMS Audits API (plans, tasks, handheld counting, On hold gate, review, approve/reject effects)', () => {
  let app: FastifyInstance;
  let sara = ''; // counter (Company Admin)
  let omar = ''; // reviewer (Branch Manager, Dubai HQ)
  let deviceId = '';
  let testLocationId = '';
  let otherLocationId = '';
  const assetIds: string[] = [];
  const epcs: string[] = [];
  let misplacedAssetId = '';
  let misplacedEpc = '';
  const planIds: string[] = [];
  const extraLocationIds: string[] = [];
  let sessionId = '';

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restoreHandhelds = signHandheldCalls(app);
    sara = await loginAs(app, DEV_ACCOUNTS[0].email, DEV_ACCOUNTS[0].totpSecret!);
    omar = await loginAs(app, DEV_ACCOUNTS[1].email, DEV_ACCOUNTS[1].totpSecret!);

    const lk = (await app.inject({ method: 'GET', url: '/api/assets/lookups', headers: { cookie: sara } })).json();
    const dxb = lk.branches.find((b: { code: string }) => b.code === 'DXB');
    const root = lk.locations.find((l: { branchId: string; path: string }) => l.branchId === dxb.id && !l.path.includes('.'));
    otherLocationId = lk.locations.find((l: { branchId: string; path: string }) => l.branchId === dxb.id && l.path.includes('.')).id;
    const suffix = Date.now().toString(36).toUpperCase();
    const loc = await app.inject({
      method: 'POST',
      url: '/api/locations',
      headers: { cookie: sara },
      payload: { parentId: root.id, type: 'room', code: `AUDT-${suffix}`, name: `Audit test room ${suffix}`, createTag: false },
    });
    expect(loc.statusCode).toBe(201);
    testLocationId = loc.json().location.id;

    const mk = async (locationId: string, qty: number) => {
      const r = await app.inject({
        method: 'POST',
        url: '/api/assets',
        headers: { cookie: sara },
        payload: { name: 'Audit test asset', categoryId: lk.categories[0].id, branchId: dxb.id, locationId, quantity: qty },
      });
      expect(r.statusCode).toBe(201);
      return (r.json().created as Array<{ id: string }>).map((a) => a.id);
    };
    assetIds.push(...(await mk(testLocationId, 3)));
    misplacedAssetId = (await mk(otherLocationId, 1))[0];

    deviceId = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' AND branch_id = $1 ORDER BY name LIMIT 1`, [dxb.id])).rows[0].id;
    // Bind RFID tags on the handheld (tag API) so the assets can be read in the audit
    for (const id of [...assetIds, misplacedAssetId]) {
      const epc = `E2801160600A${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
      const b = await app.inject({ method: 'POST', url: '/api/handheld/tags/bind', headers: { cookie: sara, 'x-device-id': deviceId }, payload: { assetId: id, epc, method: 'scan_to_bind' } });
      expect(b.statusCode).toBe(201);
      if (id === misplacedAssetId) misplacedEpc = epc;
      else epcs.push(epc);
    }
  });

  afterAll(async () => {
    const all = [...assetIds, misplacedAssetId];
    await pool.query(`DELETE FROM app.missing_cases WHERE asset_id = ANY($1::uuid[])`, [all]);
    await pool.query(`DELETE FROM app.asset_tags WHERE asset_id = ANY($1::uuid[])`, [all]);
    await pool.query(`UPDATE app.watchlists SET asset_ids = array(SELECT x FROM unnest(asset_ids) x WHERE NOT (x = ANY($1::uuid[])))`, [all]);
    await pool.query(
      `UPDATE app.assets SET is_active = false, status = 'in_use', tag_state = 'not_tagged', current_epc = NULL,
              custom = custom || '{"_softDelete":{"reason":"audits.test cleanup"}}'::jsonb
        WHERE id = ANY($1::uuid[])`,
      [all],
    );
    await pool.query(`UPDATE app.audit_plans SET status = 'ended', is_active = false, ended_reason = 'test cleanup' WHERE id = ANY($1::uuid[])`, [planIds]);
    await pool.query(
      `UPDATE app.audit_tasks SET status = 'cancelled', cancel_reason = 'test cleanup' WHERE location_id = $1 AND status IN ('not_started')`,
      [testLocationId],
    );
    await pool.query(`UPDATE app.locations SET is_active = false WHERE id = $1`, [testLocationId]);
    await pool.query(`UPDATE app.audit_tasks SET status = 'cancelled', cancel_reason = 'test cleanup' WHERE plan_id = ANY($1::uuid[]) AND status = 'not_started'`, [planIds]);
    await pool.query(`UPDATE app.locations SET is_active = false WHERE id = ANY($1::uuid[])`, [extraLocationIds]);
    await restoreHandhelds();
    await app.close();
    await pool.end();
  });

  it('creates a cycle plan with a preview, generates tasks, and supports pause / resume / end', async () => {
    const body = {
      name: 'Audit test weekly',
      type: 'scheduled',
      locationIds: [testLocationId],
      coverEveryDays: 7,
      workingDays: [1, 2, 3, 4, 5, 6, 7],
      startsOn: new Date().toISOString().slice(0, 10),
      requiresApproval: true,
      tolerancePct: 1,
    };
    const prev = await app.inject({ method: 'POST', url: '/api/audits/plans/preview', headers: { cookie: sara }, payload: body });
    expect(prev.statusCode).toBe(200);
    expect(prev.json().targets).toBe(1);
    expect(prev.json().assets).toBe(3);

    const created = await app.inject({ method: 'POST', url: '/api/audits/plans', headers: { cookie: sara }, payload: body });
    expect(created.statusCode).toBe(201);
    planIds.push(created.json().id);
    expect(created.json().code).toMatch(/^AP-\d{4}$/);
    expect(created.json().tasksCreated).toBeGreaterThanOrEqual(2); // every 7 days over a 14-day horizon

    const tasks = (await app.inject({ method: 'GET', url: `/api/audits/tasks?planId=${created.json().id}&status=open`, headers: { cookie: sara } })).json();
    expect(tasks.items.length).toBe(created.json().tasksCreated);
    expect(tasks.items[0].expected).toBe(3);

    // Generating again does not duplicate
    const again = await app.inject({ method: 'POST', url: `/api/audits/plans/${created.json().id}/generate`, headers: { cookie: sara } });
    expect(again.statusCode).toBe(200);
    const after = (await app.inject({ method: 'GET', url: `/api/audits/tasks?planId=${created.json().id}&status=open`, headers: { cookie: sara } })).json();
    expect(after.total).toBe(tasks.total + again.json().tasksCreated);

    expect((await app.inject({ method: 'POST', url: `/api/audits/plans/${created.json().id}/pause`, headers: { cookie: sara } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/audits/plans/${created.json().id}/resume`, headers: { cookie: sara } })).statusCode).toBe(200);
    const end = await app.inject({ method: 'POST', url: `/api/audits/plans/${created.json().id}/end`, headers: { cookie: sara }, payload: { reason: 'Test finished' } });
    expect(end.statusCode).toBe(200);
    expect(end.json().cancelledTasks).toBeGreaterThanOrEqual(1);

    const summary = await app.inject({ method: 'GET', url: '/api/audits/summary', headers: { cookie: sara } });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().kpis).toHaveProperty('coveragePct');
    const cal = await app.inject({ method: 'GET', url: '/api/audits/calendar', headers: { cookie: sara } });
    expect(cal.json().days.length).toBeGreaterThanOrEqual(28);
  }, 30_000);

  it('runs a handheld audit: reads → finish → On hold → confirm blocked → resolve → confirm → To review', async () => {
    const spot = await app.inject({
      method: 'POST',
      url: '/api/audits/plans',
      headers: { cookie: sara },
      payload: { name: 'Audit test spot', type: 'spot', locationIds: [testLocationId], startsOn: new Date().toISOString().slice(0, 10), assigneeUserId: null },
    });
    expect(spot.statusCode).toBe(201);
    planIds.push(spot.json().id);
    const task = (await app.inject({ method: 'GET', url: `/api/audits/tasks?planId=${spot.json().id}`, headers: { cookie: sara } })).json().items[0];
    expect(task.status).toBe('not_started');

    // Assign to Sara's handheld
    const asg = await app.inject({ method: 'POST', url: '/api/audits/tasks/assign', headers: { cookie: sara }, payload: { taskIds: [task.id], assignedDeviceId: deviceId } });
    expect(asg.json().updated).toBe(1);

    const hh = { cookie: sara, 'x-device-id': deviceId };
    const list = (await app.inject({ method: 'GET', url: '/api/handheld/audit-tasks', headers: hh })).json();
    expect(list.tasks.some((t: { id: string }) => t.id === task.id)).toBe(true);

    const clientSessionId = randomUUID();
    const start = await app.inject({ method: 'POST', url: '/api/handheld/audit-sessions', headers: hh, payload: { taskId: task.id, clientSessionId } });
    expect(start.statusCode).toBe(201);
    sessionId = start.json().id;
    expect(start.json().expected).toBe(3);
    // Idempotent
    const again = await app.inject({ method: 'POST', url: '/api/handheld/audit-sessions', headers: hh, payload: { taskId: task.id, clientSessionId } });
    expect(again.json().id).toBe(sessionId);

    const reads = await app.inject({
      method: 'POST',
      url: `/api/handheld/audit-sessions/${sessionId}/reads`,
      headers: hh,
      payload: {
        reads: [
          { epc: epcs[0], rssi: -48, readCount: 5 },
          { epc: epcs[1], rssi: -52, readCount: 3 },
          { epc: epcs[1], rssi: -40, readCount: 2 },
          { epc: misplacedEpc, rssi: -60 },
          { epc: 'E2801160600FFFFFFF000ABC', rssi: -70 },
        ],
      },
    });
    expect(reads.statusCode).toBe(200);
    expect(reads.json().session).toMatchObject({ found: 2, misplaced: 1, unknown: 1, expected: 3 });

    const fin = await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${sessionId}/finish`, headers: hh });
    expect(fin.statusCode).toBe(200);
    expect(fin.json().status).toBe('on_hold');
    expect(fin.json().report).toMatchObject({ expected: 3, found: 2, missing: 1, misplaced: 1, unknown: 1 });
    expect(fin.json().pendingDecisions).toBe(3);

    const tOnHold = (await app.inject({ method: 'GET', url: `/api/audits/tasks/${task.id}`, headers: { cookie: sara } })).json();
    expect(tOnHold.status).toBe('on_hold');

    // Web review is blocked while on hold
    const early = await app.inject({ method: 'POST', url: `/api/audits/sessions/${sessionId}/approve`, headers: { cookie: omar } });
    expect(early.statusCode).toBe(409);

    // Confirm blocked while decisions are pending
    const blocked = await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${sessionId}/confirm`, headers: hh });
    expect(blocked.statusCode).toBe(409);

    // Invalid action for result type is rejected by the DB rule
    const missingRows = (await app.inject({ method: 'GET', url: `/api/audits/sessions/${sessionId}/results?result=missing`, headers: { cookie: sara } })).json().items;
    const bad = await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${sessionId}/resolve`, headers: hh, payload: { items: [{ resultId: missingRows[0].id, action: 'department_changed' }] } });
    expect(bad.statusCode).toBe(400);

    const r1 = await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${sessionId}/resolve`, headers: hh, payload: { bulk: { result: 'missing', action: 'confirmed_missing' } } });
    expect(r1.json().pendingDecisions).toBe(2);
    await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${sessionId}/resolve`, headers: hh, payload: { bulk: { result: 'misplaced', action: 'department_changed' } } });
    const r3 = await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${sessionId}/resolve`, headers: hh, payload: { bulk: { result: 'unknown', action: 'reported' } } });
    expect(r3.json().pendingDecisions).toBe(0);

    const conf = await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${sessionId}/confirm`, headers: hh, payload: { note: 'Room tidy, one laptop not found' } });
    expect(conf.statusCode).toBe(200);
    expect(conf.json().status).toBe('submitted');

    const review = (await app.inject({ method: 'GET', url: '/api/audits/review', headers: { cookie: omar } })).json();
    expect(review.items.some((i: { id: string }) => i.id === sessionId)).toBe(true);
    const tReview = (await app.inject({ method: 'GET', url: `/api/audits/tasks/${task.id}`, headers: { cookie: sara } })).json();
    expect(tReview.status).toBe('to_review');
  }, 60_000);

  it('blocks self-approval, saves decisions, and approval applies missing / move / location / summary effects', async () => {
    const self = await app.inject({ method: 'POST', url: `/api/audits/sessions/${sessionId}/approve`, headers: { cookie: sara } });
    expect(self.statusCode).toBe(403);

    const detail = (await app.inject({ method: 'GET', url: `/api/audits/sessions/${sessionId}`, headers: { cookie: omar } })).json();
    expect(detail.canReview).toBe(true);
    expect(detail.counts).toMatchObject({ expected: 3, found: 2, missing: 1, misplaced: 1, unknown: 1 });
    expect(detail.overTolerance).toBe(true);

    const dec = await app.inject({ method: 'PATCH', url: `/api/audits/sessions/${sessionId}/decisions`, headers: { cookie: omar }, payload: { all: true, decision: 'mark_missing' } });
    expect(dec.json().updated).toBe(1);

    const before = (await pool.query<{ found: number }>(`SELECT COALESCE(sum(found),0)::int AS found FROM app.summary_audit_daily WHERE day = current_date`)).rows[0].found;
    const ok = await app.inject({ method: 'POST', url: `/api/audits/sessions/${sessionId}/approve`, headers: { cookie: omar }, payload: { comment: 'Looks right' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ markedMissing: 1, moved: 1, found: 2 });

    const missingAsset = assetIds[2];
    const st = await pool.query<{ status: string }>(`SELECT status FROM app.assets WHERE id = $1`, [missingAsset]);
    expect(st.rows[0].status).toBe('missing');
    const mc = await pool.query(`SELECT 1 FROM app.missing_cases WHERE asset_id = $1 AND status = 'missing' AND opened_by_session_id = $2`, [missingAsset, sessionId]);
    expect(mc.rowCount).toBe(1);
    const moved = await pool.query<{ location_id: string }>(`SELECT location_id FROM app.assets WHERE id = $1`, [misplacedAssetId]);
    expect(moved.rows[0].location_id).toBe(testLocationId);
    const loc = await pool.query<{ last_audited_at: Date | null }>(`SELECT last_audited_at FROM app.locations WHERE id = $1`, [testLocationId]);
    expect(loc.rows[0].last_audited_at).not.toBeNull();
    const after = (await pool.query<{ found: number }>(`SELECT COALESCE(sum(found),0)::int AS found FROM app.summary_audit_daily WHERE day = current_date`)).rows[0].found;
    expect(after - before).toBe(2);
    const hist = await pool.query(`SELECT 1 FROM app.asset_history WHERE asset_id = $1 AND event_type = 'audited_missing'`, [missingAsset]);
    expect(hist.rowCount).toBeGreaterThanOrEqual(1);

    const s = (await app.inject({ method: 'GET', url: `/api/audits/sessions/${sessionId}`, headers: { cookie: omar } })).json();
    expect(s.status).toBe('approved');

    const csv = await app.inject({ method: 'GET', url: `/api/audits/sessions/${sessionId}/export`, headers: { cookie: omar } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('missing');
  }, 60_000);

  it('rejects a submitted audit only with a comment and creates a re-audit task', async () => {
    const re = await app.inject({ method: 'POST', url: `/api/audits/sessions/${sessionId}/re-audit`, headers: { cookie: sara } });
    expect(re.statusCode).toBe(201);
    const taskId = re.json().id;
    const hh = { cookie: sara, 'x-device-id': deviceId };
    const start = await app.inject({ method: 'POST', url: '/api/handheld/audit-sessions', headers: hh, payload: { taskId, clientSessionId: randomUUID() } });
    const sid = start.json().id;
    await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${sid}/reads`, headers: hh, payload: { reads: epcs.map((e) => ({ epc: e })).concat([{ epc: misplacedEpc }]) } });
    const fin = await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${sid}/finish`, headers: hh });
    expect(fin.json().report.missing).toBe(0);
    // found_from_lost (the missing asset was found again) must be resolved
    if (fin.json().pendingDecisions > 0) {
      await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${sid}/resolve`, headers: hh, payload: { bulk: { result: 'found_from_lost', action: 'marked_found' } } });
    }
    const conf = await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${sid}/confirm`, headers: hh });
    expect(conf.json().status).toBe('submitted');

    const noComment = await app.inject({ method: 'POST', url: `/api/audits/sessions/${sid}/reject`, headers: { cookie: omar }, payload: {} });
    expect(noComment.statusCode).toBe(400);
    const rej = await app.inject({ method: 'POST', url: `/api/audits/sessions/${sid}/reject`, headers: { cookie: omar }, payload: { comment: 'Recount with higher power' } });
    expect(rej.statusCode).toBe(200);
    expect(rej.json().reAuditTaskId).toBeTruthy();
    const t = (await app.inject({ method: 'GET', url: `/api/audits/tasks/${taskId}`, headers: { cookie: sara } })).json();
    expect(t.status).toBe('re_audit');
  }, 60_000);

  async function makeRoom(branchCode: string, label: string, assets: number) {
    const lk = (await app.inject({ method: 'GET', url: '/api/assets/lookups', headers: { cookie: sara } })).json();
    const branch = lk.branches.find((b: { code: string }) => (branchCode === 'OTHER' ? b.code !== 'DXB' : b.code === branchCode));
    const root = lk.locations.find((l: { branchId: string; path: string }) => l.branchId === branch.id && !l.path.includes('.'));
    const code = `AUD${label}-${Date.now().toString(36).toUpperCase()}`;
    const loc = await app.inject({ method: 'POST', url: '/api/locations', headers: { cookie: sara }, payload: { parentId: root.id, type: 'room', code, name: `Audit test ${code}`, createTag: false } });
    expect(loc.statusCode).toBe(201);
    const id = loc.json().location.id as string;
    extraLocationIds.push(id);
    let ids: string[] = [];
    if (assets > 0) {
      const r = await app.inject({ method: 'POST', url: '/api/assets', headers: { cookie: sara }, payload: { name: 'Audit test asset', categoryId: lk.categories[0].id, branchId: branch.id, locationId: id, quantity: assets } });
      expect(r.statusCode).toBe(201);
      ids = (r.json().created as Array<{ id: string }>).map((a) => a.id);
      assetIds.push(...ids);
    }
    return { id, code, assetIds: ids };
  }
  const pathOf = async (id: string) => (await pool.query<{ path: string }>(`SELECT path::text FROM app.locations WHERE id = $1`, [id])).rows[0].path;
  const today = () => new Date().toISOString().slice(0, 10);

  it('freezes web moves while counting, and plan scopes follow a moved location', async () => {
    const frozen = await makeRoom('DXB', 'F', 1);
    const other = await makeRoom('DXB', 'G', 1);
    const plan = await app.inject({ method: 'POST', url: '/api/audits/plans', headers: { cookie: sara }, payload: { name: 'Audit test freeze', type: 'spot', locationIds: [frozen.id], startsOn: today(), freezeMoves: true } });
    expect(plan.statusCode).toBe(201);
    planIds.push(plan.json().id);
    const task = (await app.inject({ method: 'GET', url: `/api/audits/tasks?planId=${plan.json().id}`, headers: { cookie: sara } })).json().items[0];

    const move = (assetId: string, locationId: string) => app.inject({ method: 'PUT', url: `/api/assets/${assetId}`, headers: { cookie: sara }, payload: { locationId } });
    const hh = { cookie: sara, 'x-device-id': deviceId };
    const start = await app.inject({ method: 'POST', url: '/api/handheld/audit-sessions', headers: hh, payload: { taskId: task.id, clientSessionId: randomUUID() } });
    expect(start.statusCode).toBe(201);

    const out = await move(frozen.assetIds[0], other.id);
    expect(out.statusCode).toBe(409);
    expect(out.json().error).toMatch(/Moves are frozen/);
    expect((await move(other.assetIds[0], frozen.id)).statusCode).toBe(409);
    const bulk = await app.inject({ method: 'POST', url: '/api/assets/bulk-update', headers: { cookie: sara }, payload: { ids: frozen.assetIds, locationId: other.id } });
    expect(bulk.statusCode).toBe(409);
    const locMove = () => app.inject({ method: 'POST', url: `/api/locations/${frozen.id}/move`, headers: { cookie: sara }, payload: { targetParentId: other.id, confirmCode: frozen.code } });
    expect((await locMove()).statusCode).toBe(409);

    await app.inject({ method: 'POST', url: `/api/handheld/audit-sessions/${start.json().id}/abandon`, headers: hh, payload: { reason: 'test' } });
    expect((await locMove()).statusCode).toBe(200);
    const scope = (await pool.query<{ s: string[] }>(`SELECT location_scope::text[] AS s FROM app.audit_plans WHERE id = $1`, [plan.json().id])).rows[0].s;
    expect(scope).toEqual([await pathOf(frozen.id)]);
  }, 60_000);

  it('keeps company-wide plans safe from branch-limited users and generates every branch without duplicates', async () => {
    const dxbRoom = await makeRoom('DXB', 'H', 1);
    const farRoom = await makeRoom('OTHER', 'J', 1);
    const body = { name: 'Audit test two branches', type: 'scheduled', locationIds: [dxbRoom.id, farRoom.id], coverEveryDays: 7, workingDays: [1, 2, 3, 4, 5, 6, 7], startsOn: today() };
    const created = await app.inject({ method: 'POST', url: '/api/audits/plans', headers: { cookie: sara }, payload: body });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    planIds.push(id);

    // Omar is limited to Dubai HQ
    for (const action of ['pause', 'generate', 'duplicate']) {
      expect((await app.inject({ method: 'POST', url: `/api/audits/plans/${id}/${action}`, headers: { cookie: omar } })).statusCode).toBe(403);
    }
    expect((await app.inject({ method: 'PUT', url: `/api/audits/plans/${id}`, headers: { cookie: omar }, payload: { ...body, locationIds: [dxbRoom.id] } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/audits/plans', headers: { cookie: omar }, payload: body })).statusCode).toBe(403);

    const reset = async () => {
      await pool.query(`DELETE FROM app.audit_tasks WHERE plan_id = $1`, [id]);
      await pool.query(`UPDATE app.audit_plans SET generated_through = NULL WHERE id = $1`, [id]);
    };
    const perLocation = async () =>
      (await pool.query<{ location_id: string; n: number; days: number }>(`SELECT location_id, count(*)::int AS n, count(DISTINCT due_date)::int AS days FROM app.audit_tasks WHERE plan_id = $1 GROUP BY 1`, [id])).rows;

    await reset();
    expect((await app.inject({ method: 'GET', url: '/api/audits/summary', headers: { cookie: omar } })).statusCode).toBe(200);
    expect((await perLocation()).map((r) => r.location_id).sort()).toEqual([dxbRoom.id, farRoom.id].sort());

    await reset();
    await Promise.all([1, 2, 3, 4].map(() => app.inject({ method: 'GET', url: '/api/audits/calendar', headers: { cookie: sara } })));
    const rows = await perLocation();
    expect(rows.length).toBe(2);
    for (const r of rows) expect(r.n).toBe(r.days);
  }, 60_000);

  it('exports an audit result as PDF', async () => {
    const pdf = await app.inject({ method: 'GET', url: `/api/audits/sessions/${sessionId}/export?format=pdf`, headers: { cookie: omar } });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });
});

