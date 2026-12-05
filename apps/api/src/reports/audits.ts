import { pct, round2, sum } from './engine.js';
import { assetCodeColumn, categoryFilter, options, words } from './shared.js';
import type { Column, FilterDef, ListDef, Params, Period, ReportContext, ReportDef, Row } from './types.js';

const SESSION_AT = 'COALESCE(s.reviewed_at, s.submitted_at, s.finished_at, s.started_at)';

const planFilter: FilterDef = {
  key: 'plan',
  label: 'Plan',
  type: 'select',
  options: async (ctx) => ctx.query((p) => `SELECT id AS value, plan_code || ' · ' || name AS label FROM app.audit_plans WHERE company_id = ${p(ctx.auth.companyId)} ORDER BY plan_code DESC LIMIT 200`) as never,
};

/** The latest approved audit of each location inside a period. Sessions are limited by row security as well. */
function latestSessions(ctx: ReportContext, p: Params, period: Period) {
  return `
    SELECT DISTINCT ON (s.location_id) s.id, s.location_id, l.branch_id, s.expected_count, s.found_count, s.missing_count
      FROM app.scan_sessions s
      JOIN app.locations l ON l.id = s.location_id
      ${ctx.filters.plan ? `JOIN app.audit_tasks t ON t.id = s.audit_task_id AND t.plan_id = ${p(ctx.filters.plan)}` : ''}
     WHERE s.purpose = 'audit' AND s.status = 'approved' AND ${ctx.branch(p, 'l.branch_id')} AND ${ctx.during(p, SESSION_AT, period)}
     ORDER BY s.location_id, ${SESSION_AT} DESC`;
}

interface Coverage extends Row {
  branch_id: string;
  branch: string;
  holding: number;
  audited: number;
  covered: number;
  expected: number;
  found: number;
  coverage: number | null;
  found_pct: number | null;
  missing_value: number;
}

async function coverageByBranch(ctx: ReportContext, period: Period): Promise<Coverage[]> {
  const category = ctx.filters.category;
  const rows = await ctx.query<Coverage>((p) => `
    WITH s AS (${latestSessions(ctx, p, period)}),
    holding AS (
      SELECT DISTINCT a.branch_id, a.location_id FROM app.assets a
       WHERE a.is_active AND a.status <> 'disposed' AND ${ctx.branch(p, 'a.branch_id')} ${category ? `AND a.category_id = ${p(category)}` : ''}
    ),
    results AS (
      SELECT s.branch_id,
             count(*) FILTER (WHERE r.result IN ('found', 'missing'))::int AS expected,
             count(*) FILTER (WHERE r.result = 'found')::int AS found,
             COALESCE(sum(r.book_value) FILTER (WHERE r.result = 'missing'), 0)::float8 AS missing_value
        FROM s
        JOIN app.audit_results r ON r.session_id = s.id
        ${category ? `JOIN app.assets a ON a.id = r.asset_id AND a.category_id = ${p(category)}` : ''}
       GROUP BY 1
    ),
    counts AS (
      SELECT branch_id, count(*)::int AS audited, sum(expected_count)::int AS expected, sum(found_count)::int AS found FROM s GROUP BY 1
    ),
    locs AS (
      SELECT h.branch_id, count(*)::int AS holding, count(s.location_id)::int AS covered
        FROM holding h LEFT JOIN s ON s.location_id = h.location_id GROUP BY 1
    )
    SELECT b.id AS branch_id, b.name AS branch, COALESCE(l.holding, 0) AS holding, COALESCE(c.audited, 0) AS audited, COALESCE(l.covered, 0) AS covered,
           ${category ? 'COALESCE(r.expected, 0)' : 'COALESCE(c.expected, 0)'} AS expected,
           ${category ? 'COALESCE(r.found, 0)' : 'COALESCE(c.found, 0)'} AS found,
           COALESCE(r.missing_value, 0) AS missing_value
      FROM app.branches b
      LEFT JOIN locs l ON l.branch_id = b.id
      LEFT JOIN counts c ON c.branch_id = b.id
      LEFT JOIN results r ON r.branch_id = b.id
     WHERE ${ctx.branch(p, 'b.id')} AND (l.holding > 0 OR c.audited > 0)
     ORDER BY b.name`);
  for (const r of rows) {
    r.coverage = pct(r.covered, r.holding);
    r.found_pct = pct(r.found, r.expected);
  }
  return rows;
}

const COVERAGE_COLUMNS: Column[] = [
  { key: 'branch', label: 'Branch' },
  { key: 'audited', label: 'Locations audited', type: 'int' },
  { key: 'coverage', label: 'Coverage', type: 'pct' },
  { key: 'expected', label: 'Assets expected', type: 'int' },
  { key: 'found_pct', label: 'Found', type: 'pct' },
  { key: 'missing_value', label: 'Missing value', type: 'money', money: true },
];

const coverageTotal = (rows: Coverage[]) => ({
  branch: 'All branches',
  audited: sum(rows, 'audited'),
  coverage: pct(sum(rows, 'covered'), sum(rows, 'holding')),
  expected: sum(rows, 'expected'),
  found_pct: pct(sum(rows, 'found'), sum(rows, 'expected')),
  missing_value: round2(sum(rows, 'missing_value')),
});

/** Asset-level rows behind the coverage figures */
const resultList = (ctxPeriod: (ctx: ReportContext) => Period): ListDef => ({
  title: 'Asset results',
  sort: { key: 'asset_code', dir: 'asc' },
  columns: [
    assetCodeColumn,
    { key: 'name', label: 'Name', notNull: true },
    { key: 'branch', label: 'Branch' },
    { key: 'location', label: 'Audited location' },
    { key: 'result', label: 'Result', type: 'status' },
    { key: 'book_value', label: 'Book value', type: 'money', money: true },
  ],
  sql: (ctx, p) => `
    WITH s AS (${latestSessions(ctx, p, ctxPeriod(ctx))})
    SELECT r.id AS rid, a.id AS asset_id, a.asset_code, a.name, b.name AS branch, l.name AS location, ${words('r.result')} AS result, r.book_value::float8 AS book_value
      FROM s
      JOIN app.audit_results r ON r.session_id = s.id
      JOIN app.assets a ON a.id = r.asset_id
      JOIN app.branches b ON b.id = s.branch_id
      JOIN app.locations l ON l.id = s.location_id
     WHERE TRUE ${ctx.filters.category ? `AND a.category_id = ${p(ctx.filters.category)}` : ''}`,
});

const auditCoverage: ReportDef = {
  key: 'audit_coverage_by_branch',
  period: 'this_month',
  filters: [categoryFilter, planFilter],
  list: resultList((ctx) => ctx.period),
  async summary(ctx) {
    const rows = await coverageByBranch(ctx, ctx.period);
    const total = coverageTotal(rows);
    return {
      kpis: [
        { label: 'Coverage', value: total.coverage, type: 'pct' },
        { label: 'Found', value: total.found_pct, type: 'pct', tone: 'success' },
        { label: 'Assets expected', value: total.expected, type: 'int' },
        { label: 'Missing value', value: total.missing_value, type: 'money', money: true, tone: 'danger' },
      ],
      charts: [
        {
          type: 'bar',
          title: `Audit coverage and accuracy by branch · ${ctx.period.label}`,
          unit: 'pct',
          x: 'branch',
          series: [
            { key: 'coverage', label: 'Coverage %' },
            { key: 'found_pct', label: 'Found %' },
          ],
          data: rows,
        },
      ],
      tables: [{ title: 'By branch', columns: COVERAGE_COLUMNS, rows, total }],
    };
  },
};

const auditDetail: ReportDef = {
  key: 'audit_detail',
  filters: [{ key: 'result', label: 'Result', type: 'select', options: options(['found', 'Found'], ['missing', 'Missing'], ['misplaced', 'Misplaced'], ['unknown', 'Unknown'], ['found_from_lost', 'Found from lost']) }],
  subject: {
    label: 'Audit session',
    search: async (ctx, term) =>
      (await ctx.query((p) => {
        const like = term ? p(`%${term.replace(/[%_\\]/g, '\\$&')}%`) : null;
        return `SELECT s.id AS value, s.session_code || ' · ' || b.name || ' · ' || l.name || ' · ' || ${ctx.local(p, SESSION_AT)} AS label
                  FROM app.scan_sessions s JOIN app.locations l ON l.id = s.location_id JOIN app.branches b ON b.id = l.branch_id
                 WHERE s.purpose = 'audit' AND s.status IN ('approved', 'submitted', 'rejected') AND ${ctx.branch(p, 'l.branch_id')}
                   ${like ? `AND (s.session_code ILIKE ${like} OR l.name ILIKE ${like} OR b.name ILIKE ${like})` : ''}
                 ORDER BY ${SESSION_AT} DESC LIMIT 20`;
      })) as never,
  },
  async detail(ctx, id) {
    const [s] = await ctx.query((p) => `
      SELECT s.session_code, ${words('s.status')} AS status, l.name AS location, b.name AS branch, ${ctx.local(p, 's.started_at', true)} AS started,
             u.full_name AS counter, d.name AS device, s.expected_count, s.found_count, s.missing_count, s.unknown_count, s.misplaced_count,
             s.found_from_lost_count, s.found_pct::float8 AS found_pct, r.full_name AS reviewer, s.review_comment
        FROM app.scan_sessions s
        JOIN app.locations l ON l.id = s.location_id
        JOIN app.branches b ON b.id = l.branch_id
        LEFT JOIN app.users u ON u.id = s.started_by
        LEFT JOIN app.users r ON r.id = s.reviewed_by
        LEFT JOIN app.devices d ON d.id = s.device_id
       WHERE s.id = ${p(id)} AND s.purpose = 'audit' AND ${ctx.branch(p, 'l.branch_id')}`);
    if (!s) return null;
    const limit = ctx.exporting ? 200_000 : 2000;
    const results = await ctx.query((p) => `
      SELECT a.id AS asset_id, COALESCE(a.asset_code, '—') AS asset_code, a.name, r.epc, ${words('r.result')} AS result,
             ${words('r.action_taken')} AS action, ${words(`COALESCE(r.review_decision, '—')`)} AS decision, r.review_note AS note, r.book_value::float8 AS book_value
        FROM app.audit_results r
        LEFT JOIN app.assets a ON a.id = r.asset_id
       WHERE r.session_id = ${p(id)} ${ctx.filters.result ? `AND r.result = ${p(ctx.filters.result)}::app.audit_result` : ''}
       ORDER BY r.result DESC, a.asset_code NULLS LAST, r.id LIMIT ${p(limit + 1)}`);
    return {
      title: `${s.session_code} · ${s.location}`,
      subtitle: `${s.branch} · ${s.started}`,
      facts: [
        { label: 'Status', value: s.status, type: 'status' },
        { label: 'Counter', value: s.counter },
        { label: 'Handheld', value: s.device },
        { label: 'Reviewed by', value: s.reviewer },
        { label: 'Expected', value: s.expected_count, type: 'int' },
        { label: 'Found', value: s.found_count, type: 'int' },
        { label: 'Missing', value: s.missing_count, type: 'int' },
        { label: 'Misplaced', value: s.misplaced_count, type: 'int' },
        { label: 'Unknown tags', value: s.unknown_count, type: 'int' },
        { label: 'Found from lost', value: s.found_from_lost_count, type: 'int' },
        { label: 'Found %', value: s.found_pct, type: 'pct' },
        { label: 'Review comment', value: s.review_comment },
      ],
      sections: [
        {
          title: 'Results',
          columns: [
            { key: 'asset_code', label: 'Asset', link: { to: '/assets/', id: 'asset_id' } },
            { key: 'name', label: 'Name' },
            { key: 'epc', label: 'EPC' },
            { key: 'result', label: 'Result', type: 'status' },
            { key: 'action', label: 'Action' },
            { key: 'decision', label: 'Review decision' },
            { key: 'note', label: 'Note' },
            { key: 'book_value', label: 'Book value', type: 'money', money: true },
          ],
          rows: results.slice(0, limit),
          truncated: results.length > limit ? limit : undefined,
        },
      ],
    };
  },
};

const changeList: ListDef = {
  title: 'Assets whose result changed',
  sort: { key: 'asset_code', dir: 'asc' },
  columns: [
    assetCodeColumn,
    { key: 'name', label: 'Name', notNull: true },
    { key: 'branch', label: 'Branch' },
    { key: 'result_before', label: 'Compared period', type: 'status' },
    { key: 'result_now', label: 'Selected period', type: 'status' },
  ],
  sql: (ctx, p) => {
    const latest = (period: Period) => `
      SELECT DISTINCT ON (r.asset_id) r.asset_id, r.result
        FROM app.audit_results r JOIN (${latestSessions(ctx, p, period)}) s ON s.id = r.session_id
       WHERE r.asset_id IS NOT NULL ORDER BY r.asset_id, r.created_at DESC`;
    return `
      SELECT a.id AS rid, a.id AS asset_id, a.asset_code, a.name, b.name AS branch, ${words('old.result')} AS result_before, ${words('cur.result')} AS result_now
        FROM (${latest(ctx.period)}) cur
        JOIN (${latest(ctx.compare!)}) old ON old.asset_id = cur.asset_id AND old.result <> cur.result
        JOIN app.assets a ON a.id = cur.asset_id
        LEFT JOIN app.branches b ON b.id = a.branch_id
       WHERE ${ctx.branch(p, 'a.branch_id')} ${ctx.filters.category ? `AND a.category_id = ${p(ctx.filters.category)}` : ''}`;
  },
};

const auditComparison: ReportDef = {
  key: 'audit_comparison',
  period: 'this_month',
  compare: 'last_month',
  filters: [categoryFilter, planFilter],
  list: changeList,
  async summary(ctx) {
    const [now, before] = [await coverageByBranch(ctx, ctx.period), await coverageByBranch(ctx, ctx.compare!)];
    const ids = new Map<string, string>([...now, ...before].map((r) => [r.branch_id, r.branch]));
    const rows = [...ids]
      .map(([id, branch]) => {
        const a = now.find((r) => r.branch_id === id);
        const b = before.find((r) => r.branch_id === id);
        return { branch, found_before: b?.found_pct ?? null, found_now: a?.found_pct ?? null, coverage_before: b?.coverage ?? null, coverage_now: a?.coverage ?? null };
      })
      .sort((a, b) => a.branch.localeCompare(b.branch));
    const [t1, t0] = [coverageTotal(now), coverageTotal(before)];
    const first = ctx.period.label;
    const second = ctx.compare!.label;
    return {
      kpis: [
        { label: `Found · ${first}`, value: t1.found_pct, type: 'pct' },
        { label: `Found · ${second}`, value: t0.found_pct, type: 'pct' },
        { label: `Coverage · ${first}`, value: t1.coverage, type: 'pct' },
        { label: `Coverage · ${second}`, value: t0.coverage, type: 'pct' },
      ],
      charts: [
        {
          type: 'bar',
          title: `Found % by branch · ${first} against ${second}`,
          unit: 'pct',
          x: 'branch',
          series: [
            { key: 'found_before', label: second },
            { key: 'found_now', label: first },
          ],
          data: rows,
        },
      ],
      tables: [
        {
          title: 'By branch',
          columns: [
            { key: 'branch', label: 'Branch' },
            { key: 'coverage_before', label: `Coverage · ${second}`, type: 'pct' },
            { key: 'coverage_now', label: `Coverage · ${first}`, type: 'pct' },
            { key: 'found_before', label: `Found · ${second}`, type: 'pct' },
            { key: 'found_now', label: `Found · ${first}`, type: 'pct' },
          ],
          rows,
          total: { branch: 'All branches', coverage_before: t0.coverage, coverage_now: t1.coverage, found_before: t0.found_pct, found_now: t1.found_pct },
        },
      ],
    };
  },
};

const counterProductivity: ReportDef = {
  key: 'counter_productivity',
  period: 'last_quarter_to_date',
  filters: [
    {
      key: 'device',
      label: 'Handheld',
      type: 'select',
      options: async (ctx) => ctx.query((p) => `SELECT id AS value, name AS label FROM app.devices WHERE ${ctx.branch(p, 'branch_id')} ORDER BY name`) as never,
    },
  ],
  async summary(ctx) {
    const rows = await ctx.query((p) => `
      SELECT u.full_name AS counter, count(*)::int AS sessions,
             count(*) FILTER (WHERE s.status = 'approved')::int AS approved,
             count(*) FILTER (WHERE s.status = 'rejected')::int AS rejected,
             COALESCE(sum(s.tags_read_count), 0)::int AS tags_read,
             COALESCE(sum(s.found_count), 0)::int AS assets,
             round(COALESCE(sum(s.duration_seconds), 0) / 3600.0, 2)::float8 AS hours
        FROM app.scan_sessions s
        JOIN app.locations l ON l.id = s.location_id
        JOIN app.users u ON u.id = s.started_by
       WHERE s.purpose = 'audit' AND s.status <> 'abandoned' AND ${ctx.branch(p, 'l.branch_id')} AND ${ctx.during(p, 's.started_at')}
         ${ctx.filters.device ? `AND s.device_id = ${p(ctx.filters.device)}` : ''}
       GROUP BY u.id, u.full_name ORDER BY 6 DESC, 1`);
    for (const r of rows) r.per_hour = (r.hours as number) > 0 ? Math.round((r.assets as number) / (r.hours as number)) : null;
    const hours = round2(sum(rows, 'hours'));
    return {
      kpis: [
        { label: 'Counters', value: rows.length, type: 'int' },
        { label: 'Sessions', value: sum(rows, 'sessions'), type: 'int' },
        { label: 'Assets counted', value: sum(rows, 'assets'), type: 'int' },
        { label: 'Hours scanning', value: hours, type: 'num' },
      ],
      charts: [{ type: 'hbar', title: 'Assets counted per counter', unit: 'int', x: 'counter', series: [{ key: 'assets', label: 'Assets counted' }], data: rows.slice(0, 20) }],
      tables: [
        {
          title: 'By counter',
          columns: [
            { key: 'counter', label: 'Counter' },
            { key: 'sessions', label: 'Sessions', type: 'int' },
            { key: 'approved', label: 'Approved', type: 'int' },
            { key: 'rejected', label: 'Rejected', type: 'int' },
            { key: 'tags_read', label: 'Tags read', type: 'int' },
            { key: 'assets', label: 'Assets counted', type: 'int' },
            { key: 'hours', label: 'Hours', type: 'num' },
            { key: 'per_hour', label: 'Assets per hour', type: 'int' },
          ],
          rows,
          total: { counter: 'All counters', sessions: sum(rows, 'sessions'), approved: sum(rows, 'approved'), rejected: sum(rows, 'rejected'), tags_read: sum(rows, 'tags_read'), assets: sum(rows, 'assets'), hours, per_hour: hours > 0 ? Math.round(sum(rows, 'assets') / hours) : null },
        },
      ],
    };
  },
};

export const auditReports: ReportDef[] = [auditCoverage, auditDetail, auditComparison, counterProductivity];
