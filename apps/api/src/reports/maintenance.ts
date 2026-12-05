import { round2, sum } from './engine.js';
import { assetCodeColumn, categoryFilter, options, words } from './shared.js';
import type { FilterDef, ListDef, ReportDef } from './types.js';

const vendorFilter: FilterDef = {
  key: 'vendor',
  label: 'Vendor',
  type: 'select',
  options: async (ctx) => ctx.query((p) => `SELECT id AS value, name AS label FROM app.vendors WHERE company_id = ${p(ctx.auth.companyId)} ORDER BY name LIMIT 500`) as never,
};

const KINDS = options(['preventive', 'Preventive'], ['corrective', 'Corrective'], ['calibration', 'Calibration'], ['inspection', 'Inspection'], ['amc_visit', 'AMC visit']);

const dueList: ListDef = {
  indexOrder: true,
  sort: { key: 'next_due', dir: 'asc' },
  columns: [
    { ...assetCodeColumn, sortable: false },
    { key: 'name', label: 'Name', notNull: true, sortable: false },
    { key: 'branch', label: 'Branch', sortable: false },
    { key: 'kind', label: 'Maintenance', sortable: false },
    { key: 'next_due', label: 'Due', type: 'date', notNull: true },
    { key: 'last_done', label: 'Last done', type: 'date', sortable: false },
    { key: 'days_overdue', label: 'Days overdue', type: 'int', sortable: false },
    { key: 'vendor', label: 'Vendor', sortable: false },
  ],
  sql: (ctx, p) => {
    const window = ctx.filters.window ?? '30';
    const upto = window === 'overdue' ? `d.next_due_date < ${p(ctx.today)}::date` : `d.next_due_date <= ${p(ctx.today)}::date + ${p(Number(window))}::int`;
    return `
      SELECT d.id AS rid, a.id AS asset_id, a.asset_code, a.name, b.name AS branch, ${words('s.kind')} AS kind,
             d.next_due_date AS next_due, to_char(d.last_done_date, 'YYYY-MM-DD') AS last_done,
             CASE WHEN d.next_due_date < ${p(ctx.today)}::date THEN ${p(ctx.today)}::date - d.next_due_date END AS days_overdue, v.name AS vendor
        FROM app.maintenance_due d
        JOIN app.maintenance_schedules s ON s.id = d.schedule_id AND s.is_active
        JOIN app.assets a ON a.id = d.asset_id
        LEFT JOIN app.branches b ON b.id = a.branch_id
        LEFT JOIN app.vendors v ON v.id = s.vendor_id
       WHERE d.company_id = ${p(ctx.auth.companyId)} AND ${upto} AND a.is_active AND a.status <> 'disposed' AND ${ctx.branch(p, 'a.branch_id')}
         ${ctx.filters.category ? `AND a.category_id = ${p(ctx.filters.category)}` : ''}
         ${ctx.filters.vendor ? `AND s.vendor_id = ${p(ctx.filters.vendor)}` : ''}`;
  },
};

const maintenanceDue: ReportDef = {
  key: 'maintenance_due',
  filters: [
    { key: 'window', label: 'Window', type: 'select', options: options(['overdue', 'Overdue only'], ['7', 'Due within 7 days'], ['30', 'Due within 30 days'], ['90', 'Due within 90 days']), default: '30' },
    categoryFilter,
    { ...vendorFilter, optional: true },
  ],
  list: dueList,
  async summary(ctx) {
    const [t] = await ctx.query((p) => `
      SELECT count(*)::int AS n, count(days_overdue)::int AS late, COALESCE(max(days_overdue), 0)::int AS worst FROM (${dueList.sql(ctx, p)}) q`);
    return {
      kpis: [
        { label: 'In this window', value: t.n as number, type: 'int' },
        { label: 'Overdue', value: t.late as number, type: 'int', tone: 'danger' },
        { label: 'Still to come', value: (t.n as number) - (t.late as number), type: 'int' },
        { label: 'Longest overdue', value: t.worst as number, type: 'int', sub: 'days' },
      ],
    };
  },
};

const jobList: ListDef = {
  title: 'Service jobs',
  sort: { key: 'performed_on', dir: 'desc' },
  columns: [
    assetCodeColumn,
    { key: 'name', label: 'Name', notNull: true },
    { key: 'category', label: 'Category' },
    { key: 'kind', label: 'Type' },
    { key: 'performed_on', label: 'Done on', type: 'date', notNull: true },
    { key: 'vendor', label: 'Vendor' },
    { key: 'work', label: 'What was done' },
    { key: 'cost', label: 'Cost', type: 'money', money: true },
  ],
  sql: (ctx, p) => `
    SELECT m.id AS rid, a.id AS asset_id, a.asset_code, a.name, c.name AS category, ${words('m.kind')} AS kind,
           to_char(m.performed_on, 'YYYY-MM-DD') AS performed_on, v.name AS vendor, m.what_was_done AS work, m.cost::float8 AS cost
      FROM app.maintenance_logs m
      JOIN app.assets a ON a.id = m.asset_id
      LEFT JOIN app.categories c ON c.id = a.category_id
      LEFT JOIN app.vendors v ON v.id = m.vendor_id
     WHERE m.performed_on IS NOT NULL AND ${ctx.branch(p, 'a.branch_id')} AND ${ctx.onDate(p, 'm.performed_on')}
       ${ctx.filters.vendor ? `AND m.vendor_id = ${p(ctx.filters.vendor)}` : ''}
       ${ctx.filters.kind ? `AND m.kind = ${p(ctx.filters.kind)}::app.maintenance_kind` : ''}
       ${ctx.filters.category ? `AND a.category_id = ${p(ctx.filters.category)}` : ''}`,
};

const serviceCost: ReportDef = {
  key: 'service_cost',
  period: 'last_12_months',
  filters: [{ key: 'kind', label: 'Type', type: 'select', options: KINDS }, vendorFilter, categoryFilter],
  list: jobList,
  async summary(ctx) {
    const months = await ctx.query((p) => `SELECT left(performed_on, 7) AS month, count(*)::int AS jobs, COALESCE(sum(cost), 0)::float8 AS cost FROM (${jobList.sql(ctx, p)}) q GROUP BY 1 ORDER BY 1`);
    const cats = await ctx.query((p) => `SELECT category, count(*)::int AS jobs, COALESCE(sum(cost), 0)::float8 AS cost FROM (${jobList.sql(ctx, p)}) q GROUP BY 1 ORDER BY 2 DESC, 1`);
    const jobs = sum(months, 'jobs');
    const cost = round2(sum(months, 'cost'));
    // Money charts for those who may see cost, job counts for everyone else
    const series = ctx.money ? { key: 'cost', label: 'Cost' } : { key: 'jobs', label: 'Jobs' };
    const unit = ctx.money ? 'money' : 'int';
    const columns = (first: string, label: string) => [
      { key: first, label },
      { key: 'jobs', label: 'Jobs', type: 'int' as const },
      { key: 'cost', label: 'Cost', type: 'money' as const, money: true },
    ];
    return {
      kpis: [
        { label: 'Service jobs', value: jobs, type: 'int' },
        { label: 'Total cost', value: cost, type: 'money', money: true },
        { label: 'Average per job', value: jobs ? round2(cost / jobs) : null, type: 'money', money: true },
      ],
      charts: [
        { type: 'line', title: `${series.label} by month`, unit, x: 'month', series: [series], data: months },
        { type: 'hbar', title: `${series.label} by category`, unit, x: 'category', series: [series], data: cats },
      ],
      tables: [
        { title: 'By month', columns: columns('month', 'Month'), rows: months, total: { month: 'Total', jobs, cost } },
        { title: 'By category', columns: columns('category', 'Category'), rows: cats, total: { category: 'Total', jobs, cost } },
      ],
    };
  },
};

const expiryList: ListDef = {
  sort: { key: 'expires_on', dir: 'asc' },
  columns: [
    assetCodeColumn,
    { key: 'name', label: 'Name', notNull: true },
    { key: 'branch', label: 'Branch', sortable: false },
    { key: 'cover', label: 'What expires', notNull: true },
    { key: 'expires_on', label: 'Expiry date', type: 'date', notNull: true },
    { key: 'days_left', label: 'Days left', type: 'int', notNull: true },
  ],
  sql: (ctx, p) => {
    const window = ctx.filters.window ?? '90';
    const today = p(ctx.today);
    const range = window === 'expired' ? `x.on_date < ${today}::date` : `x.on_date BETWEEN ${today}::date AND ${today}::date + ${p(Number(window))}::int`;
    const type = ctx.filters.type;
    const sources = [
      { type: 'warranty', sql: `SELECT id AS asset_id, 'Warranty' AS cover, warranty_end AS on_date, id::text || ':w' AS rid FROM app.assets WHERE warranty_end IS NOT NULL` },
      { type: 'amc', sql: `SELECT id, 'Maintenance contract', amc_end, id::text || ':a' FROM app.assets WHERE amc_end IS NOT NULL` },
      { type: 'insurance', sql: `SELECT id, 'Insurance', insurance_end, id::text || ':i' FROM app.assets WHERE insurance_end IS NOT NULL` },
      { type: 'document', sql: `SELECT asset_id, COALESCE(caption, initcap(kind::text)), valid_until, id::text || ':d' FROM app.asset_documents WHERE valid_until IS NOT NULL` },
    ].filter((s) => !type || s.type === type);
    // Column names come from the first branch of the union
    const union = sources.map((s) => `SELECT * FROM (${s.sql}) s_${s.type}(asset_id, cover, on_date, rid)`).join(' UNION ALL ');
    return `
      SELECT x.rid, a.id AS asset_id, a.asset_code, a.name, b.name AS branch, x.cover, to_char(x.on_date, 'YYYY-MM-DD') AS expires_on, x.on_date - ${today}::date AS days_left
        FROM (${union}) x
        JOIN app.assets a ON a.id = x.asset_id
        LEFT JOIN app.branches b ON b.id = a.branch_id
       WHERE ${range} AND a.is_active AND a.status <> 'disposed' AND ${ctx.branch(p, 'a.branch_id')}
         ${ctx.filters.category ? `AND a.category_id = ${p(ctx.filters.category)}` : ''}`;
  },
};

const warrantyExpiry: ReportDef = {
  key: 'warranty_expiry',
  filters: [
    { key: 'window', label: 'Window', type: 'select', options: options(['expired', 'Already expired'], ['30', 'Within 30 days'], ['90', 'Within 90 days'], ['180', 'Within 180 days']), default: '90' },
    { key: 'type', label: 'Type', type: 'select', options: options(['warranty', 'Warranty'], ['amc', 'Maintenance contract'], ['insurance', 'Insurance'], ['document', 'Certificates and documents']) },
    categoryFilter,
  ],
  list: expiryList,
  async summary(ctx) {
    const [t] = await ctx.query((p) => `
      SELECT count(*)::int AS n, count(DISTINCT asset_id)::int AS assets, count(*) FILTER (WHERE days_left < 0)::int AS gone,
             count(*) FILTER (WHERE days_left BETWEEN 0 AND 30)::int AS soon
        FROM (${expiryList.sql(ctx, p)}) q`);
    return {
      kpis: [
        { label: 'Expiry dates', value: t.n as number, type: 'int' },
        { label: 'Assets', value: t.assets as number, type: 'int' },
        { label: 'Already expired', value: t.gone as number, type: 'int', tone: 'danger' },
        { label: 'Within 30 days', value: t.soon as number, type: 'int', tone: 'warning' },
      ],
    };
  },
};

export const maintenanceReports: ReportDef[] = [maintenanceDue, serviceCost, warrantyExpiry];
