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

describe('RFIDAMS Live Locations Tree, CRUD, Move, Tag/ZPL, Levels & CSV Import/Revert API Suite', () => {
  let app: FastifyInstance;
  let saraCookies: Record<string, string>;
  let leenaCookies: Record<string, string>;
  const cleanupLocationIds: string[] = [];
  const cleanupBranchIds: string[] = [];

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    saraCookies = await loginAs(app, DEV_ACCOUNTS[0].email, DEV_ACCOUNTS[0].totpSecret!);
    leenaCookies = await loginAs(app, DEV_ACCOUNTS[2].email, DEV_ACCOUNTS[2].totpSecret!);
  });

  afterAll(async () => {
    // Soft-deactivate created test locations & branches so append-only activity_log FKs stay intact
    // and the 6 active branches / 60 active locations baseline stays exact
    if (cleanupLocationIds.length > 0) {
      await pool.query(
        `UPDATE app.locations SET is_active = false WHERE id = ANY($1::uuid[])`,
        [cleanupLocationIds],
      );
    }
    if (cleanupBranchIds.length > 0) {
      await pool.query(
        `UPDATE app.branches SET is_active = false WHERE id = ANY($1::uuid[])`,
        [cleanupBranchIds],
      );
    }
    // Restore default 5 level names if test added level 6
    await pool.query(`DELETE FROM app.location_level_names WHERE level > 5`);
    await pool.query(`UPDATE app.location_level_names SET name = 'Room' WHERE level = 4`);
    await app.close();
    await pool.end();
  });

  it('loads live tree with rolled-up counts, level names, search, and enforces branch scoping', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/locations/tree',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.summary.branchCount).toBe(6);
    expect(body.summary.locationCount).toBeGreaterThanOrEqual(60);
    expect(body.levels.length).toBeGreaterThanOrEqual(5);
    expect(body.levels[0].name).toBe('Branch');
    expect(body.tree.length).toBe(6);
    expect(body.canManage).toBe(true);

    // Sum of all branch root asset counts should equal active register (~105,018)
    const totalRolledUp = body.tree.reduce(
      (sum: number, n: { assetCount: number }) => sum + n.assetCount,
      0,
    );
    expect(totalRolledUp).toBeGreaterThan(100_000);

    // Search by code finds Floor 3
    const searchRes = await app.inject({
      method: 'GET',
      url: '/api/locations/tree?q=DXB-TA-F03',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().matchedIds.length).toBeGreaterThanOrEqual(1);

    // Finance user (Leena) can read locations but cannot manage locations
    const leenaRes = await app.inject({
      method: 'GET',
      url: '/api/locations/tree',
      headers: { cookie: cookieHeader(leenaCookies) },
    });
    expect(leenaRes.statusCode).toBe(200);
    const leenaBody = leenaRes.json();
    expect(leenaBody.canManage).toBe(false);
  });

  it('loads live location detail for DXB-TA-F03 with KPIs, tag, settings, children, and ZPL download', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/locations/DXB-TA-F03',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(res.statusCode).toBe(200);
    const detail = res.json();
    expect(detail.code).toBe('DXB-TA-F03');
    expect(detail.name).toBe('Floor 3');
    expect(detail.breadcrumbs.map((b: { name: string }) => b.name)).toEqual([
      'Dubai HQ',
      'Tower A',
      'Floor 3',
    ]);
    expect(detail.stats.assetsInside).toBeGreaterThan(0);
    expect(detail.children.length).toBeGreaterThanOrEqual(6);
    expect(detail.locationTag.isActive).toBe(true);
    expect(detail.canDeactivate).toBe(false);

    // Download ZPL label
    const zplRes = await app.inject({
      method: 'GET',
      url: `/api/locations/${detail.id}/tag/zpl`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(zplRes.statusCode).toBe(200);
    expect(zplRes.body).toContain('^XA');
    expect(zplRes.body).toContain('DXB-TA-F03');
    expect(zplRes.body).toContain('^XZ');

    // CSV export
    const csvRes = await app.inject({
      method: 'GET',
      url: '/api/locations/export',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain('DXB-TA-F03');
  });

  it('supports Branch create, child create, edit, tag replace, move (with cycle/code guard), deactivate/reactivate, and level names', async () => {
    const suffix = String(Date.now()).slice(-5);

    // 1. Create a new Branch
    const brRes = await app.inject({
      method: 'POST',
      url: '/api/locations/branches',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        code: `TBR${suffix}`,
        name: `Test Branch ${suffix}`,
        timeZone: 'Asia/Dubai',
        createTag: true,
      },
    });
    expect(brRes.statusCode).toBe(201);
    const br = brRes.json().branch;
    cleanupBranchIds.push(br.branchId);
    cleanupLocationIds.push(br.locationId);

    // 2. Create two child locations under the new branch
    const b1Res = await app.inject({
      method: 'POST',
      url: '/api/locations',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        parentId: br.locationId,
        type: 'building',
        code: `TBR${suffix}-B1`,
        name: 'Building One',
        createTag: true,
      },
    });
    expect(b1Res.statusCode).toBe(201);
    const b1 = b1Res.json().location;
    cleanupLocationIds.push(b1.id);

    const b2Res = await app.inject({
      method: 'POST',
      url: '/api/locations',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        parentId: br.locationId,
        type: 'building',
        code: `TBR${suffix}-B2`,
        name: 'Building Two',
        createTag: false,
      },
    });
    expect(b2Res.statusCode).toBe(201);
    const b2 = b2Res.json().location;
    cleanupLocationIds.push(b2.id);

    const r1Res = await app.inject({
      method: 'POST',
      url: '/api/locations',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        parentId: b1.id,
        type: 'room',
        code: `TBR${suffix}-R1`,
        name: 'Server Lab',
        auditFrequencyDays: 14,
        createTag: true,
      },
    });
    expect(r1Res.statusCode).toBe(201);
    const r1 = r1Res.json().location;
    cleanupLocationIds.push(r1.id);

    // 3. Edit room
    const editRes = await app.inject({
      method: 'PUT',
      url: `/api/locations/${r1.id}`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        name: 'Server Lab Updated',
        auditFrequencyDays: 7,
      },
    });
    expect(editRes.statusCode).toBe(200);
    expect(editRes.json().location.name).toBe('Server Lab Updated');

    // 4. Replace tag
    const oldEpc = r1.locationTagEpc;
    const tagRes = await app.inject({
      method: 'POST',
      url: `/api/locations/${r1.id}/tag/replace`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { reason: 'Tag damaged or unreadable', mode: 'rfid_qr' },
    });
    expect(tagRes.statusCode).toBe(200);
    expect(tagRes.json().tag.newEpc).not.toBe(oldEpc);

    // 5. Move guard: wrong confirmation code rejected
    const badMove = await app.inject({
      method: 'POST',
      url: `/api/locations/${r1.id}/move`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { targetParentId: b2.id, confirmCode: 'WRONG' },
    });
    expect(badMove.statusCode).toBe(400);

    // Cycle guard: cannot move Building One into its own child Server Lab
    const cycleMove = await app.inject({
      method: 'POST',
      url: `/api/locations/${b1.id}/move`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { targetParentId: r1.id, confirmCode: b1.code },
    });
    expect(cycleMove.statusCode).toBe(400);

    // Valid move: Server Lab from Building One -> Building Two
    const okMove = await app.inject({
      method: 'POST',
      url: `/api/locations/${r1.id}/move`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { targetParentId: b2.id, confirmCode: r1.code },
    });
    expect(okMove.statusCode).toBe(200);

    const afterMoveDetail = await app.inject({
      method: 'GET',
      url: `/api/locations/${r1.id}`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(afterMoveDetail.json().breadcrumbs.map((x: { name: string }) => x.name)).toContain(
      'Building Two',
    );

    // 6. Deactivate guard: Building Two cannot be deactivated while Server Lab is inside
    const blockedDeact = await app.inject({
      method: 'POST',
      url: `/api/locations/${b2.id}/deactivate`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(blockedDeact.statusCode).toBe(409);

    // Empty Server Lab can be deactivated & reactivated
    const okDeact = await app.inject({
      method: 'POST',
      url: `/api/locations/${r1.id}/deactivate`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(okDeact.statusCode).toBe(200);

    const okReact = await app.inject({
      method: 'POST',
      url: `/api/locations/${r1.id}/reactivate`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(okReact.statusCode).toBe(200);

    // 7. Update level names (including adding level 6)
    const lvlRes = await app.inject({
      method: 'PUT',
      url: '/api/locations/levels',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: {
        levels: [
          { level: 1, name: 'Branch' },
          { level: 2, name: 'Building' },
          { level: 3, name: 'Floor' },
          { level: 4, name: 'Room' },
          { level: 5, name: 'Rack' },
          { level: 6, name: 'Shelf' },
        ],
      },
    });
    expect(lvlRes.statusCode).toBe(200);
    expect(lvlRes.json().levels.length).toBe(6);

    // 8. Non-manager (Leena) receives 403 on write operations
    const leenaDeny = await app.inject({
      method: 'POST',
      url: '/api/locations',
      headers: { cookie: cookieHeader(leenaCookies) },
      payload: {
        parentId: b2.id,
        type: 'room',
        code: 'DENY-1',
        name: 'Denied Room',
      },
    });
    expect(leenaDeny.statusCode).toBe(403);
  });

  it('supports Location CSV template download, dry-run preview, commit with Revert Key, and revert', async () => {
    const suffix = String(Date.now()).slice(-5);

    const tplRes = await app.inject({
      method: 'GET',
      url: '/api/locations/import/template',
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(tplRes.statusCode).toBe(200);
    expect(tplRes.body).toContain('Parent Code');

    const csvText = [
      'Code,Name,Type,Parent Code,Audit Frequency Days,Create Tag,Notes',
      `IMP-${suffix}-A,Imported Room A,room,DXB-TA-F03,14,yes,Test import room`,
      `IMP-${suffix}-R1,Imported Rack 1,rack,IMP-${suffix}-A,,yes,Child of imported room`,
      `IMP-${suffix}-BAD,Broken Row,room,DOES-NOT-EXIST,14,yes,Invalid parent`,
    ].join('\n');

    const prevRes = await app.inject({
      method: 'POST',
      url: '/api/locations/import/preview',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { fileName: 'locs-test.csv', csvText },
    });
    expect(prevRes.statusCode).toBe(200);
    const prev = prevRes.json();
    expect(prev.totalRows).toBe(3);
    expect(prev.validCount).toBe(2);
    expect(prev.errorCount).toBe(1);

    const commitRes = await app.inject({
      method: 'POST',
      url: '/api/locations/import/commit',
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { fileName: 'locs-test.csv', csvText, skipErrors: true },
    });
    expect(commitRes.statusCode).toBe(201);
    const committed = commitRes.json();
    expect(committed.importedCount).toBe(2);
    expect(committed.revertKey).toMatch(/^REV-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    // Verify imported child exists in PostgreSQL
    const checkRes = await app.inject({
      method: 'GET',
      url: `/api/locations/IMP-${suffix}-R1`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(checkRes.statusCode).toBe(200);

    // Wrong revert key fails with 403
    const badRevert = await app.inject({
      method: 'POST',
      url: `/api/locations/import/${committed.batchId}/revert`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { revertKey: 'REV-0000-0000' },
    });
    expect(badRevert.statusCode).toBe(403);

    // Valid revert key removes both imported locations cleanly
    const okRevert = await app.inject({
      method: 'POST',
      url: `/api/locations/import/${committed.batchId}/revert`,
      headers: { cookie: cookieHeader(saraCookies) },
      payload: { revertKey: committed.revertKey },
    });
    expect(okRevert.statusCode).toBe(200);
    expect(okRevert.json().revertedCount).toBe(2);

    // Confirm removed
    const goneRes = await app.inject({
      method: 'GET',
      url: `/api/locations/IMP-${suffix}-A`,
      headers: { cookie: cookieHeader(saraCookies) },
    });
    expect(goneRes.statusCode).toBe(404);
  });
});
