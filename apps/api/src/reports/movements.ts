import { likeTerm } from '../lib/operations-http.js';
import { assetCodeColumn, locationFilter, options, words } from './shared.js';
import type { ListDef, Params, ReportContext, ReportDef } from './types.js';

/** A transfer is visible when either end is a branch in scope. */
function transferScope(ctx: ReportContext, p: Params) {
  const from = ctx.branch(p, 't.from_branch_id');
  const to = ctx.branch(p, 't.to_branch_id');
  if (ctx.filters.direction === 'out') return from;
  if (ctx.filters.direction === 'in') return to;
  return `(${from} OR ${to})`;
}

const transferList: ListDef = {
  sort: { key: 'requested_on', dir: 'desc' },
  columns: [
    { key: 'transfer_code', label: 'Transfer', notNull: true, link: { to: '/operations/transfers/', id: 'rid' } },
    { key: 'from_branch', label: 'From' },
    { key: 'to_branch', label: 'To' },
    { key: 'status', label: 'Status', type: 'status' },
    { key: 'item_count', label: 'Assets', type: 'int', notNull: true },
    { key: 'discrepancies', label: 'Open discrepancies', type: 'int', notNull: true },
    { key: 'requested_on', label: 'Requested', type: 'date' },
    { key: 'dispatched_on', label: 'Dispatched', type: 'date' },
    { key: 'received_on', label: 'Received', type: 'date' },
    { key: 'transit_days', label: 'Days in transit', type: 'int' },
  ],
  sql: (ctx, p) => `
    SELECT t.id AS rid, t.transfer_code, f.name AS from_branch, o.name AS to_branch, ${words('t.status')} AS status,
           t.item_count, t.discrepancy_count AS discrepancies, ${ctx.local(p, 't.created_at')} AS requested_on,
           ${ctx.local(p, 't.dispatched_at')} AS dispatched_on, ${ctx.local(p, 't.received_at')} AS received_on,
           CASE WHEN t.dispatched_at IS NOT NULL AND t.status <> 'cancelled'
                THEN GREATEST(0, floor(extract(epoch FROM COALESCE(t.received_at, now()) - t.dispatched_at) / 86400))::int END AS transit_days
      FROM app.transfers t
      JOIN app.branches f ON f.id = t.from_branch_id
      JOIN app.branches o ON o.id = t.to_branch_id
     WHERE ${transferScope(ctx, p)} AND ${ctx.during(p, 't.created_at')}
       ${ctx.filters.status ? `AND t.status = ${p(ctx.filters.status)}::app.transfer_status` : ''}`,
};

const transfers: ReportDef = {
  key: 'transfers_in_transit',
  period: 'last_12_months',
  filters: [
    { key: 'status', label: 'Status', type: 'select', options: options(['requested', 'Requested'], ['approved', 'Approved'], ['in_transit', 'In transit'], ['received', 'Received'], ['partially_received', 'Partially received'], ['cancelled', 'Cancelled']) },
    { key: 'direction', label: 'Direction', type: 'select', options: options(['out', 'Leaving the branch'], ['in', 'Arriving at the branch']) },
  ],
  list: transferList,
  async summary(ctx) {
    const [t] = await ctx.query((p) => `
      SELECT count(*)::int AS n, count(*) FILTER (WHERE status IN ('In transit', 'Dispatched'))::int AS road,
             COALESCE(sum(item_count) FILTER (WHERE status IN ('In transit', 'Dispatched')), 0)::int AS road_assets,
             COALESCE(sum(discrepancies), 0)::int AS gaps
        FROM (${transferList.sql(ctx, p)}) q`);
    return {
      kpis: [
        { label: 'Transfers', value: t.n as number, type: 'int' },
        { label: 'In transit', value: t.road as number, type: 'int', tone: 'warning' },
        { label: 'Assets on the road', value: t.road_assets as number, type: 'int' },
        { label: 'Open discrepancies', value: t.gaps as number, type: 'int', tone: 'danger' },
      ],
    };
  },
};

const SOURCES = options(['mobile_move', 'Handheld move'], ['audit_move_here', 'Audit move here'], ['transfer_receive', 'Transfer receipt'], ['checkin', 'Check-in'], ['data_correction', 'Record correction'], ['import', 'Import']);

const moveList: ListDef = {
  sort: { key: 'moved_at', dir: 'desc' },
  columns: [
    assetCodeColumn,
    { key: 'name', label: 'Name', notNull: true },
    { key: 'from_location', label: 'From' },
    { key: 'to_location', label: 'To' },
    { key: 'reason', label: 'Reason' },
    { key: 'source', label: 'Source', type: 'status' },
    { key: 'who', label: 'Who' },
    { key: 'moved_at', label: 'When', type: 'datetime' },
  ],
  sql: (ctx, p) => `
    SELECT m.id AS rid, a.id AS asset_id, a.asset_code, a.name, f.name AS from_location, t.name AS to_location,
           ${words('m.reason_code')} AS reason, ${words('m.source')} AS source, u.full_name AS who, ${ctx.local(p, 'm.occurred_at', true)} AS moved_at
      FROM app.movements m
      JOIN app.assets a ON a.id = m.asset_id
      LEFT JOIN app.locations f ON f.id = m.from_location_id
      LEFT JOIN app.locations t ON t.id = m.to_location_id
      LEFT JOIN app.users u ON u.id = m.actor_user_id
     WHERE ${ctx.branch(p, 'a.branch_id')} AND ${ctx.during(p, 'm.occurred_at')}
       ${ctx.filters.source ? `AND m.source = ${p(ctx.filters.source)}::app.movement_source` : ''}
       ${ctx.filters.location ? `AND (f.path <@ (SELECT path FROM app.locations WHERE id = ${p(ctx.filters.location)}) OR t.path <@ (SELECT path FROM app.locations WHERE id = ${p(ctx.filters.location)}))` : ''}`,
};

const locationMoves: ReportDef = {
  key: 'location_moves',
  period: 'last_12_months',
  filters: [{ key: 'source', label: 'Source', type: 'select', options: SOURCES }, locationFilter],
  list: moveList,
  async summary(ctx) {
    const [t] = await ctx.query((p) => `SELECT count(*)::int AS n, count(DISTINCT asset_id)::int AS assets FROM (${moveList.sql(ctx, p)}) q`);
    return { kpis: [{ label: 'Moves', value: t.n as number, type: 'int' }, { label: 'Assets moved', value: t.assets as number, type: 'int' }] };
  },
};

const LATE = `c.checked_in_at IS NULL AND c.status <> 'lost' AND c.due_at < now()`;

const checkoutList: ListDef = {
  sort: { key: 'due_on', dir: 'asc' },
  columns: [
    { key: 'checkout_code', label: 'Check-out', notNull: true },
    assetCodeColumn,
    { key: 'name', label: 'Name', notNull: true },
    { key: 'employee', label: 'Employee' },
    { key: 'branch', label: 'Branch' },
    { key: 'out_on', label: 'Out since', type: 'date' },
    { key: 'due_on', label: 'Due', type: 'date' },
    { key: 'days_overdue', label: 'Days overdue', type: 'int' },
    { key: 'status', label: 'Status', type: 'status' },
  ],
  sql: (ctx, p) => {
    const show = ctx.filters.show ?? 'open';
    const which = show === 'overdue' ? LATE : show === 'returned' ? `c.checked_in_at IS NOT NULL` : show === 'every' ? 'TRUE' : `c.checked_in_at IS NULL AND c.status <> 'lost'`;
    return `
      SELECT c.id AS rid, c.checkout_code, a.id AS asset_id, a.asset_code, a.name, e.employee_code || ' · ' || e.full_name AS employee, b.name AS branch,
             ${ctx.local(p, 'c.checked_out_at')} AS out_on, ${ctx.local(p, 'c.due_at')} AS due_on,
             CASE WHEN ${LATE} THEN GREATEST(1, ceil(extract(epoch FROM now() - c.due_at) / 86400))::int END AS days_overdue,
             CASE WHEN ${LATE} THEN 'Overdue' WHEN c.checked_in_at IS NOT NULL THEN 'Returned' ELSE ${words('c.status')} END AS status
        FROM app.checkouts c
        JOIN app.assets a ON a.id = c.asset_id
        JOIN app.employees e ON e.id = c.employee_id
        LEFT JOIN app.branches b ON b.id = a.branch_id
       WHERE ${which} AND ${ctx.branch(p, 'a.branch_id')}
         ${ctx.filters.employee ? `AND c.employee_id = ${p(ctx.filters.employee)}` : ''}`;
  },
};

const checkouts: ReportDef = {
  key: 'checkouts_overdue',
  filters: [
    { key: 'show', label: 'Show', type: 'select', options: options(['open', 'Out now'], ['overdue', 'Overdue only'], ['returned', 'Returned'], ['every', 'Everything']), default: 'open' },
    {
      key: 'employee',
      label: 'Employee',
      type: 'select',
      optional: true,
      options: async (ctx) =>
        ctx.query(
          (p) => `SELECT id AS value, full_name || ' · ' || employee_code AS label FROM app.employees e
                   WHERE EXISTS (SELECT 1 FROM app.checkouts c JOIN app.assets a ON a.id = c.asset_id WHERE c.employee_id = e.id AND c.checked_in_at IS NULL AND ${ctx.branch(p, 'a.branch_id')})
                   ORDER BY full_name LIMIT 500`,
        ) as never,
    },
  ],
  list: checkoutList,
  async summary(ctx) {
    const [t] = await ctx.query((p) => `
      SELECT count(*)::int AS n, count(DISTINCT employee)::int AS people, count(*) FILTER (WHERE status = 'Overdue')::int AS late,
             COALESCE(max(days_overdue), 0)::int AS worst
        FROM (${checkoutList.sql(ctx, p)}) q`);
    return {
      kpis: [
        { label: 'Check-outs', value: t.n as number, type: 'int' },
        { label: 'Employees', value: t.people as number, type: 'int' },
        { label: 'Overdue', value: t.late as number, type: 'int', tone: 'danger' },
        { label: 'Longest overdue', value: t.worst as number, type: 'int', sub: 'days' },
      ],
    };
  },
};

const employeeClearance: ReportDef = {
  key: 'employee_clearance',
  subject: {
    label: 'Employee',
    search: async (ctx, term) =>
      (await ctx.query((p) => {
        const like = term ? p(likeTerm(term)) : null;
        return `SELECT id AS value, full_name || ' · ' || employee_code AS label FROM app.employees e
                 WHERE ${ctx.branch(p, 'e.branch_id')} ${like ? `AND (full_name ILIKE ${like} OR employee_code ILIKE ${like})` : ''}
                 ORDER BY (SELECT count(*) FROM app.checkouts c WHERE c.employee_id = e.id AND c.checked_in_at IS NULL) DESC, full_name LIMIT 20`;
      })) as never,
  },
  async detail(ctx, id) {
    const [e] = await ctx.query((p) => `
      SELECT e.employee_code, e.full_name, e.job_title, b.name AS branch, l.name AS department, to_char(e.left_on, 'YYYY-MM-DD') AS left_on,
             (SELECT ${words('x.status')} FROM app.employee_clearances x WHERE x.employee_id = e.id ORDER BY x.created_at DESC LIMIT 1) AS clearance,
             (SELECT to_char(x.leaving_on, 'YYYY-MM-DD') FROM app.employee_clearances x WHERE x.employee_id = e.id ORDER BY x.created_at DESC LIMIT 1) AS leaving_on
        FROM app.employees e
        LEFT JOIN app.branches b ON b.id = e.branch_id
        LEFT JOIN app.locations l ON l.id = e.department_location_id
       WHERE e.id = ${p(id)} AND ${ctx.branch(p, 'e.branch_id')}`);
    if (!e) return null;
    const loans = await ctx.query((p) => `
      SELECT a.id AS asset_id, c.checkout_code, a.asset_code, a.name, ${ctx.local(p, 'c.checked_out_at')} AS out_on, ${ctx.local(p, 'c.due_at')} AS due_on,
             CASE WHEN c.due_at < now() THEN 'Overdue' ELSE 'Out' END AS status, a.book_value::float8 AS value
        FROM app.checkouts c JOIN app.assets a ON a.id = c.asset_id
       WHERE c.employee_id = ${p(id)} AND c.checked_in_at IS NULL AND c.status <> 'lost' AND ${ctx.branch(p, 'a.branch_id')}
       ORDER BY c.due_at NULLS LAST, c.id`);
    const limit = ctx.exporting ? 100_000 : 500;
    const held = await ctx.query((p) => `
      SELECT a.id AS asset_id, a.asset_code, a.name, l.name AS location, ${words('a.status')} AS status, a.book_value::float8 AS value
        FROM app.assets a LEFT JOIN app.locations l ON l.id = a.location_id
       WHERE a.custodian_employee_id = ${p(id)} AND a.is_active AND a.status <> 'disposed' AND ${ctx.branch(p, 'a.branch_id')}
       ORDER BY a.asset_code LIMIT ${p(limit + 1)}`);
    const asset = { key: 'asset_code', label: 'Asset', link: { to: '/assets/', id: 'asset_id' } };
    return {
      title: `${e.full_name} · ${e.employee_code}`,
      subtitle: [e.job_title, e.department, e.branch].filter(Boolean).join(' · '),
      facts: [
        { label: 'Open check-outs', value: loans.length, type: 'int' },
        { label: 'Assets in custody', value: held.length > limit ? `${limit}+` : held.length, type: 'int' },
        { label: 'Clearance', value: e.clearance ?? 'Not requested', type: 'status' },
        { label: 'Leaving on', value: e.leaving_on, type: 'date' },
        { label: 'Left on', value: e.left_on, type: 'date' },
        { label: 'Ready to clear', value: loans.length === 0 && held.length === 0 ? 'Yes' : 'No' },
      ],
      sections: [
        {
          title: 'Open check-outs',
          columns: [
            { key: 'checkout_code', label: 'Check-out' },
            asset,
            { key: 'name', label: 'Name' },
            { key: 'out_on', label: 'Out since', type: 'date' },
            { key: 'due_on', label: 'Due', type: 'date' },
            { key: 'status', label: 'Status', type: 'status' },
            { key: 'value', label: 'Book value', type: 'money', money: true },
          ],
          rows: loans,
        },
        {
          title: 'Assets in custody',
          columns: [
            asset,
            { key: 'name', label: 'Name' },
            { key: 'location', label: 'Location' },
            { key: 'status', label: 'Status', type: 'status' },
            { key: 'value', label: 'Book value', type: 'money', money: true },
          ],
          rows: held.slice(0, limit),
          truncated: held.length > limit ? limit : undefined,
        },
      ],
    };
  },
};

export const movementReports: ReportDef[] = [transfers, locationMoves, checkouts, employeeClearance];
