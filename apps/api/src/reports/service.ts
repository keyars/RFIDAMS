import type { PoolClient } from 'pg';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { tenant } from '../lib/operations-http.js';
import type { AuthSessionContext } from '../middleware/auth.js';
import { branchOptions, buildContext, canSeeMoney, filterOptions, listCount, listPage, stripDetail, stripSummary, visibleBranchIds, visibleColumns } from './engine.js';
import { periodOptions } from './periods.js';
import { REPORTS } from './registry.js';
import type { Detail, ReportContext, ReportDef, Summary } from './types.js';

/** Access rules and the screen side of reports. Every entry point goes through `requireReport`. */

export interface ReportInfo {
  key: string;
  title: string;
  group_key: string;
  view_type: 'graph' | 'list' | 'detail';
  required_permission: string;
  description: string | null;
}

export const GROUPS = [
  { key: 'register', name: 'Register' },
  { key: 'tagging', name: 'Tagging' },
  { key: 'audits', name: 'Audits' },
  { key: 'missing', name: 'Missing' },
  { key: 'movements', name: 'Movements' },
  { key: 'maintenance', name: 'Maintenance' },
  { key: 'finance', name: 'Finance' },
  { key: 'system', name: 'System' },
];

export const has = (auth: AuthSessionContext, permission: string) => auth.permissions.includes(permission);
export const mayRun = (auth: AuthSessionContext, requiredPermission: string) => has(auth, 'report.read') && has(auth, requiredPermission);

export async function catalogue(client: PoolClient, auth: AuthSessionContext) {
  const rows = (
    await client.query<ReportInfo>(`SELECT key, title, group_key, view_type, required_permission, description FROM app.report_definitions WHERE is_active ORDER BY sort_order`)
  ).rows;
  return rows.filter((r) => REPORTS.has(r.key) && mayRun(auth, r.required_permission));
}

export async function requireReport(client: PoolClient, auth: AuthSessionContext, key: string): Promise<{ info: ReportInfo; def: ReportDef }> {
  const def = REPORTS.get(key);
  const info = def
    ? (await client.query<ReportInfo>(`SELECT key, title, group_key, view_type, required_permission, description FROM app.report_definitions WHERE key = $1 AND is_active`, [key])).rows[0]
    : undefined;
  if (!def || !info) throw new AuditHttpError(404, 'Report not found.');
  if (!mayRun(auth, info.required_permission)) throw new AuditHttpError(403, 'You do not have access to this report.');
  return { info, def };
}

export async function logReport(client: PoolClient, auth: AuthSessionContext, ip: string | null, action: string, summary: string, opts: { category?: string; id?: string | null } = {}) {
  await client.query(
    `INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary)
     VALUES ($1, $2, $3::inet, $4, 'reports', $5, 'report', $6, $7)`,
    [auth.companyId, auth.userId, ip, opts.category ?? 'data', action, opts.id ?? null, summary],
  );
}

/** Runs report queries for one user with a time limit, so a heavy request cannot hold a connection. */
export async function runForUser<T>(auth: AuthSessionContext, fn: (client: PoolClient) => Promise<T>, timeoutMs = 10_000): Promise<T> {
  try {
    return await withTenantContext(tenant(auth), async (client) => {
      await client.query(`SELECT set_config('statement_timeout', $1, true)`, [String(timeoutMs)]);
      return fn(client);
    });
  } catch (err) {
    if ((err as { code?: string }).code === '57014') throw new AuditHttpError(503, 'This took too long. Narrow the filters and try again.');
    throw err;
  }
}

export async function definition(client: PoolClient, auth: AuthSessionContext, key: string, branch = '') {
  const { info, def } = await requireReport(client, auth, key);
  const ctx = await buildContext(client, auth, def, { branch });
  return {
    key,
    title: info.title,
    description: info.description,
    viewType: info.view_type,
    currency: ctx.currency,
    canExport: has(auth, 'report.export'),
    canSchedule: has(auth, 'report.schedule'),
    canExportRows: has(auth, 'report.export') && has(auth, 'asset.export'),
    hasRows: Boolean(def.list),
    branches: await branchOptions(client, auth),
    filters: await filterOptions(ctx, def),
    period: def.period ? { default: def.period, options: periodOptions(ctx.today) } : null,
    compare: def.compare ? { default: def.compare, options: periodOptions(ctx.today) } : null,
    subject: def.subject ? { label: def.subject.label } : null,
    columns: def.list ? visibleColumns(ctx, def.list.columns) : null,
    listTitle: def.list?.title ?? null,
    defaultSort: def.list?.sort ?? null,
  };
}

/** Filters as stored and shared: no internal keys. */
export const publicFilters = (ctx: ReportContext) => Object.fromEntries(Object.entries(ctx.filters).filter(([k]) => !k.startsWith('_')));

// ---------------------------------------------------------------------------
// Summaries are cached for a minute per company, user scope and filters
// ---------------------------------------------------------------------------
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; value: SummaryResult }>();

export interface SummaryResult extends Summary {
  total: number | null;
  asOf: string;
  periodLabel: string | null;
}

export async function summary(client: PoolClient, auth: AuthSessionContext, key: string, query: Record<string, unknown>): Promise<SummaryResult> {
  const { def } = await requireReport(client, auth, key);
  const ctx = await buildContext(client, auth, def, query);
  const cacheKey = JSON.stringify([auth.companyId, key, ctx.filters, ctx.period.from, ctx.period.to, ctx.branchIds, auth.scopeAll ? null : auth.scopePaths, ctx.money, def.sensitive ? auth.userId : null]);
  const hit = cache.get(cacheKey);
  if (hit && query.refresh !== '1' && Date.now() - hit.at < CACHE_MS) return hit.value;
  // Summaries read every matching row, where hash joins beat the nested loops the planner picks under row security
  await client.query(`SET LOCAL enable_nestloop = off`);
  const data = def.summary ? stripSummary(ctx, await def.summary(ctx)) : {};
  const total = def.list ? await listCount(ctx, def.list) : null;
  await client.query(`SET LOCAL enable_nestloop = on`);
  const value: SummaryResult = {
    ...data,
    total,
    asOf: new Date().toISOString(),
    periodLabel: def.period ? ctx.period.label : null,
  };
  if (cache.size > 500) cache.clear();
  cache.set(cacheKey, { at: Date.now(), value });
  return value;
}

export async function rows(client: PoolClient, auth: AuthSessionContext, key: string, query: Record<string, string>) {
  const { def } = await requireReport(client, auth, key);
  if (!def.list) throw new AuditHttpError(404, 'This report has no rows.');
  const ctx = await buildContext(client, auth, def, query);
  return listPage(ctx, def.list, { sort: query.sort ?? '', dir: query.dir ?? '', after: query.after ?? '' });
}

export async function subjects(client: PoolClient, auth: AuthSessionContext, key: string, query: Record<string, string>) {
  const { def } = await requireReport(client, auth, key);
  if (!def.subject) throw new AuditHttpError(404, 'Nothing to search in this report.');
  const ctx = await buildContext(client, auth, def, { branch: query.branch });
  return def.subject.search(ctx, (query.q ?? '').trim().slice(0, 80));
}

export async function detail(client: PoolClient, auth: AuthSessionContext, key: string, query: Record<string, string>): Promise<Detail> {
  const { def } = await requireReport(client, auth, key);
  if (!def.detail) throw new AuditHttpError(404, 'This report has no detail view.');
  const ctx = await buildContext(client, auth, def, query);
  return loadDetail(ctx, def, query.subject);
}

export async function loadDetail(ctx: ReportContext, def: ReportDef, subject: string | undefined): Promise<Detail> {
  if (!subject || !/^[0-9a-f-]{36}$/i.test(subject)) throw new AuditHttpError(400, `Choose ${def.subject!.label.toLowerCase()} first.`);
  const found = await def.detail!(ctx, subject);
  // Same answer for "does not exist" and "not in your branches"
  if (!found) throw new AuditHttpError(404, `${def.subject!.label} not found.`);
  return stripDetail(ctx, found);
}

// ---------------------------------------------------------------------------
// What a stored file contains, so access can be checked again later
// ---------------------------------------------------------------------------
export interface ScopeSnapshot {
  scopeAll: boolean;
  paths: string[];
  branchIds: string[] | null;
  money: boolean;
  assetRows: boolean;
}

export const snapshotOf = (ctx: ReportContext, assetRows: boolean): ScopeSnapshot => ({
  scopeAll: ctx.auth.scopeAll,
  paths: ctx.auth.scopeAll ? [] : ctx.auth.scopePaths,
  branchIds: ctx.branchIds,
  money: ctx.money,
  assetRows,
});

/** True while the user could still build the same file themselves. */
export async function stillCovered(client: PoolClient, auth: AuthSessionContext, snap: ScopeSnapshot): Promise<boolean> {
  if (!has(auth, 'report.export')) return false;
  if (snap.money && !canSeeMoney(auth)) return false;
  if (snap.assetRows && !has(auth, 'asset.export')) return false;
  if (auth.scopeAll) return true;
  if (snap.scopeAll || !snap.branchIds) return false;
  if (!snap.paths.every((path) => auth.scopePaths.some((own) => path === own || path.startsWith(`${own}.`)))) return false;
  const visible = (await visibleBranchIds(client, auth)) ?? [];
  return snap.branchIds.every((id) => visible.includes(id));
}

