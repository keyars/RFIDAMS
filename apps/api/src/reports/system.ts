import { deviceStateSql } from '../lib/devices.js';
import { sum } from './engine.js';
import { options, words } from './shared.js';
import type { ListDef, ReportDef } from './types.js';

const handheldUsage: ReportDef = {
  key: 'handheld_usage',
  period: 'last_quarter_to_date',
  async summary(ctx) {
    const rows = await ctx.query((p) => `
      SELECT d.id AS device_id, d.name AS device, b.name AS branch, CASE ${deviceStateSql('d')} WHEN 'pending' THEN 'Waiting for approval' ELSE initcap(${deviceStateSql('d')}) END AS status,
             COALESCE(s.sessions, 0) AS sessions, COALESCE(s.tags_read, 0) AS tags_read,
             ${ctx.local(p, 'd.last_seen_at', true)} AS last_seen, COALESCE(${ctx.local(p, 'd.last_sync_at', true)}, 'No sync yet') AS last_sync,
             d.pending_upload_count AS pending, d.battery_pct::int AS battery, d.app_version
        FROM app.devices d
        LEFT JOIN app.branches b ON b.id = d.branch_id
        LEFT JOIN (
          SELECT device_id, count(*)::int AS sessions, COALESCE(sum(tags_read_count), 0)::int AS tags_read
            FROM app.scan_sessions WHERE ${ctx.during(p, 'started_at')} GROUP BY device_id
        ) s ON s.device_id = d.id
       WHERE ${ctx.branch(p, 'd.branch_id')} AND (d.status <> 'wiped' OR s.sessions > 0)
       ORDER BY sessions DESC, d.name`);
    return {
      kpis: [
        { label: 'Handhelds', value: rows.length, type: 'int' },
        { label: 'Used in this period', value: rows.filter((r) => (r.sessions as number) > 0).length, type: 'int' },
        { label: 'Scan sessions', value: sum(rows, 'sessions'), type: 'int' },
        { label: 'Waiting to upload', value: sum(rows, 'pending'), type: 'int', tone: 'warning' },
      ],
      charts: [{ type: 'hbar', title: 'Scan sessions per handheld', unit: 'int', x: 'device', series: [{ key: 'sessions', label: 'Sessions' }], data: rows.filter((r) => (r.sessions as number) > 0).slice(0, 20) }],
      tables: [
        {
          title: 'By handheld',
          columns: [
            { key: 'device', label: 'Handheld' },
            { key: 'branch', label: 'Branch' },
            { key: 'status', label: 'Status', type: 'status' },
            { key: 'sessions', label: 'Sessions', type: 'int' },
            { key: 'tags_read', label: 'Tags read', type: 'int' },
            { key: 'last_seen', label: 'Last seen', type: 'datetime' },
            { key: 'last_sync', label: 'Last sync', type: 'datetime' },
            { key: 'pending', label: 'Waiting to upload', type: 'int' },
            { key: 'battery', label: 'Battery %', type: 'int' },
            { key: 'app_version', label: 'App version' },
          ],
          rows,
        },
      ],
    };
  },
};

const MODULES = ['assets', 'audits', 'dashboard', 'locations', 'masters', 'missing', 'operations', 'reports', 'settings', 'tags', 'users'];

/** Money written into a log line is blanked for people without financial access. IP and before/after are never selected. */
const AMOUNT = `'\\m(AED|USD|EUR|GBP|SAR|INR|QAR|OMR|KWD|BHD)\\s?[0-9][0-9,]*(\\.[0-9]+)?'`;

const activityList: ListDef = {
  sort: { key: 'at', dir: 'desc' },
  columns: [
    { key: 'at', label: 'When', type: 'datetime', notNull: true },
    { key: 'who', label: 'Who' },
    { key: 'module', label: 'Module' },
    { key: 'action', label: 'Action' },
    { key: 'summary', label: 'Summary', notNull: true },
  ],
  sql: (ctx, p) => `
    SELECT l.id AS rid, ${ctx.local(p, 'l.occurred_at', true)} AS at, COALESCE(u.full_name, d.name, 'System') AS who, ${words('l.module')} AS module,
           l.action, ${ctx.money ? 'l.summary' : `regexp_replace(l.summary, ${AMOUNT}, '(amount hidden)', 'g')`} AS summary
      FROM app.activity_log l
      LEFT JOIN app.users u ON u.id = l.actor_user_id
      LEFT JOIN app.devices d ON d.id = l.actor_device_id
     WHERE ${ctx.during(p, 'l.occurred_at')} AND ${ctx.branchIds === null ? 'TRUE' : `(${ctx.branch(p, 'l.branch_id')} OR (l.branch_id IS NULL AND l.actor_user_id = ${p(ctx.auth.userId)}))`}
       ${ctx.filters.user ? `AND l.actor_user_id = ${p(ctx.filters.user)}` : ''}
       ${ctx.filters.module ? `AND l.module = ${p(ctx.filters.module)}` : ''}`,
};

const userActivity: ReportDef = {
  key: 'user_activity',
  period: 'last_month_to_date',
  sensitive: true,
  filters: [
    { key: 'module', label: 'Module', type: 'select', options: options(...MODULES.map((m): [string, string] => [m, m[0].toUpperCase() + m.slice(1)])) },
    {
      key: 'user',
      label: 'User',
      type: 'select',
      options: async (ctx) => ctx.query((p) => `SELECT id AS value, full_name AS label FROM app.users WHERE company_id = ${p(ctx.auth.companyId)} ORDER BY full_name LIMIT 500`) as never,
    },
  ],
  list: activityList,
  async summary(ctx) {
    const [t] = await ctx.query((p) => `SELECT count(*)::int AS n, count(DISTINCT who)::int AS people, count(DISTINCT module)::int AS modules FROM (${activityList.sql(ctx, p)}) q`);
    return { kpis: [{ label: 'Actions', value: t.n as number, type: 'int' }, { label: 'People and handhelds', value: t.people as number, type: 'int' }, { label: 'Modules', value: t.modules as number, type: 'int' }] };
  },
};

export const systemReports: ReportDef[] = [handheldUsage, userActivity];
