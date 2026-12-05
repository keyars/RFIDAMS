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

describe('RFIDAMS Live Assets CRUD, Soft Delete, Recover, Export & Import/Revert API Suite', () => {
  let app: FastifyInstance;
  let saraCookies: Record<string, string>;
  let omarCookies: Record<string, string>;
  const cleanupAssetIds: string[] = [];
  const cleanupBatchIds: string[] = [];

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    saraCookies = await loginAs(app, DEV_ACCOUNTS[0].email, DEV_ACCOUNTS[0].totpSecret!);
    omarCookies = await loginAs(app, DEV_ACCOUNTS[1].email, DEV_ACCOUNTS[1].totpSecret!);
  });

  afterAll(async () => {
    // Respect append-only app.asset_history: mark test rows inactive & reverted so they leave the register
    if (cleanupAssetIds.length > 0) {
      await pool.query(
        `UPDATE app.assets SET is_active = false, status = 'reverted' WHERE id = ANY($1::uuid[])`,
        [cleanupAssetIds],
      );
    }
    if (cleanupBatchIds.length > 0) {
      await pool.query(
        `UPDATE app.assets SET is_active = false, status = 'reverted' WHERE import_batch_id = ANY($1::uuid[])`,
        [cleanupBatchIds],
      );
    }
    await app.close();
    await pool.end();
  });

  it('loads dynamic lookups and paginated live assets with RBAC branch & financial enforcement', async () => {
    const lkRes = await app.inject({
      method: 'GET',
      url: '/api/assets/lookups',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(lkRes.statusCode).toBe(200);
    const lk = lkRes.json();
    expect(lk.branches.length).toBe(6);
    expect(lk.locations.length).toBeGreaterThanOrEqual(50);
    const live = async (sql: string) =>
      (await pool.query<{ n: number }>(`${sql} AND company_id = (SELECT company_id FROM app.users WHERE email = $1)`, [DEV_ACCOUNTS[0].email])).rows[0].n;
    const categoryCount = await live(`SELECT count(*)::int AS n FROM app.categories WHERE is_active`);
    const assetCount = await live(`SELECT count(*)::int AS n FROM app.assets WHERE is_active AND status <> 'disposed'`);
    expect(lk.categories.length).toBe(categoryCount);
    expect(lk.glAccounts.length).toBeGreaterThanOrEqual(4);

    // Branch manager (Omar) only sees Dubai HQ and no GL accounts
    const omarLkRes = await app.inject({
      method: 'GET',
      url: '/api/assets/lookups',
      headers: { cookie: cookieHeader(omarCookies) },
    });
    expect(omarLkRes.statusCode).toBe(200);
    expect(omarLkRes.json().branches.length).toBe(1);
    expect(omarLkRes.json().glAccounts.length).toBe(0);

    // Paginated live assets
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/assets?page=1&pageSize=10',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(listRes.statusCode).toBe(200);
    const list = listRes.json();
    expect(list.total).toBe(assetCount);
    expect(list.items.length).toBe(10);
    expect(list.counts.all).toBe(assetCount);

    // Live facet counts present for Categories, Departments, Manufacturers, Vendors, Tag States, Statuses
    expect(list.facets.categories.length).toBe(categoryCount);
    expect(list.facets.categories[0].count).toBeGreaterThan(1000);
    expect(list.facets.departments.length).toBeGreaterThanOrEqual(10);
    expect(list.facets.manufacturers.length).toBeGreaterThanOrEqual(5);
    expect(list.facets.vendors.length).toBeGreaterThanOrEqual(4);
    expect(list.facets.tagStates.length).toBe(4);
    expect(list.facets.statuses.length).toBeGreaterThanOrEqual(5);

    // Filter by Department, Manufacturer, and Vendor dynamically
    const dept = list.facets.departments.find((d: { type: string; count: number }) => d.type === 'department' && d.count > 0)!;
    const deptRes = await app.inject({
      method: 'GET',
      url: `/api/assets?departmentId=${dept.id}&pageSize=10`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(deptRes.statusCode).toBe(200);
    expect(deptRes.json().total).toBe(dept.count);

    const mfg = list.facets.manufacturers.find((m: { count: number }) => m.count > 0)!;
    const mfgRes = await app.inject({
      method: 'GET',
      url: `/api/assets?manufacturerId=${mfg.id}&pageSize=10`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(mfgRes.statusCode).toBe(200);
    expect(mfgRes.json().total).toBe(mfg.count);

    const vendor = list.facets.vendors.find((v: { count: number }) => v.count > 0)!;
    const vendorRes = await app.inject({
      method: 'GET',
      url: `/api/assets?vendorId=${vendor.id}&pageSize=10`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(vendorRes.statusCode).toBe(200);
    expect(vendorRes.json().total).toBe(vendor.count);

    // Search by hero asset code
    const searchRes = await app.inject({
      method: 'GET',
      url: '/api/assets?q=AST-000412',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().items.some((i: { assetCode: string }) => i.assetCode === 'AST-000412')).toBe(true);
  }, 60_000);

  it('completes full Add -> Detail -> Edit -> Soft Delete -> Deleted Tab -> Recover lifecycle', async () => {
    const lk = (
      await app.inject({
        method: 'GET',
        url: '/api/assets/lookups',
        headers: { cookie: cookieHeader(saraCookies) },
      })
    ).json();
    const branch = lk.branches[0];
    const location = lk.locations.find((l: { branchId: string }) => l.branchId === branch.id);
    const category = lk.categories[0];

    // 1. Create dynamic asset
    const uniqueCode = `AST-TEST-${Date.now().toString().slice(-6)}`;
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/assets',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        assetCode: uniqueCode,
        name: 'Vitest Rugged Tablet',
        categoryId: category.id,
        branchId: branch.id,
        locationId: location.id,
        serialNumber: `SN-VT-${Date.now()}`,
        cost: 4250,
        currency: 'AED',
        condition: 'New',
        description: 'Created by integration test',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const createdId = createRes.json().asset.id as string;
    cleanupAssetIds.push(createdId);

    // 2. Detail by code & UUID
    const detRes = await app.inject({
      method: 'GET',
      url: `/api/assets/${uniqueCode}`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(detRes.statusCode).toBe(200);
    expect(detRes.json().name).toBe('Vitest Rugged Tablet');
    expect(detRes.json().cost).toBe(4250);
    expect(detRes.json().isActive).toBe(true);

    // 3. Edit asset -> verify exact field-by-field diffs in Timeline!
    const editRes = await app.inject({
      method: 'PUT',
      url: `/api/assets/${createdId}`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        name: 'Vitest Rugged Tablet Pro',
        condition: 'Good',
        cost: 4500,
        version: detRes.json().version,
      },
    });
    expect(editRes.statusCode).toBe(200);
    expect(editRes.json().asset.name).toBe('Vitest Rugged Tablet Pro');

    const detAfterEdit = await app.inject({
      method: 'GET',
      url: `/api/assets/${createdId}`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    const tl = detAfterEdit.json().timeline as Array<{
      category: string;
      changes?: Array<{ field: string; from: string | null; to: string | null }>;
    }>;
    expect(tl.some((e) => e.category === 'added')).toBe(true);
    const editEv = tl.find((e) => e.category === 'edited');
    expect(editEv).toBeTruthy();
    expect(editEv?.changes?.some((c) => c.field === 'name' && c.from === 'Vitest Rugged Tablet' && c.to === 'Vitest Rugged Tablet Pro')).toBe(true);
    expect(editEv?.changes?.some((c) => c.field === 'condition' && c.from === 'New' && c.to === 'Good')).toBe(true);

    // Also verify seeded Tagged/Verified, Missing, and Non-Tagged assets all have expected Timeline events
    const verifiedDet = (
      await app.inject({
        method: 'GET',
        url: '/api/assets/AST-000412',
        headers: { cookie: cookieHeader(saraCookies) },
      })
    ).json();
    const verCats = verifiedDet.timeline.map((e: { category: string }) => e.category);
    expect(verCats).toContain('added');
    expect(verCats).toContain('tagged');
    expect(verCats.some((c: string) => c === 'verified' || c === 'audited_found')).toBe(true);

    const missingOne = (
      await app.inject({
        method: 'GET',
        url: '/api/assets?view=missing&pageSize=1',
        headers: { cookie: cookieHeader(saraCookies) },
      })
    ).json().items[0];
    const missDet = (
      await app.inject({
        method: 'GET',
        url: `/api/assets/${missingOne.id}`,
        headers: { cookie: cookieHeader(saraCookies) },
      })
    ).json();
    const missCats = missDet.timeline.map((e: { category: string }) => e.category);
    expect(missCats).toContain('added');
    expect(missCats).toContain('audited_missing');

    const untaggedOne = (
      await app.inject({
        method: 'GET',
        url: '/api/assets?view=untagged&pageSize=1',
        headers: { cookie: cookieHeader(saraCookies) },
      })
    ).json().items[0];
    const untagDet = (
      await app.inject({
        method: 'GET',
        url: `/api/assets/${untaggedOne.id}`,
        headers: { cookie: cookieHeader(saraCookies) },
      })
    ).json();
    expect(untagDet.timeline.some((e: { category: string }) => e.category === 'added')).toBe(true);

    // 4. Soft Delete
    const delRes = await app.inject({
      method: 'POST',
      url: `/api/assets/${createdId}/soft-delete`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { reason: 'Duplicate entry test' },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().ok).toBe(true);

    // Must appear in view=deleted and NOT in view=all
    const delTabRes = await app.inject({
      method: 'GET',
      url: `/api/assets?view=deleted&q=${encodeURIComponent(uniqueCode)}`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(delTabRes.statusCode).toBe(200);
    expect(delTabRes.json().items.length).toBe(1);
    expect(delTabRes.json().items[0].softDelete.reason).toBe('Duplicate entry test');

    const activeSearch = await app.inject({
      method: 'GET',
      url: `/api/assets?view=all&q=${encodeURIComponent(uniqueCode)}`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(activeSearch.json().items.length).toBe(0);

    // 5. Recover soft-deleted asset
    const recRes = await app.inject({
      method: 'POST',
      url: `/api/assets/${createdId}/recover`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(recRes.statusCode).toBe(200);
    expect(recRes.json().ok).toBe(true);

    const afterRec = await app.inject({
      method: 'GET',
      url: `/api/assets/${createdId}`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(afterRec.json().isActive).toBe(true);
    expect(afterRec.json().softDelete).toBeNull();
  });

  it('exports live Asset Register as formula-safe CSV and binary PDF', async () => {
    const csvExp = await app.inject({
      method: 'POST',
      url: '/api/assets/export',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { format: 'csv', q: 'AST-000412' },
    });
    expect(csvExp.statusCode).toBe(201);
    const csvDl = await app.inject({
      method: 'GET',
      url: csvExp.json().downloadUrl,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(csvDl.statusCode).toBe(200);
    expect(csvDl.headers['content-type']).toContain('text/csv');
    expect(csvDl.body).toContain('AST-000412');

    const pdfExp = await app.inject({
      method: 'POST',
      url: '/api/assets/export',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { format: 'pdf', q: 'AST-000412' },
    });
    expect(pdfExp.statusCode).toBe(201);
    const pdfDl = await app.inject({
      method: 'GET',
      url: pdfExp.json().downloadUrl,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(pdfDl.statusCode).toBe(200);
    expect(pdfDl.headers['content-type']).toBe('application/pdf');
    expect(pdfDl.rawPayload.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('runs Import Template -> Dry-Run Preview (0 writes) -> Commit with Revert Key -> Key Validation -> Revert -> Expired Window (410)', async () => {
    // 1. Download Sample Template
    const tplRes = await app.inject({
      method: 'GET',
      url: '/api/assets/import/template',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(tplRes.statusCode).toBe(200);
    expect(tplRes.headers['content-type']).toContain('text/csv');
    expect(tplRes.body).toContain('Asset Code,Asset Name,Category');

    // Get real location & category from lookups
    const lk = (
      await app.inject({
        method: 'GET',
        url: '/api/assets/lookups',
        headers: { cookie: cookieHeader(saraCookies) },
      })
    ).json();
    const loc = lk.locations[0];
    const cat = lk.categories[0];
    const stamp = Date.now().toString().slice(-6);
    const code1 = `AST-IMP-${stamp}-1`;
    const code2 = `AST-IMP-${stamp}-2`;

    const csvText = [
      'Asset Code,Asset Name,Category,Location Code,Serial Number,Cost',
      `${code1},Imported Scanner A,${cat.name},${loc.code},SN-IMP-${stamp}-1,3200`,
      `${code2},=HYPERLINK("http://bad") Warning Row,${cat.name},${loc.code},SN-IMP-${stamp}-2,"4,100 AED"`,
      `AST-IMP-ERR,Bad Category Row,NoSuchCategory,${loc.code},,1000`,
    ].join('\n');

    // 2. Preview (Dry-Run) -> validates without inserting a single row!
    const prevRes = await app.inject({
      method: 'POST',
      url: '/api/assets/import/preview',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        fileName: 'batch_test.csv',
        csvText,
        options: { skipErrors: true, updateExisting: false, queueTagging: true },
      },
    });
    expect(prevRes.statusCode).toBe(200);
    const prev = prevRes.json();
    expect(prev.totalRows).toBe(3);
    expect(prev.validCount).toBe(1);
    expect(prev.warningCount).toBe(1);
    expect(prev.errorCount).toBe(1);
    expect(prev.canCommit).toBe(true);

    // Verify ZERO rows inserted during preview
    const beforeCommit = await app.inject({
      method: 'GET',
      url: `/api/assets?q=${encodeURIComponent(code1)}`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(beforeCommit.json().items.length).toBe(0);

    // 3. Commit confirmed import -> issues one-time Revert Key + expiry timestamp
    const commitRes = await app.inject({
      method: 'POST',
      url: '/api/assets/import/commit',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        fileName: 'batch_test.csv',
        csvText,
        options: { skipErrors: true, updateExisting: false, queueTagging: true },
        revertWindowMinutes: 60,
      },
    });
    expect(commitRes.statusCode).toBe(201);
    const committed = commitRes.json();
    cleanupBatchIds.push(committed.batchId);
    expect(committed.importedCount).toBe(2);
    expect(committed.errorCount).toBe(1);
    expect(committed.revertKey).toMatch(/^REV-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(committed.revertExpiresAt).toBeTruthy();

    // Confirm both assets now exist in PostgreSQL
    const afterCommit = await app.inject({
      method: 'GET',
      url: `/api/assets?q=${encodeURIComponent(`AST-IMP-${stamp}`)}`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(afterCommit.json().items.length).toBe(2);

    // 4. Wrong Revert Key rejected with 403
    const wrongKeyRes = await app.inject({
      method: 'POST',
      url: `/api/assets/import/${committed.batchId}/revert`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { revertKey: 'REV-0000-0000' },
    });
    expect(wrongKeyRes.statusCode).toBe(403);

    // 5. Correct Revert Key succeeds and removes both imported assets!
    const revertRes = await app.inject({
      method: 'POST',
      url: `/api/assets/import/${committed.batchId}/revert`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { revertKey: committed.revertKey, reason: 'Testing key revert' },
    });
    expect(revertRes.statusCode).toBe(200);
    expect(revertRes.json().revertedCount).toBe(2);

    const afterRevert = await app.inject({
      method: 'GET',
      url: `/api/assets?q=${encodeURIComponent(`AST-IMP-${stamp}`)}`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(afterRevert.json().items.length).toBe(0);

    // 6. Expired Revert Window -> 410 Gone (disabled after deadline!)
    const commit2 = await app.inject({
      method: 'POST',
      url: '/api/assets/import/commit',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        fileName: 'expired_window_test.csv',
        csvText: `Asset Code,Asset Name,Category,Location Code\nAST-EXP-${stamp},Expired Window Asset,${cat.name},${loc.code}`,
        options: { skipErrors: true, updateExisting: false, queueTagging: false },
        revertWindowMinutes: 60,
      },
    });
    expect(commit2.statusCode).toBe(201);
    const batch2 = commit2.json();
    cleanupBatchIds.push(batch2.batchId);

    // Force batch2's revertExpiresAt into the past in DB to verify time-lock enforcement
    await pool.query(
      `UPDATE app.import_batches
          SET options = options || jsonb_build_object('revertExpiresAt', (now() - interval '5 minutes')::text)
        WHERE id = $1`,
      [batch2.batchId],
    );

    const expiredRevert = await app.inject({
      method: 'POST',
      url: `/api/assets/import/${batch2.batchId}/revert`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { revertKey: batch2.revertKey },
    });
    expect(expiredRevert.statusCode).toBe(410);

    // Also verify /batches marks it revertExpired: true and canRevert: false
    const batchesRes = await app.inject({
      method: 'GET',
      url: '/api/assets/import/batches',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    const b2Row = batchesRes.json().batches.find((b: { id: string }) => b.id === batch2.batchId);
    expect(b2Row.canRevert).toBe(false);
    expect(b2Row.revertExpired).toBe(true);
  }, 15_000);
});
