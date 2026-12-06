import { expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';
import { signHandheldCalls } from './handheld-helpers.js';

/** Shared setup for the Operations test files: sessions, throw-away rooms and tagged assets, cleanup. */

function cookies(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return arr.map((l) => String(l).split(';')[0]).filter((p) => !p.endsWith('=')).join('; ');
}

async function login(app: FastifyInstance, index: number) {
  const acc = DEV_ACCOUNTS[index];
  const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: acc.email, password: DEV_PASSWORD } });
  expect(r1.statusCode).toBe(200);
  const r2 = await app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { cookie: cookies(r1) }, payload: { code: generateTotpCode(acc.totpSecret!) } });
  expect(r2.statusCode).toBe(200);
  return cookies(r2);
}

export interface TestSite {
  branchId: string;
  roomId: string;
  deviceId: string;
}

export async function operationsContext() {
  const app = await buildApp();
  await app.ready();
  const restoreHandhelds = signHandheldCalls(app);
  const sara = await login(app, 0); // Company Admin
  const omar = await login(app, 1); // Branch Manager, Dubai HQ
  const leena = await login(app, 2); // Finance
  const me = (await pool.query<{ id: string; company_id: string }>(`SELECT id, company_id FROM app.users WHERE email = $1`, [DEV_ACCOUNTS[0].email])).rows[0];

  const assetIds: string[] = [];
  const locationIds: string[] = [];
  const scheduleIds: string[] = [];
  const contractIds: string[] = [];
  const transferIds: string[] = []; // transfers with no assets yet would otherwise be missed

  const get = (url: string, cookie = sara) => app.inject({ method: 'GET', url, headers: { cookie } });
  const send = (method: 'POST' | 'PUT', url: string, payload: unknown, cookie = sara) => app.inject({ method, url, headers: { cookie }, payload: payload as object });
  const post = (url: string, payload: unknown, cookie = sara) => send('POST', url, payload, cookie);
  const put = (url: string, payload: unknown, cookie = sara) => send('PUT', url, payload, cookie);
  const hh = (deviceId: string, url: string, payload?: unknown, cookie = sara) =>
    app.inject({ method: payload ? 'POST' : 'GET', url, headers: { cookie, 'x-device-id': deviceId }, payload: payload as object });

  const lookups = (await get('/api/assets/lookups')).json();
  const categoryId: string = lookups.categories[0].id;

  async function site(branchCode: string): Promise<TestSite> {
    const branch = lookups.branches.find((b: { code: string }) => b.code === branchCode);
    const root = lookups.locations.find((l: { branchId: string; path: string }) => l.branchId === branch.id && !l.path.includes('.'));
    const code = `OPS${branchCode}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const r = await post('/api/locations', { parentId: root.id, type: 'room', code, name: `Operations test ${code}`, createTag: false });
    expect(r.statusCode).toBe(201);
    locationIds.push(r.json().location.id);
    const device = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' AND branch_id = $1 ORDER BY name LIMIT 1`, [branch.id])).rows[0];
    return { branchId: branch.id, roomId: r.json().location.id, deviceId: device.id };
  }

  const employeeIds: string[] = [];
  async function employee(branchId: string, leftOn: string | null = null) {
    const code = `EMPT-${randomUUID().slice(0, 8).toUpperCase()}`;
    const id = (
      await pool.query<{ id: string }>(
        `INSERT INTO app.employees (company_id, employee_code, full_name, branch_id, badge_value, left_on, job_title)
         VALUES ($1, $2, $3, $4, $5, $6, 'Tester') RETURNING id`,
        [me.company_id, code, `Operations test ${code}`, branchId, `BADGE-${code}`, leftOn],
      )
    ).rows[0].id;
    employeeIds.push(id);
    return { id, code, badge: `BADGE-${code}` };
  }

  async function taggedAsset(at: TestSite, extra: Record<string, unknown> = {}) {
    const r = await post('/api/assets', { name: 'Operations test asset', categoryId, branchId: at.branchId, locationId: at.roomId, quantity: 1, cost: 1000, status: 'in_use', ...extra });
    expect(r.statusCode).toBe(201);
    const id = r.json().created[0].id as string;
    assetIds.push(id);
    const epc = `E2801160600C${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
    const bind = await hh(at.deviceId, '/api/handheld/tags/bind', { assetId: id, epc, method: 'scan_to_bind' });
    expect(bind.statusCode).toBe(201);
    return { id, epc };
  }

  const assetRow = async (id: string) =>
    (
      await pool.query<{ status: string; branch_id: string; location_id: string; condition: string | null; lock: string | null; custodian_employee_id: string | null }>(
        `SELECT a.status, a.branch_id, a.location_id, a.condition, a.custodian_employee_id, (SELECT op_type FROM app.operation_locks l WHERE l.asset_id = a.id) AS lock
           FROM app.assets a WHERE a.id = $1`,
        [id],
      )
    ).rows[0];

  /** Removes what the tests made. History, movements and the activity log are append-only and stay. */
  async function close() {
    await pool.query(`DELETE FROM app.employee_clearances WHERE employee_id = ANY($1::uuid[])`, [employeeIds]);
    const transfers = (await pool.query<{ id: string }>(`SELECT DISTINCT transfer_id AS id FROM app.transfer_items WHERE asset_id = ANY($1::uuid[])
        UNION SELECT id FROM app.transfers WHERE from_location_id = ANY($2::uuid[]) OR to_location_id = ANY($2::uuid[]) OR id = ANY($3::uuid[])`, [assetIds, locationIds, transferIds])).rows.map((r) => r.id);
    await pool.query(`DELETE FROM app.approvals WHERE entity_id = ANY($1::uuid[])`, [transfers]);
    await pool.query(`DELETE FROM app.transfer_items WHERE transfer_id = ANY($1::uuid[])`, [transfers]);
    await pool.query(`DELETE FROM app.transfers WHERE id = ANY($1::uuid[])`, [transfers]);
    await pool.query(`DELETE FROM app.checkouts WHERE asset_id = ANY($1::uuid[])`, [assetIds]);
    await pool.query(`DELETE FROM app.maintenance_logs WHERE asset_id = ANY($1::uuid[])`, [assetIds]);
    await pool.query(`DELETE FROM app.maintenance_due WHERE asset_id = ANY($1::uuid[])`, [assetIds]);
    await pool.query(`DELETE FROM app.maintenance_schedules WHERE id = ANY($1::uuid[]) OR target_id = ANY($2::uuid[])`, [scheduleIds, assetIds]);
    await pool.query(`DELETE FROM app.service_contracts WHERE id = ANY($1::uuid[])`, [contractIds]);
    await pool.query(`DELETE FROM app.missing_cases WHERE asset_id = ANY($1::uuid[])`, [assetIds]);
    const disposals = (await pool.query<{ id: string }>(`SELECT id FROM app.disposals WHERE asset_ids && $1::uuid[]`, [assetIds])).rows.map((r) => r.id);
    await pool.query(`DELETE FROM app.approvals WHERE entity_id = ANY($1::uuid[])`, [disposals]);
    await pool.query(`DELETE FROM app.disposals WHERE id = ANY($1::uuid[])`, [disposals]);
    await pool.query(`UPDATE app.watchlists SET asset_ids = ARRAY(SELECT x FROM unnest(asset_ids) x WHERE NOT (x = ANY($1::uuid[]))) WHERE asset_ids && $1::uuid[]`, [assetIds]);
    await pool.query(`DELETE FROM app.asset_tags WHERE asset_id = ANY($1::uuid[])`, [assetIds]);
    await pool.query(`DELETE FROM app.operation_locks WHERE asset_id = ANY($1::uuid[])`, [assetIds]);
    await pool.query(
      `UPDATE app.assets SET is_active = false, status = 'in_use', missing_since = NULL, disposed_at = NULL, tag_state = 'not_tagged', current_epc = NULL,
              custom = custom || '{"_softDelete":{"reason":"operations test cleanup"}}'::jsonb WHERE id = ANY($1::uuid[])`,
      [assetIds],
    );
    await pool.query(`UPDATE app.locations SET is_active = false WHERE id = ANY($1::uuid[])`, [locationIds]);
    // Signature files stay referenced only by deleted check-outs; employees are kept inactive
    await pool.query(`UPDATE app.employees SET is_active = false, left_on = NULL WHERE id = ANY($1::uuid[])`, [employeeIds]);
    await restoreHandhelds();
    await app.close();
    await pool.end();
  }

  return { app, sara, omar, leena, userId: me.id, companyId: me.company_id, lookups, categoryId, get, post, put, hh, site, employee, taggedAsset, assetRow, assetIds, locationIds, transferIds, scheduleIds, contractIds, close };
}

export type OperationsContext = Awaited<ReturnType<typeof operationsContext>>;
