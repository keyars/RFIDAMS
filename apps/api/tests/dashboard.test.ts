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

  it('rejects unauthenticated GET /api/dashboard with 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/dashboard' });
    expect(res.statusCode).toBe(401);
  });

  it('returns live PostgreSQL metrics (105,018 all branches, 38,369 Dubai HQ) with financial values for Company Admin', async () => {
    const sara = DEV_ACCOUNTS[0];
    const cookies = await loginAs(app, sara.email, sara.totpSecret!);

    const allRes = await app.inject({
      method: 'GET',
      url: '/api/dashboard?branch=all',
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(allRes.statusCode).toBe(200);
    const allBody = allRes.json();
    expect(allBody.kpis[0].value).toBe('105,018');
    expect(allBody.missingTotal).toBe(1269);
    expect(allBody.missingValueDisplay).toMatch(/^AED /);
    expect(allBody.glValues).toBeTruthy();
    expect(allBody.glValues.length).toBeGreaterThanOrEqual(4);
    expect(allBody.liveSessions.length).toBeGreaterThanOrEqual(3);
    expect(allBody.heatmap.length).toBe(6);
    expect(allBody.auditDays.length).toBe(14);
    expect(allBody.recentActivity.length).toBeGreaterThanOrEqual(1);
    expect(allBody.shell.handheldsTotal).toBe(48);

    // Filter to Dubai HQ by code
    const dxbRes = await app.inject({
      method: 'GET',
      url: '/api/dashboard?branch=DXB',
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(dxbRes.statusCode).toBe(200);
    const dxbBody = dxbRes.json();
    expect(dxbBody.branch.name).toBe('Dubai HQ');
    expect(dxbBody.kpis[0].value).toBe('38,369');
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
    expect(body.kpis[0].value).toBe('38,369');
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
      payload: { branchId: 'all', format: 'pdf' },
    });
    expect(expRes.statusCode).toBe(201);
    expect(expRes.json().id).toBeTruthy();
  });
});
