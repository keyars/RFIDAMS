import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';
import { signHandheldCalls } from './handheld-helpers.js';

const jar = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return arr.map((l) => String(l).split(';')[0]).filter((p) => !p.endsWith('=')).join('; ');
};

describe('Scan v2 API (S1: sync streams, lookup, push batches)', () => {
  let app: FastifyInstance;
  let restore: () => Promise<void>;
  let sara = '';
  let companyId = '';
  let userId = '';
  let deviceId = '';
  let branchId = '';
  let locationId = '';
  let locationPath = '';
  let locationCode = '';
  let assetAId = '';
  let assetBId = '';
  let assetACode = '';
  let printBatchId = '';
  let printItemId = '';
  let scanSessionId = '';
  const createdBatchClientIds: string[] = [];

  const runHex = Date.now().toString(16).toUpperCase().slice(-6).padStart(6, '0');
  const epc1 = `E2801190200000${runHex}A1`;
  const epc2 = `E2801190200000${runHex}A2`;
  const epc3 = `E2801190200000${runHex}A3`;
  const epcPrint = `E2801190200000${runHex}P1`;
  const labelQr1 = `SV2-QR-${runHex}-001`;
  const labelBcPrint = `SV2-BC-${runHex}-001`;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restore = signHandheldCalls(app);

    const a = DEV_ACCOUNTS[0];
    const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: a.email, password: DEV_PASSWORD } });
    const r2 = await app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { cookie: jar(r1) }, payload: { code: generateTotpCode(a.totpSecret!) } });
    sara = jar(r2);

    const u = (await pool.query<{ id: string; company_id: string }>(`SELECT id, company_id FROM app.users WHERE email = $1 LIMIT 1`, [a.email])).rows[0]!;
    userId = u.id;
    companyId = u.company_id;
    deviceId = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' ORDER BY name LIMIT 1`)).rows[0]!.id;

    const branches = (await get('/api/handheld/branches')).json().branches as Array<{ id: string }>;
    branchId = branches[0]!.id;

    // Pick a location guaranteed to be inside the user's handheld package (PACKAGE_LOCATIONS)
    const sampleAssets = (await get(`/api/handheld/sync/assets?branch=${branchId}&limit=1`)).json().rows as Array<{ location_id: string }>;
    const pkgLocId = sampleAssets[0]?.location_id;
    const loc = pkgLocId
      ? (await pool.query<{ id: string; path: string; code: string | null }>(`SELECT id, path::text AS path, code FROM app.locations WHERE id = $1`, [pkgLocId])).rows[0]!
      : (
          await pool.query<{ id: string; path: string; code: string | null }>(
            `SELECT id, path::text AS path, code FROM app.locations WHERE branch_id = $1 AND is_active = true ORDER BY nlevel(path) DESC, name LIMIT 1`,
            [branchId],
          )
        ).rows[0]!;
    locationId = loc.id;
    locationPath = loc.path;
    locationCode = loc.code ?? 'LOC-SV2';

    const cat = (await pool.query<{ id: string }>(`SELECT id FROM app.categories WHERE company_id = $1 AND is_active = true LIMIT 1`, [companyId])).rows[0]!;

    assetACode = `SV2A-${Date.now().toString().slice(-6)}`;
    const assetBCode = `SV2B-${Date.now().toString().slice(-6)}`;

    assetAId = (
      await pool.query<{ id: string }>(
        `INSERT INTO app.assets (company_id, asset_code, barcode_value, qr_value, name, category_id, branch_id, location_id, location_path, status, tag_state, is_active, created_by, updated_by)
         VALUES ($1, $2, $2, $2, 'Scan v2 Test Asset A', $3, $4, $5, $6::ltree, 'active', 'not_tagged', true, $7, $7) RETURNING id`,
        [companyId, assetACode, cat.id, branchId, locationId, locationPath, userId],
      )
    ).rows[0]!.id;

    assetBId = (
      await pool.query<{ id: string }>(
        `INSERT INTO app.assets (company_id, asset_code, barcode_value, qr_value, name, category_id, branch_id, location_id, location_path, status, tag_state, is_active, created_by, updated_by)
         VALUES ($1, $2, $2, $2, 'Scan v2 Test Asset B', $3, $4, $5, $6::ltree, 'active', 'not_tagged', true, $7, $7) RETURNING id`,
        [companyId, assetBCode, cat.id, branchId, locationId, locationPath, userId],
      )
    ).rows[0]!.id;

    // Seed an open print batch + printed item + printed asset_tag for batch confirm & lookup tests
    const tpl = (await pool.query<{ id: string }>(`SELECT id FROM app.zpl_templates WHERE company_id = $1 LIMIT 1`, [companyId])).rows[0]!;
    const tagType = (await pool.query<{ id: string }>(`SELECT id FROM app.tag_types WHERE company_id = $1 LIMIT 1`, [companyId])).rows[0]!;

    printBatchId = (
      await pool.query<{ id: string }>(
        `INSERT INTO app.print_batches (company_id, batch_code, template_id, template_version, tag_type_id, filter, sort_order, labels_per_file, asset_count, applied_count, status, file_ids, branch_id, created_by, updated_by)
         VALUES ($1, $2, $3, 1, $4, '{}'::jsonb, 'asset_code', 100, 1, 0, 'ready', '{}'::uuid[], $5, $6, $6) RETURNING id`,
        [companyId, `PB-SV2-${Date.now().toString().slice(-5)}`, tpl.id, tagType.id, branchId, userId],
      )
    ).rows[0]!.id;

    printItemId = (
      await pool.query<{ id: string }>(
        `INSERT INTO app.print_batch_items (company_id, print_batch_id, asset_id, sequence, epc_planned, label_barcode, label_qr, state, created_by, updated_by)
         VALUES ($1, $2, $3, 1, $4, $5, $5, 'printed', $6, $6) RETURNING id`,
        [companyId, printBatchId, assetBId, epcPrint, labelBcPrint, userId],
      )
    ).rows[0]!.id;

    // Seed a scan session for untagged_decision test
    scanSessionId = (
      await pool.query<{ id: string }>(
        `INSERT INTO app.scan_sessions (company_id, session_code, purpose, status, location_id, location_path, location_chosen_by, device_id, started_by, read_mode, started_at, client_session_id, created_by, updated_by)
         VALUES ($1, $2, 'audit', 'scanning', $3, $4::ltree, 'qr_scan', $5, $6, 'continuous', now(), $7, $6, $6) RETURNING id`,
        [companyId, `SS-SV2-${Date.now().toString().slice(-5)}`, locationId, locationPath, deviceId, userId, crypto.randomUUID()],
      )
    ).rows[0]!.id;
  }, 90_000);

  afterAll(async () => {
    const ids = [assetAId, assetBId].filter(Boolean);
    if (ids.length) {
      await pool.query(`DELETE FROM app.asset_tags WHERE asset_id = ANY($1::uuid[])`, [ids]);
    }
    if (createdBatchClientIds.length) {
      await pool.query(
        `DELETE FROM app.sync_conflicts WHERE batch_id IN (SELECT id FROM app.sync_batches WHERE client_batch_id = ANY($1::uuid[]))`,
        [createdBatchClientIds],
      );
      await pool.query(`DELETE FROM app.sync_batches WHERE client_batch_id = ANY($1::uuid[])`, [createdBatchClientIds]);
    }
    if (scanSessionId) {
      await pool.query(`DELETE FROM app.audit_results WHERE session_id = $1`, [scanSessionId]);
      await pool.query(`DELETE FROM app.scan_sessions WHERE id = $1`, [scanSessionId]);
    }
    if (printBatchId) {
      await pool.query(`DELETE FROM app.print_batch_items WHERE print_batch_id = $1`, [printBatchId]);
      await pool.query(`DELETE FROM app.print_batches WHERE id = $1`, [printBatchId]);
    }
    if (ids.length) {
      await pool.query(`UPDATE app.assets SET is_active = false, status = 'disposed' WHERE id = ANY($1::uuid[])`, [ids]);
    }
    await restore();
    await app.close();
  });

  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: sara, 'x-device-id': deviceId } });
  const post = (url: string, payload: unknown) =>
    app.inject({ method: 'POST', url, payload: payload as object, headers: { cookie: sara, 'x-device-id': deviceId } });

  it('returns weakReadDbm in sync/settings and rollup counts in sync/locations & code_suffix in sync/assets', async () => {
    const settingsRes = await get(`/api/handheld/sync/settings?branch=${branchId}`);
    expect(settingsRes.statusCode).toBe(200);
    expect(typeof settingsRes.json().device.weakReadDbm).toBe('number');
    expect(settingsRes.json().device.weakReadDbm).toBeLessThan(0);

    const locRes = await get(`/api/handheld/sync/locations?branch=${branchId}&limit=500`);
    expect(locRes.statusCode).toBe(200);
    const locRows = locRes.json().rows as Array<Record<string, unknown>>;
    const targetLoc = locRows.find((r) => r.id === locationId);
    expect(targetLoc).toBeTruthy();
    expect(typeof targetLoc!.has_children).toBe('boolean');
    expect(Number(targetLoc!.asset_count)).toBeGreaterThanOrEqual(2);
    expect(Number(targetLoc!.not_tagged_count)).toBeGreaterThanOrEqual(2);

    const assetRes = await get(`/api/handheld/sync/assets?branch=${branchId}&limit=50`);
    expect(assetRes.statusCode).toBe(200);
    const assetRows = assetRes.json().rows as Array<Record<string, unknown>>;
    expect(assetRows.length).toBeGreaterThan(0);
    const firstAsset = assetRows[0]!;
    expect(firstAsset.code_suffix).toBe(String(firstAsset.asset_code).slice(-6));
  });

  it('downloads open print batches via GET /api/handheld/sync/print-batches', async () => {
    const r = await get(`/api/handheld/sync/print-batches?branch=${branchId}`);
    expect(r.statusCode).toBe(200);
    const body = r.json();
    const batch = (body.batches as Array<Record<string, any>>).find((b) => b.id === printBatchId);
    expect(batch).toBeTruthy();
    const items = (body.items as Array<Record<string, any>>).filter((i) => i.printBatchId === printBatchId);
    expect(items).toHaveLength(1);
    expect(items[0].epcPlanned).toBe(epcPrint);
    expect(items[0].labelBarcode).toBe(labelBcPrint);
  });

  it('resolves codes via GET /api/handheld/assets/lookup (print_item, asset, location, none)', async () => {
    const rPrint = await get(`/api/handheld/assets/lookup?code=${encodeURIComponent(labelBcPrint)}`);
    expect(rPrint.statusCode).toBe(200);
    expect(rPrint.json().kind).toBe('print_item');
    expect(rPrint.json().epc).toBe(epcPrint);

    const rAsset = await get(`/api/handheld/assets/lookup?code=${encodeURIComponent(assetACode)}`);
    expect(rAsset.statusCode).toBe(200);
    expect(rAsset.json().kind).toBe('asset');
    expect(rAsset.json().asset.id).toBe(assetAId);

    const rLoc = await get(`/api/handheld/assets/lookup?code=${encodeURIComponent(locationCode)}`);
    expect(rLoc.statusCode).toBe(200);
    expect(rLoc.json().kind).toBe('location');

    const rNone = await get(`/api/handheld/assets/lookup?code=DOES-NOT-EXIST-999999`);
    expect(rNone.statusCode).toBe(200);
    expect(rNone.json().kind).toBe('none');
  });

  it('handles tag_link, duplicate conflict, tag_replace, old_tag lookup, and sync/asset-tags replaced rows', async () => {
    const b1 = crypto.randomUUID();
    const linkClientId = crypto.randomUUID();
    createdBatchClientIds.push(b1);

    const res1 = await post('/api/handheld/sync/batches', {
      clientBatchId: b1,
      items: [
        {
          kind: 'tag_link',
          clientId: linkClientId,
          assetId: assetAId,
          epc: epc1,
          labelCode: labelQr1,
          method: 'code_then_tag',
          source: 'rfid',
          sessionId: scanSessionId,
        },
      ],
    });
    expect(res1.statusCode).toBe(200);
    expect(res1.json().applied).toBe(1);
    expect(res1.json().conflicts).toBe(0);

    // Idempotent replay of the exact same clientBatchId
    const replay = await post('/api/handheld/sync/batches', {
      clientBatchId: b1,
      items: [{ kind: 'tag_link', clientId: linkClientId, assetId: assetAId, epc: epc1, method: 'code_then_tag' }],
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().repeated).toBe(true);

    // Conflict: try linking the same active EPC to Asset B without moveFromAssetId
    const bConflict = crypto.randomUUID();
    createdBatchClientIds.push(bConflict);
    const resConflict = await post('/api/handheld/sync/batches', {
      clientBatchId: bConflict,
      items: [{ kind: 'tag_link', clientId: crypto.randomUUID(), assetId: assetBId, epc: epc1, method: 'scan_to_bind' }],
    });
    expect(resConflict.statusCode).toBe(200);
    expect(resConflict.json().applied).toBe(0);
    expect(resConflict.json().conflicts).toBe(1);
    expect(resConflict.json().results[0].status).toBe('conflict');

    // Replace tag on Asset A with epc2 and reason 'damaged'
    const bReplace = crypto.randomUUID();
    createdBatchClientIds.push(bReplace);
    const resReplace = await post('/api/handheld/sync/batches', {
      clientBatchId: bReplace,
      items: [{ kind: 'tag_replace', assetId: assetAId, epc: epc2, reason: 'damaged', note: 'Bent antenna' }],
    });
    expect(resReplace.statusCode).toBe(200);
    expect(resReplace.json().applied).toBe(1);

    // Lookup old tag -> kind: 'old_tag'
    const rOld = await get(`/api/handheld/assets/lookup?code=${encodeURIComponent(epc1)}`);
    expect(rOld.statusCode).toBe(200);
    expect(rOld.json().kind).toBe('old_tag');
    expect(rOld.json().replaceReason).toBe('damaged');

    // Lookup new tag -> kind: 'asset'
    const rNew = await get(`/api/handheld/assets/lookup?code=${encodeURIComponent(epc2)}`);
    expect(rNew.statusCode).toBe(200);
    expect(rNew.json().kind).toBe('asset');
    expect(rNew.json().asset.id).toBe(assetAId);

    // sync/asset-tags includes replaced rows for old_tag detection (use a cursor just before now so we only fetch recent changes)
    const sinceIso = new Date(Date.now() - 60_000).toISOString();
    const recentCursor = Buffer.from(JSON.stringify({ t: sinceIso, id: '00000000-0000-0000-0000-000000000000' })).toString('base64url');
    const tagsRes = await get(`/api/handheld/sync/asset-tags?branch=${branchId}&limit=500&cursor=${recentCursor}`);
    expect(tagsRes.statusCode).toBe(200);
    const allTagRows = tagsRes.json().rows as Array<Record<string, unknown>>;
    const oldRow = allTagRows.find((t) => t.epc === epc1);
    expect(oldRow).toBeTruthy();
    expect(oldRow!.state).toBe('replaced');
    expect(oldRow!.replace_reason).toBe('damaged');
  }, 30_000);

  it('handles tag_move, tag_link_undo, labels_applied, untagged_decision, and asset_verified', async () => {
    // 1. tag_move epc2 from Asset A -> Asset B
    const bMove = crypto.randomUUID();
    createdBatchClientIds.push(bMove);
    const rMove = await post('/api/handheld/sync/batches', {
      clientBatchId: bMove,
      items: [{ kind: 'tag_move', epc: epc2, fromAssetId: assetAId, toAssetId: assetBId }],
    });
    expect(rMove.statusCode).toBe(200);
    expect(rMove.json().applied).toBe(1);

    // 2. Link epc3 to Asset A then undo it in same session
    const undoLinkClientId = crypto.randomUUID();
    const bLinkUndo = crypto.randomUUID();
    createdBatchClientIds.push(bLinkUndo);
    const rLinkUndo = await post('/api/handheld/sync/batches', {
      clientBatchId: bLinkUndo,
      items: [
        { kind: 'tag_link', clientId: undoLinkClientId, assetId: assetAId, epc: epc3, method: 'scan_to_bind', sessionId: scanSessionId },
        { kind: 'tag_link_undo', tagLinkClientId: undoLinkClientId, sessionId: scanSessionId },
      ],
    });
    expect(rLinkUndo.statusCode).toBe(200);
    expect(rLinkUndo.json().applied).toBe(2);
    const aAfterUndo = (await pool.query<{ tag_state: string; current_epc: string | null }>(`SELECT tag_state::text, current_epc FROM app.assets WHERE id = $1`, [assetAId])).rows[0]!;
    expect(aAfterUndo.tag_state).toBe('not_tagged');
    expect(aAfterUndo.current_epc).toBeNull();

    // 3. labels_applied, untagged_decision, and asset_verified in one batch
    const bRest = crypto.randomUUID();
    createdBatchClientIds.push(bRest);
    const rRest = await post('/api/handheld/sync/batches', {
      clientBatchId: bRest,
      items: [
        { kind: 'labels_applied', printBatchId, epcs: [epcPrint] },
        { kind: 'untagged_decision', sessionId: scanSessionId, assetId: assetAId, action: 'seen_no_tag' },
        { kind: 'asset_verified', assetId: assetBId, source: 'rfid', locationId },
      ],
    });
    expect(rRest.statusCode).toBe(200);
    expect(rRest.json().applied).toBe(3);
    expect(rRest.json().conflicts).toBe(0);

    const pbi = (await pool.query<{ state: string }>(`SELECT state::text FROM app.print_batch_items WHERE id = $1`, [printItemId])).rows[0]!;
    expect(pbi.state).toBe('applied');

    const ar = (await pool.query<{ result: string; action_taken: string }>(`SELECT result::text, action_taken::text FROM app.audit_results WHERE session_id = $1 AND asset_id = $2`, [scanSessionId, assetAId])).rows[0]!;
    expect(ar.result).toBe('not_tagged');
    expect(ar.action_taken).toBe('seen_no_tag');

    const hist = (await pool.query<{ event_type: string }>(`SELECT event_type::text FROM app.asset_history WHERE asset_id = $1 AND event_type = 'verified'`, [assetBId])).rows[0];
    expect(hist).toBeTruthy();
  });
});
