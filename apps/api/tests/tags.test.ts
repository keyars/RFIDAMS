import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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

describe('RFIDAMS Tags & Printing API (live ZPL, batches, downloads, templates, handheld bind)', () => {
  let app: FastifyInstance;
  let cookie = '';
  const createdAssetIds: string[] = [];
  const createdBatchCodes: string[] = [];
  const createdTemplateIds: string[] = [];
  const createdJobCodes: string[] = [];
  let deviceId = '';

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restoreHandhelds = signHandheldCalls(app);
    const sara = DEV_ACCOUNTS[0];
    cookie = await loginAs(app, sara.email, sara.totpSecret!);

    // Three fresh test assets in Dubai HQ (names include ZPL control characters to prove escaping)
    const lk = (await app.inject({ method: 'GET', url: '/api/assets/lookups', headers: { cookie } })).json();
    const dxb = lk.branches.find((b: { code: string }) => b.code === 'DXB');
    const loc = lk.locations.find((l: { branchId: string }) => l.branchId === dxb.id);
    const created = await app.inject({
      method: 'POST',
      url: '/api/assets',
      headers: { cookie },
      payload: { name: 'ZPL test ^XA~JR_label', categoryId: lk.categories[0].id, branchId: dxb.id, locationId: loc.id, quantity: 3 },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json();
    const ids: string[] = (body.created ?? [body.asset]).map((a: { id: string }) => a.id);
    createdAssetIds.push(...ids);
    expect(createdAssetIds.length).toBe(3);

    const dev = await pool.query<{ id: string }>(
      `SELECT id FROM app.devices WHERE status = 'active' AND branch_id = $1 ORDER BY name LIMIT 1`,
      [dxb.id],
    );
    deviceId = dev.rows[0].id;
  });

  afterAll(async () => {
    // Clean up everything the test created (asset_history / activity_log are append-only and stay)
    await pool.query(`DELETE FROM app.asset_tags WHERE asset_id = ANY($1::uuid[])`, [createdAssetIds]);
    await pool.query(`UPDATE app.print_batches SET tagging_job_id = NULL WHERE batch_code = ANY($1::text[])`, [createdBatchCodes]);
    await pool.query(
      `DELETE FROM app.tagging_jobs WHERE job_code = ANY($1::text[]) OR print_batch_id IN (SELECT id FROM app.print_batches WHERE batch_code = ANY($2::text[]))`,
      [createdJobCodes, createdBatchCodes],
    );
    await pool.query(`UPDATE app.print_batches SET reprint_of_batch_id = NULL WHERE batch_code = ANY($1::text[])`, [createdBatchCodes]);
    await pool.query(`DELETE FROM app.print_batch_downloads WHERE print_batch_id IN (SELECT id FROM app.print_batches WHERE batch_code = ANY($1::text[]))`, [createdBatchCodes]);
    await pool.query(`UPDATE app.print_batch_items SET reprint_of_item_id = NULL WHERE print_batch_id IN (SELECT id FROM app.print_batches WHERE batch_code = ANY($1::text[]))`, [createdBatchCodes]);
    await pool.query(`DELETE FROM app.print_batches WHERE batch_code = ANY($1::text[])`, [createdBatchCodes]);
    if (createdTemplateIds.length > 0) {
      const tt = await pool.query<{ tag_type_id: string }>(`SELECT DISTINCT tag_type_id FROM app.zpl_templates WHERE id = ANY($1::uuid[])`, [createdTemplateIds]);
      await pool.query(`DELETE FROM app.zpl_templates WHERE id = ANY($1::uuid[])`, [createdTemplateIds]);
      for (const r of tt.rows) {
        await pool.query(
          `UPDATE app.zpl_templates SET is_current = true WHERE id = (SELECT id FROM app.zpl_templates WHERE tag_type_id = $1 ORDER BY version_number DESC LIMIT 1)`,
          [r.tag_type_id],
        );
      }
    }
    await pool.query(
      `UPDATE app.assets SET is_active = false, tag_state = 'not_tagged', current_epc = NULL,
              custom = custom || '{"_softDelete":{"reason":"tags.test cleanup"}}'::jsonb
        WHERE id = ANY($1::uuid[])`,
      [createdAssetIds],
    );
    await restoreHandhelds();
    await app.close();
    await pool.end();
  });

  it('rejects unauthenticated access and blocks forbidden ZPL on save', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/tags/lookups' })).statusCode).toBe(401);

    const lookups = (await app.inject({ method: 'GET', url: '/api/tags/lookups', headers: { cookie } })).json();
    const onm = lookups.tagTypes.find((t: { code: string }) => t.code === 'ONM-50x20');
    expect(onm.currentTemplate.encodesEpc).toBe(true);

    const bad = await app.inject({
      method: 'POST',
      url: `/api/tags/templates/${onm.currentTemplate.id}/versions`,
      headers: { cookie },
      payload: { body: '^XA\n^JUS\n^FO30,30^A0N,28,28^FH_^FD{{asset_name}}^FS\n^XZ' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('^JU');
  });

  it('saves a new immutable template version and makes it current', async () => {
    const lookups = (await app.inject({ method: 'GET', url: '/api/tags/lookups', headers: { cookie } })).json();
    const onm = lookups.tagTypes.find((t: { code: string }) => t.code === 'ONM-50x20');
    const base = (await app.inject({ method: 'GET', url: `/api/tags/templates/${onm.currentTemplate.id}`, headers: { cookie } })).json();
    expect(base.validation.valid).toBe(true);

    const res = await app.inject({
      method: 'POST',
      url: `/api/tags/templates/${base.id}/versions`,
      headers: { cookie },
      payload: { body: base.body.replace('^XZ', '^FO18,130^A0N,16,16^FH\\^FD{{location}}^FS\n^XZ') },
    });
    expect(res.statusCode).toBe(201);
    createdTemplateIds.push(res.json().id);
    expect(res.json().version).toBe(base.version + 1);

    const old = (await app.inject({ method: 'GET', url: `/api/tags/templates/${base.id}`, headers: { cookie } })).json();
    expect(old.isCurrent).toBe(false);
    expect(old.body).toBe(base.body); // old versions never change
  });

  it('counts, previews, generates a batch with planned EPCs, escapes data, and serves a 5-minute single-use download', async () => {
    const lookups = (await app.inject({ method: 'GET', url: '/api/tags/lookups', headers: { cookie } })).json();
    const onm = lookups.tagTypes.find((t: { code: string }) => t.code === 'ONM-50x20');

    const count = await app.inject({ method: 'POST', url: '/api/tags/selection/count', headers: { cookie }, payload: { ids: createdAssetIds } });
    expect(count.json().printable).toBe(3);

    const preview = await app.inject({
      method: 'POST',
      url: '/api/tags/preview',
      headers: { cookie },
      payload: { ids: createdAssetIds, tagTypeId: onm.id, sortOrder: 'asset_code' },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().labels.length).toBe(3);
    expect(preview.json().labels[0].zpl).toContain('\\5EXA\\7EJR'); // ^ and ~ hex-escaped with the template's ^FH\ indicator
    expect(preview.json().labels[0].zpl).not.toMatch(/\^XA~JR/);

    const gen = await app.inject({
      method: 'POST',
      url: '/api/tags/batches',
      headers: { cookie },
      payload: { ids: createdAssetIds, tagTypeId: onm.id, sortOrder: 'asset_code', labelsPerFile: 2 },
    });
    expect(gen.statusCode).toBe(201);
    const batch = gen.json();
    createdBatchCodes.push(batch.code);
    expect(batch.assetCount).toBe(3);
    expect(batch.fileCount).toBe(2);
    expect(batch.taggingJobCode).toMatch(/^TJ-/);

    const states = await pool.query<{ tag_state: string }>(`SELECT tag_state::text FROM app.assets WHERE id = ANY($1::uuid[])`, [createdAssetIds]);
    expect(states.rows.every((r) => r.tag_state === 'printed')).toBe(true);

    const detail = (await app.inject({ method: 'GET', url: `/api/tags/batches/${batch.code}`, headers: { cookie } })).json();
    expect(detail.tiles).toMatchObject({ labels: 3, applied: 0, notApplied: 3, voided: 0 });
    expect(detail.files.length).toBe(2);
    expect(detail.job.targetCount).toBe(3);

    const items = (await app.inject({ method: 'GET', url: `/api/tags/batches/${batch.code}/items`, headers: { cookie } })).json();
    expect(items.items[0].epcPlanned).toMatch(/^E28011606001[0-9A-F]{12}$/);

    const link = await app.inject({ method: 'POST', url: `/api/tags/batches/${batch.code}/download-link`, headers: { cookie }, payload: { fileIndex: 1 } });
    expect(link.statusCode).toBe(200);
    const dl = await app.inject({ method: 'GET', url: link.json().downloadUrl, headers: { cookie } });
    expect(dl.statusCode).toBe(200);
    const zpl = dl.body;
    expect(zpl.startsWith('^XA')).toBe(true);
    expect((zpl.match(/\^XZ/g) ?? []).length).toBe(2); // 2 labels per file
    expect(zpl).toContain(items.items[0].epcPlanned);
    expect(zpl).not.toContain('~JR_label');

    // Single use
    const again = await app.inject({ method: 'GET', url: link.json().downloadUrl, headers: { cookie } });
    expect(again.statusCode).toBe(410);

    // Expired link
    const link2 = await app.inject({ method: 'POST', url: `/api/tags/batches/${batch.code}/download-link`, headers: { cookie }, payload: { fileIndex: 2 } });
    await pool.query(`UPDATE app.print_batch_downloads SET expires_at = now() - interval '1 minute' WHERE downloaded_at IS NULL AND print_batch_id = $1`, [batch.id]);
    expect((await app.inject({ method: 'GET', url: link2.json().downloadUrl, headers: { cookie } })).statusCode).toBe(410);

    const after = (await app.inject({ method: 'GET', url: `/api/tags/batches/${batch.code}`, headers: { cookie } })).json();
    expect(after.downloads.length).toBe(1);

    // File missing from disk (cache cleared / seeded batch) -> rebuilt from the database, identical labels
    const { rm } = await import('node:fs/promises');
    const { resolve } = await import('node:path');
    await rm(resolve(process.cwd(), '.exports', 'zpl', `${batch.id}-1.zpl`), { force: true });
    const link3 = await app.inject({ method: 'POST', url: `/api/tags/batches/${batch.code}/download-link`, headers: { cookie }, payload: { fileIndex: 1 } });
    const rebuilt = await app.inject({ method: 'GET', url: link3.json().downloadUrl, headers: { cookie } });
    expect(rebuilt.statusCode).toBe(200);
    expect(rebuilt.body).toBe(zpl);

    // Seeded PB-2041 (never had a file on disk) downloads too
    const seeded = await app.inject({ method: 'POST', url: `/api/tags/batches/PB-2041/download-link`, headers: { cookie }, payload: { fileIndex: 1 } });
    expect(seeded.statusCode).toBe(200);
    const seededDl = await app.inject({ method: 'GET', url: seeded.json().downloadUrl, headers: { cookie } });
    expect(seededDl.statusCode).toBe(200);
    expect(seededDl.body.startsWith('^XA')).toBe(true);

    const list = (await app.inject({ method: 'GET', url: `/api/tags/batches?q=${batch.code}`, headers: { cookie } })).json();
    expect(list.items[0]).toMatchObject({ code: batch.code, labels: 3, status: 'ready' });
  });

  it('handheld binds a label (applied), blocks EPC reuse, replaces a tag, and the batch becomes Applied after void', async () => {
    const code = createdBatchCodes[0];
    const items = (await app.inject({ method: 'GET', url: `/api/tags/batches/${code}/items`, headers: { cookie } })).json().items;
    const hh = { cookie, 'x-device-id': deviceId };

    // No device header -> 400
    const noDev = await app.inject({ method: 'POST', url: '/api/handheld/tags/bind', headers: { cookie }, payload: { assetId: items[0].assetId, epc: items[0].epcPlanned } });
    expect(noDev.statusCode).toBe(400);

    const jobs = (await app.inject({ method: 'GET', url: '/api/handheld/tagging-jobs', headers: hh })).json();
    const myJob = jobs.jobs.find((j: { batchCode: string }) => j.batchCode === code);
    expect(myJob.pending.length).toBe(3);

    const bind = await app.inject({
      method: 'POST',
      url: '/api/handheld/tags/bind',
      headers: hh,
      payload: { assetId: items[0].assetId, epc: items[0].epcPlanned, printBatchItemId: items[0].id },
    });
    expect(bind.statusCode).toBe(201);
    expect(bind.json().plannedEpcMatched).toBe(true);

    // Same EPC on another asset -> 409
    const dup = await app.inject({ method: 'POST', url: '/api/handheld/tags/bind', headers: hh, payload: { assetId: items[1].assetId, epc: items[0].epcPlanned } });
    expect(dup.statusCode).toBe(409);

    // Bind again on same asset -> 409 (use replace)
    const twice = await app.inject({ method: 'POST', url: '/api/handheld/tags/bind', headers: hh, payload: { assetId: items[0].assetId, epc: 'E28011606001FFFFFFFF0001' } });
    expect(twice.statusCode).toBe(409);

    const replace = await app.inject({
      method: 'POST',
      url: '/api/handheld/tags/replace',
      headers: hh,
      payload: { assetId: items[0].assetId, epc: 'E28011606001FFFFFFFF0002', method: 'scan_to_bind', reason: 'damaged' },
    });
    expect(replace.statusCode).toBe(201);
    expect(replace.json().replacedEpc).toBe(items[0].epcPlanned);

    const asset = await pool.query<{ tag_state: string; current_epc: string }>(`SELECT tag_state::text, current_epc FROM app.assets WHERE id = $1`, [items[0].assetId]);
    expect(asset.rows[0]).toMatchObject({ tag_state: 'tagged', current_epc: 'E28011606001FFFFFFFF0002' });

    let detail = (await app.inject({ method: 'GET', url: `/api/tags/batches/${code}`, headers: { cookie } })).json();
    expect(detail.tiles.applied).toBe(1);
    expect(detail.job.doneCount).toBe(1);

    // Reprint label 2, void label 3 -> original batch: 1 applied, 2 voided -> Applied
    const re = await app.inject({ method: 'POST', url: `/api/tags/batches/${code}/reprint`, headers: { cookie }, payload: { itemIds: [items[1].id] } });
    expect(re.statusCode).toBe(201);
    createdBatchCodes.push(re.json().code);

    const voidAll = await app.inject({ method: 'POST', url: `/api/tags/batches/${code}/void`, headers: { cookie }, payload: { all: true, reason: 'test' } });
    expect(voidAll.statusCode).toBe(409); // applied labels exist

    const v = await app.inject({ method: 'POST', url: `/api/tags/batches/${code}/void`, headers: { cookie }, payload: { itemIds: [items[2].id], reason: 'Misprinted' } });
    expect(v.json().voided).toBe(1);
    const s3 = await pool.query<{ tag_state: string }>(`SELECT tag_state::text FROM app.assets WHERE id = $1`, [items[2].assetId]);
    expect(s3.rows[0].tag_state).toBe('not_tagged');

    detail = (await app.inject({ method: 'GET', url: `/api/tags/batches/${code}`, headers: { cookie } })).json();
    expect(detail.tiles).toMatchObject({ applied: 1, voided: 2, notApplied: 0 });
    expect(detail.status).toBe('applied');
  }, 30_000);

  it('saves a tagging job only and enforces tag.print permission', async () => {
    const job = await app.inject({ method: 'POST', url: '/api/tags/tagging-jobs', headers: { cookie }, payload: { ids: [createdAssetIds[2]] } });
    expect(job.statusCode).toBe(201);
    createdJobCodes.push(job.json().code);
    expect(job.json().targetCount).toBe(1);

    const leena = DEV_ACCOUNTS[2]; // Finance: no tag.print
    const fc = await loginAs(app, leena.email, leena.totpSecret!);
    const denied = await app.inject({ method: 'POST', url: '/api/tags/tagging-jobs', headers: { cookie: fc }, payload: { ids: [createdAssetIds[2]] } });
    expect(denied.statusCode).toBe(403);
  });
});
