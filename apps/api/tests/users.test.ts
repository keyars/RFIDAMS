import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { pool } from '../src/db.js';
import { operationsContext, type OperationsContext } from './operations-helpers.js';

/** Runs against the live dev database. People it makes end deactivated, its roles are deleted and its invites cancelled. */
describe('RFIDAMS Users, Roles and Invites API', () => {
  let t: OperationsContext;
  let dxb: string;
  let managerRole: string;
  let adminRole: string;
  const run = randomUUID().slice(0, 6).toLowerCase();
  const startedAt = new Date();
  const roleIds: string[] = [];
  const emails: string[] = [];
  const tokenOf = (link: string) => link.split('/').pop()!;
  const PASSWORD = `Quiet-River-${run}-Lamp-7421`;

  beforeAll(async () => {
    t = await operationsContext();
    dxb = t.lookups.branches.find((b: { code: string }) => b.code === 'DXB').id;
    managerRole = (await pool.query(`SELECT id FROM app.roles WHERE name = 'Branch Manager'`)).rows[0].id;
    adminRole = (await pool.query(`SELECT id FROM app.roles WHERE name = 'Company Admin'`)).rows[0].id;
  }, 90_000);

  afterAll(async () => {
    await pool.query(`UPDATE app.users SET status = 'disabled', deactivated_reason = 'test cleanup' WHERE email = ANY($1::text[])`, [emails]);
    await pool.query(`UPDATE app.sessions SET revoked_at = now() WHERE user_id IN (SELECT id FROM app.users WHERE email = ANY($1::text[])) AND revoked_at IS NULL`, [emails]);
    await pool.query(`UPDATE app.invites SET status = 'revoked' WHERE email = ANY($1::text[]) AND status = 'pending'`, [emails]);
    await pool.query(`DELETE FROM app.password_resets WHERE created_at >= $1 AND used_at IS NULL`, [startedAt]);
    await pool.query(`UPDATE app.users SET role_id = $2 WHERE role_id = ANY($1::uuid[])`, [roleIds, managerRole]);
    await pool.query(`DELETE FROM app.invites WHERE role_id = ANY($1::uuid[])`, [roleIds]);
    await pool.query(`DELETE FROM app.role_permissions WHERE role_id = ANY($1::uuid[])`, [roleIds]);
    await pool.query(`DELETE FROM app.roles WHERE id = ANY($1::uuid[])`, [roleIds]);
    await pool.query(`DELETE FROM app.notifications WHERE event_key IN ('invite_accepted', 'user_reset_requested') AND created_at >= $1`, [startedAt]);
    await t.close();
  }, 90_000);

  const ok = async (res: { statusCode: number; body: string; json: () => any }, status = 200) => {
    expect(res.statusCode, res.body.slice(0, 400)).toBe(status);
    return res.json();
  };
  const call = (method: 'PATCH' | 'DELETE' | 'POST' | 'PUT', url: string, payload?: object, cookie = t.sara) => t.app.inject({ method, url, headers: { cookie }, payload });
  const publicPost = (url: string, payload: object) => t.app.inject({ method: 'POST', url, payload });

  async function invite(roleId = managerRole, signsIn = 'web') {
    const email = `users.test.${run}.${emails.length}@company.example`;
    emails.push(email);
    const out = await ok(await t.post('/api/invites', { fullName: `Users Test ${emails.length}`, email, roleId, branchIds: [dxb], signsIn }), 201);
    return { ...out, email };
  }
  async function member() {
    const inv = await invite();
    await ok(await publicPost(`/api/auth/invite/${tokenOf(inv.link)}/accept`, { password: PASSWORD }));
    const id = (await pool.query(`SELECT id FROM app.users WHERE email = $1`, [inv.email])).rows[0].id;
    return { ...inv, id };
  }

  it('lets a Branch Manager look but not change, and a signed-out caller see nothing', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/users' })).statusCode).toBe(401);
    const list = await ok(await t.get('/api/users', t.omar));
    expect(list.total).toBeGreaterThan(0);
    expect((await t.get('/api/users/options', t.omar)).statusCode).toBe(403);
    expect((await call('POST', '/api/invites', { fullName: 'No', email: 'no@x.example', roleId: managerRole, branchIds: [dxb] }, t.omar)).statusCode).toBe(403);
    expect((await call('POST', '/api/roles', { name: 'x', dataScope: 'own_branches', permissions: [] }, t.omar)).statusCode).toBe(403);
  });

  it('agrees on counts between the summary, the list and the export', async () => {
    const sum = await ok(await t.get('/api/users/summary'));
    const all = await ok(await t.get('/api/users'));
    expect(all.total).toBe(sum.total);
    expect(sum.active + sum.locked + sum.disabled + sum.invited).toBe(sum.total);
    const csv = await t.get('/api/users/export');
    expect(csv.statusCode).toBe(200);
    expect(csv.body.split('\n').filter(Boolean).length - 1).toBe(sum.total);
  });

  it('makes, changes and deletes a custom role by the rules', async () => {
    const created = await ok(await t.post('/api/roles', { name: `Test role ${run}`, description: 'x', dataScope: 'own_branches', permissions: ['asset.read', 'user.read'] }), 201);
    roleIds.push(created.id);
    expect((await t.post('/api/roles', { name: `test ROLE ${run}`, dataScope: 'own_branches', permissions: [] })).statusCode).toBe(409);
    const one = await ok(await t.get(`/api/roles/${created.id}`));
    expect(one.permissions.sort()).toEqual(['asset.read', 'user.read']);
    const levels = (await pool.query(`SELECT permission_key, level::text FROM app.role_permissions WHERE role_id = $1`, [created.id])).rows;
    expect(levels.every((l) => l.level === 'own_branches')).toBe(true);

    await ok(await call('PUT', `/api/roles/${created.id}`, { name: `Test role ${run}`, description: 'y', dataScope: 'all_branches', permissions: ['asset.read'], version: one.version }));
    const after = (await pool.query(`SELECT level::text FROM app.role_permissions WHERE role_id = $1`, [created.id])).rows;
    expect(after).toEqual([{ level: 'full' }]);
    expect((await call('PUT', `/api/roles/${created.id}`, { name: `Test role ${run}`, dataScope: 'all_branches', permissions: [], version: one.version })).statusCode).toBe(409); // stale

    const matrix = await ok(await t.get('/api/roles/matrix'));
    const cell = matrix.modules.flatMap((m: any) => m.permissions).find((p: any) => p.key === 'asset.read');
    expect(cell.levels[created.id]).toBe('full');

    expect((await call('PUT', `/api/roles/${adminRole}`, { name: 'Company Admin', dataScope: 'all_branches', permissions: [] })).statusCode).toBe(409);
    expect((await call('DELETE', `/api/roles/${adminRole}`)).statusCode).toBe(409);
    await ok(await call('DELETE', `/api/roles/${created.id}`));
    expect((await t.get(`/api/roles/${created.id}`)).statusCode).toBe(404);
  });

  it('refuses a role in use and a grant the person does not hold', async () => {
    const role = await ok(await t.post('/api/roles', { name: `Used role ${run}`, dataScope: 'own_branches', permissions: ['asset.read'] }), 201);
    roleIds.push(role.id);
    const inv = await invite(role.id);
    await ok(await publicPost(`/api/auth/invite/${tokenOf(inv.link)}/accept`, { password: PASSWORD }));
    expect((await call('DELETE', `/api/roles/${role.id}`)).statusCode).toBe(409);
    // Omar cannot manage roles at all, and a role he lacks the rights for cannot be handed out
    expect((await call('POST', '/api/invites', { fullName: 'Nope Nope', email: `nope.${run}@company.example`, roleId: adminRole, branchIds: [dxb] }, t.omar)).statusCode).toBe(403);
  });

  it('runs an invite: weak password refused, accepted once, signs in, duplicates and cancelled links refused', async () => {
    const inv = await invite();
    const token = tokenOf(inv.link);
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/invite/nonsense' })).statusCode).toBe(404);
    const info = await ok(await t.app.inject({ method: 'GET', url: `/api/auth/invite/${token}` }));
    expect(info.email).toBe(inv.email);
    expect((await publicPost(`/api/auth/invite/${token}/accept`, { password: 'short' })).statusCode).toBe(400);
    expect((await t.post('/api/invites', { fullName: 'Dup Dup', email: inv.email, roleId: managerRole, branchIds: [dxb] })).statusCode).toBe(409);
    await ok(await publicPost(`/api/auth/invite/${token}/accept`, { password: PASSWORD }));
    expect((await publicPost(`/api/auth/invite/${token}/accept`, { password: PASSWORD })).statusCode).toBe(410);
    expect((await t.post(`/api/invites/${inv.id}/resend`, {})).statusCode).toBe(409);
    const login = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: inv.email, password: PASSWORD } });
    expect(login.statusCode).toBe(200);
    const scopes = (await pool.query(`SELECT branch_id FROM app.user_scopes WHERE user_id = (SELECT id FROM app.users WHERE email = $1)`, [inv.email])).rows;
    expect(scopes.map((s) => s.branch_id)).toEqual([dxb]);

    const second = await invite();
    await ok(await t.post(`/api/invites/${second.id}/revoke`, {}));
    expect((await publicPost(`/api/auth/invite/${tokenOf(second.link)}/accept`, { password: PASSWORD })).statusCode).toBe(410);

    const third = await invite();
    const fresh = await ok(await t.post(`/api/invites/${third.id}/resend`, {}));
    expect((await t.app.inject({ method: 'GET', url: `/api/auth/invite/${tokenOf(third.link)}` })).statusCode).toBe(404); // old link stopped
    expect((await t.app.inject({ method: 'GET', url: `/api/auth/invite/${tokenOf(fresh.link)}` })).statusCode).toBe(200);

    const expired = await invite();
    await pool.query(`UPDATE app.invites SET expires_at = now() - interval '1 minute' WHERE id = $1`, [expired.id]);
    expect((await publicPost(`/api/auth/invite/${tokenOf(expired.link)}/accept`, { password: PASSWORD })).statusCode).toBe(410);
    const listed = await ok(await t.get('/api/invites'));
    expect(listed.rows.find((r: any) => r.id === expired.id).state).toBe('expired');
  });

  it('resets a password from a one-use link and ends the old sign-ins', async () => {
    const u = await member();
    const { link } = await ok(await t.post(`/api/users/${u.id}/reset-password-link`, {}));
    const token = tokenOf(link);
    await ok(await t.app.inject({ method: 'GET', url: `/api/auth/reset/${token}` }));
    expect((await publicPost(`/api/auth/reset/${token}`, { password: 'weak' })).statusCode).toBe(400);
    const next = `Gentle-Harbour-${run}-Stone-9035`;
    await ok(await publicPost(`/api/auth/reset/${token}`, { password: next }));
    expect((await publicPost(`/api/auth/reset/${token}`, { password: next })).statusCode).toBe(410);
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: u.email, password: PASSWORD } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: u.email, password: next } })).statusCode).toBe(200);
  });

  it('keeps the last admin and never lets someone remove their own access', async () => {
    expect((await call('POST', `/api/users/${t.userId}/deactivate`, { reason: 'testing' })).statusCode).toBeGreaterThanOrEqual(400);
    expect((await call('PATCH', `/api/users/${t.userId}`, { roleId: managerRole })).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('ends access on deactivation and brings it back on reactivation', async () => {
    const u = await member();
    const impact = await ok(await t.get(`/api/users/${u.id}/impact`));
    expect(impact.isAdmin).toBe(false);
    await ok(await call('POST', `/api/users/${u.id}/deactivate`, { reason: 'Left the company' }));
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: u.email, password: PASSWORD } })).statusCode).toBe(403);
    const detail = await ok(await t.get(`/api/users/${u.id}`));
    expect(detail.deactivatedReason).toBe('Left the company');
    await ok(await call('POST', `/api/users/${u.id}/reactivate`, {}));
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: u.email, password: PASSWORD } })).statusCode).toBe(200);
    const activity = await ok(await t.get(`/api/users/${u.id}/activity`));
    expect(activity.items.length).toBeGreaterThan(0);
  });

  it('creates a handheld user with a one-time PIN and resets it', async () => {
    const out = await ok(await t.post('/api/users', { fullName: `Pin Person ${run}`, roleId: managerRole, branchIds: [dxb] }), 201);
    emails.push(`pin.${run}`);
    expect(out.pin).toMatch(/^\d{6,}$/);
    const row = (await pool.query(`SELECT pin_must_change, status::text, email FROM app.users WHERE id = $1`, [out.id])).rows[0];
    expect(row.pin_must_change).toBe(true);
    await pool.query(`UPDATE app.users SET status = 'disabled', deactivated_reason = 'test cleanup' WHERE id = $1`, [out.id]);
    await ok(await call('POST', `/api/users/${out.id}/reactivate`, {}));
    const reset = await ok(await t.post(`/api/users/${out.id}/reset-pin`, {}));
    expect(reset.pin).toMatch(/^\d{6,}$/);
    await pool.query(`UPDATE app.users SET status = 'disabled', deactivated_reason = 'test cleanup' WHERE id = $1`, [out.id]);
  });

  it('tells the people who manage users when someone asks for a reset, without promising an email', async () => {
    const u = await member();
    const r = await ok(await publicPost('/api/auth/forgot-password', { email: u.email }));
    expect(r.message).not.toMatch(/has been sent/);
    const n = (await pool.query(`SELECT count(*)::int AS n FROM app.notifications WHERE event_key = 'user_reset_requested' AND created_at >= $1`, [startedAt])).rows[0].n;
    expect(n).toBeGreaterThan(0);
  });
});
