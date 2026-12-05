import { ageBuckets, ageSql, getMissingSettings } from '../lib/missing-engine.js';
import { round2, sum } from './engine.js';
import { assetCodeColumn, categoryFilter, options, words } from './shared.js';
import type { FilterDef, ListDef, Params, ReportContext, ReportDef } from './types.js';

const OPEN = `m.status IN ('missing', 'watching', 'write_off_requested')`;
const DAYS = `GREATEST(0, floor(extract(epoch FROM now() - m.missing_since) / 86400))::int`;

const ageFilter: FilterDef = {
  key: 'age',
  label: 'Age',
  type: 'select',
  options: async (ctx) => ageBuckets((await getMissingSettings(ctx.client)).ageBucketDays).map((b) => ({ value: b.key, label: b.label })),
  kind: 'code',
};

async function agingWhere(ctx: ReportContext) {
  const buckets = ageBuckets((await getMissingSettings(ctx.client)).ageBucketDays);
  const picked = buckets.find((b) => b.key === ctx.filters.age);
  const build = (p: Params) => {
    const w = [OPEN, ctx.branch(p, 'a.branch_id')];
    if (ctx.filters.category) w.push(`a.category_id = ${p(ctx.filters.category)}`);
    if (ctx.filters.minValue) w.push(`m.book_value >= ${p(Number(ctx.filters.minValue))}`);
    return w.join(' AND ');
  };
  return { buckets, picked, build };
}

const agingList: ListDef = {
  title: 'Missing assets',
  sort: { key: 'days', dir: 'desc' },
  columns: [
    assetCodeColumn,
    { key: 'name', label: 'Name', notNull: true },
    { key: 'category', label: 'Category' },
    { key: 'branch', label: 'Branch' },
    { key: 'last_seen', label: 'Last seen at' },
    { key: 'missing_since', label: 'Missing since', type: 'date' },
    { key: 'days', label: 'Days missing', type: 'int', notNull: true },
    { key: 'status', label: 'Status', type: 'status' },
    { key: 'value', label: 'Book value', type: 'money', money: true },
  ],
  // `ctx.filters._age` is the SQL condition of the chosen bucket, set by the prepare step below
  sql: (ctx, p) => `
    SELECT m.id AS rid, a.id AS asset_id, a.asset_code, a.name, c.name AS category, b.name AS branch, l.name AS last_seen,
           ${ctx.local(p, 'm.missing_since')} AS missing_since, ${DAYS} AS days, ${words('m.status')} AS status, m.book_value::float8 AS value
      FROM app.missing_cases m
      JOIN app.assets a ON a.id = m.asset_id
      LEFT JOIN app.categories c ON c.id = a.category_id
      LEFT JOIN app.branches b ON b.id = a.branch_id
      LEFT JOIN app.locations l ON l.id = m.last_seen_location_id
     WHERE ${OPEN} AND ${ctx.branch(p, 'a.branch_id')} AND ${ctx.filters._age ?? 'TRUE'}
       ${ctx.filters.category ? `AND a.category_id = ${p(ctx.filters.category)}` : ''}
       ${ctx.filters.minValue ? `AND m.book_value >= ${p(Number(ctx.filters.minValue))}` : ''}`,
};

const missingAging: ReportDef = {
  key: 'missing_assets_aging',
  filters: [
    ageFilter,
    categoryFilter,
    { key: 'minValue', label: 'Minimum value', type: 'select', money: true, optional: true, options: options(['1000', '1,000 or more'], ['5000', '5,000 or more'], ['20000', '20,000 or more']) },
  ],
  async prepare(ctx) {
    const { picked } = await agingWhere(ctx);
    // Built from the company's numeric bucket limits, never from request text
    if (picked) ctx.filters._age = ageSql('m.missing_since', picked);
  },
  list: agingList,
  async summary(ctx) {
    const { buckets, picked, build } = await agingWhere(ctx);
    const used = picked ? [picked] : buckets;
    const rows = [];
    const [agg] = await ctx.query((p) => `
      SELECT ${used.map((b, i) => `count(*) FILTER (WHERE ${ageSql('m.missing_since', b)})::int AS n${i}, COALESCE(sum(m.book_value) FILTER (WHERE ${ageSql('m.missing_since', b)}), 0)::float8 AS v${i}`).join(', ')},
             COALESCE(max(${DAYS}), 0)::int AS oldest
        FROM app.missing_cases m JOIN app.assets a ON a.id = m.asset_id WHERE ${build(p)}`);
    for (const [i, b] of used.entries()) rows.push({ bucket: b.label, assets: agg[`n${i}`] as number, value: agg[`v${i}`] as number });
    const total = { bucket: 'Total', assets: sum(rows, 'assets'), value: round2(sum(rows, 'value')) };
    return {
      kpis: [
        { label: 'Missing assets', value: total.assets, type: 'int', tone: 'danger' },
        { label: 'Oldest', value: agg.oldest as number, type: 'int', sub: 'days' },
        { label: 'Missing value', value: total.value, type: 'money', money: true, tone: 'danger' },
      ],
      charts: [{ type: 'bar', title: 'Missing assets by age', unit: 'int', x: 'bucket', series: [{ key: 'assets', label: 'Assets' }], data: rows }],
      tables: [
        {
          title: 'By age',
          columns: [
            { key: 'bucket', label: 'Age' },
            { key: 'assets', label: 'Assets', type: 'int' },
            { key: 'value', label: 'Book value', type: 'money', money: true },
          ],
          rows,
          total,
        },
      ],
    };
  },
};

const METHODS = options(['audit_scan', 'Audit scan'], ['lookup_scan', 'Lookup scan'], ['watchlist_hit', 'Watchlist hit'], ['transfer_receive', 'Transfer receipt'], ['manual', 'Manual']);

const recoveredList: ListDef = {
  title: 'Recovered assets',
  sort: { key: 'recovered_at', dir: 'desc' },
  columns: [
    assetCodeColumn,
    { key: 'name', label: 'Name', notNull: true },
    { key: 'branch', label: 'Branch' },
    { key: 'recovered_at', label: 'Recovered', type: 'datetime' },
    { key: 'found_at', label: 'Found at' },
    { key: 'method', label: 'How', type: 'status' },
    { key: 'who', label: 'By' },
    { key: 'days', label: 'Days missing', type: 'int', notNull: true },
    { key: 'value', label: 'Book value', type: 'money', money: true },
  ],
  sql: (ctx, p) => `
    SELECT m.id AS rid, a.id AS asset_id, a.asset_code, a.name, b.name AS branch, ${ctx.local(p, 'm.recovered_at', true)} AS recovered_at,
           l.name AS found_at, ${words('m.recovered_method')} AS method, u.full_name AS who,
           GREATEST(0, floor(extract(epoch FROM m.recovered_at - m.missing_since) / 86400))::int AS days, m.book_value::float8 AS value
      FROM app.missing_cases m
      JOIN app.assets a ON a.id = m.asset_id
      LEFT JOIN app.branches b ON b.id = a.branch_id
      LEFT JOIN app.locations l ON l.id = m.recovered_location_id
      LEFT JOIN app.users u ON u.id = m.recovered_by
     WHERE m.status = 'recovered' AND m.recovered_at IS NOT NULL AND ${ctx.branch(p, 'a.branch_id')} AND ${ctx.during(p, 'm.recovered_at')}
       ${ctx.filters.method ? `AND m.recovered_method = ${p(ctx.filters.method)}::app.recovery_method` : ''}`,
};

const recoveredAssets: ReportDef = {
  key: 'recovered_assets',
  period: 'last_12_months',
  filters: [{ key: 'method', label: 'How it was found', type: 'select', options: METHODS }],
  list: recoveredList,
  async summary(ctx) {
    const rows = await ctx.query((p) => `
      SELECT left(recovered_at, 7) AS month, count(*)::int AS assets, round(avg(days), 1)::float8 AS avg_days, COALESCE(sum(value), 0)::float8 AS value
        FROM (${recoveredList.sql(ctx, p)}) q GROUP BY 1 ORDER BY 1`);
    const n = sum(rows, 'assets');
    return {
      kpis: [
        { label: 'Recovered', value: n, type: 'int', tone: 'success' },
        { label: 'Average days missing', value: n ? round2(rows.reduce((t, r) => t + (r.avg_days as number) * (r.assets as number), 0) / n) : null, type: 'num' },
        { label: 'Value recovered', value: round2(sum(rows, 'value')), type: 'money', money: true },
      ],
      charts: [{ type: 'line', title: 'Recovered assets by month', unit: 'int', x: 'month', series: [{ key: 'assets', label: 'Recovered' }], data: rows }],
      tables: [
        {
          title: 'By month',
          columns: [
            { key: 'month', label: 'Month' },
            { key: 'assets', label: 'Recovered', type: 'int' },
            { key: 'avg_days', label: 'Average days missing', type: 'num' },
            { key: 'value', label: 'Book value', type: 'money', money: true },
          ],
          rows,
        },
      ],
    };
  },
};

const writeOffList: ListDef = {
  sort: { key: 'requested_on', dir: 'desc' },
  columns: [
    { key: 'request', label: 'Request', notNull: true },
    { key: 'branch', label: 'Branch' },
    { key: 'asset_count', label: 'Assets', type: 'int', notNull: true },
    { key: 'asset_codes', label: 'Asset codes' },
    { key: 'reason', label: 'Reason' },
    { key: 'requested_by', label: 'Requested by' },
    { key: 'requested_on', label: 'Requested on', type: 'date' },
    { key: 'approvals', label: 'Approvals' },
    { key: 'status', label: 'Status', type: 'status' },
    { key: 'value', label: 'Book value', type: 'money', money: true },
  ],
  // Only assets inside the branch scope are counted, listed and valued
  sql: (ctx, p) => `
    SELECT d.id AS rid, d.disposal_code AS request, b.name AS branch, x.n AS asset_count, x.codes AS asset_codes,
           COALESCE(v.label, ${words('d.reason_code')}) AS reason, u.full_name AS requested_by, ${ctx.local(p, 'd.created_at')} AS requested_on,
           (SELECT string_agg(COALESCE(r.name, 'Approver') || ': ' || ap.decision, ', ' ORDER BY ap.step)
              FROM app.approvals ap LEFT JOIN app.roles r ON r.id = ap.approver_role_id WHERE ap.entity_type = 'write_off' AND ap.entity_id = d.id) AS approvals,
           ${words('d.status')} AS status,
           (CASE WHEN x.n = cardinality(d.asset_ids) THEN d.book_value_total ELSE x.value END)::float8 AS value
      FROM app.disposals d
      JOIN LATERAL (
        SELECT count(*)::int AS n, string_agg(a.asset_code, ', ' ORDER BY a.asset_code) AS codes, sum(a.book_value) AS value
          FROM app.assets a WHERE a.id = ANY(d.asset_ids) AND ${ctx.branch(p, 'a.branch_id')}
      ) x ON x.n > 0
      LEFT JOIN app.branches b ON b.id = d.branch_id
      LEFT JOIN app.users u ON u.id = d.requested_by
      LEFT JOIN app.lookup_values v ON v.list_type = 'write_off_reason' AND v.code = d.reason_code AND v.company_id = d.company_id
     WHERE d.method = 'write_off' AND ${ctx.during(p, 'd.created_at')}
       ${ctx.filters.status ? `AND d.status = ${p(ctx.filters.status)}::app.disposal_status` : ''}`,
};

const writeOffRegister: ReportDef = {
  key: 'write_off_register',
  period: 'last_12_months',
  filters: [{ key: 'status', label: 'Status', type: 'select', options: options(['pending_approval', 'Waiting approval'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['completed', 'Completed'], ['cancelled', 'Cancelled']) }],
  list: writeOffList,
  async summary(ctx) {
    const [t] = await ctx.query((p) => `
      SELECT count(*)::int AS n, COALESCE(sum(asset_count), 0)::int AS assets,
             count(*) FILTER (WHERE status = 'Pending approval')::int AS waiting,
             COALESCE(sum(value) FILTER (WHERE status IN ('Approved', 'Completed')), 0)::float8 AS value
        FROM (${writeOffList.sql(ctx, p)}) q`);
    return {
      kpis: [
        { label: 'Requests', value: t.n as number, type: 'int' },
        { label: 'Assets', value: t.assets as number, type: 'int' },
        { label: 'Waiting approval', value: t.waiting as number, type: 'int', tone: 'warning' },
        { label: 'Written off value', value: t.value as number, type: 'money', money: true },
      ],
    };
  },
};

export const missingReports: ReportDef[] = [missingAging, recoveredAssets, writeOffRegister];
