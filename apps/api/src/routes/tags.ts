import { loadPublicLinks, qrPayload, type PublicLinks } from '../lib/public-links.js';
import { memoQuery } from '../lib/memo.js';
import { takeNumber } from '../lib/numbering.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import { buildAssetFilters } from './assets.js';
import { formatEpc, renderLabel, safetyCheckJson, validateZpl, type LabelValues } from '../lib/zpl.js';
import { MAX_JOB_ASSETS, fillJobAssets, recountJob } from '../lib/tagging.js';

const ZPL_DIR = path.resolve(process.cwd(), '.exports', 'zpl');
const MAX_BATCH_LABELS = 20_000;
const DOWNLOAD_TTL_MS = 5 * 60 * 1000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

function tenant(auth: AuthSessionContext) {
  return {
    companyId: auth.companyId,
    userId: auth.userId,
    scopeAll: auth.scopeAll,
    scopePaths: auth.scopePaths,
  };
}

class HttpError extends Error {
  constructor(public statusCode: number, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof HttpError) {
    return reply.status(err.statusCode).send({ error: err.message, ...(err.extra ?? {}) });
  }
  const pg = err as { code?: string; message?: string };
  if (pg.code === '23505') return reply.status(409).send({ error: 'Conflict: that value is already in use.' });
  if (pg.code === '23503') return reply.status(400).send({ error: 'Invalid reference: related record not found.' });
  if (pg.code === '22007' || pg.code === '22008') return reply.status(400).send({ error: 'Invalid date or value format.' });
  if (pg.code === '42501') return reply.status(403).send({ error: 'Outside your permitted branch scope.' });
  throw err;
}

// ---------------------------------------------------------------------------
// Selection (Step 1 · Choose assets)
// ---------------------------------------------------------------------------
const selectionSchema = z.object({
  branch: z.string().optional(),
  ids: z.array(z.string().uuid()).max(MAX_BATCH_LABELS).optional(),
  assetCodes: z.array(z.string().trim().min(1).max(64)).max(500).optional(),
  categoryId: z.string().optional(),
  categoryIds: z.union([z.string(), z.array(z.string())]).optional(),
  departmentId: z.string().optional(),
  manufacturerId: z.string().optional(),
  vendorId: z.string().optional(),
  tagState: z.string().optional(),
  q: z.string().optional(),
  includeTagged: z.boolean().optional().default(false),
});
type Selection = z.infer<typeof selectionSchema>;

const sortSchema = z.enum(['walk', 'asset_code']).optional().default('walk');

interface LabelAssetRow {
  id: string;
  asset_code: string;
  name: string;
  barcode_value: string;
  qr_value: string | null;
  tag_state: string;
  branch_id: string;
  branch_name: string;
  location_id: string;
  location_name: string;
  category_id: string;
  category_name: string;
  default_tag_type_id: string | null;
}

async function resolveSelectionWhere(
  client: PoolClient,
  auth: AuthSessionContext,
  sel: Selection,
): Promise<{ whereSql: string; params: unknown[]; explicit: boolean }> {
  let ids = sel.ids ?? [];
  if (sel.assetCodes && sel.assetCodes.length > 0) {
    const res = await client.query<{ id: string }>(
      `SELECT id FROM app.assets WHERE asset_code = ANY($1::text[]) AND is_active = true`,
      [sel.assetCodes],
    );
    ids = [...ids, ...res.rows.map((r) => r.id)];
    if (ids.length === 0) ids = ['00000000-0000-0000-0000-000000000000'];
  }
  const explicit = ids.length > 0;
  const tagState = sel.tagState && sel.tagState !== 'all' ? sel.tagState : undefined;
  const base = buildAssetFilters(
    {
      view: 'all',
      branch: sel.branch,
      categoryId: sel.categoryId,
      categoryIds: sel.categoryIds,
      departmentId: sel.departmentId,
      manufacturerId: sel.manufacturerId,
      vendorId: sel.vendorId,
      tagState,
      q: sel.q,
      ids: explicit ? ids : undefined,
    },
    auth.scopeAll ? null : auth.branchIds,
  );
  // A disposed asset never gets a label, even when picked by code or found by search
  return { ...base, whereSql: `${base.whereSql} AND a.status <> 'disposed'`, explicit };
}

function withTaggedExclusion(whereSql: string, includeTagged: boolean): string {
  return includeTagged ? whereSql : `${whereSql} AND a.tag_state NOT IN ('tagged', 'verified')`;
}

async function selectionCounts(client: PoolClient, auth: AuthSessionContext, sel: Selection) {
  const { whereSql, params } = await resolveSelectionWhere(client, auth, sel);
  const r = (
    await client.query<{ total: number; tagged: number; printed: number; branches: number }>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE a.tag_state IN ('tagged', 'verified'))::int AS tagged,
              count(*) FILTER (WHERE a.tag_state = 'printed')::int AS printed,
              count(DISTINCT a.branch_id)::int AS branches
         FROM app.assets a
        WHERE ${whereSql}`,
      params,
    )
  ).rows[0];
  const printable = sel.includeTagged ? r.total : r.total - r.tagged;
  return { matching: r.total, alreadyTagged: r.tagged, alreadyPrinted: r.printed, printable, branchCount: r.branches };
}

async function loadLabelAssets(
  client: PoolClient,
  auth: AuthSessionContext,
  sel: Selection,
  sort: 'walk' | 'asset_code',
  limit: number,
): Promise<LabelAssetRow[]> {
  const { whereSql, params } = await resolveSelectionWhere(client, auth, sel);
  const order =
    sort === 'walk' ? `l.path ASC, c.name ASC, a.asset_code ASC` : `a.asset_code ASC`;
  const res = await client.query<LabelAssetRow>(
    `SELECT a.id, a.asset_code, a.name, a.barcode_value, a.qr_value, a.tag_state::text,
            b.id AS branch_id, b.name AS branch_name,
            l.id AS location_id, l.name AS location_name,
            c.id AS category_id, c.name AS category_name, c.default_tag_type_id
       FROM app.assets a
       JOIN app.branches b ON b.id = a.branch_id
       JOIN app.locations l ON l.id = a.location_id
       JOIN app.categories c ON c.id = a.category_id
      WHERE ${withTaggedExclusion(whereSql, sel.includeTagged)}
      ORDER BY ${order}
      LIMIT $${params.length + 1}`,
    [...params, limit],
  );
  return res.rows;
}

async function describeSelection(client: PoolClient, sel: Selection, count: number): Promise<string> {
  if ((sel.ids && sel.ids.length > 0) || (sel.assetCodes && sel.assetCodes.length > 0)) {
    const n = (sel.ids?.length ?? 0) + (sel.assetCodes?.length ?? 0);
    return n === 1 && sel.assetCodes?.length === 1 ? sel.assetCodes[0] : `${n.toLocaleString('en-US')} selected assets`;
  }
  const parts: string[] = [];
  if (isUuid(sel.branch)) {
    const r = await client.query<{ name: string }>(`SELECT name FROM app.branches WHERE id = $1`, [sel.branch]);
    if (r.rows[0]) parts.push(r.rows[0].name);
  }
  if (isUuid(sel.departmentId)) {
    const r = await client.query<{ name: string; branch: string }>(
      `SELECT l.name, b.name AS branch FROM app.locations l JOIN app.branches b ON b.id = l.branch_id WHERE l.id = $1`,
      [sel.departmentId],
    );
    if (r.rows[0]) {
      if (!parts.includes(r.rows[0].branch)) parts.push(r.rows[0].branch);
      parts[parts.length - 1] = `${parts[parts.length - 1]} › ${r.rows[0].name}`;
    }
  }
  if (isUuid(sel.categoryId)) {
    const r = await client.query<{ name: string }>(`SELECT name FROM app.categories WHERE id = $1`, [sel.categoryId]);
    if (r.rows[0]) parts.push(r.rows[0].name);
  }
  if (parts.length === 0) parts.push('All branches');
  return `${parts.join(' · ')} (${count.toLocaleString('en-US')})`;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------
async function nextCode(client: PoolClient, kind: 'print_batch' | 'tagging_job'): Promise<string> {
  return takeNumber(client, kind, kind === 'print_batch' ? 'PB-' : 'TJ-');
}

async function reserveEpcs(client: PoolClient, n: number): Promise<string[]> {
  if (n <= 0) return [];
  const res = await client.query<{ prefix_hex: string; start: string }>(
    `UPDATE app.epc_sequences
        SET next_serial = next_serial + $1
      WHERE scheme = 'company_prefix_serial'
      RETURNING prefix_hex, (next_serial - $1)::text AS start`,
    [n],
  );
  const row = res.rows[0];
  if (!row) throw new HttpError(409, 'No EPC sequence is configured for this company.');
  const start = BigInt(row.start);
  return Array.from({ length: n }, (_, i) => formatEpc(row.prefix_hex, start + BigInt(i)));
}

async function peekEpc(client: PoolClient): Promise<string | null> {
  const res = await client.query<{ prefix_hex: string; next_serial: string }>(
    `SELECT prefix_hex, next_serial::text FROM app.epc_sequences WHERE scheme = 'company_prefix_serial'`,
  );
  const row = res.rows[0];
  return row ? formatEpc(row.prefix_hex, BigInt(row.next_serial)) : null;
}

function labelValues(a: Pick<LabelAssetRow, 'asset_code' | 'name' | 'barcode_value' | 'qr_value' | 'branch_name' | 'location_name'>, epc: string | null, pl: PublicLinks): LabelValues {
  return {
    asset_code: a.asset_code,
    asset_name: a.name,
    barcode_value: a.barcode_value || a.asset_code,
    qr_value: qrPayload(pl, 'AST', a.asset_code, a.qr_value || a.barcode_value || a.asset_code),
    location: `${a.branch_name} / ${a.location_name}`,
    epc: epc ?? '',
  };
}

async function logActivity(
  client: PoolClient,
  auth: AuthSessionContext,
  ip: string | null,
  p: { category?: string; action: string; entityType: string; entityId?: string | null; branchId?: string | null; summary: string },
) {
  await client.query(
    `INSERT INTO app.activity_log (
       company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, branch_id, summary
     ) VALUES ($1, $2, $3::inet, $4, 'tags', $5, $6, $7, $8, $9)`,
    [
      auth.companyId,
      auth.userId,
      ip,
      p.category ?? 'data',
      p.action,
      p.entityType,
      p.entityId ?? null,
      p.branchId ?? null,
      p.summary,
    ],
  );
}

interface TemplateRow {
  id: string;
  tag_type_id: string;
  name: string;
  version_number: number;
  body: string;
  dpi: number;
  label_width_dots: number;
  label_height_dots: number;
  encodes_epc: boolean;
  is_current: boolean;
  is_example: boolean;
}

async function currentTemplate(client: PoolClient, tagTypeId: string): Promise<TemplateRow> {
  const res = await client.query<TemplateRow & { tt_active: boolean }>(
    `SELECT zt.id, zt.tag_type_id, zt.name, zt.version_number, zt.body, zt.dpi, zt.label_width_dots, zt.label_height_dots,
            zt.encodes_epc, zt.is_current, zt.is_example, tt.is_active AS tt_active
       FROM app.zpl_templates zt
       JOIN app.tag_types tt ON tt.id = zt.tag_type_id
      WHERE zt.tag_type_id = $1 AND zt.is_current = true`,
    [tagTypeId],
  );
  const t = res.rows[0];
  if (!t) throw new HttpError(409, 'This tag type has no current ZPL template. Create one in ZPL templates first.');
  if (!t.tt_active) throw new HttpError(409, 'This tag type is inactive and cannot be used for printing.');
  return t;
}

async function deleteBatchZplFiles(batchId: string): Promise<void> {
  const files = await readdir(ZPL_DIR).catch(() => [] as string[]);
  const prefix = `${batchId}-`;
  await Promise.all(
    files
      .filter((f) => f.startsWith(prefix) && f.endsWith('.zpl'))
      .map((f) => unlink(path.join(ZPL_DIR, f)).catch(() => {})),
  );
}

async function writeZplFiles(
  batchId: string,
  body: string,
  labels: Array<{ values: LabelValues }>,
  labelsPerFile: number,
): Promise<{ fileIds: string[]; fileCount: number }> {
  await mkdir(ZPL_DIR, { recursive: true });
  const fileIds: string[] = [];
  let index = 0;
  for (let i = 0; i < labels.length; i += labelsPerFile) {
    index += 1;
    const chunk = labels.slice(i, i + labelsPerFile);
    const text = chunk.map((l) => renderLabel(body, l.values)).join('\n') + '\n';
    await writeFile(path.join(ZPL_DIR, `${batchId}-${index}.zpl`), text, 'utf8');
    fileIds.push(randomUUID());
  }
  return { fileIds, fileCount: index };
}

/**
 * Rebuild one .zpl file from the database when it is not on disk (e.g. seeded batches,
 * a cleared cache, or another server). Uses the batch's own template version and each
 * label's stored planned EPC, so the output matches the original. Voided labels are skipped.
 */
async function regenerateBatchFile(client: PoolClient, batchId: string, fileIndex: number): Promise<Buffer | null> {
  const meta = (
    await client.query<{ body: string; labels_per_file: number; encodes_epc: boolean }>(
      `SELECT zt.body, pb.labels_per_file, zt.encodes_epc
         FROM app.print_batches pb
         JOIN app.zpl_templates zt ON zt.id = pb.template_id
        WHERE pb.id = $1`,
      [batchId],
    )
  ).rows[0];
  if (!meta) return null;
  const rows = (
    await client.query<{
      id: string;
      state: string;
      epc_planned: string | null;
      asset_code: string;
      name: string;
      barcode_value: string;
      qr_value: string | null;
      branch_name: string;
      location_name: string;
    }>(
      `SELECT i.id, i.state::text, i.epc_planned, a.asset_code, a.name, a.barcode_value, a.qr_value,
              br.name AS branch_name, l.name AS location_name
         FROM app.print_batch_items i
         JOIN app.assets a ON a.id = i.asset_id
         JOIN app.branches br ON br.id = a.branch_id
         JOIN app.locations l ON l.id = a.location_id
        WHERE i.print_batch_id = $1
        ORDER BY i.sequence ASC
        LIMIT $2 OFFSET $3`,
      [batchId, meta.labels_per_file, (fileIndex - 1) * meta.labels_per_file],
    )
  ).rows.filter((r) => r.state !== 'voided');
  if (rows.length === 0) return null;

  // Older labels without a planned EPC get one now (stored, so reprints stay consistent)
  if (meta.encodes_epc) {
    const missing = rows.filter((r) => !r.epc_planned);
    if (missing.length > 0) {
      const epcs = await reserveEpcs(client, missing.length);
      for (let i = 0; i < missing.length; i++) {
        missing[i].epc_planned = epcs[i];
      }
      await client.query(
        `UPDATE app.print_batch_items i
            SET epc_planned = u.epc
           FROM unnest($1::uuid[], $2::text[]) AS u(id, epc)
          WHERE i.id = u.id`,
        [missing.map((m) => m.id), epcs],
      );
    }
  }

  const pl = await loadPublicLinks(client);
  const text = rows.map((r) => renderLabel(meta.body, labelValues(r, r.epc_planned, pl))).join('\n') + '\n';
  await mkdir(ZPL_DIR, { recursive: true });
  await writeFile(path.join(ZPL_DIR, `${batchId}-${fileIndex}.zpl`), text, 'utf8');
  return Buffer.from(text, 'utf8');
}

function batchScopeClause(auth: AuthSessionContext, alias: string, startIndex: number) {
  if (auth.scopeAll) return { sql: 'true', params: [] as unknown[] };
  return {
    sql: `(${alias}.branch_id = ANY($${startIndex}::uuid[]) OR (${alias}.branch_id IS NULL AND ${alias}.created_by = $${startIndex + 1}::uuid))`,
    params: [auth.branchIds, auth.userId] as unknown[],
  };
}

function taggingJobScopeClause(auth: AuthSessionContext, jobAlias: string, batchAlias: string, startIndex: number) {
  if (auth.scopeAll) return { sql: 'true', params: [] as unknown[] };
  return {
    sql: `(COALESCE(${jobAlias}.branch_id, ${batchAlias}.branch_id) = ANY($${startIndex}::uuid[]) OR (COALESCE(${jobAlias}.branch_id, ${batchAlias}.branch_id) IS NULL AND ${jobAlias}.created_by = $${startIndex + 1}::uuid))`,
    params: [auth.branchIds, auth.userId] as unknown[],
  };
}

async function validateJobAssignment(
  client: PoolClient,
  auth: AuthSessionContext,
  branchId: string | null,
  assignedUserId: string | null | undefined,
  assignedDeviceId: string | null | undefined,
) {
  if (assignedUserId) {
    const u = await client.query<{ id: string }>(
      `SELECT u.id
         FROM app.users u
         JOIN app.roles r ON r.id = u.role_id
        WHERE u.id = $1 AND u.status = 'active'
          AND (
            ($2::uuid IS NOT NULL AND (r.data_scope = 'all_branches' OR EXISTS (SELECT 1 FROM app.user_scopes s WHERE s.user_id = u.id AND (s.scope_all OR s.branch_id = $2))))
            OR ($2::uuid IS NULL AND ($3::boolean OR r.data_scope = 'all_branches' OR EXISTS (SELECT 1 FROM app.user_scopes s WHERE s.user_id = u.id AND (s.scope_all OR s.branch_id = ANY($4::uuid[])))))
          )`,
      [assignedUserId, branchId, auth.scopeAll, auth.branchIds],
    );
    if (!u.rows[0]) throw new HttpError(400, 'Assigned user is not active or not in scope for this branch.');
  }
  if (assignedDeviceId) {
    const dev = await client.query<{ id: string }>(
      `SELECT d.id
         FROM app.devices d
        WHERE d.id = $1 AND d.status = 'active'
          AND (
            ($2::uuid IS NOT NULL AND d.branch_id = $2)
            OR ($2::uuid IS NULL AND ($3::boolean OR d.branch_id = ANY($4::uuid[])))
          )`,
      [assignedDeviceId, branchId, auth.scopeAll, auth.branchIds],
    );
    if (!dev.rows[0]) throw new HttpError(400, 'Assigned handheld is not active or not in scope for this branch.');
  }
}

async function loadBatchByCode(client: PoolClient, auth: AuthSessionContext, code: string) {
  const scope = batchScopeClause(auth, 'pb', 2);
  const res = await client.query<{
    id: string;
    batch_code: string;
    template_id: string;
    template_version: number;
    tag_type_id: string;
    labels_per_file: number;
    asset_count: number;
    applied_count: number;
    status: string;
    file_count: number;
    branch_id: string | null;
    tagging_job_id: string | null;
    scope_label: string | null;
  }>(
    `SELECT id, batch_code, template_id, template_version, tag_type_id, labels_per_file, asset_count,
            applied_count, status::text, file_count, branch_id, tagging_job_id, scope_label
       FROM app.print_batches pb
      WHERE (pb.batch_code = $1 OR pb.id::text = $1) AND ${scope.sql}`,
    [code, ...scope.params],
  );
  const b = res.rows[0];
  if (!b) throw new HttpError(404, 'Print batch not found.');
  return b;
}

function displayStatus(status: string, labels: number, applied: number, voided: number): string {
  if (status !== 'ready') return status;
  const live = labels - voided;
  return live > 0 && applied >= live ? 'applied' : 'ready';
}

async function recomputeBatch(client: PoolClient, batchId: string) {
  await client.query(
    `UPDATE app.print_batches pb
        SET applied_count = s.applied
       FROM (SELECT count(*) FILTER (WHERE state = 'applied')::int AS applied
               FROM app.print_batch_items WHERE print_batch_id = $1) s
      WHERE pb.id = $1`,
    [batchId],
  );
}

/** Revert printed assets to not_tagged when they have no active tag and no live printed label anywhere. */
async function revertOrphanPrinted(client: PoolClient, assetIds: string[]) {
  if (assetIds.length === 0) return;
  await client.query(
    `UPDATE app.assets a
        SET tag_state = 'not_tagged'
      WHERE a.id = ANY($1::uuid[])
        AND a.tag_state = 'printed'
        AND NOT EXISTS (SELECT 1 FROM app.asset_tags t WHERE t.asset_id = a.id AND t.state = 'active')
        AND NOT EXISTS (SELECT 1 FROM app.print_batch_items i WHERE i.asset_id = a.id AND i.state = 'printed')`,
    [assetIds],
  );
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
const generateSchema = selectionSchema.extend({
  tagTypeId: z.string().uuid('Choose a tag type'),
  sortOrder: sortSchema,
  labelsPerFile: z.number().int().min(1).max(5000).optional().default(500),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const previewSchema = selectionSchema.extend({
  tagTypeId: z.string().uuid().optional(),
  sortOrder: sortSchema,
});

const jobOnlySchema = selectionSchema.extend({
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  assignedUserId: z.string().uuid().nullable().optional(),
  assignedDeviceId: z.string().uuid().nullable().optional(),
});

const jobPatchSchema = z.object({
  assignedUserId: z.string().uuid().nullable().optional(),
  assignedDeviceId: z.string().uuid().nullable().optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

const epcPrefixesSchema = z.object({
  epcPrefixes: z.array(z.string().trim().transform((s) => s.toUpperCase()).refine((s) => /^[0-9A-F]{2,24}$/.test(s), 'Each EPC prefix must be 2–24 hex characters.')).max(20),
});

const itemsActionSchema = z.object({
  itemIds: z.array(z.string().uuid()).max(MAX_BATCH_LABELS).optional(),
  all: z.boolean().optional(),
  reason: z.string().trim().max(300).optional(),
});

const templateCreateSchema = z.object({
  tagTypeId: z.string().uuid(),
  name: z.string().trim().min(2).max(120),
  dpi: z.union([z.literal(203), z.literal(300), z.literal(600)]),
  widthDots: z.number().int().min(50).max(4000),
  heightDots: z.number().int().min(20).max(4000),
  body: z.string().min(6).max(20_000),
  notes: z.string().trim().max(500).optional(),
});

const templateVersionSchema = z.object({
  body: z.string().min(6).max(20_000),
  name: z.string().trim().min(2).max(120).optional(),
  notes: z.string().trim().max(500).optional(),
});

const downloadLinkSchema = z.object({
  fileIndex: z.number().int().min(1).optional().default(1),
});

const testRenderSchema = z.object({
  body: z.string().max(20_000).optional(),
  assetCode: z.string().trim().max(64).optional(),
});

export async function registerTagRoutes(app: FastifyInstance) {
  // ---- Lookups: tag types + current templates + live counts ----
  app.get('/api/tags/lookups', { preHandler: [requireAuth, requirePermission('tag.read')] }, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      const types = await client.query<{
        id: string;
        code: string;
        name: string;
        surface: string;
        width_mm: string;
        height_mm: string;
        chip: string | null;
        epc_bits: number;
        supports_lock: boolean;
        epc_prefixes: string[];
        is_active: boolean;
        notes: string | null;
        tpl_id: string | null;
        tpl_version: number | null;
        tpl_name: string | null;
        tpl_encodes_epc: boolean | null;
        tpl_is_example: boolean | null;
        tpl_dpi: number | null;
        tpl_w: number | null;
        tpl_h: number | null;
        version_count: number;
      }>(
        `SELECT tt.id, tt.code, tt.name, tt.surface::text, tt.width_mm::text, tt.height_mm::text, tt.chip,
                tt.epc_bits, tt.supports_lock, tt.epc_prefixes, tt.is_active, tt.notes,
                zt.id AS tpl_id, zt.version_number AS tpl_version, zt.name AS tpl_name,
                zt.encodes_epc AS tpl_encodes_epc, zt.is_example AS tpl_is_example,
                zt.dpi AS tpl_dpi, zt.label_width_dots AS tpl_w, zt.label_height_dots AS tpl_h,
                (SELECT count(*)::int FROM app.zpl_templates z2 WHERE z2.tag_type_id = tt.id) AS version_count
           FROM app.tag_types tt
           LEFT JOIN app.zpl_templates zt ON zt.tag_type_id = tt.id AND zt.is_current = true
          ORDER BY tt.is_active DESC, tt.name ASC`,
      );
      const tagged = await memoQuery<{ tag_type_id: string; cnt: number }>(client, 
        `SELECT t.tag_type_id, count(*)::int AS cnt
           FROM app.asset_tags t
           JOIN app.assets a ON a.id = t.asset_id
          WHERE t.state = 'active' AND t.tag_type_id IS NOT NULL
          GROUP BY t.tag_type_id`,
      );
      const scope = batchScopeClause(auth, 'pb', 1);
      const batches = await client.query<{ tag_type_id: string; total: number; open: number }>(
        `SELECT pb.tag_type_id, count(*)::int AS total,
                count(*) FILTER (WHERE pb.status IN ('queued', 'generating') OR (pb.status = 'ready' AND pb.applied_count < pb.asset_count))::int AS open
           FROM app.print_batches pb
          WHERE ${scope.sql}
          GROUP BY pb.tag_type_id`,
        scope.params,
      );
      const defaults = await client.query<{ default_tag_type_id: string; names: string[] }>(
        `SELECT default_tag_type_id, array_agg(name ORDER BY name) AS names
           FROM app.categories
          WHERE is_active = true AND default_tag_type_id IS NOT NULL
          GROUP BY default_tag_type_id`,
      );
      const tagMap = new Map(tagged.rows.map((r) => [r.tag_type_id, r.cnt]));
      const batchMap = new Map(batches.rows.map((r) => [r.tag_type_id, r]));
      const defMap = new Map(defaults.rows.map((r) => [r.default_tag_type_id, r.names]));
      return {
        tagTypes: types.rows.map((t) => ({
          id: t.id,
          code: t.code,
          name: t.name,
          surface: t.surface,
          widthMm: Number(t.width_mm),
          heightMm: Number(t.height_mm),
          chip: t.chip,
          epcBits: t.epc_bits,
          supportsLock: t.supports_lock,
          epcPrefixes: t.epc_prefixes ?? [],
          isActive: t.is_active,
          notes: t.notes,
          currentTemplate: t.tpl_id
            ? {
                id: t.tpl_id,
                name: t.tpl_name!,
                version: t.tpl_version!,
                encodesEpc: !!t.tpl_encodes_epc,
                isExample: !!t.tpl_is_example,
                dpi: t.tpl_dpi!,
                widthDots: t.tpl_w!,
                heightDots: t.tpl_h!,
              }
            : null,
          templateVersions: t.version_count,
          assetsTagged: tagMap.get(t.id) ?? 0,
          batchesTotal: batchMap.get(t.id)?.total ?? 0,
          batchesOpen: batchMap.get(t.id)?.open ?? 0,
          defaultForCategories: defMap.get(t.id) ?? [],
        })),
        canPrint: auth.permissions.includes('tag.print'),
        canManageTemplates: auth.permissions.includes('tag.template_manage'),
      };
    });
  });

  // ---- Step 1 live count ----
  app.post(
    '/api/tags/selection/count',
    { preHandler: [requireAuth, requirePermission('tag.read')] },
    async (request, reply) => {
      const parsed = selectionSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid selection.' });
      const auth = request.auth!;
      return withTenantContext(tenant(auth), async (client) => {
        const counts = await selectionCounts(client, auth, parsed.data);
        const scopeLabel = await describeSelection(client, parsed.data, counts.printable);
        return { ...counts, scopeLabel };
      });
    },
  );

  // ---- Step 4 preview: first 4 real labels rendered on the server ----
  app.post('/api/tags/preview', { preHandler: [requireAuth, requirePermission('tag.read')] }, async (request, reply) => {
    const parsed = previewSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid preview request.' });
    const auth = request.auth!;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const sel = parsed.data;
        const counts = await selectionCounts(client, auth, sel);
        const rows = await loadLabelAssets(client, auth, sel, sel.sortOrder, 4);
        const scopeLabel = await describeSelection(client, sel, counts.printable);

        // Suggest the most common category default tag type among the first 200 assets
        const sample = await loadLabelAssets(client, auth, sel, sel.sortOrder, 200);
        const defCount = new Map<string, number>();
        for (const r of sample) {
          if (r.default_tag_type_id) defCount.set(r.default_tag_type_id, (defCount.get(r.default_tag_type_id) ?? 0) + 1);
        }
        const suggestedTagTypeId = Array.from(defCount.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

        let template: TemplateRow | null = null;
        if (sel.tagTypeId) {
          template = await currentTemplate(client, sel.tagTypeId).catch(() => null);
        }
        const firstEpc = template?.encodes_epc ? await peekEpc(client) : null;
        const pl = await loadPublicLinks(client);
        const labels = rows.map((r, i) => {
          let epc: string | null = null;
          if (firstEpc) {
            const prefix = firstEpc.slice(0, 12);
            epc = formatEpc(prefix, BigInt(`0x${firstEpc.slice(12)}`) + BigInt(i));
          }
          const values = labelValues(r, epc, pl);
          return {
            n: i + 1,
            assetId: r.id,
            assetCode: r.asset_code,
            assetName: r.name,
            barcodeValue: values.barcode_value!,
            qrValue: values.qr_value!,
            location: values.location!,
            epc,
            zpl: template ? renderLabel(template.body, values) : null,
          };
        });
        return {
          ...counts,
          scopeLabel,
          suggestedTagTypeId,
          template: template
            ? {
                id: template.id,
                name: template.name,
                version: template.version_number,
                encodesEpc: template.encodes_epc,
                dpi: template.dpi,
                widthDots: template.label_width_dots,
                heightDots: template.label_height_dots,
                isExample: template.is_example,
              }
            : null,
          labels,
        };
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // ---- Generate a print batch (+ linked tagging job) ----
  app.post('/api/tags/batches', { preHandler: [requireAuth, requirePermission('tag.print')] }, async (request, reply) => {
    const parsed = generateSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid print request.' });
    }
    const auth = request.auth!;
    const ip = request.ip || null;
    const d = parsed.data;
    try {
      const result = await withTenantContext(tenant(auth), async (client) => {
        const template = await currentTemplate(client, d.tagTypeId);
        const v = validateZpl(template.body);
        if (!v.valid) throw new HttpError(409, 'The current template fails the ZPL safety checks. Fix it in ZPL templates first.');

        const counts = await selectionCounts(client, auth, d);
        if (counts.printable === 0) throw new HttpError(400, 'No assets match this selection (already-tagged assets are skipped).');
        if (counts.printable > MAX_BATCH_LABELS) {
          throw new HttpError(400, `Too many labels (${counts.printable.toLocaleString('en-US')}). Narrow the selection to ${MAX_BATCH_LABELS.toLocaleString('en-US')} or fewer.`);
        }
        const rows = await loadLabelAssets(client, auth, d, d.sortOrder, MAX_BATCH_LABELS);
        if (rows.length === 0) throw new HttpError(400, 'No assets match this selection (already-tagged assets are skipped).');
        const code = await nextCode(client, 'print_batch');
        const epcs = template.encodes_epc ? await reserveEpcs(client, rows.length) : [];
        const scopeLabel = await describeSelection(client, d, rows.length);
        const branchIds = Array.from(new Set(rows.map((r) => r.branch_id)));
        const branchId = isUuid(d.branch) ? d.branch : branchIds.length === 1 ? branchIds[0] : null;

        const batchRes = await client.query<{ id: string }>(
          `INSERT INTO app.print_batches (
             company_id, batch_code, template_id, template_version, tag_type_id, filter, sort_order,
             labels_per_file, asset_count, status, scope_label, branch_id, progress_pct, created_by, updated_by
           ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, 'generating', $10, $11, 10, $12, $12)
           RETURNING id`,
          [
            auth.companyId,
            code,
            template.id,
            template.version_number,
            d.tagTypeId,
            JSON.stringify({ ...d, ids: d.ids ? `${d.ids.length} ids` : undefined }),
            d.sortOrder,
            d.labelsPerFile,
            rows.length,
            scopeLabel,
            branchId,
            auth.userId,
          ],
        );
        const batchId = batchRes.rows[0].id;

        await client.query(
          `INSERT INTO app.print_batch_items (company_id, print_batch_id, asset_id, sequence, epc_planned, state, created_by, updated_by)
           SELECT $1, $2, x.asset_id, x.seq, x.epc, 'printed', $5, $5
             FROM unnest($3::uuid[], $4::text[]) WITH ORDINALITY AS x(asset_id, epc, seq)`,
          [auth.companyId, batchId, rows.map((r) => r.id), rows.map((_, i) => epcs[i] ?? null), auth.userId],
        );

        await client.query(
          `UPDATE app.assets SET tag_state = 'printed' WHERE id = ANY($1::uuid[]) AND tag_state = 'not_tagged'`,
          [rows.map((r) => r.id)],
        );

        const pl = await loadPublicLinks(client);
        const files = await writeZplFiles(
          batchId,
          template.body,
          rows.map((r, i) => ({ values: labelValues(r, epcs[i] ?? null, pl) })),
          d.labelsPerFile,
        );

        const jobCode = await nextCode(client, 'tagging_job');
        const locIds = Array.from(new Set(rows.map((r) => r.location_id)));
        const jobRes = await client.query<{ id: string }>(
          `INSERT INTO app.tagging_jobs (
             company_id, job_code, branch_id, scope_kind, scope_label, print_batch_id, location_id, method, target_count, due_date, status, created_by, updated_by
           ) VALUES ($1, $2, $3, 'print_batch', $4, $5, $6, 'batch_confirm', $7, $8, 'open', $9, $9)
           RETURNING id`,
          [auth.companyId, jobCode, branchId, scopeLabel, batchId, locIds.length === 1 ? locIds[0] : null, rows.length, d.dueDate ?? null, auth.userId],
        );
        await fillJobAssets(client, jobRes.rows[0].id, branchId ? { kind: 'print_batch', id: batchId, branchId } : { assetIds: rows.map((r) => r.id) });

        await client.query(
          `UPDATE app.print_batches
              SET status = 'ready', progress_pct = 100, file_ids = $2::uuid[], file_count = $3, tagging_job_id = $4
            WHERE id = $1`,
          [batchId, files.fileIds, files.fileCount, jobRes.rows[0].id],
        );

        await logActivity(client, auth, ip, {
          action: 'print_batch.created',
          entityType: 'print_batch',
          entityId: batchId,
          branchId,
          summary: `Generated ZPL print batch ${code} (${rows.length.toLocaleString('en-US')} labels, ${scopeLabel}) + tagging job ${jobCode}`,
        });

        return {
          id: batchId,
          code,
          assetCount: rows.length,
          fileCount: files.fileCount,
          skippedTagged: counts.alreadyTagged && !d.includeTagged ? counts.alreadyTagged : 0,
          taggingJobCode: jobCode,
          scopeLabel,
        };
      });
      return reply.status(201).send(result);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // ---- Save as tagging job only (no labels) ----
  app.post('/api/tags/tagging-jobs', { preHandler: [requireAuth, requirePermission('tag.print')] }, async (request, reply) => {
    const parsed = jobOnlySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid tagging job request.' });
    const d = parsed.data;
    const auth = request.auth!;
    const ip = request.ip || null;
    try {
      const result = await withTenantContext(tenant(auth), async (client) => {
        const counts = await selectionCounts(client, auth, d);
        if (counts.printable === 0) throw new HttpError(400, 'No untagged assets match this selection.');
        if (counts.printable > MAX_JOB_ASSETS) {
          throw new HttpError(400, `${counts.printable.toLocaleString('en-US')} assets is too many for one job (at most ${MAX_JOB_ASSETS.toLocaleString('en-US')}). Narrow your filters.`);
        }
        const rows = await loadLabelAssets(client, auth, d, 'walk', MAX_JOB_ASSETS);
        if (rows.length === 0) throw new HttpError(400, 'No untagged assets match this selection.');
        const branchIds = Array.from(new Set(rows.map((r) => r.branch_id)));
        if (branchIds.length > 1) throw new HttpError(400, 'Choose one branch for a tagging job.');
        const branchId = branchIds[0];
        await validateJobAssignment(client, auth, branchId, d.assignedUserId, d.assignedDeviceId);
        const locIds = Array.from(new Set(rows.map((r) => r.location_id)));
        const scopeKind = isUuid(d.categoryId) ? 'category' : (locIds.length === 1 ? 'location' : 'selection');
        const code = await nextCode(client, 'tagging_job');
        const scopeLabel = await describeSelection(client, d, rows.length);
        const res = await client.query<{ id: string }>(
          `INSERT INTO app.tagging_jobs (
             company_id, job_code, branch_id, scope_kind, scope_label, location_id, filter, method, target_count, due_date,
             assigned_user_id, assigned_device_id, status, created_by, updated_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'guided_queue', $8, $9, $10, $11, 'open', $12, $12) RETURNING id`,
          [
            auth.companyId, code, branchId, scopeKind, scopeLabel,
            locIds.length === 1 ? locIds[0] : null,
            JSON.stringify({ ...d, branch: branchId, scopeLabel }),
            rows.length, d.dueDate ?? null, d.assignedUserId ?? null, d.assignedDeviceId ?? null, auth.userId,
          ],
        );
        await fillJobAssets(client, res.rows[0].id, { assetIds: rows.map((r) => r.id) });
        await recountJob(client, res.rows[0].id);
        await logActivity(client, auth, ip, {
          action: 'tagging_job.created',
          entityType: 'tagging_job',
          entityId: res.rows[0].id,
          branchId,
          summary: `Created tagging job ${code} for ${rows.length.toLocaleString('en-US')} assets (${scopeLabel}) — no labels printed`,
        });
        return { id: res.rows[0].id, code, targetCount: rows.length, scopeLabel };
      });
      return reply.status(201).send(result);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.get('/api/tags/tagging-jobs', { preHandler: [requireAuth, requirePermission('tag.read')] }, async (request) => {
    const auth = request.auth!;
    const qs = request.query as { status?: string; branch?: string; limit?: string };
    const limit = Math.min(100, Math.max(1, Number(qs.limit) || 20));
    const branchFilter = isUuid(qs.branch) ? qs.branch : null;
    return withTenantContext(tenant(auth), async (client) => {
      const scope = taggingJobScopeClause(auth, 'j', 'pb', 4);
      const res = await client.query<{
        id: string;
        job_code: string;
        method: string;
        scope_kind: string | null;
        scope_label: string | null;
        branch_id: string | null;
        branch_name: string | null;
        target_count: number;
        done_count: number;
        skipped_count: number;
        problem_count: number;
        due_date: string | null;
        status: string;
        created_at: Date;
        finished_at: Date | null;
        batch_code: string | null;
        filter: { scopeLabel?: string } | null;
        pb_scope_label: string | null;
        creator: string | null;
        assigned_user_id: string | null;
        assignee: string | null;
        assigned_device_id: string | null;
        device_name: string | null;
      }>(
        `SELECT j.id, j.job_code, j.method::text, j.scope_kind, j.scope_label,
                COALESCE(j.branch_id, pb.branch_id) AS branch_id, b.name AS branch_name,
                j.target_count, j.done_count, j.skipped_count, j.problem_count,
                j.due_date::text, j.status::text, j.created_at, j.finished_at, pb.batch_code, j.filter, pb.scope_label AS pb_scope_label,
                u.full_name AS creator, j.assigned_user_id, au.full_name AS assignee, j.assigned_device_id, d.name AS device_name
           FROM app.tagging_jobs j
           LEFT JOIN app.print_batches pb ON pb.id = j.print_batch_id
           LEFT JOIN app.branches b ON b.id = COALESCE(j.branch_id, pb.branch_id)
           LEFT JOIN app.users u ON u.id = j.created_by
           LEFT JOIN app.users au ON au.id = j.assigned_user_id
           LEFT JOIN app.devices d ON d.id = j.assigned_device_id
          WHERE ($1::text IS NULL OR j.status::text = $1)
            AND ($2::uuid IS NULL OR COALESCE(j.branch_id, pb.branch_id) = $2)
            AND ${scope.sql}
          ORDER BY j.created_at DESC
          LIMIT $3`,
        [qs.status && qs.status !== 'all' ? qs.status : null, branchFilter, limit, ...scope.params],
      );
      return {
        items: res.rows.map((r) => ({
          id: r.id,
          code: r.job_code,
          method: r.method,
          scopeKind: r.scope_kind,
          branchId: r.branch_id,
          branchName: r.branch_name,
          targetCount: r.target_count,
          doneCount: r.done_count,
          skippedCount: r.skipped_count,
          problemCount: r.problem_count,
          dueDate: r.due_date,
          status: r.status,
          createdAt: r.created_at,
          finishedAt: r.finished_at,
          batchCode: r.batch_code,
          scopeLabel: r.scope_label ?? r.pb_scope_label ?? r.filter?.scopeLabel ?? '—',
          createdBy: r.creator,
          assignedUserId: r.assigned_user_id,
          assignedTo: r.assignee,
          assignedDeviceId: r.assigned_device_id,
          assignedDeviceName: r.device_name,
        })),
      };
    });
  });

  app.get('/api/tags/tagging-jobs/:id', { preHandler: [requireAuth, requirePermission('tag.read')] }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const qs = request.query as { state?: string; q?: string; page?: string; pageSize?: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid tagging job ID.' });
    const page = Math.max(1, Number(qs.page) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(qs.pageSize) || 50));
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const scope = taggingJobScopeClause(auth, 'j', 'pb', 2);
        const j = (
          await client.query<{
            id: string; job_code: string; method: string; scope_kind: string | null; scope_label: string | null;
            branch_id: string | null; branch_name: string | null; target_count: number; done_count: number;
            skipped_count: number; problem_count: number; due_date: string | null; status: string;
            created_at: Date; finished_at: Date | null; print_batch_id: string | null; batch_code: string | null;
            pb_scope_label: string | null; filter: { scopeLabel?: string } | null;
            creator: string | null; assigned_user_id: string | null; assignee: string | null;
            assigned_device_id: string | null; device_name: string | null;
          }>(
            `SELECT j.id, j.job_code, j.method::text, j.scope_kind, j.scope_label,
                    COALESCE(j.branch_id, pb.branch_id) AS branch_id, b.name AS branch_name,
                    j.target_count, j.done_count, j.skipped_count, j.problem_count,
                    j.due_date::text, j.status::text, j.created_at, j.finished_at, j.print_batch_id, pb.batch_code,
                    pb.scope_label AS pb_scope_label, j.filter, u.full_name AS creator,
                    j.assigned_user_id, au.full_name AS assignee, j.assigned_device_id, d.name AS device_name
               FROM app.tagging_jobs j
               LEFT JOIN app.print_batches pb ON pb.id = j.print_batch_id
               LEFT JOIN app.branches b ON b.id = COALESCE(j.branch_id, pb.branch_id)
               LEFT JOIN app.users u ON u.id = j.created_by
               LEFT JOIN app.users au ON au.id = j.assigned_user_id
               LEFT JOIN app.devices d ON d.id = j.assigned_device_id
              WHERE j.id = $1 AND ${scope.sql}`,
            [id, ...scope.params],
          )
        ).rows[0];
        if (!j) throw new HttpError(404, 'Tagging job not found.');

        const stateFilter = qs.state && ['pending', 'done', 'skipped', 'problem'].includes(qs.state) ? qs.state : null;
        const q = qs.q?.trim() ? `%${qs.q.trim()}%` : null;
        const countRes = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n
             FROM app.tagging_job_assets ja
             JOIN app.assets a ON a.id = ja.asset_id
            WHERE ja.job_id = $1
              AND ($2::text IS NULL OR ja.state = $2)
              AND ($3::text IS NULL OR a.asset_code ILIKE $3 OR a.name ILIKE $3 OR ja.epc ILIKE $3)`,
          [id, stateFilter, q],
        );
        const rows = await client.query<{
          asset_id: string; sequence: number; asset_code: string; asset_name: string; location_path: string | null;
          state: string; problem_kind: string | null; reason: string | null; note: string | null;
          epc: string | null; planned_epc: string | null; done_at: Date | null; done_by_name: string | null; device_name: string | null;
        }>(
          `SELECT ja.asset_id, ja.sequence, a.asset_code, a.name AS asset_name, concat_ws(' › ', p.name, l.name) AS location_path,
                  ja.state, ja.problem_kind, ja.reason, ja.note,
                  COALESCE(ja.epc, CASE WHEN ja.state = 'done' THEN a.current_epc END) AS epc,
                  i.epc_planned AS planned_epc, ja.done_at, u.full_name AS done_by_name, d.name AS device_name
             FROM app.tagging_job_assets ja
             JOIN app.assets a ON a.id = ja.asset_id
             LEFT JOIN app.locations l ON l.id = a.location_id
             LEFT JOIN app.locations p ON p.id = l.parent_id
             LEFT JOIN app.print_batch_items i ON i.id = ja.print_batch_item_id
             LEFT JOIN app.users u ON u.id = ja.done_by
             LEFT JOIN app.devices d ON d.id = ja.device_id
            WHERE ja.job_id = $1
              AND ($2::text IS NULL OR ja.state = $2)
              AND ($3::text IS NULL OR a.asset_code ILIKE $3 OR a.name ILIKE $3 OR ja.epc ILIKE $3)
            ORDER BY ja.sequence ASC
            LIMIT $4 OFFSET $5`,
          [id, stateFilter, q, pageSize, (page - 1) * pageSize],
        );
        const users = await client.query<{ id: string; full_name: string; email: string }>(
          `SELECT u.id, u.full_name, u.email
             FROM app.users u
             JOIN app.roles r ON r.id = u.role_id
            WHERE u.status = 'active'
              AND (
                ($1::uuid IS NOT NULL AND (r.data_scope = 'all_branches' OR EXISTS (SELECT 1 FROM app.user_scopes s WHERE s.user_id = u.id AND (s.scope_all OR s.branch_id = $1))))
                OR ($1::uuid IS NULL AND ($2::boolean OR r.data_scope = 'all_branches' OR EXISTS (SELECT 1 FROM app.user_scopes s WHERE s.user_id = u.id AND (s.scope_all OR s.branch_id = ANY($3::uuid[])))))
              )
            ORDER BY u.full_name ASC`,
          [j.branch_id, auth.scopeAll, auth.branchIds],
        );
        const devices = await client.query<{ id: string; name: string; status: string }>(
          `SELECT d.id, d.name, d.status::text
             FROM app.devices d
            WHERE d.status = 'active'
              AND (
                ($1::uuid IS NOT NULL AND d.branch_id = $1)
                OR ($1::uuid IS NULL AND ($2::boolean OR d.branch_id = ANY($3::uuid[])))
              )
            ORDER BY d.name ASC`,
          [j.branch_id, auth.scopeAll, auth.branchIds],
        );
        return {
          job: {
            id: j.id, code: j.job_code, method: j.method, scopeKind: j.scope_kind,
            scopeLabel: j.scope_label ?? j.pb_scope_label ?? j.filter?.scopeLabel ?? '—',
            branchId: j.branch_id, branchName: j.branch_name,
            targetCount: j.target_count, doneCount: j.done_count, skippedCount: j.skipped_count, problemCount: j.problem_count,
            pendingCount: Math.max(0, j.target_count - j.done_count - j.skipped_count - j.problem_count),
            dueDate: j.due_date, status: j.status, createdAt: j.created_at, finishedAt: j.finished_at,
            printBatchId: j.print_batch_id, batchCode: j.batch_code, createdBy: j.creator,
            assignedUserId: j.assigned_user_id, assignedTo: j.assignee,
            assignedDeviceId: j.assigned_device_id, assignedDeviceName: j.device_name,
          },
          total: countRes.rows[0].n,
          page,
          pageSize,
          items: rows.rows.map((r) => ({
            assetId: r.asset_id, sequence: r.sequence, assetCode: r.asset_code, assetName: r.asset_name,
            locationPath: r.location_path, state: r.state, problemKind: r.problem_kind, reason: r.reason, note: r.note,
            epc: r.epc, plannedEpc: r.planned_epc, doneAt: r.done_at, doneByName: r.done_by_name, deviceName: r.device_name,
          })),
          assignable: {
            users: users.rows.map((u) => ({ id: u.id, name: u.full_name, email: u.email })),
            devices: devices.rows.map((d) => ({ id: d.id, name: d.name })),
          },
        };
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch('/api/tags/tagging-jobs/:id', { preHandler: [requireAuth, requirePermission('tag.print')] }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid tagging job ID.' });
    const parsed = jobPatchSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid update.' });
    const d = parsed.data;
    const ip = request.ip || null;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const scope = taggingJobScopeClause(auth, 'j', 'pb', 2);
        const cur = (
          await client.query<{ id: string; job_code: string; status: string; branch_id: string | null; assigned_user_id: string | null; assigned_device_id: string | null; due_date: string | null }>(
            `SELECT j.id, j.job_code, j.status::text, COALESCE(j.branch_id, pb.branch_id) AS branch_id,
                    j.assigned_user_id, j.assigned_device_id, j.due_date::text
               FROM app.tagging_jobs j
               LEFT JOIN app.print_batches pb ON pb.id = j.print_batch_id
              WHERE j.id = $1 AND ${scope.sql}`,
            [id, ...scope.params],
          )
        ).rows[0];
        if (!cur) throw new HttpError(404, 'Tagging job not found.');
        if (!['open', 'in_progress'].includes(cur.status)) throw new HttpError(409, `Cannot update a ${cur.status.replace(/_/g, ' ')} job.`);
        await validateJobAssignment(client, auth, cur.branch_id, d.assignedUserId, d.assignedDeviceId);
        const nextUser = d.assignedUserId !== undefined ? d.assignedUserId : cur.assigned_user_id;
        const nextDevice = d.assignedDeviceId !== undefined ? d.assignedDeviceId : cur.assigned_device_id;
        const nextDue = d.dueDate !== undefined ? d.dueDate : cur.due_date;
        await client.query(
          `UPDATE app.tagging_jobs SET assigned_user_id = $2, assigned_device_id = $3, due_date = $4, updated_by = $5 WHERE id = $1`,
          [id, nextUser, nextDevice, nextDue, auth.userId],
        );
        await logActivity(client, auth, ip, {
          action: 'tagging_job.updated',
          entityType: 'tagging_job',
          entityId: id,
          branchId: cur.branch_id,
          summary: `Updated tagging job ${cur.job_code} assignment / due date`,
        });
        return { ok: true, id, assignedUserId: nextUser, assignedDeviceId: nextDevice, dueDate: nextDue };
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post('/api/tags/tagging-jobs/:id/cancel', { preHandler: [requireAuth, requirePermission('tag.print')] }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid tagging job ID.' });
    const ip = request.ip || null;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const scope = taggingJobScopeClause(auth, 'j', 'pb', 2);
        const cur = (
          await client.query<{ id: string; job_code: string; status: string; branch_id: string | null }>(
            `SELECT j.id, j.job_code, j.status::text, COALESCE(j.branch_id, pb.branch_id) AS branch_id
               FROM app.tagging_jobs j
               LEFT JOIN app.print_batches pb ON pb.id = j.print_batch_id
              WHERE j.id = $1 AND ${scope.sql}`,
            [id, ...scope.params],
          )
        ).rows[0];
        if (!cur) throw new HttpError(404, 'Tagging job not found.');
        if (!['open', 'in_progress'].includes(cur.status)) throw new HttpError(409, `Job ${cur.job_code} is already ${cur.status.replace(/_/g, ' ')}.`);
        await client.query(`UPDATE app.tagging_jobs SET status = 'cancelled', updated_by = $2 WHERE id = $1`, [id, auth.userId]);
        await logActivity(client, auth, ip, {
          action: 'tagging_job.cancelled',
          entityType: 'tagging_job',
          entityId: id,
          branchId: cur.branch_id,
          summary: `Cancelled tagging job ${cur.job_code}`,
        });
        return { ok: true, id, status: 'cancelled' };
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.patch('/api/tags/tag-types/:id/prefixes', { preHandler: [requireAuth, requirePermission('tag.template_manage')] }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid tag type ID.' });
    const parsed = epcPrefixesSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid EPC prefixes.' });
    const ip = request.ip || null;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const res = await client.query<{ id: string; name: string }>(
          `UPDATE app.tag_types SET epc_prefixes = $2::text[], updated_by = $3 WHERE id = $1 RETURNING id, name`,
          [id, parsed.data.epcPrefixes, auth.userId],
        );
        if (!res.rows[0]) throw new HttpError(404, 'Tag type not found.');
        await logActivity(client, auth, ip, {
          action: 'tag_type.prefixes_updated',
          entityType: 'tag_type',
          entityId: id,
          summary: `Updated EPC prefixes for tag type ${res.rows[0].name}: ${parsed.data.epcPrefixes.join(', ') || 'none'}`,
        });
        return { ok: true, id, epcPrefixes: parsed.data.epcPrefixes };
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // ---- Batches list ----
  app.get('/api/tags/batches', { preHandler: [requireAuth, requirePermission('tag.read')] }, async (request) => {
    const auth = request.auth!;
    const qs = request.query as { status?: string; q?: string; branch?: string; page?: string; pageSize?: string };
    const page = Math.max(1, Number(qs.page) || 1);
    const pageSize = Math.min(100, Math.max(5, Number(qs.pageSize) || 25));
    return withTenantContext(tenant(auth), async (client) => {
      const scope = batchScopeClause(auth, 'pb', 3);
      const rows = (
        await client.query<{
          id: string;
          batch_code: string;
          scope_label: string | null;
          tag_type_name: string;
          template_version: number;
          asset_count: number;
          applied_count: number;
          voided: number;
          status: string;
          created_at: Date;
          creator: string | null;
          file_count: number;
          progress_pct: number;
          job_code: string | null;
          reprint_of: string | null;
        }>(
          `SELECT pb.id, pb.batch_code, pb.scope_label, tt.name AS tag_type_name, pb.template_version,
                  pb.asset_count, pb.applied_count,
                  COALESCE(v.voided, 0)::int AS voided,
                  pb.status::text, pb.created_at, u.full_name AS creator, pb.file_count, pb.progress_pct,
                  j.job_code, rb.batch_code AS reprint_of
             FROM app.print_batches pb
             JOIN app.tag_types tt ON tt.id = pb.tag_type_id
             LEFT JOIN app.users u ON u.id = pb.created_by
             LEFT JOIN app.tagging_jobs j ON j.id = pb.tagging_job_id
             LEFT JOIN app.print_batches rb ON rb.id = pb.reprint_of_batch_id
             LEFT JOIN LATERAL (
               SELECT count(*) AS voided FROM app.print_batch_items i
                WHERE i.print_batch_id = pb.id AND i.state = 'voided'
             ) v ON true
            WHERE ($1::uuid IS NULL OR pb.branch_id = $1::uuid)
              AND ($2::text IS NULL OR pb.batch_code ILIKE $2 OR COALESCE(pb.scope_label, '') ILIKE $2)
              AND ${scope.sql}
            ORDER BY pb.created_at DESC`,
          [isUuid(qs.branch) ? qs.branch : null, qs.q ? `%${qs.q.trim()}%` : null, ...scope.params],
        )
      ).rows.map((r) => ({
        id: r.id,
        code: r.batch_code,
        scopeLabel: r.scope_label ?? '—',
        tagTypeName: r.tag_type_name,
        templateVersion: r.template_version,
        labels: r.asset_count,
        applied: r.applied_count,
        voided: r.voided,
        status: displayStatus(r.status, r.asset_count, r.applied_count, r.voided),
        createdAt: r.created_at,
        createdBy: r.creator ?? 'System',
        fileCount: r.file_count,
        progressPct: r.progress_pct,
        taggingJobCode: r.job_code,
        reprintOf: r.reprint_of,
      }));
      const statusCounts: Record<string, number> = { all: rows.length, generating: 0, ready: 0, applied: 0, voided: 0, failed: 0, queued: 0 };
      for (const r of rows) statusCounts[r.status] = (statusCounts[r.status] ?? 0) + 1;
      const filtered = qs.status && qs.status !== 'all' ? rows.filter((r) => r.status === qs.status) : rows;
      return {
        items: filtered.slice((page - 1) * pageSize, page * pageSize),
        total: filtered.length,
        page,
        pageSize,
        statusCounts,
      };
    });
  });

  // ---- Batch detail ----
  app.get('/api/tags/batches/:code', { preHandler: [requireAuth, requirePermission('tag.read')] }, async (request, reply) => {
    const auth = request.auth!;
    const { code } = request.params as { code: string };
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const b = await loadBatchByCode(client, auth, code);
        const info = (
          await client.query<{
            tag_type_name: string;
            tag_type_code: string;
            template_name: string;
            sort_order: string;
            created_at: Date;
            creator: string | null;
            branch_name: string | null;
            voided_reason: string | null;
            reprint_of: string | null;
          }>(
            `SELECT tt.name AS tag_type_name, tt.code AS tag_type_code, zt.name AS template_name, pb.sort_order,
                    pb.created_at, u.full_name AS creator, br.name AS branch_name, pb.voided_reason,
                    rb.batch_code AS reprint_of
               FROM app.print_batches pb
               JOIN app.tag_types tt ON tt.id = pb.tag_type_id
               JOIN app.zpl_templates zt ON zt.id = pb.template_id
               LEFT JOIN app.users u ON u.id = pb.created_by
               LEFT JOIN app.branches br ON br.id = pb.branch_id
               LEFT JOIN app.print_batches rb ON rb.id = pb.reprint_of_batch_id
              WHERE pb.id = $1`,
            [b.id],
          )
        ).rows[0];
        const tiles = (
          await client.query<{ printed: number; applied: number; voided: number }>(
            `SELECT count(*) FILTER (WHERE state = 'printed')::int AS printed,
                    count(*) FILTER (WHERE state = 'applied')::int AS applied,
                    count(*) FILTER (WHERE state = 'voided')::int AS voided
               FROM app.print_batch_items WHERE print_batch_id = $1`,
            [b.id],
          )
        ).rows[0];
        const lastBind = (
          await client.query<{ device_name: string | null; method: string; bound_at: Date }>(
            `SELECT d.name AS device_name, t.method::text, t.bound_at
               FROM app.asset_tags t
               JOIN app.print_batch_items i ON i.id = t.print_batch_item_id
               LEFT JOIN app.devices d ON d.id = t.bound_device_id
              WHERE i.print_batch_id = $1
              ORDER BY t.bound_at DESC LIMIT 1`,
            [b.id],
          )
        ).rows[0];
        const job = b.tagging_job_id
          ? (
              await client.query<{
                job_code: string;
                status: string;
                target_count: number;
                done_count: number;
                skipped_count: number;
                problem_count: number;
                due_date: string | null;
                assignee: string | null;
                device_name: string | null;
              }>(
                `SELECT j.job_code, j.status::text, j.target_count, j.done_count, j.skipped_count, j.problem_count,
                        j.due_date::text, u.full_name AS assignee, d.name AS device_name
                   FROM app.tagging_jobs j
                   LEFT JOIN app.users u ON u.id = j.assigned_user_id
                   LEFT JOIN app.devices d ON d.id = j.assigned_device_id
                  WHERE j.id = $1`,
                [b.tagging_job_id],
              )
            ).rows[0] ?? null
          : null;
        const downloads = (
          await client.query<{ full_name: string | null; downloaded_at: Date; ip: string | null; file_index: number; is_reprint: boolean }>(
            `SELECT u.full_name, d.downloaded_at, host(d.ip) AS ip, d.file_index, d.is_reprint
               FROM app.print_batch_downloads d
               LEFT JOIN app.users u ON u.id = d.user_id
              WHERE d.print_batch_id = $1 AND d.downloaded_at IS NOT NULL
              ORDER BY d.downloaded_at DESC LIMIT 50`,
            [b.id],
          )
        ).rows;
        const files = Array.from({ length: Math.max(b.file_count, 0) }, (_, i) => {
          const start = i * b.labels_per_file + 1;
          const end = Math.min(b.asset_count, (i + 1) * b.labels_per_file);
          return { index: i + 1, labelRange: `${start}–${end}`, labelCount: end - start + 1 };
        });
        return {
          id: b.id,
          code: b.batch_code,
          status: displayStatus(b.status, b.asset_count, tiles.applied, tiles.voided),
          rawStatus: b.status,
          scopeLabel: b.scope_label ?? '—',
          branchName: info.branch_name,
          tagTypeName: info.tag_type_name,
          tagTypeCode: info.tag_type_code,
          templateName: info.template_name,
          templateVersion: b.template_version,
          sortOrder: info.sort_order,
          labelsPerFile: b.labels_per_file,
          createdAt: info.created_at,
          createdBy: info.creator ?? 'System',
          voidedReason: info.voided_reason,
          reprintOf: info.reprint_of,
          tiles: {
            labels: b.asset_count,
            applied: tiles.applied,
            notApplied: tiles.printed,
            voided: tiles.voided,
            lastDevice: lastBind?.device_name ?? null,
            lastMethod: lastBind?.method ?? null,
            lastBoundAt: lastBind?.bound_at ?? null,
          },
          files,
          job: job
            ? {
                code: job.job_code,
                status: job.status,
                targetCount: job.target_count,
                doneCount: job.done_count,
                skippedCount: job.skipped_count,
                problemCount: job.problem_count,
                dueDate: job.due_date,
                assignedTo: job.assignee,
                device: job.device_name,
              }
            : null,
          downloads: downloads.map((d) => ({
            who: d.full_name ?? 'Unknown',
            when: d.downloaded_at,
            ip: d.ip,
            fileIndex: d.file_index,
            isReprint: d.is_reprint,
          })),
          canPrint: auth.permissions.includes('tag.print'),
        };
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // ---- Batch labels (paged) ----
  app.get('/api/tags/batches/:code/items', { preHandler: [requireAuth, requirePermission('tag.read')] }, async (request, reply) => {
    const auth = request.auth!;
    const { code } = request.params as { code: string };
    const qs = request.query as { state?: string; page?: string; pageSize?: string };
    const page = Math.max(1, Number(qs.page) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(qs.pageSize) || 50));
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const b = await loadBatchByCode(client, auth, code);
        const state = qs.state && ['printed', 'applied', 'voided'].includes(qs.state) ? qs.state : null;
        const total = (
          await client.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM app.print_batch_items WHERE print_batch_id = $1 AND ($2::text IS NULL OR state::text = $2)`,
            [b.id, state],
          )
        ).rows[0].cnt;
        const rows = (
          await client.query<{
            id: string;
            sequence: number;
            asset_id: string;
            asset_code: string;
            asset_name: string;
            location: string;
            epc_planned: string | null;
            bound_epc: string | null;
            state: string;
            applied_at: Date | null;
            void_reason: string | null;
          }>(
            `SELECT i.id, i.sequence, a.id AS asset_id, a.asset_code, a.name AS asset_name,
                    br.name || ' › ' || l.name AS location,
                    i.epc_planned, t.epc AS bound_epc, i.state::text, i.applied_at, i.void_reason
               FROM app.print_batch_items i
               JOIN app.assets a ON a.id = i.asset_id
               JOIN app.branches br ON br.id = a.branch_id
               JOIN app.locations l ON l.id = a.location_id
               LEFT JOIN LATERAL (
                 SELECT epc FROM app.asset_tags t WHERE t.print_batch_item_id = i.id ORDER BY t.bound_at DESC LIMIT 1
               ) t ON true
              WHERE i.print_batch_id = $1 AND ($2::text IS NULL OR i.state::text = $2)
              ORDER BY i.sequence ASC
              LIMIT $3 OFFSET $4`,
            [b.id, state, pageSize, (page - 1) * pageSize],
          )
        ).rows;
        return {
          items: rows.map((r) => ({
            id: r.id,
            sequence: r.sequence,
            assetId: r.asset_id,
            assetCode: r.asset_code,
            assetName: r.asset_name,
            location: r.location,
            epcPlanned: r.epc_planned,
            boundEpc: r.bound_epc,
            state: r.state,
            appliedAt: r.applied_at,
            voidReason: r.void_reason,
          })),
          total,
          page,
          pageSize,
        };
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // ---- 5-minute single-use download link ----
  app.post(
    '/api/tags/batches/:code/download-link',
    { preHandler: [requireAuth, requirePermission('tag.print')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { code } = request.params as { code: string };
      const parsed = downloadLinkSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid file index.' });
      try {
        return await withTenantContext(tenant(auth), async (client) => {
          const b = await loadBatchByCode(client, auth, code);
          if (b.status !== 'ready') throw new HttpError(409, `Batch ${b.batch_code} is ${b.status}; only ready batches can be downloaded.`);
          const fileIndex = parsed.data.fileIndex;
          if (fileIndex > Math.max(1, b.file_count)) throw new HttpError(400, 'Invalid file index.');
          const token = randomBytes(32).toString('hex');
          const expiresAt = new Date(Date.now() + DOWNLOAD_TTL_MS);
          const priorDownloads = (
            await client.query<{ cnt: number }>(
              `SELECT count(*)::int AS cnt FROM app.print_batch_downloads
                WHERE print_batch_id = $1 AND file_index = $2 AND downloaded_at IS NOT NULL`,
              [b.id, fileIndex],
            )
          ).rows[0].cnt;
          await client.query(
            `INSERT INTO app.print_batch_downloads (company_id, print_batch_id, file_index, user_id, ip, is_reprint, token_hash, expires_at)
             VALUES ($1, $2, $3, $4, $5::inet, $6, $7, $8)`,
            [auth.companyId, b.id, fileIndex, auth.userId, request.ip || null, priorDownloads > 0, createHash('sha256').update(token).digest('hex'), expiresAt],
          );
          const fileName = b.file_count > 1 ? `${b.batch_code}-part${fileIndex}.zpl` : `${b.batch_code}.zpl`;
          return { downloadUrl: `/api/tags/downloads/${token}`, expiresAt, fileName };
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get('/api/tags/downloads/:token', { preHandler: [requireAuth, requirePermission('tag.print')] }, async (request, reply) => {
    const auth = request.auth!;
    const { token } = request.params as { token: string };
    if (!/^[0-9a-f]{64}$/.test(token)) return reply.status(400).send({ error: 'Invalid download link.' });
    try {
      const out = await withTenantContext(tenant(auth), async (client) => {
        const tokenHash = createHash('sha256').update(token).digest('hex');
        const scope = batchScopeClause(auth, 'pb', 4);
        const claimed = await client.query<{
          id: string;
          print_batch_id: string;
          file_index: number;
          batch_code: string;
          file_count: number;
          branch_id: string | null;
          is_reprint: boolean;
        }>(
          `UPDATE app.print_batch_downloads d
              SET downloaded_at = now(), ip = $2::inet
             FROM app.print_batches pb
            WHERE d.print_batch_id = pb.id
              AND d.token_hash = $1
              AND d.user_id = $3
              AND d.downloaded_at IS NULL
              AND d.expires_at > now()
              AND pb.status = 'ready'
              AND ${scope.sql}
            RETURNING d.id, d.print_batch_id, d.file_index, d.is_reprint,
                      pb.batch_code, pb.file_count, pb.branch_id`,
          [tokenHash, request.ip || null, auth.userId, ...scope.params],
        );
        const d = claimed.rows[0];
        if (!d) {
          const checkScope = batchScopeClause(auth, 'pb', 2);
          const check = (
            await client.query<{ user_id: string; downloaded_at: Date | null; expires_at: Date; status: string }>(
              `SELECT d.user_id, d.downloaded_at, d.expires_at, pb.status::text
                 FROM app.print_batch_downloads d
                 JOIN app.print_batches pb ON pb.id = d.print_batch_id
                WHERE d.token_hash = $1 AND ${checkScope.sql}`,
              [tokenHash, ...checkScope.params],
            )
          ).rows[0];
          if (!check || check.user_id !== auth.userId) throw new HttpError(404, 'Download link not found.');
          if (check.downloaded_at) throw new HttpError(410, 'This download link was already used. Generate a new one.');
          if (new Date(check.expires_at).getTime() <= Date.now()) throw new HttpError(410, 'Download link expired (5 minutes). Generate a new one.');
          if (check.status !== 'ready') throw new HttpError(409, `Batch is ${check.status}; only ready batches can be downloaded.`);
          throw new HttpError(404, 'Download link not found.');
        }
        const buffer = await readFile(path.join(ZPL_DIR, `${d.print_batch_id}-${d.file_index}.zpl`)).catch(() => null)
          ?? (await regenerateBatchFile(client, d.print_batch_id, d.file_index));
        if (!buffer) throw new HttpError(404, 'This batch has no labels to print.');
        const fileName = d.file_count > 1 ? `${d.batch_code}-part${d.file_index}.zpl` : `${d.batch_code}.zpl`;
        await logActivity(client, auth, request.ip || null, {
          category: 'export',
          action: 'print_batch.downloaded',
          entityType: 'print_batch',
          entityId: d.print_batch_id,
          branchId: d.branch_id,
          summary: `Downloaded ${fileName}${d.is_reprint ? ' (repeat download)' : ''}`,
        });
        return { buffer, fileName };
      });
      return reply
        .header('Content-Type', 'application/octet-stream')
        .header('Content-Disposition', `attachment; filename="${out.fileName}"`)
        .header('Cache-Control', 'no-store')
        .send(out.buffer);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // ---- Reprint selected labels as a new batch ----
  app.post('/api/tags/batches/:code/reprint', { preHandler: [requireAuth, requirePermission('tag.print')] }, async (request, reply) => {
    const auth = request.auth!;
    const { code } = request.params as { code: string };
    const parsed = itemsActionSchema.safeParse(request.body ?? {});
    if (!parsed.success || !parsed.data.itemIds?.length) return reply.status(400).send({ error: 'Select labels to reprint.' });
    try {
      const result = await withTenantContext(tenant(auth), async (client) => {
        const b = await loadBatchByCode(client, auth, code);
        const items = (
          await client.query<{
            id: string;
            asset_id: string;
            epc_planned: string | null;
            asset_code: string;
            name: string;
            barcode_value: string;
            qr_value: string | null;
            branch_name: string;
            location_name: string;
          }>(
            `SELECT i.id, i.asset_id, i.epc_planned, a.asset_code, a.name, a.barcode_value, a.qr_value,
                    br.name AS branch_name, l.name AS location_name
               FROM app.print_batch_items i
               JOIN app.assets a ON a.id = i.asset_id
               JOIN app.branches br ON br.id = a.branch_id
               JOIN app.locations l ON l.id = a.location_id
              WHERE i.print_batch_id = $1 AND i.id = ANY($2::uuid[]) AND i.state <> 'applied'
                AND a.is_active = true AND a.status <> 'disposed'
              ORDER BY i.sequence`,
            [b.id, parsed.data.itemIds],
          )
        ).rows;
        if (items.length === 0) throw new HttpError(400, 'No eligible labels selected for reprint (applied, inactive, or disposed assets cannot be reprinted).');
        const tpl = (
          await client.query<{ body: string; encodes_epc: boolean }>(`SELECT body, encodes_epc FROM app.zpl_templates WHERE id = $1`, [b.template_id])
        ).rows[0];
        if (!tpl) throw new HttpError(404, 'Batch template not found.');
        if (!validateZpl(tpl.body).valid) throw new HttpError(409, 'The batch template fails the ZPL safety checks and cannot be reprinted.');
        if (tpl.encodes_epc) {
          const missing = items.filter((i) => !i.epc_planned);
          if (missing.length > 0) {
            const epcs = await reserveEpcs(client, missing.length);
            for (let idx = 0; idx < missing.length; idx++) {
              missing[idx].epc_planned = epcs[idx];
            }
          }
        }
        const newCode = await nextCode(client, 'print_batch');
        const scopeLabel = `Reprint of ${b.batch_code} (${items.length} labels)`;
        const nb = await client.query<{ id: string }>(
          `INSERT INTO app.print_batches (
             company_id, batch_code, template_id, template_version, tag_type_id, filter, sort_order, labels_per_file,
             asset_count, status, scope_label, branch_id, reprint_of_batch_id, tagging_job_id, progress_pct, created_by, updated_by
           )
           SELECT company_id, $2, template_id, template_version, tag_type_id, filter, sort_order, labels_per_file,
                  $3, 'generating', $4, branch_id, id, tagging_job_id, 10, $5, $5
             FROM app.print_batches WHERE id = $1
           RETURNING id`,
          [b.id, newCode, items.length, scopeLabel, auth.userId],
        );
        const newId = nb.rows[0].id;
        const inserted = await client.query<{ id: string; reprint_of_item_id: string }>(
          `INSERT INTO app.print_batch_items (company_id, print_batch_id, asset_id, sequence, epc_planned, state, reprint_of_item_id, created_by, updated_by)
           SELECT $1, $2, x.asset_id, x.seq, x.epc, 'printed', x.orig, $6, $6
             FROM unnest($3::uuid[], $4::text[], $5::uuid[]) WITH ORDINALITY AS x(asset_id, epc, orig, seq)
           RETURNING id, reprint_of_item_id`,
          [auth.companyId, newId, items.map((i) => i.asset_id), items.map((i) => i.epc_planned), items.map((i) => i.id), auth.userId],
        );
        if (b.tagging_job_id && inserted.rows.length > 0) {
          await client.query(
            `UPDATE app.tagging_job_assets ja
                SET print_batch_item_id = u.new_id
               FROM unnest($1::uuid[], $2::uuid[]) AS u(old_id, new_id)
              WHERE ja.job_id = $3 AND ja.print_batch_item_id = u.old_id`,
            [inserted.rows.map((r) => r.reprint_of_item_id), inserted.rows.map((r) => r.id), b.tagging_job_id],
          );
        }
        await client.query(
          `UPDATE app.print_batch_items SET state = 'voided', void_reason = 'reprinted', updated_by = $2
            WHERE id = ANY($1::uuid[]) AND state = 'printed'`,
          [items.map((i) => i.id), auth.userId],
        );
        const left = (
          await client.query<{ live: number }>(
            `SELECT count(*) FILTER (WHERE state <> 'voided')::int AS live FROM app.print_batch_items WHERE print_batch_id = $1`,
            [b.id],
          )
        ).rows[0].live;
        if (left === 0 && b.status !== 'voided') {
          await client.query(
            `UPDATE app.print_batches SET status = 'voided', voided_reason = 'reprinted', voided_at = now(), voided_by = $2 WHERE id = $1`,
            [b.id, auth.userId],
          );
        }
        await deleteBatchZplFiles(b.id);
        const pl = await loadPublicLinks(client);
        const files = await writeZplFiles(
          newId,
          tpl.body,
          items.map((i) => ({ values: labelValues(i, i.epc_planned, pl) })),
          b.labels_per_file,
        );
        await client.query(
          `UPDATE app.print_batches SET status = 'ready', progress_pct = 100, file_ids = $2::uuid[], file_count = $3 WHERE id = $1`,
          [newId, files.fileIds, files.fileCount],
        );
        await logActivity(client, auth, request.ip || null, {
          action: 'print_batch.reprinted',
          entityType: 'print_batch',
          entityId: newId,
          branchId: b.branch_id,
          summary: `Reprinted ${items.length} label(s) from ${b.batch_code} as ${newCode}`,
        });
        return { id: newId, code: newCode, assetCount: items.length };
      });
      return reply.status(201).send(result);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // ---- Void selected labels / whole batch ----
  app.post('/api/tags/batches/:code/void', { preHandler: [requireAuth, requirePermission('tag.print')] }, async (request, reply) => {
    const auth = request.auth!;
    const { code } = request.params as { code: string };
    const parsed = itemsActionSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid void request.' });
    const reason = parsed.data.reason?.trim();
    if (!reason) return reply.status(400).send({ error: 'Give a reason for voiding.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const b = await loadBatchByCode(client, auth, code);
        if (b.status === 'voided') throw new HttpError(409, `Batch ${b.batch_code} is already voided.`);
        if (parsed.data.all) {
          const applied = (
            await client.query<{ cnt: number }>(
              `SELECT count(*)::int AS cnt FROM app.print_batch_items WHERE print_batch_id = $1 AND state = 'applied'`,
              [b.id],
            )
          ).rows[0].cnt;
          if (applied > 0) throw new HttpError(409, `${applied} label(s) are already applied on handhelds. Void individual labels instead.`);
        } else if (!parsed.data.itemIds?.length) {
          throw new HttpError(400, 'Select labels to void.');
        }
        const voided = await client.query<{ asset_id: string }>(
          `UPDATE app.print_batch_items
              SET state = 'voided', void_reason = $3, updated_by = $4
            WHERE print_batch_id = $1 AND state = 'printed' AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
            RETURNING asset_id`,
          [b.id, parsed.data.all ? null : parsed.data.itemIds, reason, auth.userId],
        );
        await revertOrphanPrinted(client, voided.rows.map((r) => r.asset_id));
        const left = (
          await client.query<{ live: number }>(
            `SELECT count(*) FILTER (WHERE state <> 'voided')::int AS live FROM app.print_batch_items WHERE print_batch_id = $1`,
            [b.id],
          )
        ).rows[0].live;
        if (left === 0) {
          await client.query(
            `UPDATE app.print_batches SET status = 'voided', voided_reason = $2, voided_at = now(), voided_by = $3 WHERE id = $1`,
            [b.id, reason, auth.userId],
          );
          if (b.tagging_job_id) {
            await client.query(`UPDATE app.tagging_jobs SET status = 'cancelled' WHERE id = $1 AND status IN ('open', 'in_progress')`, [b.tagging_job_id]);
          }
        }
        await deleteBatchZplFiles(b.id);
        await logActivity(client, auth, request.ip || null, {
          action: parsed.data.all ? 'print_batch.voided' : 'print_batch.labels_voided',
          entityType: 'print_batch',
          entityId: b.id,
          branchId: b.branch_id,
          summary: `Voided ${voided.rowCount ?? 0} label(s) in ${b.batch_code}: ${reason}`,
        });
        return { ok: true, voided: voided.rowCount ?? 0, batchVoided: left === 0 };
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // =========================================================================
  // ZPL templates (versioned, immutable)
  // =========================================================================
  app.get('/api/tags/templates', { preHandler: [requireAuth, requirePermission('tag.read')] }, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      const types = await client.query<{ id: string; code: string; name: string; width_mm: string; height_mm: string; is_active: boolean }>(
        `SELECT id, code, name, width_mm::text, height_mm::text, is_active FROM app.tag_types ORDER BY is_active DESC, name ASC`,
      );
      const tpls = await client.query<{
        id: string;
        tag_type_id: string;
        name: string;
        version_number: number;
        is_current: boolean;
        is_example: boolean;
        encodes_epc: boolean;
        dpi: number;
        label_width_dots: number;
        label_height_dots: number;
        notes: string | null;
        created_at: Date;
        creator: string | null;
        approver: string | null;
        approved_at: Date | null;
        batches: number;
      }>(
        `SELECT zt.id, zt.tag_type_id, zt.name, zt.version_number, zt.is_current, zt.is_example, zt.encodes_epc,
                zt.dpi, zt.label_width_dots, zt.label_height_dots, zt.notes, zt.created_at,
                u.full_name AS creator, ap.full_name AS approver, zt.approved_at,
                (SELECT count(*)::int FROM app.print_batches pb WHERE pb.template_id = zt.id) AS batches
           FROM app.zpl_templates zt
           LEFT JOIN app.users u ON u.id = zt.created_by
           LEFT JOIN app.users ap ON ap.id = zt.approved_by
          ORDER BY zt.version_number DESC`,
      );
      return {
        groups: types.rows.map((t) => ({
          tagType: { id: t.id, code: t.code, name: t.name, widthMm: Number(t.width_mm), heightMm: Number(t.height_mm), isActive: t.is_active },
          versions: tpls.rows
            .filter((v) => v.tag_type_id === t.id)
            .map((v) => ({
              id: v.id,
              name: v.name,
              version: v.version_number,
              isCurrent: v.is_current,
              isExample: v.is_example,
              encodesEpc: v.encodes_epc,
              dpi: v.dpi,
              widthDots: v.label_width_dots,
              heightDots: v.label_height_dots,
              notes: v.notes,
              createdAt: v.created_at,
              createdBy: v.creator ?? 'System seed',
              approvedBy: v.approver,
              approvedAt: v.approved_at,
              batchesUsing: v.batches,
            })),
        })),
        canManage: auth.permissions.includes('tag.template_manage'),
      };
    });
  });

  app.get('/api/tags/templates/:id', { preHandler: [requireAuth, requirePermission('tag.read')] }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid template ID.' });
    return withTenantContext(tenant(auth), async (client) => {
      const r = (
        await client.query<{
          id: string;
          tag_type_id: string;
          tag_type_name: string;
          name: string;
          version_number: number;
          body: string;
          dpi: number;
          label_width_dots: number;
          label_height_dots: number;
          encodes_epc: boolean;
          is_current: boolean;
          is_example: boolean;
          safety_check: Record<string, boolean>;
          notes: string | null;
          created_at: Date;
          updated_at: Date;
          creator: string | null;
          approver: string | null;
          approved_at: Date | null;
        }>(
          `SELECT zt.id, zt.tag_type_id, tt.name AS tag_type_name, zt.name, zt.version_number, zt.body, zt.dpi,
                  zt.label_width_dots, zt.label_height_dots, zt.encodes_epc, zt.is_current, zt.is_example,
                  zt.safety_check, zt.notes, zt.created_at, zt.updated_at, u.full_name AS creator,
                  ap.full_name AS approver, zt.approved_at
             FROM app.zpl_templates zt
             JOIN app.tag_types tt ON tt.id = zt.tag_type_id
             LEFT JOIN app.users u ON u.id = zt.created_by
             LEFT JOIN app.users ap ON ap.id = zt.approved_by
            WHERE zt.id = $1`,
          [id],
        )
      ).rows[0];
      if (!r) return reply.status(404).send({ error: 'Template not found.' });
      return {
        id: r.id,
        tagTypeId: r.tag_type_id,
        tagTypeName: r.tag_type_name,
        name: r.name,
        version: r.version_number,
        body: r.body,
        dpi: r.dpi,
        widthDots: r.label_width_dots,
        heightDots: r.label_height_dots,
        encodesEpc: r.encodes_epc,
        isCurrent: r.is_current,
        isExample: r.is_example,
        safetyCheck: r.safety_check,
        validation: validateZpl(r.body),
        notes: r.notes,
        createdAt: r.created_at,
        createdBy: r.creator ?? 'System seed',
        approvedBy: r.approver,
        approvedAt: r.approved_at,
      };
    });
  });

  async function insertTemplateVersion(
    client: PoolClient,
    auth: AuthSessionContext,
    d: { tagTypeId: string; name: string; dpi: number; widthDots: number; heightDots: number; body: string; notes?: string | null },
  ) {
    const v = validateZpl(d.body);
    if (!v.valid) {
      const msg =
        v.forbiddenFound.length > 0
          ? `Forbidden printer commands rejected: ${v.forbiddenFound.join(', ')}.`
          : `Fix the failing safety checks: ${v.checks.filter((c) => !c.passed).map((c) => c.label).join('; ')}.`;
      throw new HttpError(400, msg, { checks: v.checks });
    }
    const next = (
      await client.query<{ n: number }>(
        `SELECT COALESCE(max(version_number), 0)::int + 1 AS n FROM app.zpl_templates WHERE tag_type_id = $1`,
        [d.tagTypeId],
      )
    ).rows[0].n;
    await client.query(`UPDATE app.zpl_templates SET is_current = false, updated_by = $2 WHERE tag_type_id = $1 AND is_current = true`, [
      d.tagTypeId,
      auth.userId,
    ]);
    const res = await client.query<{ id: string }>(
      `INSERT INTO app.zpl_templates (
         company_id, tag_type_id, name, version_number, body, placeholders, dpi, label_width_dots, label_height_dots,
         encodes_epc, is_current, safety_check, is_example, notes, created_by, updated_by
       ) VALUES ($1, $2, $3, $4, $5, $6::text[], $7, $8, $9, $10, true, $11::jsonb, false, $12, $13, $13)
       RETURNING id`,
      [
        auth.companyId,
        d.tagTypeId,
        d.name,
        next,
        d.body,
        v.placeholders,
        d.dpi,
        d.widthDots,
        d.heightDots,
        v.encodesEpc,
        JSON.stringify(safetyCheckJson(v)),
        d.notes ?? null,
        auth.userId,
      ],
    );
    return { id: res.rows[0].id, version: next };
  }

  app.post('/api/tags/templates', { preHandler: [requireAuth, requirePermission('tag.template_manage')] }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = templateCreateSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid template.' });
    try {
      const out = await withTenantContext(tenant(auth), async (client) => {
        const created = await insertTemplateVersion(client, auth, parsed.data);
        await logActivity(client, auth, request.ip || null, {
          category: 'settings',
          action: 'zpl_template.created',
          entityType: 'zpl_template',
          entityId: created.id,
          summary: `Created ZPL template ${parsed.data.name} v${created.version}`,
        });
        return created;
      });
      return reply.status(201).send(out);
    } catch (err) {
      return sendError(reply, err);
    }
  });

  app.post(
    '/api/tags/templates/:id/versions',
    { preHandler: [requireAuth, requirePermission('tag.template_manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { id } = request.params as { id: string };
      if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid template ID.' });
      const parsed = templateVersionSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid template body.' });
      try {
        const out = await withTenantContext(tenant(auth), async (client) => {
          const base = (
            await client.query<{ tag_type_id: string; name: string; dpi: number; label_width_dots: number; label_height_dots: number }>(
              `SELECT tag_type_id, name, dpi, label_width_dots, label_height_dots FROM app.zpl_templates WHERE id = $1`,
              [id],
            )
          ).rows[0];
          if (!base) throw new HttpError(404, 'Template not found.');
          const created = await insertTemplateVersion(client, auth, {
            tagTypeId: base.tag_type_id,
            name: (parsed.data.name ?? base.name).replace(/\s*\(Example\)\s*$/, ''),
            dpi: base.dpi,
            widthDots: base.label_width_dots,
            heightDots: base.label_height_dots,
            body: parsed.data.body,
            notes: parsed.data.notes,
          });
          await logActivity(client, auth, request.ip || null, {
            category: 'settings',
            action: 'zpl_template.version_saved',
            entityType: 'zpl_template',
            entityId: created.id,
            summary: `Saved ZPL template ${base.name} as v${created.version}`,
          });
          return created;
        });
        return reply.status(201).send(out);
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/api/tags/templates/:id/make-current',
    { preHandler: [requireAuth, requirePermission('tag.template_manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { id } = request.params as { id: string };
      if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid template ID.' });
      try {
        return await withTenantContext(tenant(auth), async (client) => {
          const t = (
            await client.query<{ tag_type_id: string; name: string; version_number: number; body: string }>(
              `SELECT tag_type_id, name, version_number, body FROM app.zpl_templates WHERE id = $1`,
              [id],
            )
          ).rows[0];
          if (!t) throw new HttpError(404, 'Template not found.');
          if (!validateZpl(t.body).valid) throw new HttpError(409, 'This version fails the current safety checks and cannot be made current.');
          await client.query(`UPDATE app.zpl_templates SET is_current = false WHERE tag_type_id = $1 AND is_current = true AND id <> $2`, [t.tag_type_id, id]);
          await client.query(`UPDATE app.zpl_templates SET is_current = true, updated_by = $2 WHERE id = $1`, [id, auth.userId]);
          await logActivity(client, auth, request.ip || null, {
            category: 'settings',
            action: 'zpl_template.made_current',
            entityType: 'zpl_template',
            entityId: id,
            summary: `Made ${t.name} v${t.version_number} the current template`,
          });
          return { ok: true };
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/api/tags/templates/:id/approve',
    { preHandler: [requireAuth, requirePermission('tag.template_manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { id } = request.params as { id: string };
      if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid template ID.' });
      try {
        return await withTenantContext(tenant(auth), async (client) => {
          const t = (
            await client.query<{ name: string; version_number: number; body: string }>(
              `SELECT name, version_number, body FROM app.zpl_templates WHERE id = $1`,
              [id],
            )
          ).rows[0];
          if (!t) throw new HttpError(404, 'Template not found.');
          if (!validateZpl(t.body).valid) throw new HttpError(409, 'This template fails the ZPL safety checks and cannot be approved.');
          await client.query(
            `UPDATE app.zpl_templates SET approved_by = $2, approved_at = now(), is_example = false, updated_by = $2
              WHERE id = $1`,
            [id, auth.userId],
          );
          await logActivity(client, auth, request.ip || null, {
            category: 'settings',
            action: 'zpl_template.approved',
            entityType: 'zpl_template',
            entityId: id,
            summary: `Approved ZPL template ${t.name} v${t.version_number}`,
          });
          return { ok: true };
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/api/tags/templates/:id/test-render',
    { preHandler: [requireAuth, requirePermission('tag.read')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { id } = request.params as { id: string };
      if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid template ID.' });
      const parsed = testRenderSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid test render request.' });
      const body = parsed.data;
      try {
        const out = await withTenantContext(tenant(auth), async (client) => {
          const t = (
            await client.query<{ name: string; version_number: number; body: string }>(
              `SELECT name, version_number, body FROM app.zpl_templates WHERE id = $1`,
              [id],
            )
          ).rows[0];
          if (!t) throw new HttpError(404, 'Template not found.');
          const source = typeof body.body === 'string' && body.body.length > 0 ? body.body : t.body;
          const v = validateZpl(source);
          if (!v.valid) throw new HttpError(400, 'Fix the failing safety checks before a test render.', { checks: v.checks });
          const asset = (
            await client.query<LabelAssetRow>(
              `SELECT a.id, a.asset_code, a.name, a.barcode_value, a.qr_value, a.tag_state::text,
                      b.id AS branch_id, b.name AS branch_name, l.id AS location_id, l.name AS location_name,
                      c.id AS category_id, c.name AS category_name, c.default_tag_type_id
                 FROM app.assets a
                 JOIN app.branches b ON b.id = a.branch_id
                 JOIN app.locations l ON l.id = a.location_id
                 JOIN app.categories c ON c.id = a.category_id
                WHERE a.is_active = true AND ($1::text IS NULL OR a.asset_code = $1)
                ORDER BY a.asset_code ASC LIMIT 1`,
              [body.assetCode || null],
            )
          ).rows[0];
          if (!asset) throw new HttpError(404, 'Sample asset not found in your scope.');
          const epc = (await peekEpc(client)) ?? 'E28011606001000000000001';
          const zpl = renderLabel(source, labelValues(asset, epc, await loadPublicLinks(client)));
          await logActivity(client, auth, request.ip || null, {
            category: 'export',
            action: 'zpl_template.test_render',
            entityType: 'zpl_template',
            entityId: id,
            summary: `Test-rendered ${t.name} v${t.version_number} with ${asset.asset_code}`,
          });
          const safeCode = asset.asset_code.replace(/[^A-Za-z0-9._-]/g, '_');
          return { zpl, fileName: `test-${safeCode}.zpl`, assetCode: asset.asset_code };
        });
        return reply
          .header('Content-Type', 'application/octet-stream')
          .header('Content-Disposition', `attachment; filename="${out.fileName}"`)
          .header('X-Sample-Asset', out.assetCode)
          .send(out.zpl);
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );
}

/** A label for one asset, in the format of a chosen tag type: to view, to print from the browser, or to download as ZPL. */
export async function registerAssetLabelRoutes(app: FastifyInstance) {
  app.get('/api/assets/:id/label', { preHandler: [requireAuth, requirePermission('tag.read')] }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const q = request.query as { tagTypeId?: string };
    if (!isUuid(id)) return reply.status(404).send({ error: 'Asset not found.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const asset = (await client.query<LabelAssetRow & { current_epc: string | null; bound_epc: string | null; bound_type: string | null }>(
          `SELECT a.id, a.asset_code, a.name, a.barcode_value, a.qr_value, a.tag_state::text, a.current_epc,
                  b.id AS branch_id, b.name AS branch_name, l.id AS location_id, l.name AS location_name,
                  c.id AS category_id, c.name AS category_name, c.default_tag_type_id,
                  (SELECT t.epc FROM app.asset_tags t WHERE t.asset_id = a.id AND t.state = 'active' ORDER BY t.bound_at DESC LIMIT 1) AS bound_epc,
                  (SELECT t.tag_type_id FROM app.asset_tags t WHERE t.asset_id = a.id AND t.state = 'active' ORDER BY t.bound_at DESC LIMIT 1) AS bound_type
             FROM app.assets a
             JOIN app.branches b ON b.id = a.branch_id
             JOIN app.locations l ON l.id = a.location_id
             JOIN app.categories c ON c.id = a.category_id
            WHERE a.id = $1`, [id],
        )).rows[0];
        if (!asset) throw new HttpError(404, 'Asset not found.');
        const types = (await client.query<{ id: string; name: string; width_mm: string; height_mm: string; encodes_epc: boolean | null; tpl_id: string | null; tpl_name: string | null; tpl_version: number | null }>(
          `SELECT tt.id, tt.name, tt.width_mm::text, tt.height_mm::text, zt.encodes_epc, zt.id AS tpl_id, zt.name AS tpl_name, zt.version_number AS tpl_version
             FROM app.tag_types tt LEFT JOIN app.zpl_templates zt ON zt.tag_type_id = tt.id AND zt.is_current = true
            WHERE tt.is_active = true ORDER BY tt.name`,
        )).rows;
        const withTpl = types.filter((t) => t.tpl_id);
        const pick = (tid?: string | null) => (tid ? types.find((t) => t.id === tid) : undefined);
        const chosen = pick(q.tagTypeId) ?? pick(asset.bound_type) ?? pick(asset.default_tag_type_id) ?? withTpl[0] ?? types[0];
        if (!chosen) throw new HttpError(409, 'There are no tag types yet. Add one under Tags & Printing › Tag types.');
        const epc = asset.bound_epc ?? asset.current_epc ?? null;
        const pl = await loadPublicLinks(client);
        const values = labelValues(asset, epc, pl);
        let zpl: string | null = null;
        let zplNote: string | null = null;
        if (!chosen.tpl_id) zplNote = 'This tag type has no ZPL template yet. Add one under Tags & Printing › ZPL templates.';
        else if (chosen.encodes_epc && !epc) zplNote = 'This asset has no RFID number yet, and this format writes one into the tag. Make the label from Print tags so a number is reserved.';
        else if (chosen.encodes_epc && !/^[0-9A-Fa-f]{8,64}$/.test(epc!)) zplNote = 'This asset has an invalid EPC format and cannot be encoded into ZPL.';
        else zpl = renderLabel((await currentTemplate(client, chosen.id)).body, values);
        return {
          asset: { id: asset.id, code: asset.asset_code, name: asset.name, tagState: asset.tag_state, epc },
          tagTypes: types.map((t) => ({ id: t.id, name: t.name, widthMm: Number(t.width_mm), heightMm: Number(t.height_mm), encodesEpc: Boolean(t.encodes_epc), hasTemplate: Boolean(t.tpl_id) })),
          selectedTagTypeId: chosen.id,
          label: {
            name: asset.name, code: values.barcode_value, qrValue: values.qr_value, location: values.location, epc,
            widthMm: Number(chosen.width_mm), heightMm: Number(chosen.height_mm), encodesEpc: Boolean(chosen.encodes_epc),
            templateName: chosen.tpl_name ? `${chosen.tpl_name} v${chosen.tpl_version}` : null, zpl, zplNote,
          },
          qrIsLink: pl.enabled,
          canPrint: auth.permissions.includes('tag.print'),
        };
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });

  // Recorded when someone prints or downloads the label, so reprints can be traced
  app.post('/api/assets/:id/label/printed', { preHandler: [requireAuth, requirePermission('tag.print')] }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const b = (request.body ?? {}) as { method?: string; tagTypeId?: string };
    if (!isUuid(id) || !['browser', 'zpl'].includes(String(b.method))) return reply.status(400).send({ error: 'Invalid request.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const a = (await client.query<{ asset_code: string; name: string; branch_id: string }>(`SELECT asset_code, name, branch_id FROM app.assets WHERE id = $1`, [id])).rows[0];
        if (!a) throw new HttpError(404, 'Asset not found.');
        await logActivity(client, auth, request.ip || null, {
          category: 'export', action: 'asset.label_printed', entityType: 'asset', entityId: id, branchId: a.branch_id,
          summary: `${b.method === 'zpl' ? 'Downloaded ZPL label' : 'Printed label'} for ${a.name} (${a.asset_code})`,
        });
        return { ok: true };
      });
    } catch (err) {
      return sendError(reply, err);
    }
  });
}
