import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool, withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { newGeneratedFile, registerGeneratedFile, removeStoredFile, storedPath } from '../lib/files.js';
import { notify } from '../lib/notify.js';
import { tenant } from '../lib/operations-http.js';
import { loadUserContext, type AuthSessionContext } from '../middleware/auth.js';
import { buildContext, listCount, streamList, stripSummary, visibleColumns } from './engine.js';
import { assetList } from './shared.js';
import { has, loadDetail, logReport, publicFilters, requireReport, runForUser, snapshotOf, stillCovered, type ReportInfo, type ScopeSnapshot } from './service.js';
import type { ListDef, ReportContext, ReportDef, Table } from './types.js';
import { writeCsv, writePdf, writeXlsx, type ReportDocument } from './writers.js';
import { loadCompanyPdfBranding } from '../lib/pdf-template.js';

/**
 * Exports. app.exports is also the queue: small files are built during the request, larger ones are
 * picked up with FOR UPDATE SKIP LOCKED by the worker in this process.
 */

export const SYNC_ROW_LIMIT = 5000;
export const KEEP_DAYS = 7;
export const LINK_MINUTES = 5;
const MAX_WAITING_PER_USER = 3;
const MAX_RUNNING = 2;
const perMinute = () => Number(process.env.REPORT_EXPORTS_PER_MINUTE || '20');

const MIME = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
} as const;
export type Format = keyof typeof MIME;

export const exportBodySchema = z.object({
  format: z.enum(['csv', 'xlsx', 'pdf']),
  filters: z.record(z.string().max(40), z.string().max(100)).default({}),
  includeChart: z.boolean().default(true),
  includeRows: z.boolean().default(false),
});

/** The list a file's asset-level rows come from: the report's own, else the matching asset register. */
function listFor(def: ReportDef, info: ReportInfo, includeRows: boolean): ListDef | null {
  if (info.view_type === 'list') return def.list ?? null;
  if (!includeRows || info.view_type === 'detail') return null;
  return def.list ?? assetList;
}

const needsAssetExport = (info: ReportInfo, key: string, includeRows: boolean) => key === 'asset_register' || (includeRows && info.view_type === 'graph');

function requireExport(auth: AuthSessionContext, info: ReportInfo, includeRows: boolean) {
  if (!has(auth, 'report.export')) throw new AuditHttpError(403, 'You do not have permission to export reports.');
  if (needsAssetExport(info, info.key, includeRows) && !has(auth, 'asset.export')) throw new AuditHttpError(403, 'You do not have permission to export asset-level rows.');
}

async function describeFilters(client: PoolClient, ctx: ReportContext, def: ReportDef): Promise<string[]> {
  const out: string[] = [];
  if (def.period) out.push(`Period: ${ctx.period.label}`);
  if (ctx.compare) out.push(`Compared with: ${ctx.compare.label}`);
  if (ctx.branchIds === null) out.push('Branches: All');
  else {
    const names = (await client.query<{ name: string }>(`SELECT name FROM app.branches WHERE id = ANY($1::uuid[]) ORDER BY name`, [ctx.branchIds])).rows.map((r) => r.name);
    out.push(`Branches: ${names.length ? names.join(', ') : 'none'}`);
  }
  for (const f of def.filters ?? []) {
    const value = ctx.filters[f.key];
    if (!value) continue;
    const options = Array.isArray(f.options) ? f.options : f.options ? await f.options(ctx) : [];
    out.push(`${f.label}: ${options.find((o) => o.value === value)?.label ?? value}`);
  }
  return out;
}

/** Everything a file or the print view shows, for one user and set of filters. */
export async function buildDocument(
  client: PoolClient,
  auth: AuthSessionContext,
  info: ReportInfo,
  def: ReportDef,
  query: Record<string, string>,
  opts: { includeRows: boolean; onProgress?: (rows: number) => Promise<void> },
): Promise<{ doc: ReportDocument; ctx: ReportContext }> {
  const ctx = await buildContext(client, auth, def, query, { exporting: true });
  const who = (await client.query<{ company: string; at: string }>(`SELECT name AS company, to_char(now() AT TIME ZONE time_zone, 'DD Mon YYYY HH24:MI') AS at FROM app.companies WHERE id = $1`, [auth.companyId])).rows[0];
  let title = info.title;
  let kpis: ReportDocument['kpis'] = [];
  let notes: string[] = [];
  let charts: ReportDocument['charts'] = [];
  let tables: Table[] = [];

  if (info.view_type === 'detail') {
    const d = await loadDetail(ctx, def, query.subject);
    title = `${info.title} · ${d.title}`;
    notes = [d.subtitle ?? ''].filter(Boolean);
    kpis = [];
    tables = [
      {
        title: 'Details',
        columns: [
          { key: 'label', label: 'Field' },
          { key: 'value', label: 'Value' },
        ],
        rows: d.facts.map((f) => ({ label: f.label, value: f.value ?? '—' })),
      },
      ...d.sections,
    ];
  } else if (def.summary) {
    const s = stripSummary(ctx, await def.summary(ctx));
    kpis = s.kpis ?? [];
    notes = s.notes ?? [];
    charts = s.charts ?? [];
    tables = info.view_type === 'graph' ? (s.tables ?? []) : [];
  }

  const source = listFor(def, info, opts.includeRows);
  const list: ReportDocument['list'] = source
    ? {
        title: source.title ?? info.title,
        columns: visibleColumns(ctx, source.columns),
        read: (onRows, max) => {
          let seen = 0;
          return streamList(
            ctx,
            source,
            async (batch) => {
              await onRows(batch);
              seen += batch.length;
              await opts.onProgress?.(seen);
            },
            max,
          );
        },
      }
    : undefined;

  return {
    ctx,
    doc: {
      title: def.period ? `${title} · ${ctx.period.label}` : title,
      company: who.company,
      currency: ctx.currency,
      about: await describeFilters(client, ctx, def),
      generatedBy: auth.fullName,
      generatedAt: `${who.at} (${ctx.timeZone})`,
      kpis,
      notes,
      charts,
      tables,
      list,
    },
  };
}

// ---------------------------------------------------------------------------
// Asking for an export
// ---------------------------------------------------------------------------
export async function createExport(
  auth: AuthSessionContext,
  ip: string | null,
  key: string,
  body: z.output<typeof exportBodySchema>,
  opts: { savedReportId?: string; background?: boolean } = {},
): Promise<{ id: string; status: 'completed' | 'queued' | 'failed'; error?: string }> {
  const created = await runForUser(auth, async (client) => {
    const { info, def } = await requireReport(client, auth, key);
    requireExport(auth, info, body.includeRows);
    const ctx = await buildContext(client, auth, def, body.filters);
    if (info.view_type === 'detail') await loadDetail(ctx, def, body.filters.subject);

    if (!opts.savedReportId) {
      const recent = (await client.query<{ n: number; waiting: number }>(
        `SELECT count(*) FILTER (WHERE created_at > now() - interval '1 minute')::int AS n,
                count(*) FILTER (WHERE status = 'queued')::int AS waiting
           FROM app.exports WHERE requested_by = $1 AND scope_snapshot IS NOT NULL`,
        [auth.userId],
      )).rows[0];
      if (recent.n >= perMinute()) throw new AuditHttpError(429, 'Too many exports in a short time. Wait a minute and try again.');
      if (recent.waiting >= MAX_WAITING_PER_USER) throw new AuditHttpError(429, 'You already have exports waiting. Let them finish first.');
    }

    const source = listFor(def, info, body.includeRows);
    const size = source ? await listCount(ctx, source) : 0;
    const background = opts.background || size > SYNC_ROW_LIMIT;
    const filters = { ...publicFilters(ctx), ...(body.filters.subject ? { subject: body.filters.subject } : {}) };
    const title = def.period ? `${info.title} · ${ctx.period.label}` : info.title;
    const id = (
      await client.query<{ id: string }>(
        `INSERT INTO app.exports (company_id, kind, report_key, filters, format, include_chart, include_asset_rows, status, requested_by, expires_at,
                                  title, scope_snapshot, saved_report_id, row_count, created_by, updated_by)
         VALUES ($1, 'report', $2, $3::jsonb, $4::app.export_format, $5, $6, $7::app.job_state, $8, now() + make_interval(days => $9),
                 $10, $11::jsonb, $12, $13, $8, $8) RETURNING id`,
        [
          auth.companyId,
          key,
          JSON.stringify(filters),
          body.format,
          body.includeChart,
          body.includeRows,
          background ? 'queued' : 'running',
          auth.userId,
          KEEP_DAYS,
          title,
          JSON.stringify(snapshotOf(ctx, needsAssetExport(info, key, body.includeRows))),
          opts.savedReportId ?? null,
          source ? size : null,
        ],
      )
    ).rows[0].id;
    await logReport(client, auth, ip, 'report.export_requested', `Requested ${body.format.toUpperCase()} export of ${title}`, { category: 'export', id });
    return { id, background };
  });

  if (created.background) {
    kickExportWorker();
    return { id: created.id, status: 'queued' };
  }
  const done = await runExport(auth.companyId, created.id);
  return { id: created.id, ...done };
}

// ---------------------------------------------------------------------------
// Building the file
// ---------------------------------------------------------------------------
export async function runExport(companyId: string, exportId: string): Promise<{ status: 'completed' | 'failed'; error?: string }> {
  const system = <T>(fn: (c: PoolClient) => Promise<T>) => withTenantContext({ companyId, scopeAll: true }, fn);
  const job = await system(async (c) =>
    (await c.query<{ report_key: string; filters: Record<string, string>; format: Format; include_chart: boolean; include_asset_rows: boolean; requested_by: string; title: string; saved_report_id: string | null; queued: boolean }>(
      `SELECT report_key, filters, format, include_chart, include_asset_rows, requested_by, title, saved_report_id, row_count > $2 AS queued FROM app.exports WHERE id = $1`,
      [exportId, SYNC_ROW_LIMIT],
    )).rows[0],
  );
  if (!job) return { status: 'failed', error: 'Export not found.' };

  let file: { key: string; path: string } | null = null;
  try {
    // Permissions and scope are read now, not when the export was requested
    const auth = await loadUserContext(companyId, job.requested_by);
    if (!auth) throw new AuditHttpError(403, 'Your account can no longer run this export.');
    file = await newGeneratedFile(companyId, job.format);
    const target = file;
    let lastTick = Date.now();

    await withTenantContext(tenant(auth), async (client) => {
      await client.query(`SELECT set_config('statement_timeout', '120000', true)`);
      const { info, def } = await requireReport(client, auth, job.report_key);
      requireExport(auth, info, job.include_asset_rows);
      const { doc, ctx } = await buildDocument(client, auth, info, def, job.filters, {
        includeRows: job.include_asset_rows,
        onProgress: async (seen) => {
          if (Date.now() - lastTick < 1000) return;
          lastTick = Date.now();
          await system((c) => c.query(`UPDATE app.exports SET progress_pct = LEAST(99, CASE WHEN COALESCE(row_count, 0) = 0 THEN 50 ELSE ($2::bigint * 100 / row_count) END)::smallint WHERE id = $1`, [exportId, seen]));
        },
      });
      const branding = job.format === 'pdf' ? await loadCompanyPdfBranding(client) : null;
      const count =
        job.format === 'csv'
          ? await writeCsv(target.path, doc)
          : job.format === 'xlsx'
            ? await writeXlsx(target.path, doc, job.include_chart)
            : await writePdf(target.path, doc, job.include_chart, branding);

      const name = `${info.key.replace(/_/g, '-')}-${ctx.today}.${job.format}`;
      const stored = await registerGeneratedFile(client, { companyId, userId: auth.userId, key: target.key, name, mime: MIME[job.format] });
      await client.query(
        `UPDATE app.exports SET status = 'completed', progress_pct = 100, file_id = $2, row_count = $3, error = NULL, scope_snapshot = $4::jsonb,
                expires_at = now() + make_interval(days => $5) WHERE id = $1`,
        [exportId, stored.id, count, JSON.stringify(snapshotOf(ctx, needsAssetExport(info, info.key, job.include_asset_rows))), KEEP_DAYS],
      );
      if (job.queued || job.saved_report_id) {
        await notify(client, companyId, 'report.ready', [auth.userId], `${job.title} is ready`, 'Open Reports › Exports to download it.', { link: '/reports/exports', exportId });
      }
    });
    return { status: 'completed' };
  } catch (err) {
    if (file) await removeStoredFile(file.key);
    const known = err instanceof AuditHttpError;
    if (!known) console.error('Export failed:', exportId, (err as Error).message);
    const message = known ? (err as Error).message : 'The file could not be built. Try again.';
    await system(async (c) => {
      await c.query(`UPDATE app.exports SET status = 'failed', error = $2 WHERE id = $1`, [exportId, message]);
      const who = (await c.query<{ requested_by: string; title: string }>(`SELECT requested_by, title FROM app.exports WHERE id = $1`, [exportId])).rows[0];
      if (who?.requested_by) await notify(c, companyId, 'export_failed', [who.requested_by], `${who.title} could not be built`, message, { link: '/reports/exports', exportId }, { dedupeKey: `export_failed:${exportId}` });
    });
    return { status: 'failed', error: message };
  }
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------
const companies = async () => (await pool.query<{ id: string }>(`SELECT id FROM app.companies`)).rows.map((r) => r.id);

async function claim(companyId: string): Promise<string | null> {
  return withTenantContext({ companyId, scopeAll: true }, async (client) => {
    const r = await client.query<{ id: string }>(
      `UPDATE app.exports SET status = 'running', progress_pct = 0
        WHERE id = (
          SELECT e.id FROM app.exports e
           WHERE e.status = 'queued' AND e.scope_snapshot IS NOT NULL
             -- one running export per person
             AND NOT EXISTS (SELECT 1 FROM app.exports r WHERE r.requested_by = e.requested_by AND r.status = 'running' AND r.scope_snapshot IS NOT NULL)
           ORDER BY e.created_at FOR UPDATE SKIP LOCKED LIMIT 1)
        RETURNING id`,
    );
    return r.rows[0]?.id ?? null;
  });
}

let running = 0;

/** Runs queued exports until none are left. At most two at a time in this process. */
export async function drainExportQueue(): Promise<number> {
  if (running >= MAX_RUNNING) return 0;
  running++;
  let done = 0;
  try {
    for (const companyId of await companies()) {
      for (let id = await claim(companyId); id; id = await claim(companyId)) {
        await runExport(companyId, id);
        done++;
      }
    }
  } finally {
    running--;
  }
  return done;
}

let workerEnabled = false;
export function kickExportWorker() {
  if (workerEnabled) void drainExportQueue().catch((err) => console.error('Export worker failed:', err.message));
}

/** Marks interrupted jobs failed and deletes files past their seven days. */
export async function cleanUpExports(): Promise<void> {
  for (const companyId of await companies()) {
    const keys = await withTenantContext({ companyId, scopeAll: true }, async (client) => {
      await client.query(
        `UPDATE app.exports SET status = 'failed', error = 'The export was interrupted. Try again.'
          WHERE status = 'running' AND scope_snapshot IS NOT NULL AND updated_at < now() - interval '15 minutes'`,
      );
      const old = await client.query<{ id: string; file_id: string | null; object_key: string | null }>(
        `SELECT e.id, e.file_id, f.object_key FROM app.exports e LEFT JOIN app.files f ON f.id = e.file_id
          WHERE e.scope_snapshot IS NOT NULL AND e.status = 'completed' AND e.expires_at <= now()`,
      );
      for (const row of old.rows) {
        await client.query(`UPDATE app.exports SET status = 'expired', file_id = NULL WHERE id = $1`, [row.id]);
        if (row.file_id) await client.query(`DELETE FROM app.files WHERE id = $1`, [row.file_id]);
      }
      return old.rows.flatMap((r) => (r.object_key ? [r.object_key] : []));
    });
    // Removed after the rows are committed
    for (const key of keys) await removeStoredFile(key);
  }
}

export function startExportWorker(): void {
  workerEnabled = true;
  const run = () =>
    cleanUpExports()
      .then(drainExportQueue)
      .catch((err) => console.error('Export worker failed:', err.message));
  setTimeout(run, 5_000).unref();
  setInterval(run, 30_000).unref();
}

// ---------------------------------------------------------------------------
// The Exports tab and downloads
// ---------------------------------------------------------------------------
export async function listExports(client: PoolClient, auth: AuthSessionContext) {
  return (
    await client.query(
      `SELECT e.id, e.title, e.report_key AS "reportKey", e.format, e.row_count::int AS rows, e.progress_pct AS progress, e.error,
              CASE WHEN e.status = 'completed' AND e.expires_at <= now() THEN 'expired' ELSE e.status::text END AS status,
              e.created_at AS "createdAt", e.expires_at AS "expiresAt", f.size_bytes::int AS size, e.saved_report_id IS NOT NULL AS scheduled
         FROM app.exports e LEFT JOIN app.files f ON f.id = e.file_id
        WHERE e.requested_by = $1 AND e.scope_snapshot IS NOT NULL
        ORDER BY e.created_at DESC LIMIT 100`,
      [auth.userId],
    )
  ).rows;
}

async function ownExport(client: PoolClient, auth: AuthSessionContext, id: string) {
  const row = (
    await client.query<{ id: string; report_key: string; status: string; title: string; expired: boolean; scope_snapshot: ScopeSnapshot; object_key: string | null; original_name: string | null; mime_type: string | null }>(
      `SELECT e.id, e.report_key, e.status, e.title, e.expires_at <= now() AS expired, e.scope_snapshot, f.object_key, f.original_name, f.mime_type
         FROM app.exports e LEFT JOIN app.files f ON f.id = e.file_id
        WHERE e.id = $1 AND e.requested_by = $2 AND e.scope_snapshot IS NOT NULL`,
      [id, auth.userId],
    )
  ).rows[0];
  // Someone else's export looks the same as a missing one
  if (!row) throw new AuditHttpError(404, 'Export not found.');
  return row;
}

async function requireDownloadable(client: PoolClient, auth: AuthSessionContext, id: string) {
  const row = await ownExport(client, auth, id);
  if (row.expired || row.status === 'expired') throw new AuditHttpError(410, 'This export has expired. Run the report again.');
  if (row.status !== 'completed' || !row.object_key) throw new AuditHttpError(409, 'This export is not ready.');
  await requireReport(client, auth, row.report_key);
  if (!(await stillCovered(client, auth, row.scope_snapshot))) throw new AuditHttpError(403, 'Your access has changed since this file was built. Run the report again.');
  return row;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createDownloadLink(client: PoolClient, auth: AuthSessionContext, ip: string | null, id: string) {
  await requireDownloadable(client, auth, id);
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + LINK_MINUTES * 60_000);
  await client.query(`INSERT INTO app.export_downloads (company_id, export_id, user_id, token_hash, ip, expires_at) VALUES ($1, $2, $3, $4, $5::inet, $6)`, [auth.companyId, id, auth.userId, hashToken(token), ip, expiresAt]);
  return { url: `/api/reports/downloads/${token}`, expiresAt };
}

/** Uses up the link and returns where the file is. */
export async function redeemDownload(client: PoolClient, auth: AuthSessionContext, ip: string | null, token: string) {
  const link = (
    await client.query<{ id: string; export_id: string; user_id: string; expired: boolean; used: boolean }>(
      `SELECT id, export_id, user_id, expires_at <= now() AS expired, downloaded_at IS NOT NULL AS used FROM app.export_downloads WHERE token_hash = $1 FOR UPDATE`,
      [hashToken(token)],
    )
  ).rows[0];
  if (!link || link.user_id !== auth.userId) throw new AuditHttpError(404, 'Download link not found.');
  if (link.used) throw new AuditHttpError(410, 'This download link has already been used. Press Download again.');
  if (link.expired) throw new AuditHttpError(410, 'Download link expired (5 minutes). Press Download again.');
  const row = await requireDownloadable(client, auth, link.export_id);
  await client.query(`UPDATE app.export_downloads SET downloaded_at = now() WHERE id = $1`, [link.id]);
  await logReport(client, auth, ip, 'report.downloaded', `Downloaded ${row.title}`, { category: 'export', id: row.id });
  return { path: storedPath(row.object_key!), name: row.original_name!, mime: row.mime_type! };
}

export async function retryExport(auth: AuthSessionContext, id: string) {
  await runForUser(auth, async (client) => {
    const row = await ownExport(client, auth, id);
    if (row.status !== 'failed') throw new AuditHttpError(409, 'Only a failed export can be retried.');
    if (!has(auth, 'report.export')) throw new AuditHttpError(403, 'You do not have permission to export reports.');
    await client.query(`UPDATE app.exports SET status = 'queued', progress_pct = 0, error = NULL WHERE id = $1`, [id]);
  });
  kickExportWorker();
}

export async function deleteExport(client: PoolClient, auth: AuthSessionContext, ip: string | null, id: string): Promise<string | null> {
  const row = await ownExport(client, auth, id);
  if (row.status === 'running') throw new AuditHttpError(409, 'Wait until the export has finished.');
  const fileId = (await client.query<{ file_id: string | null }>(`SELECT file_id FROM app.exports WHERE id = $1`, [id])).rows[0].file_id;
  await client.query(`DELETE FROM app.exports WHERE id = $1`, [id]);
  if (fileId) await client.query(`DELETE FROM app.files WHERE id = $1`, [fileId]);
  await logReport(client, auth, ip, 'report.export_deleted', `Deleted export ${row.title}`, { category: 'export', id });
  return row.object_key;
}
