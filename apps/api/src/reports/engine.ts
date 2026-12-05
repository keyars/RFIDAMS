import type { PoolClient } from 'pg';
import { AuditHttpError } from '../lib/audit-engine.js';
import type { AuthSessionContext } from '../middleware/auth.js';
import { financialYear, resolvePeriod } from './periods.js';
import type { Column, Detail, ListDef, Option, Params, Period, ReportContext, ReportDef, Row, Summary, Table } from './types.js';

export const PAGE_SIZE = 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const canSeeMoney = (auth: AuthSessionContext) => auth.permissions.includes('asset.view_financial');

export function binder() {
  const values: unknown[] = [];
  const p: Params = (value) => {
    values.push(value);
    return `$${values.length}`;
  };
  return { p, values };
}

/** Branches a user may see: all of theirs, including the branches their location scopes sit in. */
export async function visibleBranchIds(client: PoolClient, auth: AuthSessionContext): Promise<string[] | null> {
  if (auth.scopeAll) return null;
  // app.locations is limited by row security to the user's paths
  const rows = (await client.query<{ branch_id: string }>(`SELECT DISTINCT branch_id FROM app.locations`)).rows;
  return Array.from(new Set([...auth.branchIds, ...rows.map((r) => r.branch_id)]));
}

export async function branchOptions(client: PoolClient, auth: AuthSessionContext): Promise<Option[]> {
  const ids = await visibleBranchIds(client, auth);
  return (
    await client.query<Option>(`SELECT id AS value, name AS label FROM app.branches WHERE is_active AND ($1::uuid[] IS NULL OR id = ANY($1::uuid[])) ORDER BY name`, [ids])
  ).rows;
}

/** Builds the context every report query runs in. Rejects anything outside the user's access. */
export async function buildContext(
  client: PoolClient,
  auth: AuthSessionContext,
  def: ReportDef,
  query: Record<string, unknown>,
  opts: { exporting?: boolean } = {},
): Promise<ReportContext> {
  const co = (
    await client.query<{ time_zone: string; base_currency: string; fiscal_year_start_month: number; today: string }>(
      `SELECT time_zone, base_currency, fiscal_year_start_month, to_char(now() AT TIME ZONE time_zone, 'YYYY-MM-DD') AS today FROM app.companies WHERE id = $1`,
      [auth.companyId],
    )
  ).rows[0];
  const money = canSeeMoney(auth);
  const str = (k: string) => (typeof query[k] === 'string' ? (query[k] as string).trim() : '');

  const filters: Record<string, string> = {};
  for (const f of def.filters ?? []) {
    const v = str(f.key) || f.default || '';
    if (!v || v === 'all') continue;
    if (f.money && !money) throw new AuditHttpError(403, 'You do not have access to financial values.');
    const bad = () => new AuditHttpError(400, `Check the ${f.label.toLowerCase()} filter.`);
    if (v.length > 100) throw bad();
    if (Array.isArray(f.options)) {
      if (!f.options.some((o) => o.value === v)) throw bad();
    } else if (f.kind === 'int') {
      if (!/^\d{1,12}$/.test(v)) throw bad();
    } else if (f.kind === 'code') {
      if (!/^[\w .()&/-]{1,100}$/.test(v)) throw bad();
    } else if (!UUID_RE.test(v)) {
      throw bad();
    }
    filters[f.key] = v;
  }

  const allowed = await visibleBranchIds(client, auth);
  const wanted = str('branch');
  let branchIds = allowed;
  if (wanted && wanted !== 'all') {
    if (!UUID_RE.test(wanted)) throw new AuditHttpError(400, 'Check the branch filter.');
    if (allowed && !allowed.includes(wanted)) throw new AuditHttpError(403, 'That branch is outside your scope.');
    branchIds = [wanted];
    filters.branch = wanted;
  }

  const fy = financialYear(co.today, co.fiscal_year_start_month);
  const period = resolvePeriod(str('period') || def.period || 'all', co.today, fy, { from: str('from'), to: str('to') });
  const compare = def.compare ? resolvePeriod(str('compare') || def.compare, co.today, fy, { from: '', to: '' }) : null;
  if (def.period) {
    filters.period = period.key;
    if (period.key === 'custom') Object.assign(filters, { from: period.from!, to: period.to });
  }
  if (compare) filters.compare = compare.key;

  const ctx: ReportContext = {
    client,
    auth,
    timeZone: co.time_zone,
    currency: co.base_currency,
    fiscalStartMonth: co.fiscal_year_start_month,
    today: co.today,
    money,
    filters,
    period,
    compare,
    branchIds,
    exporting: Boolean(opts.exporting),
    branch(p, column) {
      return branchIds === null ? 'TRUE' : `${column} = ANY(${p(branchIds)}::uuid[])`;
    },
    during(p, column, range: Period = period) {
      const to = `${column} < ((${p(range.to)}::date + 1)::timestamp AT TIME ZONE ${p(co.time_zone)})`;
      return range.from ? `(${column} >= (${p(range.from)}::date::timestamp AT TIME ZONE ${p(co.time_zone)}) AND ${to})` : to;
    },
    onDate(p, column, range: Period = period) {
      const to = `${column} <= ${p(range.to)}::date`;
      return range.from ? `(${column} >= ${p(range.from)}::date AND ${to})` : to;
    },
    local(p, column, withTime = false) {
      return `to_char(${column} AT TIME ZONE ${p(co.time_zone)}, '${withTime ? 'YYYY-MM-DD HH24:MI' : 'YYYY-MM-DD'}')`;
    },
    async query<T extends Row = Row>(build: (p: Params) => string) {
      const { p, values } = binder();
      const sql = build(p);
      return (await client.query(sql, values)).rows as T[];
    },
  };
  await def.prepare?.(ctx);
  return ctx;
}

export async function filterOptions(ctx: ReportContext, def: ReportDef) {
  const out: Array<{ key: string; label: string; type: string; options: Option[]; optional: boolean; default: string }> = [];
  for (const f of def.filters ?? []) {
    if (f.money && !ctx.money) continue;
    const options = Array.isArray(f.options) ? f.options : f.options ? await f.options(ctx) : [];
    out.push({ key: f.key, label: f.label, type: f.type, options, optional: Boolean(f.optional), default: f.default ?? 'all' });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Money removal. Applied once here so no report can forget it.
// ---------------------------------------------------------------------------
export function visibleColumns(ctx: ReportContext, columns: Column[]): Column[] {
  return ctx.money ? columns : columns.filter((c) => !c.money);
}

const hiddenKeys = (ctx: ReportContext, columns: Column[]) => (ctx.money ? [] : columns.filter((c) => c.money).map((c) => c.key));

/** Database numerics and dates become the plain numbers and yyyy-mm-dd text the app and files use. */
function plain(row: Row, columns: Column[]): Row {
  for (const c of columns) {
    const v = row[c.key];
    if (v instanceof Date) row[c.key] = `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
    else if (typeof v === 'string' && (c.type === 'money' || c.type === 'num' || c.type === 'pct')) row[c.key] = Number(v);
  }
  return row;
}

function strip(row: Row, keys: string[]): Row {
  if (keys.length === 0) return row;
  const out = { ...row };
  for (const k of keys) delete out[k];
  return out;
}

function stripTable(ctx: ReportContext, t: Table): Table {
  const hidden = hiddenKeys(ctx, t.columns);
  return { ...t, columns: visibleColumns(ctx, t.columns), rows: t.rows.map((r) => strip(r, hidden)), total: t.total && strip(t.total, hidden) };
}

export function stripSummary(ctx: ReportContext, s: Summary): Summary {
  if (ctx.money) return s;
  const moneyKeys = (s.tables ?? []).flatMap((t) => t.columns.filter((c) => c.money).map((c) => c.key));
  return {
    ...s,
    kpis: s.kpis?.filter((k) => !k.money),
    charts: s.charts
      ?.filter((c) => c.unit !== 'money')
      .map((c) => {
        const hidden = [...moneyKeys, ...c.series.filter((x) => x.money).map((x) => x.key)];
        return { ...c, series: c.series.filter((x) => !x.money), data: c.data.map((r) => strip(r, hidden)) };
      })
      .filter((c) => c.series.length > 0),
    tables: s.tables?.map((t) => stripTable(ctx, t)),
  };
}

export function stripDetail(ctx: ReportContext, d: Detail): Detail {
  if (ctx.money) return d;
  return { ...d, facts: d.facts.filter((f) => !f.money), sections: d.sections.map((s) => stripTable(ctx, s)) };
}

// ---------------------------------------------------------------------------
// Lists: keyset paging over the report's own query
// ---------------------------------------------------------------------------
export function sortFor(ctx: ReportContext, list: ListDef, key: string, dir: string) {
  const columns = visibleColumns(ctx, list.columns);
  if (!key) {
    const fallback = columns.find((c) => c.key === list.sort.key) ?? columns[0];
    return { column: fallback, dir: dir === 'asc' || dir === 'desc' ? (dir as 'asc' | 'desc') : list.sort.dir };
  }
  const column = columns.find((c) => c.key === key && c.sortable !== false);
  if (!column) throw new AuditHttpError(400, 'That column cannot be sorted.');
  return { column, dir: dir === 'desc' ? ('desc' as const) : ('asc' as const) };
}

const encodeCursor = (value: string | null, id: string) => Buffer.from(JSON.stringify([value, id])).toString('base64url');

function decodeCursor(cursor: string): [string | null, string] {
  try {
    const [v, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if ((v === null || typeof v === 'string') && typeof id === 'string') return [v, id];
  } catch {
    /* fall through */
  }
  throw new AuditHttpError(400, 'This page link is no longer valid.');
}

export async function listPage(ctx: ReportContext, list: ListDef, opts: { sort: string; dir: string; after: string; limit?: number }) {
  const { column, dir } = sortFor(ctx, list, opts.sort, opts.dir);
  const limit = opts.limit ?? PAGE_SIZE;
  // Row security makes the planner underestimate how many rows match, so on very large lists it would sort them
  // all to return one page. Lists marked `indexOrder` are told to read their index in order instead.
  if (list.indexOrder) await ctx.client.query(`SET LOCAL enable_sort = off`);
  const rows = await ctx.query((p) => {
    const base = list.sql(ctx, p);
    const key = `q."${column.key}"`;
    // The id tie-breaker runs the same way as the sort, so one index can serve both directions
    const op = dir === 'asc' ? '>' : '<';
    let where = 'TRUE';
    if (opts.after) {
      const [value, id] = decodeCursor(opts.after);
      if (value === null) where = `(${key} IS NULL AND q.rid ${op} ${p(id)})`;
      else if (column.notNull) where = `(${key}, q.rid) ${op} (${p(value)}, ${p(id)})`;
      else {
        const v = p(value);
        where = `(${key} ${op} ${v} OR (${key} = ${v} AND q.rid ${op} ${p(id)}) OR ${key} IS NULL)`;
      }
    }
    const order = `${key} ${dir}${column.notNull ? '' : ' NULLS LAST'}, q.rid ${dir}`;
    return `SELECT q.*, ${key}::text AS _k FROM (${base}) q WHERE ${where} ORDER BY ${order} LIMIT ${p(limit + 1)}`;
  });
  if (list.indexOrder) await ctx.client.query(`SET LOCAL enable_sort = on`);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const next = rows.length > limit && last ? encodeCursor(last._k as string | null, String(last.rid)) : null;
  const hidden = [...hiddenKeys(ctx, list.columns), '_k'];
  return { rows: page.map((r) => strip(plain(r, list.columns), hidden)), next, sort: column.key, dir };
}

export async function listCount(ctx: ReportContext, list: ListDef): Promise<number> {
  return (await ctx.query<{ n: number }>((p) => `SELECT count(*)::int AS n FROM (${list.sql(ctx, p)}) q`))[0].n;
}

/** Every row, in batches, through a database cursor so memory stays flat. Must run inside a transaction. */
export async function streamList(ctx: ReportContext, list: ListDef, onRows: (rows: Row[]) => Promise<void>, max = Number.MAX_SAFE_INTEGER) {
  const { column, dir } = sortFor(ctx, list, '', '');
  const { p, values } = binder();
  const sql = `DECLARE report_rows NO SCROLL CURSOR FOR SELECT * FROM (${list.sql(ctx, p)}) q ORDER BY q."${column.key}" ${dir}${column.notNull ? '' : ' NULLS LAST'}, q.rid ${dir}`;
  await ctx.client.query(sql, values);
  const hidden = hiddenKeys(ctx, list.columns);
  let seen = 0;
  for (;;) {
    const batch = (await ctx.client.query(`FETCH 2000 FROM report_rows`)).rows as Row[];
    if (batch.length === 0 || seen >= max) break;
    const rows = batch.slice(0, max - seen).map((r) => strip(plain(r, list.columns), hidden));
    seen += rows.length;
    await onRows(rows);
  }
  await ctx.client.query(`CLOSE report_rows`);
  return seen;
}

/** Sum of the numbers in a column, for total rows. */
export const sum = (rows: Row[], key: string) => rows.reduce((n, r) => n + Number(r[key] ?? 0), 0);
export const pct = (part: number, whole: number) => (whole > 0 ? Math.round((1000 * part) / whole) / 10 : null);
export const round2 = (n: number) => Math.round(n * 100) / 100;
