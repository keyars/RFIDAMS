import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';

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

function cookieHeader(jar: Record<string, string>): string {
  return Object.entries(jar)
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function loginAs(app: FastifyInstance, email: string, totpSecret: string) {
  const r1 = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password: DEV_PASSWORD },
  });
  expect(r1.statusCode).toBe(200);
  const jar1 = parseSetCookies(r1);
  const r2 = await app.inject({
    method: 'POST',
    url: '/api/auth/mfa/verify',
    headers: { cookie: cookieHeader(jar1) },
    payload: { code: generateTotpCode(totpSecret) },
  });
  expect(r2.statusCode).toBe(200);
  return parseSetCookies(r2);
}

describe('RFIDAMS Live Dashboard API Suite', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  /** What the register holds right now, so the test does not depend on how much data was added since seeding. */
  const registerCount = async (branchCode?: string) => {
    const r = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.assets a JOIN app.branches b ON b.id = a.branch_id
        WHERE a.is_active AND a.status <> 'disposed' AND a.company_id = (SELECT company_id FROM app.users WHERE email = $1) AND ($2::text IS NULL OR b.code = $2)`,
      [DEV_ACCOUNTS[0].email, branchCode ?? null],
    );
    return r.rows[0].n.toLocaleString('en-US');
  };

  it('rejects unauthenticated GET /api/dashboard with 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/dashboard' });
    expect(res.statusCode).toBe(401);
  });

  it('returns live PostgreSQL metrics for all branches and Dubai HQ with financial values for Company Admin', async () => {
    const sara = DEV_ACCOUNTS[0];
    const cookies = await loginAs(app, sara.email, sara.totpSecret!);

    const allRes = await app.inject({
      method: 'GET',
      url: '/api/dashboard?branch=all',
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(allRes.statusCode).toBe(200);
    const allBody = allRes.json();
    expect(allBody.kpis[0].value).toBe(await registerCount());
    const missing = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.assets WHERE is_active AND status = 'missing' AND company_id = (SELECT company_id FROM app.users WHERE email = $1)`,
      [DEV_ACCOUNTS[0].email],
    );
    expect(allBody.missingTotal).toBe(missing.rows[0].n);
    expect(allBody.missingValueDisplay).toMatch(/^AED /);
    expect(allBody.glValues).toBeTruthy();
    expect(allBody.glValues.length).toBeGreaterThanOrEqual(4);
    expect(allBody.liveSessions.length).toBeGreaterThanOrEqual(3);
    expect(allBody.heatmap.length).toBe(6);
    expect(allBody.auditDays.length).toBe(14);
    expect(allBody.recentActivity.length).toBeGreaterThanOrEqual(1);
    // The fleet is active and disabled handhelds (not wiped or retired), counted from the database rather than a fixed
    // number, so enrolling a handheld (the mobile app in a simulator, for example) does not break this test
    const fleet = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.devices WHERE status IN ('active', 'disabled') AND company_id = (SELECT company_id FROM app.users WHERE email = $1)`,
      [DEV_ACCOUNTS[0].email],
    );
    expect(fleet.rows[0].n).toBeGreaterThanOrEqual(48); // the seed's handhelds are all there
    expect(allBody.shell.handheldsTotal).toBe(fleet.rows[0].n);

    // Filter to Dubai HQ by code
    const dxbRes = await app.inject({
      method: 'GET',
      url: '/api/dashboard?branch=DXB',
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(dxbRes.statusCode).toBe(200);
    const dxbBody = dxbRes.json();
    expect(dxbBody.branch.name).toBe('Dubai HQ');
    expect(dxbBody.kpis[0].value).toBe(await registerCount('DXB'));
    expect(dxbBody.heatmap.length).toBe(1);
  });

  it('enforces branch scope and strips financial values for Branch Manager (Omar Haddad)', async () => {
    const omar = DEV_ACCOUNTS[1];
    const cookies = await loginAs(app, omar.email, omar.totpSecret!);

    // Omar only has Dubai HQ in user_scopes and lacks asset.view_financial
    const res = await app.inject({
      method: 'GET',
      url: '/api/dashboard',
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.branch.name).toBe('Dubai HQ');
    expect(body.kpis[0].value).toBe(await registerCount('DXB'));
    expect(body.missingValueDisplay).toBeNull();
    expect(body.glValues).toBeNull();

    // Trying to access Abu Dhabi (outside Omar's scope) returns 403
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/dashboard?branch=AUH',
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it('persists dashboard layout in app.dashboard_layouts and exports in app.exports + app.activity_log', async () => {
    const sara = DEV_ACCOUNTS[0];
    const cookies = await loginAs(app, sara.email, sara.totpSecret!);

    const customWidgets = [
      { key: 'kpis', visible: true, order: 0 },
      { key: 'gl', visible: true, order: 1 },
      { key: 'quick', visible: false, order: 2 },
    ];

    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/dashboard/layout',
      headers: { cookie: cookieHeader(cookies) },
      payload: { preset: 'Finance', widgets: customWidgets },
    });
    expect(putRes.statusCode).toBe(200);

    const getRes = await app.inject({
      method: 'GET',
      url: '/api/dashboard/layout',
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().widgets).toEqual(customWidgets);

    // Clean up Sara's custom layout back to NULL (default)
    await pool.query(
      `DELETE FROM app.dashboard_layouts WHERE user_id = (SELECT id FROM app.users WHERE email = $1)`,
      [sara.email],
    );

    const expRes = await app.inject({
      method: 'POST',
      url: '/api/dashboard/export',
      headers: { cookie: cookieHeader(cookies) },
      payload: { mode: 'all', format: 'pdf', includeGl: true },
    });
    expect(expRes.statusCode).toBe(201);
    const expBody = expRes.json();
    expect(expBody.id).toBeTruthy();
    expect(expBody.fileName).toMatch(/^rfidams-dashboard-all-branches-\d{4}-\d{2}-\d{2}\.pdf$/);
    expect(expBody.fileSizeBytes).toBeGreaterThan(4000);
    expect(expBody.downloadUrl).toBe(`/api/dashboard/export/${expBody.id}/download`);

    // Download the generated binary PDF and verify valid PDF header & content-type
    const dlRes = await app.inject({
      method: 'GET',
      url: expBody.downloadUrl,
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.headers['content-type']).toBe('application/pdf');
    expect(dlRes.headers['content-disposition']).toContain(expBody.fileName);
    expect(dlRes.rawPayload.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(dlRes.rawPayload.length).toBe(expBody.fileSizeBytes);
  });

  it('generates real PDFs for single and multiple Selected Branches and blocks out-of-scope export with 403', async () => {
    const sara = DEV_ACCOUNTS[0];
    const saraCookies = await loginAs(app, sara.email, sara.totpSecret!);

    const branchListRes = await app.inject({
      method: 'GET',
      url: '/api/branches',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(branchListRes.statusCode).toBe(200);
    const branches: Array<{ id: string; code: string; name: string }> = branchListRes.json().branches;
    const dxb = branches.find((b) => b.code === 'DXB')!;
    const auh = branches.find((b) => b.code === 'AUH')!;

    // Single selected branch (Dubai HQ)
    const singleExp = await app.inject({
      method: 'POST',
      url: '/api/dashboard/export',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { mode: 'selected', branchIds: [dxb.id], format: 'pdf' },
    });
    expect(singleExp.statusCode).toBe(201);
    expect(singleExp.json().fileName).toMatch(/^rfidams-dashboard-dubai-hq-/);
    expect(singleExp.json().scopeLabel).toBe('Dubai HQ');

    const singleDl = await app.inject({
      method: 'GET',
      url: singleExp.json().downloadUrl,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(singleDl.statusCode).toBe(200);
    expect(singleDl.rawPayload.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // Multi selected branches (Dubai HQ + Abu Dhabi)
    const multiExp = await app.inject({
      method: 'POST',
      url: '/api/dashboard/export',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { mode: 'selected', branchIds: [dxb.id, auh.id], format: 'pdf' },
    });
    expect(multiExp.statusCode).toBe(201);
    expect(multiExp.json().fileName).toMatch(/^rfidams-dashboard-2-branches-/);
    expect(multiExp.json().scopeLabel).toContain('Dubai HQ');
    expect(multiExp.json().scopeLabel).toContain('Abu Dhabi');

    // Branch Manager (Omar Haddad - Dubai HQ only) cannot export Abu Dhabi -> 403
    const omar = DEV_ACCOUNTS[1];
    const omarCookies = await loginAs(app, omar.email, omar.totpSecret!);
    const forbiddenExp = await app.inject({
      method: 'POST',
      url: '/api/dashboard/export',
      headers: { cookie: cookieHeader(omarCookies) },
      payload: { mode: 'selected', branchIds: [auh.id], format: 'pdf' },
    });
    expect(forbiddenExp.statusCode).toBe(403);
  });

  it('exposes drill-down links for every widget, and "Other" category drills into an exact Assets list', async () => {
    const sara = DEV_ACCOUNTS[0];
    const cookies = await loginAs(app, sara.email, sara.totpSecret!);
    const res = await app.inject({
      method: 'GET',
      url: '/api/dashboard?branch=all',
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    for (const k of body.kpis) expect(k.to).toMatch(/^\//);
    for (const s of body.tagSegments) expect(s.to).toMatch(/^\/assets\?/);
    for (const a of body.aging) expect(a.to).toMatch(/^\/assets\?view=missing&missingAge=/);
    for (const h of body.heatmap) expect(h.to).toMatch(/^\/locations\//);
    for (const g of body.glValues) expect(g.to).toMatch(/^\/assets\?glAccountId=/);

    const top = body.categories.find((c: { name: string }) => c.name !== 'Other');
    expect(top.id).toBeTruthy();
    expect(top.to).toBe(`/assets?categoryId=${top.id}`);

    const other = body.categories.find((c: { name: string }) => c.name === 'Other');
    expect(other).toBeTruthy();
    expect(other.categoryIds.length).toBeGreaterThanOrEqual(1);
    expect(other.otherBreakdown.length).toBe(other.categoryIds.length);
    expect(other.to).toContain('categoryLabel=Other');

    // Drill into Assets using the "Other" category IDs -> total equals the dashboard count
    const listRes = await app.inject({
      method: 'GET',
      url: `/api/assets?pageSize=10&categoryIds=${other.categoryIds.join(',')}`,
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().total).toBe(other.count);

    // Multi tag-state filter (Tagged KPI) works
    const taggedRes = await app.inject({
      method: 'GET',
      url: '/api/assets?pageSize=10&tagState=verified,tagged',
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(taggedRes.statusCode).toBe(200);
    expect(taggedRes.json().total).toBeGreaterThan(0);

    // Every "Missing assets by age" bar drills into an Assets list with EXACTLY the same count
    let agingSum = 0;
    for (const ag of body.aging) {
      const r = await app.inject({
        method: 'GET',
        url: `/api/assets?pageSize=10&${ag.to.split('?')[1]}`,
        headers: { cookie: cookieHeader(cookies) },
      });
      expect(r.statusCode).toBe(200);
      expect(r.json().total).toBe(ag.count);
      agingSum += ag.count;
    }
    expect(agingSum).toBe(body.missingTotal);
  }, 60_000);
});
