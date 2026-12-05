import { pct, sum } from './engine.js';
import { assetCodeColumn, assetList, assetWhere, categoryFilter, locationFilter, options, words } from './shared.js';
import type { Column, ListDef, ReportDef } from './types.js';

const UNTAGGED = `a.tag_state NOT IN ('tagged', 'verified')`;

const taggingProgress: ReportDef = {
  key: 'tagging_progress',
  filters: [categoryFilter, locationFilter],
  list: assetList,
  async summary(ctx) {
    const rows = await ctx.query((p) => `
      SELECT b.name AS branch, count(*)::int AS assets,
             count(*) FILTER (WHERE a.tag_state IN ('tagged', 'verified'))::int AS tagged,
             count(*) FILTER (WHERE ${UNTAGGED})::int AS not_tagged,
             count(*) FILTER (WHERE a.tag_state = 'printed')::int AS printed,
             count(*) FILTER (WHERE a.tag_state IN ('not_tagged', 'voided'))::int AS no_label
        FROM app.assets a LEFT JOIN app.branches b ON b.id = a.branch_id
       WHERE ${assetWhere(ctx, p)}
       GROUP BY b.id, b.name ORDER BY b.name`);
    for (const r of rows) r.pct = pct(r.tagged as number, r.assets as number);
    const total = { branch: 'All branches', assets: sum(rows, 'assets'), tagged: sum(rows, 'tagged'), not_tagged: sum(rows, 'not_tagged'), printed: sum(rows, 'printed'), no_label: sum(rows, 'no_label'), pct: pct(sum(rows, 'tagged'), sum(rows, 'assets')) };
    return {
      kpis: [
        { label: 'Assets', value: total.assets, type: 'int' },
        { label: 'Tagged', value: total.tagged, type: 'int', sub: `${total.pct}% of assets`, tone: 'success' },
        { label: 'Not tagged', value: total.not_tagged, type: 'int', sub: `${pct(total.not_tagged, total.assets)}% of assets`, tone: 'warning' },
        { label: 'Label printed, not applied', value: total.printed, type: 'int', sub: 'Part of Not tagged' },
      ],
      notes: ['Tagged + Not tagged = Assets. Not tagged covers assets whose label is printed but not yet applied, and assets with no label.'],
      charts: [
        {
          type: 'stacked',
          title: 'Tagging by branch',
          unit: 'int',
          x: 'branch',
          series: [
            { key: 'tagged', label: 'Tagged' },
            { key: 'printed', label: 'Not tagged · label printed' },
            { key: 'no_label', label: 'Not tagged · no label' },
          ],
          data: rows,
        },
      ],
      tables: [
        {
          title: 'By branch',
          columns: [
            { key: 'branch', label: 'Branch' },
            { key: 'assets', label: 'Assets', type: 'int' },
            { key: 'tagged', label: 'Tagged', type: 'int' },
            { key: 'not_tagged', label: 'Not tagged', type: 'int' },
            { key: 'printed', label: 'of which: label printed', type: 'int' },
            { key: 'no_label', label: 'of which: no label', type: 'int' },
            { key: 'pct', label: 'Tagged %', type: 'pct' },
          ],
          rows,
          total,
        },
      ],
    };
  },
};

const untaggedAssets: ReportDef = {
  key: 'untagged_assets',
  filters: [categoryFilter, locationFilter],
  list: {
    sort: { key: 'asset_code', dir: 'asc' },
    columns: [
      assetCodeColumn,
      { key: 'name', label: 'Name', notNull: true },
      { key: 'category', label: 'Category' },
      { key: 'branch', label: 'Branch' },
      { key: 'location', label: 'Location' },
      { key: 'tag_state', label: 'Tag', type: 'status' },
      { key: 'added_on', label: 'Added on', type: 'date' },
    ],
    sql: (ctx, p) => `
      SELECT a.id AS rid, a.id AS asset_id, a.asset_code, a.name, c.name AS category, b.name AS branch, l.name AS location,
             ${words('a.tag_state')} AS tag_state, ${ctx.local(p, 'a.created_at')} AS added_on
        FROM app.assets a
        LEFT JOIN app.categories c ON c.id = a.category_id
        LEFT JOIN app.branches b ON b.id = a.branch_id
        LEFT JOIN app.locations l ON l.id = a.location_id
       WHERE ${assetWhere(ctx, p)} AND ${UNTAGGED}`,
  },
  async summary(ctx) {
    const [t] = await ctx.query((p) => `
      SELECT count(*)::int AS n, count(*) FILTER (WHERE a.tag_state = 'printed')::int AS printed,
             count(DISTINCT a.location_id)::int AS locations,
             count(*) FILTER (WHERE a.created_at >= now() - interval '30 days')::int AS recent
        FROM app.assets a WHERE ${assetWhere(ctx, p)} AND ${UNTAGGED}`);
    return {
      kpis: [
        { label: 'Without a tag', value: t.n as number, type: 'int', tone: 'warning' },
        { label: 'Label printed, not applied', value: t.printed as number, type: 'int' },
        { label: 'Locations affected', value: t.locations as number, type: 'int' },
        { label: 'Added in last 30 days', value: t.recent as number, type: 'int' },
      ],
    };
  },
};

const replacementList: ListDef = {
  sort: { key: 'replaced_at', dir: 'desc' },
  columns: [
    assetCodeColumn,
    { key: 'name', label: 'Name', notNull: true },
    { key: 'old_epc', label: 'Old EPC' },
    { key: 'new_epc', label: 'New EPC' },
    { key: 'reason', label: 'Reason' },
    { key: 'who', label: 'Replaced by' },
    { key: 'replaced_at', label: 'When', type: 'datetime' },
  ],
  sql: (ctx, p) => `
    SELECT t.id AS rid, a.id AS asset_id, a.asset_code, a.name, t.epc AS old_epc, n.epc AS new_epc, t.end_reason AS reason,
           u.full_name AS who, ${ctx.local(p, 'COALESCE(t.ended_at, n.bound_at, t.created_at)', true)} AS replaced_at
      FROM app.asset_tags t
      JOIN app.assets a ON a.id = t.asset_id
      LEFT JOIN app.asset_tags n ON n.id = t.replaced_by_tag_id
      LEFT JOIN app.users u ON u.id = n.bound_by
     WHERE (t.state = 'replaced' OR t.replaced_by_tag_id IS NOT NULL) AND ${ctx.branch(p, 'a.branch_id')}
       AND ${ctx.during(p, 'COALESCE(t.ended_at, n.bound_at, t.created_at)')}`,
};

const tagReplacements: ReportDef = {
  key: 'tag_replacements',
  period: 'last_12_months',
  list: replacementList,
  async summary(ctx) {
    const [t] = await ctx.query((p) => `SELECT count(*)::int AS n, count(DISTINCT asset_id)::int AS assets FROM (${replacementList.sql(ctx, p)}) q`);
    return { kpis: [{ label: 'Tags replaced', value: t.n as number, type: 'int' }, { label: 'Assets affected', value: t.assets as number, type: 'int' }] };
  },
};

const BATCH_COLUMNS: Column[] = [
  { key: 'batch_code', label: 'Batch', notNull: true, link: { to: '/tags/batches/', id: 'batch_id' } },
  { key: 'created_on', label: 'Printed on', type: 'date' },
  { key: 'status', label: 'Status', type: 'status' },
  { key: 'labels', label: 'Labels', type: 'int', notNull: true },
  { key: 'applied', label: 'Applied', type: 'int', notNull: true },
  { key: 'unapplied', label: 'Not applied', type: 'int', notNull: true },
  { key: 'voided', label: 'Voided', type: 'int', notNull: true },
];

const batchSql: ListDef['sql'] = (ctx, p) => `
  SELECT pb.id AS rid, pb.id AS batch_id, pb.batch_code, ${ctx.local(p, 'pb.created_at')} AS created_on, ${words('pb.status')} AS status,
         count(*)::int AS labels,
         count(*) FILTER (WHERE i.state = 'applied')::int AS applied,
         count(*) FILTER (WHERE i.state = 'printed')::int AS unapplied,
         count(*) FILTER (WHERE i.state = 'voided')::int AS voided
    FROM app.print_batches pb
    JOIN app.print_batch_items i ON i.print_batch_id = pb.id
    JOIN app.assets a ON a.id = i.asset_id
   WHERE ${ctx.branch(p, 'a.branch_id')} AND ${ctx.during(p, 'pb.created_at')}
     ${ctx.filters.batchStatus ? `AND pb.status = ${p(ctx.filters.batchStatus)}::app.print_batch_status` : ''}
   GROUP BY pb.id`;

const voidedLabels: ReportDef = {
  key: 'voided_labels',
  period: 'last_12_months',
  filters: [{ key: 'batchStatus', label: 'Batch status', type: 'select', options: options(['queued', 'Queued'], ['generating', 'Generating'], ['ready', 'Ready'], ['failed', 'Failed'], ['voided', 'Voided']) }],
  list: { title: 'Print batches', columns: BATCH_COLUMNS, sort: { key: 'batch_code', dir: 'desc' }, sql: batchSql },
  async summary(ctx) {
    const rows = await ctx.query((p) => `SELECT * FROM (${batchSql(ctx, p)}) q ORDER BY batch_code DESC`);
    const labels = sum(rows, 'labels');
    return {
      kpis: [
        { label: 'Labels printed', value: labels, type: 'int' },
        { label: 'Applied', value: pct(sum(rows, 'applied'), labels), type: 'pct' },
        { label: 'Not applied yet', value: sum(rows, 'unapplied'), type: 'int', tone: 'warning' },
        { label: 'Voided', value: sum(rows, 'voided'), type: 'int', tone: 'danger' },
      ],
      charts: [
        {
          type: 'stacked',
          title: 'Labels per batch (latest 12)',
          unit: 'int',
          x: 'batch_code',
          series: [
            { key: 'applied', label: 'Applied' },
            { key: 'unapplied', label: 'Not applied' },
            { key: 'voided', label: 'Voided' },
          ],
          data: rows.slice(0, 12).reverse(),
        },
      ],
    };
  },
};

export const taggingReports: ReportDef[] = [taggingProgress, untaggedAssets, tagReplacements, voidedLabels];
