import type { Column, FilterDef, ListDef, Params, ReportContext } from './types.js';

/** Filters, columns and queries used by more than one report. */

export const categoryFilter: FilterDef = {
  key: 'category',
  label: 'Category',
  type: 'select',
  options: async (ctx) => ctx.query((p) => `SELECT id AS value, name AS label FROM app.categories WHERE company_id = ${p(ctx.auth.companyId)} ORDER BY name`) as never,
};

export const locationFilter: FilterDef = {
  key: 'location',
  label: 'Location',
  type: 'select',
  optional: true,
  options: async (ctx) =>
    ctx.query(
      (p) => `SELECT l.id AS value, b.name || ' · ' || l.name AS label FROM app.locations l JOIN app.branches b ON b.id = l.branch_id
               WHERE l.is_active AND l.depth > 0 AND ${ctx.branch(p, 'l.branch_id')} ORDER BY b.name, l.path LIMIT 500`,
    ) as never,
};

export const options = (...pairs: Array<[string, string]>) => pairs.map(([value, label]) => ({ value, label }));

export const ASSET_STATUSES = options(
  ['in_use', 'In use'],
  ['in_store', 'In store'],
  ['checked_out', 'Checked out'],
  ['under_repair', 'Under repair'],
  ['in_transit', 'In transit'],
  ['missing', 'Missing'],
  ['reverted', 'Reverted'],
);

export const TAG_STATES = options(['not_tagged', 'Not tagged'], ['printed', 'Printed'], ['tagged', 'Tagged'], ['verified', 'Verified'], ['voided', 'Voided']);

/** snake_case value as words: "write_off_requested" -> "Write off requested" */
export const words = (column: string) => `initcap(left(replace(${column}::text, '_', ' '), 1)) || substr(replace(${column}::text, '_', ' '), 2)`;

/** Assets still on the books, limited to the branch scope and the common asset filters. */
export function assetWhere(ctx: ReportContext, p: Params, a = 'a'): string {
  // The explicit company condition lets the planner use the (company_id, …) indexes under row security
  const w = [`${a}.company_id = ${p(ctx.auth.companyId)}`, `${a}.is_active`, `${a}.status <> 'disposed'`, ctx.branch(p, `${a}.branch_id`)];
  const f = ctx.filters;
  if (f.category) w.push(`${a}.category_id = ${p(f.category)}`);
  if (f.status) w.push(`${a}.status = ${p(f.status)}`);
  if (f.condition) w.push(`lower(${a}.condition) = lower(${p(f.condition)})`);
  if (f.tagState) w.push(`${a}.tag_state = ${p(f.tagState)}::app.tag_state`);
  if (f.location) w.push(`${a}.location_path <@ (SELECT path FROM app.locations WHERE id = ${p(f.location)})`);
  return w.join(' AND ');
}

const link = { to: '/assets/', id: 'asset_id' };
export const assetCodeColumn: Column = { key: 'asset_code', label: 'Asset', notNull: true, link };

export const ASSET_COLUMNS: Column[] = [
  assetCodeColumn,
  { key: 'name', label: 'Name', notNull: true },
  { key: 'category', label: 'Category', sortable: false },
  { key: 'branch', label: 'Branch', sortable: false },
  { key: 'location', label: 'Location', sortable: false },
  { key: 'custodian', label: 'Custodian', sortable: false },
  { key: 'status', label: 'Status', type: 'status', sortable: false },
  { key: 'condition', label: 'Condition', sortable: false },
  { key: 'tag_state', label: 'Tag', type: 'status', sortable: false },
  { key: 'cost', label: 'Cost', type: 'money', money: true },
  { key: 'book_value', label: 'Book value', type: 'money', money: true },
];

export const assetList: ListDef = {
  title: 'Assets',
  columns: ASSET_COLUMNS,
  sort: { key: 'asset_code', dir: 'asc' },
  sql: (ctx, p) => `
    SELECT a.id AS rid, a.id AS asset_id, a.asset_code, a.name, c.name AS category, b.name AS branch, l.name AS location,
           e.full_name AS custodian, ${words('a.status')} AS status, initcap(a.condition) AS condition,
           ${words('a.tag_state')} AS tag_state, a.cost, a.book_value
      FROM app.assets a
      LEFT JOIN app.categories c ON c.id = a.category_id
      LEFT JOIN app.branches b ON b.id = a.branch_id
      LEFT JOIN app.locations l ON l.id = a.location_id
      LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
     WHERE ${assetWhere(ctx, p)}`,
};
