import { round2, sum } from './engine.js';
import { assetCodeColumn, categoryFilter, words } from './shared.js';
import type { FilterDef, ListDef, Params, ReportContext, ReportDef, Row } from './types.js';

/**
 * Depreciation is calculated here, not read: no depreciation runs have been posted.
 * Full-month convention from the in-service month. Straight line, or double declining balance, never below salvage.
 */
function depreciationBase(ctx: ReportContext, p: Params) {
  return `
    SELECT a.id, a.asset_code, a.name, a.category_id, c.name AS category,
           date_trunc('month', COALESCE(a.in_service_date, a.purchase_date))::date AS start_month,
           a.cost::float8 AS cost,
           COALESCE(a.depreciation_method, s.depreciation_method, c.default_depreciation_method)::text AS method,
           COALESCE(a.useful_life_months, s.useful_life_months, c.default_useful_life_months) AS life,
           LEAST(a.cost, COALESCE(a.salvage_value, a.cost * COALESCE(s.salvage_pct, c.default_salvage_pct, 0) / 100))::float8 AS salvage
      FROM app.assets a
      LEFT JOIN app.categories c ON c.id = a.category_id
      LEFT JOIN app.sub_categories s ON s.id = a.sub_category_id
     WHERE a.company_id = ${p(ctx.auth.companyId)} AND a.is_active AND a.status <> 'disposed' AND a.cost > 0 AND COALESCE(a.in_service_date, a.purchase_date) IS NOT NULL
       AND ${ctx.branch(p, 'a.branch_id')} ${ctx.filters.category ? `AND a.category_id = ${p(ctx.filters.category)}` : ''}`;
}

/** Book value after `n` months in service, as an SQL expression over cost, salvage, method and life. */
const nbv = (n: string) => `
  CASE WHEN ${n} <= 0 THEN 0
       WHEN method = 'none' OR COALESCE(life, 0) <= 0 THEN cost
       WHEN method = 'declining_balance' THEN GREATEST(salvage, cost * power(GREATEST(0, 1 - 2.0 / life)::float8, LEAST(${n}, life)))
       ELSE cost - (cost - salvage) * LEAST(${n}, life)::float8 / life END`;

const monthsBetween = (month: string, start: string) => `((extract(year FROM ${month}) - extract(year FROM ${start})) * 12 + extract(month FROM ${month}) - extract(month FROM ${start}) + 1)::int`;

const NOTE = 'Calculated projection: no depreciation has been posted. Straight line or double declining balance, monthly from the in-service month, stopping at salvage value. Assets already disposed of are not included.';

const scheduleList: ListDef = {
  indexOrder: true,
  title: 'Assets',
  sort: { key: 'asset_code', dir: 'asc' },
  columns: [
    assetCodeColumn,
    { key: 'name', label: 'Name', notNull: true },
    { key: 'category', label: 'Category', sortable: false },
    { key: 'method', label: 'Method', type: 'status', sortable: false },
    { key: 'life', label: 'Life (months)', type: 'int', sortable: false },
    { key: 'in_service', label: 'In service', type: 'date', sortable: false },
    { key: 'cost', label: 'Cost', type: 'money', money: true, sortable: false },
    { key: 'accumulated', label: 'Accumulated', type: 'money', money: true, sortable: false },
    { key: 'book_value', label: 'Book value', type: 'money', money: true, sortable: false },
  ],
  sql: (ctx, p) => {
    const end = p(ctx.period.to);
    const n = monthsBetween(`${end}::date`, 'start_month');
    return `
      SELECT id AS rid, id AS asset_id, asset_code, name, category, ${words('method')} AS method, life, to_char(start_month, 'YYYY-MM') AS in_service,
             cost, round((CASE WHEN ${n} <= 0 THEN 0 ELSE cost - (${nbv(n)}) END)::numeric, 2)::float8 AS accumulated,
             round((CASE WHEN ${n} <= 0 THEN cost ELSE (${nbv(n)}) END)::numeric, 2)::float8 AS book_value
        FROM (${depreciationBase(ctx, p)}) x
       WHERE start_month <= ${end}::date`;
  },
};

const depreciationSchedule: ReportDef = {
  key: 'depreciation_schedule',
  sensitive: true,
  period: 'this_year',
  filters: [categoryFilter],
  list: scheduleList,
  async summary(ctx) {
    if (!ctx.period.from) return { notes: ['Choose a period with a start date to see the schedule.'] };
    // Assets sharing start month, method, life and salvage ratio depreciate identically, so they are summed first
    const rows = await ctx.query((p) => {
      const n = monthsBetween('m.month', 'g.start_month');
      return `
        WITH months AS (
          SELECT generate_series(date_trunc('month', ${p(ctx.period.from)}::date), date_trunc('month', ${p(ctx.period.to)}::date), interval '1 month')::date AS month
        ),
        g AS (
          SELECT start_month, method, life, sum(cost) AS cost, sum(salvage) AS salvage
            FROM (${depreciationBase(ctx, p)}) x
           GROUP BY start_month, method, life, round((salvage / cost)::numeric, 4)
        ),
        v AS (
          SELECT m.month, g.start_month = m.month AS added, g.cost,
                 (${nbv(`(${n} - 1)`)}) AS opening, (CASE WHEN ${n} <= 0 THEN 0 ELSE (${nbv(n)}) END) AS closing
            FROM months m CROSS JOIN g WHERE g.start_month <= m.month
        )
        SELECT to_char(m.month, 'YYYY-MM') AS month,
               round(COALESCE(sum(v.opening), 0)::numeric, 2)::float8 AS opening,
               round(COALESCE(sum(v.cost) FILTER (WHERE v.added), 0)::numeric, 2)::float8 AS additions,
               round(COALESCE(sum(v.opening + CASE WHEN v.added THEN v.cost ELSE 0 END - v.closing), 0)::numeric, 2)::float8 AS depreciation,
               round(COALESCE(sum(v.closing), 0)::numeric, 2)::float8 AS closing
          FROM months m LEFT JOIN v ON v.month = m.month
         GROUP BY m.month ORDER BY m.month`;
    });
    const first = rows[0];
    const last = rows[rows.length - 1];
    const charge = round2(sum(rows, 'depreciation'));
    return {
      notes: [NOTE],
      kpis: [
        { label: 'Opening book value', value: (first?.opening as number) ?? 0, type: 'money', money: true },
        { label: 'Additions', value: round2(sum(rows, 'additions')), type: 'money', money: true },
        { label: 'Depreciation', value: charge, type: 'money', money: true },
        { label: 'Closing book value', value: (last?.closing as number) ?? 0, type: 'money', money: true },
      ],
      charts: [
        { type: 'line', title: `Closing book value · ${ctx.period.label}`, unit: 'money', x: 'month', series: [{ key: 'closing', label: 'Closing book value', money: true }], data: rows },
        { type: 'bar', title: 'Depreciation by month', unit: 'money', x: 'month', series: [{ key: 'depreciation', label: 'Depreciation', money: true }], data: rows },
      ],
      tables: [
        {
          title: 'By month',
          columns: [
            { key: 'month', label: 'Month' },
            { key: 'opening', label: 'Opening', type: 'money', money: true },
            { key: 'additions', label: 'Additions', type: 'money', money: true },
            { key: 'depreciation', label: 'Depreciation', type: 'money', money: true },
            { key: 'closing', label: 'Closing', type: 'money', money: true },
          ],
          rows,
          total: { month: 'Period', opening: first?.opening ?? 0, additions: round2(sum(rows, 'additions')), depreciation: charge, closing: last?.closing ?? 0 },
        },
      ],
    };
  },
};

const costCentreFilter: FilterDef = {
  key: 'costCentre',
  label: 'Cost centre',
  type: 'select',
  options: async (ctx) => ctx.query((p) => `SELECT id AS value, code || ' · ' || name AS label FROM app.cost_centres WHERE company_id = ${p(ctx.auth.companyId)} ORDER BY code`) as never,
};

const glList: ListDef = {
  title: 'Assets',
  sort: { key: 'asset_code', dir: 'asc' },
  columns: [
    assetCodeColumn,
    { key: 'name', label: 'Name', notNull: true },
    { key: 'gl_account', label: 'GL account', sortable: false },
    { key: 'cost_centre', label: 'Cost centre', sortable: false },
    { key: 'branch', label: 'Branch', sortable: false },
    { key: 'cost', label: 'Cost', type: 'money', money: true },
    { key: 'book_value', label: 'Book value', type: 'money', money: true },
  ],
  sql: (ctx, p) => `
    SELECT a.id AS rid, a.id AS asset_id, a.asset_code, a.name, g.code || ' · ' || g.name AS gl_account, cc.code AS cost_centre, b.name AS branch,
           a.cost, a.book_value
      FROM app.assets a
      LEFT JOIN app.branches b ON b.id = a.branch_id
      LEFT JOIN app.gl_accounts g ON g.id = a.gl_account_id
      LEFT JOIN app.cost_centres cc ON cc.id = a.cost_centre_id
     WHERE a.company_id = ${p(ctx.auth.companyId)} AND a.is_active AND a.status <> 'disposed' AND ${ctx.branch(p, 'a.branch_id')}
       ${ctx.filters.costCentre ? `AND a.cost_centre_id = ${p(ctx.filters.costCentre)}` : ''}
       ${ctx.filters.category ? `AND a.category_id = ${p(ctx.filters.category)}` : ''}`,
};

const bookValueByGl: ReportDef = {
  key: 'book_value_by_gl',
  sensitive: true,
  filters: [costCentreFilter, categoryFilter],
  list: glList,
  async summary(ctx) {
    const rows = await ctx.query((p) => `
      SELECT COALESCE(gl_account, 'No GL account') AS gl_account, count(*)::int AS assets, COALESCE(sum(cost), 0)::float8 AS cost,
             COALESCE(sum(book_value), 0)::float8 AS book_value, COALESCE(sum(cost) - sum(book_value), 0)::float8 AS accumulated
        FROM (${glList.sql(ctx, p)}) q GROUP BY 1 ORDER BY 4 DESC`);
    const total = { gl_account: 'Total', assets: sum(rows, 'assets'), cost: round2(sum(rows, 'cost')), accumulated: round2(sum(rows, 'accumulated')), book_value: round2(sum(rows, 'book_value')) };
    return {
      kpis: [
        { label: 'Assets', value: total.assets, type: 'int' },
        { label: 'Cost', value: total.cost, type: 'money', money: true },
        { label: 'Accumulated depreciation', value: total.accumulated, type: 'money', money: true },
        { label: 'Book value', value: total.book_value, type: 'money', money: true },
      ],
      charts: [{ type: 'hbar', title: 'Book value by GL account', unit: 'money', x: 'gl_account', series: [{ key: 'book_value', label: 'Book value', money: true }], data: rows }],
      tables: [
        {
          title: 'By GL account',
          columns: [
            { key: 'gl_account', label: 'GL account' },
            { key: 'assets', label: 'Assets', type: 'int' },
            { key: 'cost', label: 'Cost', type: 'money', money: true },
            { key: 'accumulated', label: 'Accumulated depreciation', type: 'money', money: true },
            { key: 'book_value', label: 'Book value', type: 'money', money: true },
          ],
          rows,
          total,
        },
      ],
    };
  },
};

/** One row per asset added or disposed of in the period */
const movementList: ListDef = {
  title: 'Assets added and disposed',
  sort: { key: 'on_date', dir: 'desc' },
  columns: [
    assetCodeColumn,
    { key: 'name', label: 'Name', notNull: true },
    { key: 'kind', label: 'Change', type: 'status' },
    { key: 'on_date', label: 'Date', type: 'date', notNull: true },
    { key: 'reference', label: 'Disposal' },
    { key: 'cost', label: 'Cost', type: 'money', money: true },
    { key: 'book_value', label: 'Book value', type: 'money', money: true },
    { key: 'sale_value', label: 'Sale value', type: 'money', money: true },
  ],
  // A disposal's sale value is shared equally between its assets
  sql: (ctx, p) => `
    SELECT a.id::text || ':add' AS rid, a.id AS asset_id, a.asset_code, a.name, 'Added' AS kind,
           to_char(COALESCE(a.purchase_date, (a.created_at AT TIME ZONE ${p(ctx.timeZone)})::date), 'YYYY-MM-DD') AS on_date, NULL::text AS reference,
           a.cost::float8 AS cost, a.book_value::float8 AS book_value, NULL::float8 AS sale_value
      FROM app.assets a
     WHERE ${ctx.branch(p, 'a.branch_id')} AND (a.is_active OR a.status = 'disposed')
       AND ${ctx.onDate(p, `COALESCE(a.purchase_date, (a.created_at AT TIME ZONE ${p(ctx.timeZone)})::date)`)}
    UNION ALL
    SELECT d.id::text || ':' || a.id::text, a.id, a.asset_code, a.name, 'Disposed', ${ctx.local(p, 'd.completed_at')}, d.disposal_code,
           a.cost::float8, (d.book_value_total / cardinality(d.asset_ids))::float8, (d.sale_value / cardinality(d.asset_ids))::float8
      FROM app.disposals d
      JOIN app.assets a ON a.id = ANY(d.asset_ids)
     WHERE d.status = 'completed' AND d.completed_at IS NOT NULL AND ${ctx.branch(p, 'a.branch_id')} AND ${ctx.during(p, 'd.completed_at')}`,
};

const additionsDisposals: ReportDef = {
  key: 'additions_disposals',
  sensitive: true,
  period: 'last_12_months',
  list: movementList,
  async summary(ctx) {
    const rows: Row[] = await ctx.query((p) => `
      SELECT left(on_date, 7) AS month,
             count(*) FILTER (WHERE kind = 'Added')::int AS added, COALESCE(sum(cost) FILTER (WHERE kind = 'Added'), 0)::float8 AS added_cost,
             count(*) FILTER (WHERE kind = 'Disposed')::int AS disposed, round(COALESCE(sum(book_value) FILTER (WHERE kind = 'Disposed'), 0)::numeric, 2)::float8 AS disposed_value,
             round(COALESCE(sum(sale_value), 0)::numeric, 2)::float8 AS sale_value
        FROM (${movementList.sql(ctx, p)}) q GROUP BY 1 ORDER BY 1`);
    for (const r of rows) r.gain = round2((r.sale_value as number) - (r.disposed_value as number));
    const total = { month: 'Total', added: sum(rows, 'added'), added_cost: round2(sum(rows, 'added_cost')), disposed: sum(rows, 'disposed'), disposed_value: round2(sum(rows, 'disposed_value')), sale_value: round2(sum(rows, 'sale_value')), gain: round2(sum(rows, 'gain')) };
    return {
      kpis: [
        { label: 'Assets added', value: total.added, type: 'int' },
        { label: 'Cost added', value: total.added_cost, type: 'money', money: true },
        { label: 'Assets disposed', value: total.disposed, type: 'int' },
        { label: 'Gain or loss on disposal', value: total.gain, type: 'money', money: true, tone: total.gain < 0 ? 'danger' : 'success' },
      ],
      charts: [
        {
          type: 'bar',
          title: 'Assets added and disposed by month',
          unit: 'int',
          x: 'month',
          series: [
            { key: 'added', label: 'Added' },
            { key: 'disposed', label: 'Disposed' },
          ],
          data: rows,
        },
      ],
      tables: [
        {
          title: 'By month',
          columns: [
            { key: 'month', label: 'Month' },
            { key: 'added', label: 'Added', type: 'int' },
            { key: 'added_cost', label: 'Cost added', type: 'money', money: true },
            { key: 'disposed', label: 'Disposed', type: 'int' },
            { key: 'disposed_value', label: 'Book value disposed', type: 'money', money: true },
            { key: 'sale_value', label: 'Sale value', type: 'money', money: true },
            { key: 'gain', label: 'Gain or loss', type: 'money', money: true },
          ],
          rows,
          total,
        },
      ],
    };
  },
};

export const financeReports: ReportDef[] = [depreciationSchedule, bookValueByGl, additionsDisposals];
