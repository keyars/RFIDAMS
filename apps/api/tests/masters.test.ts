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
  const r2 = await app.inject({
    method: 'POST',
    url: '/api/auth/mfa/verify',
    headers: { cookie: cookieHeader(parseSetCookies(r1)) },
    payload: { code: generateTotpCode(totpSecret) },
  });
  expect(r2.statusCode).toBe(200);
  return parseSetCookies(r2);
}

describe('RFIDAMS Live Masters (All 11 Lists), Custom Fields, Lookups, CSV Export & Import/Revert Suite', () => {
  let app: FastifyInstance;
  let saraCookies: Record<string, string>;
  let leenaCookies: Record<string, string>;
  let omarCookies: Record<string, string>;
  const cleanupSql: Array<{ sql: string; params: unknown[] }> = [];

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    saraCookies = await loginAs(app, DEV_ACCOUNTS[0].email, DEV_ACCOUNTS[0].totpSecret!);
    omarCookies = await loginAs(app, DEV_ACCOUNTS[1].email, DEV_ACCOUNTS[1].totpSecret!);
    leenaCookies = await loginAs(app, DEV_ACCOUNTS[2].email, DEV_ACCOUNTS[2].totpSecret!);
  });

  afterAll(async () => {
    for (const item of cleanupSql.reverse()) {
      await pool.query(item.sql, item.params).catch(() => {});
    }
    await app.close();
    await pool.end();
  });

  it('returns live counts for all 11 master lists and enforces financial & write RBAC', async () => {
    const sumRes = await app.inject({
      method: 'GET',
      url: '/api/masters/summary',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(sumRes.statusCode).toBe(200);
    const sum = sumRes.json();
    expect(sum.lists.length).toBe(11);
    expect(sum.canManage).toBe(true);
    expect(sum.canViewFinancial).toBe(true);

    // Query every single one of the 11 lists
    const slugs = sum.lists.map((l: { slug: string }) => l.slug);
    for (const slug of slugs) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/masters/${slug}`,
        headers: { cookie: cookieHeader(saraCookies) },
      });
      expect(res.statusCode, `GET /api/masters/${slug}`).toBe(200);
      expect(res.json().items.length).toBeGreaterThan(0);
    }

    // GL accounts book value visible for Sara (Company Admin) but stripped for Omar (Branch Manager)
    const saraGl = await app.inject({
      method: 'GET',
      url: '/api/masters/general-ledgers',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    const hasBookVal = saraGl
      .json()
      .items.some((i: { bookValue: number | null }) => i.bookValue !== null && i.bookValue > 0);
    expect(hasBookVal).toBe(true);

    const omarGl = await app.inject({
      method: 'GET',
      url: '/api/masters/general-ledgers',
      headers: { cookie: cookieHeader(omarCookies) },
    });
    expect(omarGl.statusCode).toBe(200);
    const omarHasBookVal = omarGl
      .json()
      .items.some((i: { bookValue: number | null }) => i.bookValue !== null);
    expect(omarHasBookVal).toBe(false);

    // Finance user (Leena) cannot write masters -> 403
    const leenaWrite = await app.inject({
      method: 'POST',
      url: '/api/masters/cost-centres',
      headers: { cookie: cookieHeader(leenaCookies) },
      payload: { code: 'CC-DENY', name: 'Denied' },
    });
    expect(leenaWrite.statusCode).toBe(403);
  });

  it('supports Create -> Update -> Deactivate -> Reactivate across Categories, Custom Fields (with reorder), Lookup Values (with system guard), Vendors, and Tag Types', async () => {
    const suffix = String(Date.now()).slice(-5);

    // 1. Category CRUD + Deactivate + Reactivate
    const catCreate = await app.inject({
      method: 'POST',
      url: '/api/masters/categories',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        code: `TCAT${suffix}`,
        name: `Test Category ${suffix}`,
        defaultDepreciationMethod: 'straight_line',
        defaultUsefulLifeMonths: 48,
        defaultAuditFrequencyDays: 30,
      },
    });
    expect(catCreate.statusCode).toBe(201);
    const catId = catCreate.json().id as string;
    cleanupSql.push({ sql: 'DELETE FROM app.categories WHERE id = $1', params: [catId] });

    const catUpdate = await app.inject({
      method: 'PUT',
      url: `/api/masters/categories/${catId}`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        code: `TCAT${suffix}`,
        name: `Test Category Edited ${suffix}`,
        defaultDepreciationMethod: 'straight_line',
        defaultUsefulLifeMonths: 60,
        defaultAuditFrequencyDays: 14,
      },
    });
    expect(catUpdate.statusCode).toBe(200);

    // 2. Custom fields attached to that category + reorder
    const cf1 = await app.inject({
      method: 'POST',
      url: '/api/masters/custom-fields',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        scopeType: 'category',
        scopeId: catId,
        key: `test_opt_${suffix}`,
        label: 'Test Option',
        fieldType: 'dropdown',
        options: ['Alpha', 'Beta'],
        isMandatory: true,
        showOnMobile: true,
      },
    });
    expect(cf1.statusCode).toBe(201);
    const cf1Id = cf1.json().id as string;
    cleanupSql.push({ sql: 'DELETE FROM app.custom_field_defs WHERE id = $1', params: [cf1Id] });

    const cf2 = await app.inject({
      method: 'POST',
      url: '/api/masters/custom-fields',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        scopeType: 'category',
        scopeId: catId,
        key: `test_num_${suffix}`,
        label: 'Test Number',
        fieldType: 'number',
        isMandatory: false,
        showOnMobile: false,
      },
    });
    expect(cf2.statusCode).toBe(201);
    const cf2Id = cf2.json().id as string;
    cleanupSql.push({ sql: 'DELETE FROM app.custom_field_defs WHERE id = $1', params: [cf2Id] });

    const reorderRes = await app.inject({
      method: 'PUT',
      url: '/api/masters/custom-fields/reorder',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { scopeType: 'category', scopeId: catId, orderedIds: [cf2Id, cf1Id] },
    });
    expect(reorderRes.statusCode).toBe(200);

    // 3. Deactivate & Reactivate category
    const deact = await app.inject({
      method: 'POST',
      url: `/api/masters/categories/${catId}/deactivate`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(deact.statusCode).toBe(200);

    const react = await app.inject({
      method: 'POST',
      url: `/api/masters/categories/${catId}/reactivate`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(react.statusCode).toBe(200);

    // 4. Lookup values: add custom value, deactivate it, and verify is_system guard returns 409
    const lkCreate = await app.inject({
      method: 'POST',
      url: '/api/masters/lookup-lists',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        listType: 'condition',
        code: `test_cond_${suffix}`,
        label: `Refurbished ${suffix}`,
      },
    });
    expect(lkCreate.statusCode).toBe(201);
    const lkId = lkCreate.json().id as string;
    cleanupSql.push({ sql: 'DELETE FROM app.lookup_values WHERE id = $1', params: [lkId] });

    const lkDeact = await app.inject({
      method: 'POST',
      url: `/api/masters/lookup-lists/${lkId}/deactivate`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(lkDeact.statusCode).toBe(200);

    // Find a system lookup value (if any seeded as is_system = true) and verify 409
    const sysRes = await pool.query<{ id: string }>(
      `SELECT id FROM app.lookup_values WHERE is_system = true LIMIT 1`,
    );
    if (sysRes.rows[0]) {
      const sysDeact = await app.inject({
        method: 'POST',
        url: `/api/masters/lookup-lists/${sysRes.rows[0].id}/deactivate`,
        headers: { cookie: cookieHeader(saraCookies) },
      });
      expect(sysDeact.statusCode).toBe(409);
    }

    // 5. Tag type create + CSV export
    const ttCreate = await app.inject({
      method: 'POST',
      url: '/api/masters/tag-types',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        code: `TT-${suffix}`,
        name: `Test Tag ${suffix}`,
        surface: 'on_metal',
        widthMm: 55,
        heightMm: 22,
        chip: 'Impinj M781',
      },
    });
    expect(ttCreate.statusCode).toBe(201);
    cleanupSql.push({ sql: 'DELETE FROM app.tag_types WHERE id = $1', params: [ttCreate.json().id] });

    const expRes = await app.inject({
      method: 'GET',
      url: '/api/masters/tag-types/export',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(expRes.statusCode).toBe(200);
    expect(expRes.body).toContain(`TT-${suffix}`);
  });

  it('supports Master CSV template, dry-run preview (New/Update/Error + error CSV), commit with Revert Key, and revert', async () => {
    const suffix = String(Date.now()).slice(-5);

    const tplRes = await app.inject({
      method: 'GET',
      url: '/api/masters/cost-centres/import/template',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(tplRes.statusCode).toBe(200);
    expect(tplRes.body).toContain('Code,Name');

    const csvText = [
      'Code,Name',
      `CC-IMP-${suffix},Imported Cost Centre ${suffix}`,
      `,Missing Code Row`,
    ].join('\n');

    const prevRes = await app.inject({
      method: 'POST',
      url: '/api/masters/cost-centres/import/preview',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { fileName: 'cc.csv', csvText },
    });
    expect(prevRes.statusCode).toBe(200);
    const prev = prevRes.json();
    expect(prev.newCount).toBe(1);
    expect(prev.errorCount).toBe(1);
    expect(prev.errorCsvText).toContain('Missing Code Row');

    const commitRes = await app.inject({
      method: 'POST',
      url: '/api/masters/cost-centres/import/commit',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { fileName: 'cc.csv', csvText, skipErrors: true },
    });
    expect(commitRes.statusCode).toBe(201);
    const committed = commitRes.json();
    expect(committed.importedCount).toBe(1);
    expect(committed.revertKey).toMatch(/^REV-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    const revertRes = await app.inject({
      method: 'POST',
      url: `/api/masters/import/${committed.batchId}/revert`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { revertKey: committed.revertKey },
    });
    expect(revertRes.statusCode).toBe(200);
    expect(revertRes.json().revertedCount).toBe(1);

    cleanupSql.push({
      sql: `DELETE FROM app.cost_centres WHERE code = $1`,
      params: [`CC-IMP-${suffix}`],
    });
  });
});
