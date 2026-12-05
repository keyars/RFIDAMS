import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { pool, withTenantContext } from '../src/db.js';
import { expectedCountFor } from '../src/lib/audit-engine.js';
import { DEV_ACCOUNTS } from '../src/seed-dev-auth.js';
import { operationsContext, type OperationsContext, type TestSite } from './operations-helpers.js';

describe('RFIDAMS Operations rules, permissions and agreement with other modules', () => {
  let t: OperationsContext;
  let dxb: TestSite;
  let auh: TestSite;
  let leenaRole: string;

  beforeAll(async () => {
    t = await operationsContext();
    dxb = await t.site('DXB');
    auh = await t.site('AUH');
    leenaRole = (await pool.query<{ role_id: string }>(`SELECT role_id FROM app.users WHERE email = $1`, [DEV_ACCOUNTS[2].email])).rows[0].role_id;
  }, 60_000);

  afterAll(async () => {
    await pool.query(`UPDATE app.users SET role_id = $2 WHERE email = $1`, [DEV_ACCOUNTS[2].email, leenaRole]);
    await t.close();
  });

  const rulesBody = (r: any, extra: Record<string, unknown> = {}) => ({ ...r.settings, transferRoleIds: r.transferRoleIds, disposalRoleIds: r.disposalRoleIds, ...extra });

  it('saves the rules, uses them for new requests only, and refuses bad ones', async () => {
    expect((await t.get('/api/operations/rules', t.omar)).statusCode).toBe(403);
    const original = (await t.get('/api/operations/rules')).json();
    const finance = original.disposalRoles.find((r: { name: string }) => r.name === 'Finance').id;

    const asset = await t.taggedAsset(dxb);
    const ask = (id: string) => t.post('/api/operations/disposals', { assetIds: [id], method: 'scrap', reasonCode: 'end_of_life' });
    const earlier = (await ask(asset.id)).json().id;

    try {
      const bad = async (extra: Record<string, unknown>, text: RegExp) => {
        const r = await t.put('/api/operations/rules', rulesBody(original, extra));
        expect(r.statusCode, r.body).toBe(400);
        expect(r.json().error).toMatch(text);
      };
      await bad({ disposalRoleIds: [] }, /at least one step/);
      await bad({ disposalRoleIds: [finance, finance] }, /twice/);
      // Finance may approve disposals but not transfers
      await bad({ transferRoleIds: [finance] }, /permission to approve transfers/);
      await bad({ defaultCheckoutDays: 0 }, /at least 1/);

      const saved = await t.put('/api/operations/rules', rulesBody(original, { disposalRoleIds: [finance], defaultCheckoutDays: 9 }));
      expect(saved.statusCode, saved.body).toBe(200);
      expect((await t.get('/api/operations/options')).json().settings.defaultCheckoutDays).toBe(9);

      const other = await t.taggedAsset(dxb);
      const later = (await ask(other.id)).json().id;
      const roles = async (id: string) => (await t.get(`/api/operations/disposals/${id}`)).json().steps.map((s: { role: string }) => s.role);
      expect(await roles(later)).toEqual(['Finance']);
      expect(await roles(earlier)).toEqual(['Branch Manager', 'Finance']);
    } finally {
      expect((await t.put('/api/operations/rules', rulesBody(original))).statusCode).toBe(200);
    }
    expect((await t.get('/api/operations/rules')).json()).toMatchObject({ disposalRoleIds: original.disposalRoleIds, settings: original.settings });
  }, 60_000);

  it('allows each role exactly its own Operations actions', async () => {
    const id = randomUUID();
    const routes: Array<[string, 'GET' | 'POST' | 'PUT', string, string]> = [
      ['read', 'GET', '/api/operations/summary', 'operation.read'],
      ['read', 'GET', '/api/operations/disposals', 'operation.read'],
      ['transfer request', 'POST', '/api/operations/transfers', 'transfer.request'],
      ['transfer approve', 'POST', `/api/operations/transfers/${id}/decision`, 'transfer.approve'],
      ['check-out manage', 'POST', `/api/operations/checkouts/${id}/extend`, 'checkout.manage'],
      ['maintenance manage', 'POST', '/api/operations/maintenance/schedules', 'maintenance.manage'],
      ['disposal request', 'POST', '/api/operations/disposals', 'disposal.request'],
      ['disposal approve', 'POST', `/api/operations/disposals/${id}/decision`, 'disposal.approve'],
      ['rules', 'PUT', '/api/operations/rules', 'settings.manage'],
    ];
    const everything = routes.map((r) => r[3]);
    const expected: Record<string, string[]> = {
      'Company Admin': everything,
      'Branch Manager': everything.filter((p) => p !== 'settings.manage'),
      'Store Keeper': ['operation.read', 'transfer.request', 'checkout.manage'],
      Finance: ['operation.read', 'disposal.approve'],
      Auditor: ['operation.read'],
    };
    // Only three accounts can sign in during tests, so the third takes each role in turn
    for (const [role, allowed] of Object.entries(expected)) {
      const changed = await pool.query(
        `UPDATE app.users u SET role_id = r.id FROM app.roles r WHERE u.email = $1 AND r.company_id = u.company_id AND r.name = $2`,
        [DEV_ACCOUNTS[2].email, role],
      );
      expect(changed.rowCount).toBe(1);
      for (const [label, method, url, permission] of routes) {
        const res = await t.app.inject({ method, url, headers: { cookie: t.leena }, payload: method === 'GET' ? undefined : {} });
        expect(res.statusCode === 403, `${role} · ${label} → ${res.statusCode}`).toBe(!allowed.includes(permission));
        expect(res.statusCode, `${role} · ${label}`).toBeLessThan(500);
      }
      // Money on disposals is only for people who ask for, approve or may see values
      const money = (await t.get('/api/operations/disposals', t.leena)).json().kpis.waitingValue;
      expect(money === null, `${role} sees disposal values`).toBe(['Store Keeper', 'Auditor'].includes(role));
    }
  }, 60_000);

  it('shows the same figures on the Dashboard as in Operations', async () => {
    const dash = (await t.get('/api/dashboard?branch=all')).json();
    const due = (name: RegExp) => dash.dueSoon.find((d: { name: string }) => name.test(d.name)).n;
    const summary = (await t.get('/api/operations/summary')).json();
    const checkouts = (await t.get('/api/operations/checkouts')).json();
    expect(due(/Maintenance due/)).toBe(summary.counts.maintenance.toLocaleString('en-US'));
    expect(due(/Overdue check-outs/)).toBe(checkouts.kpis.overdue.toLocaleString('en-US'));
  }, 60_000);

  it('leaves assets on the road out of an audit count', async () => {
    const stays = await t.taggedAsset(dxb);
    const goes = await t.taggedAsset(dxb);
    const expected = () => withTenantContext({ companyId: t.companyId, userId: t.userId, scopeAll: true }, (c) => expectedCountFor(c, dxb.roomId, []));
    const before = await expected();
    const tr = await t.post('/api/operations/transfers', { fromBranchId: dxb.branchId, toBranchId: auh.branchId, toLocationId: auh.roomId, reasonCode: 'reallocation', selectionMode: 'register', assetIds: [goes.id] });
    t.transferIds.push(tr.json().id);
    expect((await t.post(`/api/operations/transfers/${tr.json().id}/decision`, { decision: 'approved' }, t.omar)).statusCode).toBe(200);
    expect(await expected()).toBe(before);
    expect((await t.hh(dxb.deviceId, `/api/handheld/transfers/${tr.json().id}/dispatch`, { epcs: [goes.epc] })).statusCode).toBe(200);
    expect(await expected()).toBe(before - 1);
    expect((await t.assetRow(stays.id)).status).toBe('in_use');
  }, 60_000);
});
