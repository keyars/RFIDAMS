import { likeTerm } from '../lib/operations-http.js';
import { pct, round2, sum } from './engine.js';
import { ASSET_STATUSES, assetCodeColumn, assetList, assetWhere, categoryFilter, locationFilter, options, TAG_STATES, words } from './shared.js';
import type { Column, ReportContext, ReportDef, Row } from './types.js';

const assetRegister: ReportDef = {
  key: 'asset_register',
  filters: [
    categoryFilter,
    { key: 'status', label: 'Status', type: 'select', options: ASSET_STATUSES },
    { key: 'condition', label: 'Condition', type: 'select', options: options(['new', 'New'], ['good', 'Good'], ['fair', 'Fair'], ['damaged', 'Damaged']), optional: true },
    { key: 'tagState', label: 'Tag state', type: 'select', options: TAG_STATES, optional: true },
    locationFilter,
  ],
  list: assetList,
  async summary(ctx) {
    const [t] = await ctx.query((p) => `
      SELECT count(*)::int AS n, count(*) FILTER (WHERE a.tag_state IN ('tagged', 'verified'))::int AS tagged,
             count(*) FILTER (WHERE a.status = 'missing')::int AS missing,
             COALESCE(sum(a.cost), 0)::float8 AS cost, COALESCE(sum(a.book_value), 0)::float8 AS book
        FROM app.assets a WHERE ${assetWhere(ctx, p)}`);
    return {
      kpis: [
        { label: 'Assets', value: t.n as number, type: 'int' },
        { label: 'Tagged', value: pct(t.tagged as number, t.n as number), type: 'pct' },
        { label: 'Missing', value: t.missing as number, type: 'int', tone: 'danger' },
        { label: 'Cost', value: t.cost as number, type: 'money', money: true },
        { label: 'Book value', value: t.book as number, type: 'money', money: true },
      ],
    };
  },
};

const assetsByLocation: ReportDef = {
  key: 'assets_by_location',
  filters: [
    { key: 'level', label: 'Group by', type: 'select', options: options(['location', 'Location'], ['branch', 'Branch']), default: 'location' },
    categoryFilter,
    locationFilter,
  ],
  list: assetList,
  async summary(ctx) {
    const byLocation = ctx.filters.level !== 'branch' || Boolean(ctx.filters.location);
    const rows = await ctx.query((p) => `
      SELECT b.name AS branch,
             ${byLocation ? `CASE WHEN l.depth <= 1 THEN 'Branch itself (no room)' ELSE l.name END AS location,
             (SELECT string_agg(u.name, ' / ' ORDER BY u.depth) FROM app.locations u
               WHERE u.company_id = l.company_id AND u.path @> l.path AND u.depth > 1 AND u.id <> l.id) AS within,` : ''}
             count(*)::int AS assets,
             count(*) FILTER (WHERE a.tag_state IN ('tagged', 'verified'))::int AS tagged,
             count(*) FILTER (WHERE a.status = 'missing')::int AS missing,
             COALESCE(sum(a.book_value), 0)::float8 AS value
        FROM app.assets a
        LEFT JOIN app.branches b ON b.id = a.branch_id
        ${byLocation ? 'LEFT JOIN app.locations l ON l.id = a.location_id' : ''}
       WHERE ${assetWhere(ctx, p)}
       GROUP BY ${byLocation ? 'b.name, l.id, l.company_id, l.path, l.name, l.depth' : 'b.id, b.name'}
       ORDER BY assets DESC, 1, 2`);
    for (const r of rows) {
      r.tagged_pct = pct(r.tagged as number, r.assets as number);
      r.label = byLocation ? `${r.location} · ${r.branch}` : r.branch;
    }
    const columns: Column[] = [
      ...(byLocation
        ? [
            { key: 'location', label: 'Location' },
            { key: 'within', label: 'Inside' },
            { key: 'branch', label: 'Branch' },
          ]
        : [{ key: 'branch', label: 'Branch' }]),
      { key: 'assets', label: 'Assets', type: 'int' },
      { key: 'tagged_pct', label: 'Tagged', type: 'pct' },
      { key: 'missing', label: 'Missing', type: 'int' },
      { key: 'value', label: 'Book value', type: 'money', money: true },
    ];
    const total = { [byLocation ? 'location' : 'branch']: 'Total', assets: sum(rows, 'assets'), tagged_pct: pct(sum(rows, 'tagged'), sum(rows, 'assets')), missing: sum(rows, 'missing'), value: round2(sum(rows, 'value')) };
    return {
      kpis: [
        { label: 'Assets', value: total.assets as number, type: 'int' },
        { label: byLocation ? 'Locations' : 'Branches', value: rows.length, type: 'int' },
        { label: 'Missing', value: total.missing as number, type: 'int', tone: 'danger' },
        { label: 'Book value', value: total.value as number, type: 'money', money: true },
      ],
      charts: [{ type: 'hbar', title: byLocation ? 'Locations with the most assets' : 'Assets by branch', unit: 'int', x: 'label', series: [{ key: 'assets', label: 'Assets' }], data: rows.slice(0, 20) }],
      tables: [{ title: `By ${byLocation ? 'location' : 'branch'}`, columns, rows, total }],
    };
  },
};

const assetsByCategory: ReportDef = {
  key: 'assets_by_category',
  filters: [{ key: 'status', label: 'Status', type: 'select', options: ASSET_STATUSES }, categoryFilter, locationFilter],
  list: assetList,
  async summary(ctx) {
    const rows = await ctx.query((p) => `
      SELECT c.name AS category, COALESCE(s.name, '—') AS sub_category, count(*)::int AS assets, COALESCE(sum(a.book_value), 0)::float8 AS value
        FROM app.assets a
        LEFT JOIN app.categories c ON c.id = a.category_id
        LEFT JOIN app.sub_categories s ON s.id = a.sub_category_id
       WHERE ${assetWhere(ctx, p)}
       GROUP BY c.name, s.name ORDER BY c.name, 3 DESC`);
    const all = sum(rows, 'assets');
    for (const r of rows) r.share = pct(r.assets as number, all);
    const byCategory = new Map<string, number>();
    for (const r of rows) byCategory.set(r.category as string, (byCategory.get(r.category as string) ?? 0) + (r.assets as number));
    const data = [...byCategory].map(([category, assets]) => ({ category, assets })).sort((a, b) => b.assets - a.assets);
    // A donut stays readable up to six slices
    const slices = data.length > 6 ? [...data.slice(0, 5), { category: 'Other', assets: data.slice(5).reduce((n, r) => n + r.assets, 0) }] : data;
    return {
      kpis: [
        { label: 'Assets', value: all, type: 'int' },
        { label: 'Categories', value: byCategory.size, type: 'int' },
        { label: 'Book value', value: round2(sum(rows, 'value')), type: 'money', money: true },
      ],
      charts: [{ type: 'donut', title: 'Share of assets by category', unit: 'int', x: 'category', series: [{ key: 'assets', label: 'Assets' }], data: slices }],
      tables: [
        {
          title: 'By category and sub-category',
          columns: [
            { key: 'category', label: 'Category' },
            { key: 'sub_category', label: 'Sub-category' },
            { key: 'assets', label: 'Assets', type: 'int' },
            { key: 'share', label: 'Share', type: 'pct' },
            { key: 'value', label: 'Book value', type: 'money', money: true },
          ],
          rows,
          total: { category: 'Total', sub_category: '', assets: all, share: all ? 100 : null, value: round2(sum(rows, 'value')) },
        },
      ],
    };
  },
};

const custodianSql: NonNullable<ReportDef['list']>['sql'] = (ctx, p) => `
  WITH held AS (
    SELECT a.custodian_employee_id AS id, count(*)::int AS assets, COALESCE(sum(a.book_value), 0)::float8 AS value
      FROM app.assets a WHERE a.custodian_employee_id IS NOT NULL AND ${assetWhere(ctx, p)} GROUP BY 1
  ), loans AS (
    SELECT c.employee_id AS id, count(*)::int AS open, count(*) FILTER (WHERE c.due_at < now())::int AS overdue
      FROM app.checkouts c JOIN app.assets a ON a.id = c.asset_id
     WHERE c.checked_in_at IS NULL AND c.status <> 'lost' AND ${ctx.branch(p, 'a.branch_id')} GROUP BY 1
  )
  SELECT e.id AS rid, e.id AS employee_id, e.employee_code, e.full_name, e.job_title, b.name AS branch,
         COALESCE(h.assets, 0) AS assets, COALESCE(l.open, 0) AS open_checkouts, COALESCE(l.overdue, 0) AS overdue, COALESCE(h.value, 0) AS value
    FROM app.employees e
    LEFT JOIN held h ON h.id = e.id
    LEFT JOIN loans l ON l.id = e.id
    LEFT JOIN app.branches b ON b.id = e.branch_id
   WHERE (h.id IS NOT NULL OR l.id IS NOT NULL)`;

const assetsByCustodian: ReportDef = {
  key: 'assets_by_custodian',
  filters: [categoryFilter],
  list: {
    title: 'Employees',
    sort: { key: 'assets', dir: 'desc' },
    columns: [
      { key: 'employee_code', label: 'Employee', notNull: true, link: { to: '/reports/employee_clearance?subject=', id: 'employee_id' } },
      { key: 'full_name', label: 'Name', notNull: true },
      { key: 'job_title', label: 'Job title' },
      { key: 'branch', label: 'Branch' },
      { key: 'assets', label: 'Assets held', type: 'int', notNull: true },
      { key: 'open_checkouts', label: 'Open check-outs', type: 'int', notNull: true },
      { key: 'overdue', label: 'Overdue', type: 'int', notNull: true },
      { key: 'value', label: 'Book value', type: 'money', money: true, notNull: true },
    ],
    sql: custodianSql,
  },
  async summary(ctx) {
    const [t] = await ctx.query((p) => `SELECT count(*)::int AS people, COALESCE(sum(assets), 0)::int AS assets, COALESCE(sum(overdue), 0)::int AS overdue, COALESCE(sum(value), 0)::float8 AS value FROM (${custodianSql(ctx, p)}) q`);
    return {
      kpis: [
        { label: 'Employees holding items', value: t.people as number, type: 'int' },
        { label: 'Assets held', value: t.assets as number, type: 'int' },
        { label: 'Overdue check-outs', value: t.overdue as number, type: 'int', tone: 'danger' },
        { label: 'Book value held', value: t.value as number, type: 'money', money: true },
      ],
    };
  },
};

/** Only these parts of a history payload are shown; they never hold money. */
const PAYLOAD_KEYS = ['from', 'to', 'method', 'epc', 'request', 'code', 'transfer', 'checkout', 'disposal', 'employee', 'status', 'source', 'reason', 'device', 'note', 'session', 'plan'];

function describe(payload: Record<string, unknown> | null): string {
  if (!payload) return '';
  return PAYLOAD_KEYS.filter((k) => typeof payload[k] === 'string' && payload[k])
    .map((k) => `${k}: ${String(payload[k]).replace(/_/g, ' ')}`)
    .join(' · ');
}

const assetHistory: ReportDef = {
  key: 'asset_history',
  period: 'all',
  subject: {
    label: 'Asset',
    search: async (ctx, term) =>
      (await ctx.query((p) => {
        const like = term ? p(likeTerm(term)) : null;
        return `SELECT a.id AS value, a.asset_code || ' · ' || a.name AS label FROM app.assets a
                 WHERE ${ctx.branch(p, 'a.branch_id')} ${like ? `AND (a.asset_code ILIKE ${like} OR a.name ILIKE ${like} OR a.serial_number ILIKE ${like})` : ''}
                 ORDER BY a.asset_code LIMIT 20`;
      })) as never,
  },
  async detail(ctx: ReportContext, id: string) {
    const [a] = await ctx.query((p) => `
      SELECT a.asset_code, a.name, c.name AS category, b.name AS branch, l.name AS location, e.full_name AS custodian,
             ${words('a.status')} AS status, initcap(a.condition) AS condition, ${words('a.tag_state')} AS tag_state, a.current_epc, a.serial_number,
             a.cost::float8 AS cost, a.book_value::float8 AS book_value
        FROM app.assets a
        LEFT JOIN app.categories c ON c.id = a.category_id
        LEFT JOIN app.branches b ON b.id = a.branch_id
        LEFT JOIN app.locations l ON l.id = a.location_id
        LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
       WHERE a.id = ${p(id)} AND ${ctx.branch(p, 'a.branch_id')}`);
    if (!a) return null;
    const limit = ctx.exporting ? 100_000 : 1000;
    const events = await ctx.query((p) => `
      SELECT ${ctx.local(p, 'h.occurred_at', true)} AS at, ${words('h.event_type')} AS event, h.payload, u.full_name AS who, d.name AS device
        FROM app.asset_history h
        LEFT JOIN app.users u ON u.id = h.actor_user_id
        LEFT JOIN app.devices d ON d.id = h.device_id
       WHERE h.asset_id = ${p(id)} AND ${ctx.during(p, 'h.occurred_at')}
       ORDER BY h.occurred_at DESC, h.id LIMIT ${p(limit + 1)}`);
    const rows: Row[] = events.slice(0, limit).map(({ payload, ...r }) => ({ ...r, details: describe(payload as Record<string, unknown>) }));
    return {
      title: `${a.asset_code} · ${a.name}`,
      subtitle: `${a.category} · ${a.branch} · ${a.location}`,
      facts: [
        { label: 'Status', value: a.status, type: 'status' },
        { label: 'Condition', value: a.condition },
        { label: 'Custodian', value: a.custodian },
        { label: 'Serial number', value: a.serial_number },
        { label: 'Tag', value: a.tag_state },
        { label: 'EPC', value: a.current_epc },
        { label: 'Cost', value: a.cost, type: 'money', money: true },
        { label: 'Book value', value: a.book_value, type: 'money', money: true },
      ],
      sections: [
        {
          title: 'History',
          columns: [
            { key: 'at', label: 'When', type: 'datetime' },
            { key: 'event', label: 'Event' },
            { key: 'details', label: 'Details' },
            { key: 'who', label: 'Who' },
            { key: 'device', label: 'Handheld' },
          ],
          rows,
          truncated: events.length > limit ? limit : undefined,
        },
      ],
    };
  },
};

export const registerReports: ReportDef[] = [assetRegister, assetsByLocation, assetsByCategory, assetsByCustodian, assetHistory];
