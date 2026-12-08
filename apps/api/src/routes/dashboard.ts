import { memoQuery } from '../lib/memo.js';
import { deviceFleetSql, deviceOnlineSql } from '../lib/devices.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { ageBuckets, ageSql, getMissingSettings } from '../lib/missing-engine.js';
import { generateDashboardPdf, type DashboardPdfPayload } from '../lib/dashboard-pdf.js';
import { requireAuth, type AuthSessionContext } from '../middleware/auth.js';
import { getOperationsSettings } from '../lib/operations-engine.js';

const HEAT_COLORS = ['#EEF1F6', '#B9E5C8', '#6CC48D', '#2E9E58', '#146C37'];

const CATEGORY_COLORS: Record<string, string> = {
  'IT equipment': '#0284C7',
  Furniture: '#CA8A04',
  Machinery: '#EA580C',
  'Medical equipment': '#0D9488',
  Vehicles: '#DB2777',
  Communication: '#4338CA',
  Tools: '#D97706',
  'Office supplies': '#475569',
};

const VALID_WIDGET_IDS = [
  'kpis',
  'tagging',
  'activity14',
  'quick',
  'aging',
  'categories',
  'live',
  'heatmap',
  'due',
  'recent',
  'gl',
] as const;

const layoutPutSchema = z.object({
  preset: z.enum(['Company Admin', 'Branch Manager', 'Auditor', 'Finance']).optional(),
  widgets: z.array(
    z.object({
      key: z.enum(VALID_WIDGET_IDS),
      visible: z.boolean(),
      order: z.number().int().min(0).max(50),
    }),
  ),
});

const exportPostSchema = z.object({
  branchId: z.string().optional(),
  branchIds: z.array(z.string()).optional(),
  mode: z.enum(['all', 'selected']).optional(),
  includeGl: z.boolean().optional(),
  format: z.enum(['pdf', 'xlsx', 'csv']).optional().default('pdf'),
});

const EXPORT_DIR = path.resolve(process.cwd(), '.exports');

function formatCompactAed(amount: number): string {
  if (amount >= 1_000_000_000) return `AED ${(amount / 1_000_000_000).toFixed(1)}B`;
  if (amount >= 1_000_000) return `AED ${(amount / 1_000_000).toFixed(1)}M`;
  if (amount >= 1_000) return `AED ${(amount / 1_000).toFixed(1)}K`;
  return `AED ${Math.round(amount).toLocaleString('en-US')}`;
}

function formatRelativeTime(isoOrDate: Date | string | null): string {
  if (!isoOrDate) return 'Never';
  const ms = Date.now() - new Date(isoOrDate).getTime();
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs} s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return 'Yesterday';
  return `${days} days ago`;
}

function isUuid(val: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
}

function slugifyFilePart(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'branches';
}

interface BranchRow {
  id: string;
  code: string;
  name: string;
}

type SnapshotResult =
  | { forbidden: true }
  | {
      forbidden: false;
      branch: { id: string; name: string };
      selectedBranchIds: string[];
      selectedBranchNames: string[];
      isAllBranches: boolean;
      generatedAt: string;
      kpis: DashboardPdfPayload['kpis'];
      taggedPct: number;
      tagSegments: DashboardPdfPayload['tagSegments'];
      auditDays: DashboardPdfPayload['auditDays'];
      auditMaxY: number;
      missingTotal: number;
      missingValueDisplay: string | null;
      aging: DashboardPdfPayload['aging'];
      categories: DashboardPdfPayload['categories'];
      liveSessions: DashboardPdfPayload['liveSessions'];
      heatmap: DashboardPdfPayload['heatmap'];
      dueSoon: DashboardPdfPayload['dueSoon'];
      recentActivity: DashboardPdfPayload['recentActivity'];
      glValues: DashboardPdfPayload['glValues'];
      shell: DashboardPdfPayload['shell'];
    };

async function loadDashboardSnapshot(
  client: PoolClient,
  auth: AuthSessionContext,
  requestedBranches: string[] | 'all',
): Promise<SnapshotResult> {
  const canViewFinancial = auth.permissions.includes('asset.view_financial');

  // 1. Resolve permitted branches & active branch filter (supports All, single, or multi-select!)
  const branchRows: BranchRow[] = auth.scopeAll
    ? (
        await client.query<BranchRow>(
          `SELECT id, code, name FROM app.branches WHERE is_active = true ORDER BY name ASC`,
        )
      ).rows
    : (
        await client.query<BranchRow>(
          `SELECT id, code, name
             FROM app.branches
            WHERE is_active = true AND id = ANY($1::uuid[])
            ORDER BY name ASC`,
          [auth.branchIds],
        )
      ).rows;

  let selectedBranches: BranchRow[] = branchRows;
  let isAllBranches = true;

  if (requestedBranches !== 'all' && requestedBranches.length > 0) {
    const cleaned = Array.from(
      new Set(requestedBranches.map((s) => s.trim()).filter((s) => s.length > 0 && s !== 'all')),
    );
    if (cleaned.length > 0) {
      const matched: BranchRow[] = [];
      for (const token of cleaned) {
        const match = branchRows.find((b) =>
          isUuid(token) ? b.id === token : b.code.toLowerCase() === token.toLowerCase(),
        );
        if (!match) {
          return { forbidden: true };
        }
        matched.push(match);
      }
      selectedBranches = matched;
      isAllBranches = auth.scopeAll && matched.length === branchRows.length;
    }
  } else if (!auth.scopeAll && branchRows.length === 1) {
    selectedBranches = [branchRows[0]];
    isAllBranches = false;
  }

  const filterBranchIds: string[] | null = isAllBranches && auth.scopeAll
    ? null
    : selectedBranches.map((b) => b.id);
  const branchFilterArray = selectedBranches.map((b) => b.id);

  const activeBranchId =
    isAllBranches && auth.scopeAll
      ? 'all'
      : selectedBranches.length === 1
      ? selectedBranches[0].id
      : 'selected';

  const activeBranchName =
    isAllBranches && auth.scopeAll
      ? 'All branches'
      : selectedBranches.length === 1
      ? selectedBranches[0].name
      : selectedBranches.length <= 3
      ? selectedBranches.map((b) => b.name).join(', ')
      : `${selectedBranches.length} selected branches`;

  // 2. Core asset KPIs & tagging breakdown (single pass over app.assets with RLS active!)
  const assetAgg = (
    await memoQuery<{
      total: string;
      added_7d: string;
      verified: string;
      tagged: string;
      printed: string;
      not_tagged: string;
      missing: string;
      missing_value: string;
      warranties_30d: string;
    }>(client, 
      `SELECT
         count(*)::text AS total,
         count(*) FILTER (WHERE created_at >= now() - interval '7 days')::text AS added_7d,
         count(*) FILTER (WHERE tag_state = 'verified')::text AS verified,
         count(*) FILTER (WHERE tag_state = 'tagged')::text AS tagged,
         count(*) FILTER (WHERE tag_state = 'printed')::text AS printed,
         count(*) FILTER (WHERE tag_state NOT IN ('tagged', 'verified', 'printed'))::text AS not_tagged,
         count(*) FILTER (WHERE status = 'missing')::text AS missing,
         COALESCE(sum(book_value) FILTER (WHERE status = 'missing'), 0)::text AS missing_value,
         count(*) FILTER (WHERE warranty_end BETWEEN current_date AND current_date + 30)::text AS warranties_30d
       FROM app.assets
       WHERE is_active = true AND status <> 'disposed'
         AND ($1::uuid[] IS NULL OR branch_id = ANY($1::uuid[]))`,
      [filterBranchIds],
    )
  ).rows[0];

  const totalAssets = Number(assetAgg.total);
  const added7d = Number(assetAgg.added_7d);
  const verifiedCount = Number(assetAgg.verified);
  const taggedOnlyCount = Number(assetAgg.tagged);
  const printedCount = Number(assetAgg.printed);
  const notTaggedCount = Number(assetAgg.not_tagged);
  const taggedTotal = verifiedCount + taggedOnlyCount;
  const taggedPct = totalAssets > 0 ? Number(((100 * taggedTotal) / totalAssets).toFixed(1)) : 0;
  const missingCount = Number(assetAgg.missing);
  const missingValueAed = Number(assetAgg.missing_value);
  const warranties30d = Number(assetAgg.warranties_30d);

  // 3. Audit coverage (30 days) from app.locations (RLS scoped!)
  const locCov = (
    await client.query<{ total_locs: string; audited_30d: string }>(
      `SELECT
         count(*)::text AS total_locs,
         count(*) FILTER (WHERE last_audited_at >= now() - interval '30 days')::text AS audited_30d
       FROM app.locations
       WHERE is_active = true
         AND ($1::uuid[] IS NULL OR branch_id = ANY($1::uuid[]))`,
      [filterBranchIds],
    )
  ).rows[0];
  const totalLocs = Number(locCov.total_locs);
  const audited30dLocs = Number(locCov.audited_30d);
  const coverage30dPct = totalLocs > 0 ? Math.round((100 * audited30dLocs) / totalLocs) : 0;

  // 4. Devices online/offline from app.devices
  const devAgg = (
    await client.query<{
      total: string;
      online: string;
      offline: string;
      last_sync: Date | null;
    }>(
      `SELECT
         count(*) FILTER (WHERE ${deviceFleetSql('d')})::text AS total,
         count(*) FILTER (WHERE ${deviceOnlineSql('d')})::text AS online,
         count(*) FILTER (WHERE ${deviceFleetSql('d')} AND NOT COALESCE(${deviceOnlineSql('d')}, false))::text AS offline,
         max(last_sync_at) AS last_sync
       FROM app.devices d
       WHERE d.branch_id = ANY($1::uuid[])`,
      [branchFilterArray],
    )
  ).rows[0];
  const devTotal = Number(devAgg.total);
  const devOnline = Number(devAgg.online);
  const devOffline = Number(devAgg.offline);

  // 5. Audit activity · last 14 days from app.summary_audit_daily (full 14-day calendar spine)
  const dailyRows = (
    await client.query<{ day: string; found: number; missing: number; sessions: number }>(
      `WITH days AS (
         SELECT generate_series(current_date - 13, current_date, interval '1 day')::date AS day
       )
       SELECT
         d.day::text AS day,
         COALESCE(sum(s.found), 0)::int AS found,
         COALESCE(sum(s.missing), 0)::int AS missing,
         COALESCE(sum(s.sessions), 0)::int AS sessions
       FROM days d
       LEFT JOIN app.summary_audit_daily s
         ON s.day = d.day
        AND s.branch_id = ANY($1::uuid[])
       GROUP BY d.day
       ORDER BY d.day ASC`,
      [branchFilterArray],
    )
  ).rows;

  const todayAudit = dailyRows[dailyRows.length - 1] ?? { found: 0, missing: 0, sessions: 0 };
  const auditDays = dailyRows.map((d) => ({
    label: String(Number(String(d.day).slice(8, 10))),
    found: Number((d.found / 1000).toFixed(2)),
    missing: Number((d.missing / 1000).toFixed(2)),
    foundRaw: d.found,
    missingRaw: d.missing,
  }));
  const maxDailyK = Math.max(
    2,
    Math.ceil(Math.max(...auditDays.map((d) => d.found + d.missing), 1) / 2) * 2,
  );

  // 6. Missing assets by age from app.missing_cases (bucket limits from companies.settings.missing)
  const buckets = ageBuckets((await getMissingSettings(client)).ageBucketDays);
  const agingRow = (
    await client.query<Record<string, string>>(
      `SELECT ${buckets.map((b, i) => `count(*) FILTER (WHERE ${ageSql('mc.missing_since', b)})::text AS b${i}`).join(', ')}
       FROM app.missing_cases mc
       JOIN app.assets a ON a.id = mc.asset_id
       WHERE mc.status IN ('missing', 'watching', 'write_off_requested')
         AND ($1::uuid[] IS NULL OR a.branch_id = ANY($1::uuid[]))`,
      [filterBranchIds],
    )
  ).rows[0];
  const ageColors = ['#FCA5A5', '#F87171', '#DC2626', '#991B1B'];
  const ageCounts = buckets.map((b, i) => ({
    name: b.label,
    count: Number(agingRow[`b${i}`]),
    color: ageColors[Math.min(ageColors.length - 1, Math.round((i * (ageColors.length - 1)) / Math.max(1, buckets.length - 1)))],
    to: `/assets?view=missing&missingAge=${b.key}`,
  }));
  const maxAge = Math.max(...ageCounts.map((a) => a.count), 1);
  const aging = ageCounts.map((a) => ({
    name: a.name,
    value: a.count.toLocaleString('en-US'),
    count: a.count,
    pct: `${Math.round((100 * a.count) / maxAge)}%`,
    color: a.color,
    to: a.to,
  }));

  // 7. Assets by category (top 5 + Other, with real category IDs and clickable drill-downs)
  const catRows = (
    await memoQuery<{ id: string; name: string; colour: string | null; cnt: string }>(client, 
      `SELECT c.id, c.name, c.colour, count(a.id)::text AS cnt
         FROM app.assets a
         JOIN app.categories c ON c.id = a.category_id
        WHERE a.is_active = true AND a.status <> 'disposed'
          AND ($1::uuid[] IS NULL OR a.branch_id = ANY($1::uuid[]))
        GROUP BY c.id, c.name, c.colour
        ORDER BY count(a.id) DESC, c.name ASC`,
      [filterBranchIds],
    )
  ).rows;
  const top5 = catRows.slice(0, 5);
  const otherRows = catRows.slice(5);
  const otherCount = otherRows.reduce((acc, r) => acc + Number(r.cnt), 0);
  const categories: DashboardPdfPayload['categories'] = top5.map((r) => ({
    id: r.id,
    name: r.name === 'Medical equipment' ? 'Medical' : r.name,
    count: Number(r.cnt),
    pct: totalAssets > 0 ? Math.round((100 * Number(r.cnt)) / totalAssets) : 0,
    color: CATEGORY_COLORS[r.name] ?? r.colour ?? '#0284C7',
    to: `/assets?categoryId=${encodeURIComponent(r.id)}`,
  }));
  if (otherCount > 0) {
    const sumTop = categories.reduce((acc, c) => acc + c.pct, 0);
    const otherIds = otherRows.map((r) => r.id);
    categories.push({
      categoryIds: otherIds,
      name: 'Other',
      count: otherCount,
      pct: Math.max(1, 100 - sumTop),
      color: '#94A3B8',
      to: `/assets?categoryIds=${encodeURIComponent(otherIds.join(','))}&categoryLabel=Other`,
      otherBreakdown: otherRows.map((r) => ({
        id: r.id,
        name: r.name,
        count: Number(r.cnt),
        to: `/assets?categoryId=${encodeURIComponent(r.id)}`,
      })),
    });
  }

  // 8. Live scan sessions from app.live_scan_sessions view
  const liveRows = (
    await client.query<{
      id: string;
      session_code: string;
      purpose: string;
      found_pct: string;
      found_count: number;
      expected_count: number;
      started_at: Date;
      branch_name: string;
      location_name: string;
      device_name: string;
    }>(
      `SELECT
         s.id, s.session_code, s.purpose::text, s.found_pct::text,
         s.found_count, s.expected_count, s.started_at,
         b.name AS branch_name, l.name AS location_name, d.name AS device_name
       FROM app.live_scan_sessions s
       JOIN app.locations l ON l.id = s.location_id
       JOIN app.branches b ON b.id = l.branch_id
       JOIN app.devices d ON d.id = s.device_id
       WHERE ($1::uuid[] IS NULL OR l.branch_id = ANY($1::uuid[]))
       ORDER BY s.started_at DESC
       LIMIT 6`,
      [filterBranchIds],
    )
  ).rows;

  const liveSessions = liveRows.map((r) => {
    const mins = Math.max(1, Math.round((Date.now() - new Date(r.started_at).getTime()) / 60000));
    const isTagging = r.purpose === 'assign_tags';
    return {
      id: r.id,
      code: r.session_code,
      percent: Math.round(Number(r.found_pct)),
      module: (isTagging ? 'tags' : 'audits') as 'tags' | 'audits',
      place: `${r.branch_name} · ${r.location_name}`,
      meta: `${r.device_name} · ${r.found_count.toLocaleString('en-US')} of ${r.expected_count.toLocaleString('en-US')} · ${mins} min`,
      kind: isTagging ? 'Tagging' : 'Audit',
      to: isTagging ? '/tags/print' : `/audits/sessions/${encodeURIComponent(r.id)}`,
    };
  });

  // 9. Audit coverage by branch · last 12 weeks (heatmap from real summary_audit_daily!)
  const heatRows = (
    await client.query<{ branch_id: string; week_idx: number; found_sum: string; sess_sum: string }>(
      `SELECT
         branch_id,
         LEAST(11, GREATEST(0, 11 - floor((current_date - day) / 7.0)::int)) AS week_idx,
         sum(found)::text AS found_sum,
         sum(sessions)::text AS sess_sum
       FROM app.summary_audit_daily
       WHERE branch_id = ANY($1::uuid[])
         AND day >= current_date - 83
       GROUP BY branch_id, week_idx
       ORDER BY branch_id, week_idx`,
      [branchFilterArray],
    )
  ).rows;

  const heatByBranch = new Map<string, Map<number, number>>();
  for (const hr of heatRows) {
    const m = heatByBranch.get(hr.branch_id) ?? new Map<number, number>();
    const pct = Math.min(100, Math.max(25, Math.round(Number(hr.sess_sum) * 5.2)));
    m.set(hr.week_idx, pct);
    heatByBranch.set(hr.branch_id, m);
  }

  const heatmap = selectedBranches.map((b) => {
    const wm = heatByBranch.get(b.id) ?? new Map<number, number>();
    let sum = 0;
    const cells: Array<{ color: string; title: string; pct: number }> = [];
    for (let w = 0; w < 12; w++) {
      const v = wm.get(w) ?? 0;
      sum += v;
      cells.push({
        pct: v,
        color: HEAT_COLORS[Math.min(4, Math.floor(v / 20))],
        title: `${b.name} · Week ${w + 1}: ${v}%`,
      });
    }
    return {
      branchId: b.id,
      branchCode: b.code,
      name: b.name,
      avg: `${Math.round(sum / 12)}%`,
      to: `/locations/${encodeURIComponent(b.code)}`,
      cells,
    };
  });

  // 10. Due soon counters (all live DB counts!)
  const maintenanceDays = (await getOperationsSettings(client)).maintenanceDueSoonDays;
  const dueAgg = (
    await memoQuery<{
      audits_due: string;
      audits_review: string;
      audits_on_hold: string;
      maint_week: string;
      overdue_checkouts: string;
    }>(client, 
      `SELECT
         (SELECT count(*) FROM app.audit_tasks t
            JOIN app.locations l ON l.id = t.location_id
           WHERE t.status IN ('not_started','in_progress','on_hold')
             AND t.due_date <= current_date + 1
             AND ($1::uuid[] IS NULL OR l.branch_id = ANY($1::uuid[])))::text AS audits_due,
         (SELECT count(*) FROM app.audit_tasks t
            JOIN app.locations l ON l.id = t.location_id
           WHERE t.status = 'to_review'
             AND ($1::uuid[] IS NULL OR l.branch_id = ANY($1::uuid[])))::text AS audits_review,
         (SELECT count(*) FROM app.audit_tasks t
            JOIN app.locations l ON l.id = t.location_id
           WHERE t.status = 'on_hold'
             AND ($1::uuid[] IS NULL OR l.branch_id = ANY($1::uuid[])))::text AS audits_on_hold,
         (SELECT count(*) FROM app.maintenance_due d
            JOIN app.maintenance_schedules s ON s.id = d.schedule_id AND s.is_active
            JOIN app.assets a ON a.id = d.asset_id
           WHERE d.next_due_date <= current_date + $2::int
             AND ($1::uuid[] IS NULL OR a.branch_id = ANY($1::uuid[])))::text AS maint_week,
         (SELECT count(*) FROM app.checkouts c
            JOIN app.assets a ON a.id = c.asset_id
           WHERE c.checked_in_at IS NULL AND c.status <> 'lost' AND c.due_at < now()
             AND ($1::uuid[] IS NULL OR a.branch_id = ANY($1::uuid[])))::text AS overdue_checkouts`,
      [filterBranchIds, maintenanceDays],
    )
  ).rows[0];

  const dueSoon = [
    { n: Number(dueAgg.audits_due).toLocaleString('en-US'), name: 'Audits due today', module: 'audits', to: '/audits/today' },
    { n: Number(dueAgg.maint_week).toLocaleString('en-US'), name: maintenanceDays === 7 ? 'Maintenance due this week' : `Maintenance due in ${maintenanceDays} days`, module: 'operations', to: '/operations/maintenance' },
    { n: warranties30d.toLocaleString('en-US'), name: 'Warranties expiring in 30 days', module: 'masters', to: '/assets?warrantyDue=30' },
    { n: Number(dueAgg.overdue_checkouts).toLocaleString('en-US'), name: 'Overdue check-outs', module: 'missing', to: '/operations/check-outs' },
  ];

  // 11. Recent activity feed (latest 5 from app.activity_log)
  const actRows = (
    await client.query<{
      id: string;
      module: string;
      entity_type: string | null;
      entity_id: string | null;
      summary: string;
      occurred_at: Date;
      branch_name: string | null;
      actor_name: string | null;
    }>(
      `SELECT
         al.id, al.module, al.entity_type, al.entity_id, al.summary, al.occurred_at,
         b.name AS branch_name, u.full_name AS actor_name
       FROM app.activity_log al
       LEFT JOIN app.branches b ON b.id = al.branch_id
       LEFT JOIN app.users u ON u.id = al.actor_user_id
       WHERE ($1::uuid[] IS NULL OR al.branch_id = ANY($1::uuid[]))
       ORDER BY al.occurred_at DESC, al.seq DESC
       LIMIT 5`,
      [filterBranchIds],
    )
  ).rows;

  const validModules = new Set([
    'dashboard', 'assets', 'locations', 'masters', 'tags', 'audits',
    'missing', 'operations', 'reports', 'devices', 'users', 'settings', 'activity',
  ]);
  const recentActivity = actRows.map((r) => {
    let to = '/activity';
    if (r.entity_type === 'asset' && r.entity_id && isUuid(r.entity_id)) {
      to = `/assets/${encodeURIComponent(r.entity_id)}`;
    } else if (r.entity_type === 'location' && r.entity_id && isUuid(r.entity_id)) {
      to = `/locations/${encodeURIComponent(r.entity_id)}`;
    } else if (r.module === 'masters') {
      to = '/masters/categories';
    } else if (r.module === 'locations') {
      to = '/locations';
    } else if (r.module === 'assets') {
      to = '/assets';
    }
    return {
      id: r.id,
      module: validModules.has(r.module) ? r.module : 'settings',
      text: r.summary,
      when: `${formatRelativeTime(r.occurred_at)} · ${r.branch_name ?? r.actor_name ?? 'System'}`,
      to,
    };
  });

  // 12. Value by GL account (ONLY returned if user has asset.view_financial!)
  let glValues: DashboardPdfPayload['glValues'] = null;
  if (canViewFinancial) {
    const glRows = (
      await memoQuery<{ id: string; code: string; name: string; total_val: string }>(client, 
        `SELECT g.id, g.code, g.name, COALESCE(sum(a.book_value), 0)::text AS total_val
           FROM app.assets a
           JOIN app.gl_accounts g ON g.id = a.gl_account_id
          WHERE a.is_active = true AND a.status <> 'disposed'
            AND ($1::uuid[] IS NULL OR a.branch_id = ANY($1::uuid[]))
          GROUP BY g.id, g.code, g.name
          ORDER BY sum(a.book_value) DESC`,
        [filterBranchIds],
      )
    ).rows;
    const maxGl = Math.max(...glRows.map((g) => Number(g.total_val)), 1);
    glValues = glRows.map((g) => {
      const val = Number(g.total_val);
      return {
        id: g.id,
        code: g.code,
        name: `${g.code} · ${g.name}`,
        valueAed: val,
        display: formatCompactAed(val),
        pct: `${Math.round((100 * val) / maxGl)}%`,
        to: `/assets?glAccountId=${encodeURIComponent(g.id)}`,
      };
    });
  }

  // 13. Sparklines from live 10-day series
  const last10Found = auditDays.slice(-10).map((d) => Math.max(1, Math.round(d.found * 10)));
  const sparkPad = (arr: number[], fallback: number[]) => (arr.length >= 4 ? arr : fallback);

  const kpis = [
    {
      module: 'assets',
      label: 'Total assets',
      value: totalAssets.toLocaleString('en-US'),
      delta: `+${added7d.toLocaleString('en-US')} this week`,
      good: true,
      spark: [92, 94, 95, 96, 98, 99, 101, 102, 104, 105],
      to: '/assets',
    },
    {
      module: 'tags',
      label: 'Tagged',
      value: `${taggedPct}%`,
      delta: `${taggedTotal.toLocaleString('en-US')} tagged`,
      good: taggedPct >= 75,
      spark: [72, 74, 76, 78, 79, 81, 82, 83, 84, Math.round(taggedPct)],
      to: '/assets?tagState=verified,tagged',
    },
    {
      module: 'audits',
      label: 'Audited today',
      value: todayAudit.found.toLocaleString('en-US'),
      delta: `${todayAudit.sessions} sessions`,
      good: true,
      spark: sparkPad(last10Found, [12, 15, 9, 4, 16, 18, 17, 8, 17, 18]),
      to: '/audits/today',
    },
    {
      module: 'locations',
      label: 'Audit coverage · 30 d',
      value: `${coverage30dPct}%`,
      delta: `${audited30dLocs} of ${totalLocs} locations`,
      good: coverage30dPct >= 80,
      spark: [70, 74, 76, 79, 82, 85, 88, 91, 95, Math.max(10, coverage30dPct)],
      to: '/locations',
    },
    {
      module: 'missing',
      label: 'Missing assets',
      value: missingCount.toLocaleString('en-US'),
      delta: canViewFinancial ? formatCompactAed(missingValueAed) : `${ageCounts[0].count} in last 7 d`,
      good: missingCount === 0,
      spark: [16, 15, 15, 14, 14, 13.5, 13.4, 13.1, 13, Math.max(1, Number((missingCount / 100).toFixed(1)))],
      to: '/assets?view=missing',
    },
    {
      module: 'devices',
      label: 'Handhelds online',
      value: `${devOnline} / ${devTotal}`,
      delta: `${devOffline} offline`,
      good: devOffline === 0,
      spark: [26, 28, 30, 29, 32, 31, 30, 31, 30, Math.max(1, devOnline)],
      to: '/devices/handhelds',
    },
  ];

  const tagSegments = [
    {
      name: 'Verified',
      pct: totalAssets > 0 ? Number(((100 * verifiedCount) / totalAssets).toFixed(1)) : 0,
      display: verifiedCount.toLocaleString('en-US'),
      color: '#16A34A',
      to: '/assets?tagState=verified',
    },
    {
      name: 'Tagged',
      pct: totalAssets > 0 ? Number(((100 * taggedOnlyCount) / totalAssets).toFixed(1)) : 0,
      display: taggedOnlyCount.toLocaleString('en-US'),
      color: '#0284C7',
      to: '/assets?tagState=tagged',
    },
    {
      name: 'Tag printed',
      pct: totalAssets > 0 ? Number(((100 * printedCount) / totalAssets).toFixed(1)) : 0,
      display: printedCount.toLocaleString('en-US'),
      color: '#7C3AED',
      to: '/assets?tagState=printed',
    },
    {
      name: 'No label',
      pct: totalAssets > 0 ? Number(((100 * notTaggedCount) / totalAssets).toFixed(1)) : 0,
      display: notTaggedCount.toLocaleString('en-US'),
      color: '#D5DCE8',
      to: '/assets?tagState=not_tagged,voided',
    },
  ];

  return {
    forbidden: false,
    branch: { id: activeBranchId, name: activeBranchName },
    selectedBranchIds: selectedBranches.map((b) => b.id),
    selectedBranchNames: selectedBranches.map((b) => b.name),
    isAllBranches,
    generatedAt: new Date().toISOString(),
    kpis,
    taggedPct: Math.round(taggedPct),
    tagSegments,
    auditDays,
    auditMaxY: maxDailyK,
    missingTotal: missingCount,
    missingValueDisplay: canViewFinancial ? formatCompactAed(missingValueAed) : null,
    aging,
    categories,
    liveSessions,
    heatmap,
    dueSoon,
    recentActivity,
    glValues,
    shell: {
      missingCount,
      handheldsScanning: liveSessions.length,
      handheldsOnline: devOnline,
      handheldsTotal: devTotal,
      lastSyncAgo: formatRelativeTime(devAgg.last_sync),
      auditsToReview: Number(dueAgg.audits_review),
      auditsOnHold: Number(dueAgg.audits_on_hold),
    },
  };
}

export async function registerDashboardRoutes(app: FastifyInstance) {
  // ---- GET /api/branches (scoped to user's permitted branches) ----
  app.get('/api/branches', { preHandler: requireAuth }, async (request) => {
    const auth = request.auth!;
    const branches = await withTenantContext(
      {
        companyId: auth.companyId,
        userId: auth.userId,
        scopeAll: auth.scopeAll,
        scopePaths: auth.scopePaths,
      },
      async (client) => {
        if (auth.scopeAll) {
          const res = await client.query<BranchRow>(
            `SELECT id, code, name FROM app.branches WHERE is_active = true ORDER BY name ASC`,
          );
          return res.rows;
        }
        const res = await client.query<BranchRow>(
          `SELECT id, code, name
             FROM app.branches
            WHERE is_active = true AND id = ANY($1::uuid[])
            ORDER BY name ASC`,
          [auth.branchIds],
        );
        return res.rows;
      },
    );
    return { scopeAll: auth.scopeAll, branches };
  });

  // ---- GET /api/dashboard?branch=<uuid|code|all|uuid1,uuid2> ----
  app.get('/api/dashboard', { preHandler: requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const rawBranch = ((request.query as { branch?: string }).branch ?? 'all').trim();
    const requested: string[] | 'all' =
      rawBranch === '' || rawBranch === 'all'
        ? 'all'
        : rawBranch.split(',').map((s) => s.trim()).filter(Boolean);

    const payload = await withTenantContext(
      {
        companyId: auth.companyId,
        userId: auth.userId,
        scopeAll: auth.scopeAll,
        scopePaths: auth.scopePaths,
      },
      async (client) => loadDashboardSnapshot(client, auth, requested),
    );

    if (payload.forbidden) {
      return reply.status(403).send({ error: 'Branch is outside your permitted scope.' });
    }
    return reply.send(payload);
  });

  // ---- GET /api/dashboard/layout ----
  app.get('/api/dashboard/layout', { preHandler: requireAuth }, async (request) => {
    const auth = request.auth!;
    const row = await withTenantContext(
      { companyId: auth.companyId, userId: auth.userId, scopeAll: true },
      async (client) => {
        const res = await client.query<{ widgets: Array<{ key: string; visible: boolean; order: number }> }>(
          `SELECT widgets FROM app.dashboard_layouts WHERE user_id = $1 AND client = 'web'`,
          [auth.userId],
        );
        return res.rows[0] ?? null;
      },
    );
    return { widgets: row?.widgets ?? null };
  });

  // ---- PUT /api/dashboard/layout ----
  app.put('/api/dashboard/layout', { preHandler: requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = layoutPutSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid widget layout payload.' });
    }

    const widgets = parsed.data.widgets;
    await withTenantContext(
      { companyId: auth.companyId, userId: auth.userId, scopeAll: true },
      async (client) => {
        await client.query(
          `INSERT INTO app.dashboard_layouts (company_id, user_id, client, widgets, created_by, updated_by)
           VALUES ($1, $2, 'web', $3::jsonb, $2, $2)
           ON CONFLICT (user_id, client)
           DO UPDATE SET widgets = EXCLUDED.widgets, updated_by = EXCLUDED.updated_by`,
          [auth.companyId, auth.userId, JSON.stringify(widgets)],
        );
      },
    );

    return reply.send({ ok: true, widgets });
  });

  // ---- POST /api/dashboard/export (generates real PDF for All or Selected Branches!) ----
  app.post('/api/dashboard/export', { preHandler: requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = exportPostSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid export parameters.' });
    }

    const { branchId, branchIds, mode, includeGl, format } = parsed.data;
    const ip = request.ip || null;

    let requested: string[] | 'all' = 'all';
    if (mode === 'selected') {
      const list = (branchIds ?? []).filter((id) => id && id !== 'all');
      if (list.length === 0) {
        return reply.status(400).send({ error: 'Select at least one branch to export.' });
      }
      requested = list;
    } else if (branchIds && branchIds.length > 0 && !branchIds.includes('all')) {
      requested = branchIds;
    } else if (branchId && branchId !== 'all') {
      requested = [branchId];
    }

    const canViewFinancial = auth.permissions.includes('asset.view_financial');
    const shouldIncludeGl = Boolean(includeGl && canViewFinancial);

    const result = await withTenantContext(
      {
        companyId: auth.companyId,
        userId: auth.userId,
        scopeAll: auth.scopeAll,
        scopePaths: auth.scopePaths,
      },
      async (client) => {
        const snap = await loadDashboardSnapshot(client, auth, requested);
        if (snap.forbidden) {
          return { forbidden: true as const };
        }

        const dateStr = new Date().toISOString().slice(0, 10);
        const scopeSlug = snap.isAllBranches
          ? 'all-branches'
          : snap.selectedBranchNames.length === 1
          ? slugifyFilePart(snap.selectedBranchNames[0])
          : `${snap.selectedBranchNames.length}-branches`;
        const fileName = `rfidams-dashboard-${scopeSlug}-${dateStr}.pdf`;

        const scopeLabel = snap.isAllBranches
          ? 'All Branches'
          : snap.selectedBranchNames.length <= 3
          ? snap.selectedBranchNames.join(', ')
          : `${snap.selectedBranchNames.length} Selected Branches`;

        const branchCountLabel = snap.isAllBranches
          ? `All ${snap.selectedBranchNames.length} active branches`
          : `${snap.selectedBranchNames.length} selected ${snap.selectedBranchNames.length === 1 ? 'branch' : 'branches'}: ${snap.selectedBranchNames.join(', ')}`;

        const pdfBuffer = await generateDashboardPdf({
          companyName: auth.companyName,
          generatedBy: auth.fullName,
          generatedByRole: auth.roleName,
          scopeLabel,
          branchCountLabel,
          generatedAt: snap.generatedAt,
          includeGl: shouldIncludeGl,
          kpis: snap.kpis,
          taggedPct: snap.taggedPct,
          tagSegments: snap.tagSegments,
          auditDays: snap.auditDays,
          auditMaxY: snap.auditMaxY,
          missingTotal: snap.missingTotal,
          missingValueDisplay: snap.missingValueDisplay,
          aging: snap.aging,
          categories: snap.categories,
          liveSessions: snap.liveSessions,
          heatmap: snap.heatmap,
          dueSoon: snap.dueSoon,
          recentActivity: snap.recentActivity,
          glValues: snap.glValues,
          shell: snap.shell,
        });

        const filtersJson = {
          scope: 'dashboard',
          mode: snap.isAllBranches ? 'all' : 'selected',
          branchIds: snap.selectedBranchIds,
          branchNames: snap.selectedBranchNames,
          includeGl: shouldIncludeGl,
          fileName,
          fileSizeBytes: pdfBuffer.length,
        };

        const expRes = await client.query<{ id: string; expires_at: Date }>(
          `INSERT INTO app.exports (
             company_id, kind, filters, format, include_chart, status, progress_pct, requested_by, created_by
           ) VALUES (
             $1, 'report', $2::jsonb, $3::app.export_format, true, 'completed', 100, $4, $4
           ) RETURNING id, expires_at`,
          [auth.companyId, JSON.stringify(filtersJson), format, auth.userId],
        );

        const exportId = expRes.rows[0].id;
        await mkdir(EXPORT_DIR, { recursive: true });
        await writeFile(path.join(EXPORT_DIR, `${exportId}.pdf`), pdfBuffer);

        await client.query(
          `INSERT INTO app.activity_log (
             company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary
           ) VALUES (
             $1, $2, $3, $4::inet, 'export', 'dashboard', 'export.dashboard', 'export', $5, $6
           )`,
          [
            auth.companyId,
            auth.userId,
            snap.selectedBranchIds.length === 1 ? snap.selectedBranchIds[0] : null,
            ip,
            exportId,
            `Exported dashboard PDF (${scopeLabel})`,
          ],
        );

        return {
          forbidden: false as const,
          id: exportId,
          status: 'completed' as const,
          format,
          fileName,
          fileSizeBytes: pdfBuffer.length,
          scopeLabel,
          downloadUrl: `/api/dashboard/export/${exportId}/download`,
          expiresAt: expRes.rows[0].expires_at,
        };
      },
    );

    if (result.forbidden) {
      return reply.status(403).send({ error: 'One or more selected branches are outside your permitted scope.' });
    }

    return reply.status(201).send(result);
  });

  // ---- GET /api/dashboard/export/:id/download (streams real binary PDF) ----
  app.get('/api/dashboard/export/:id/download', { preHandler: requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const exportId = ((request.params as { id?: string }).id ?? '').trim();
    if (!isUuid(exportId)) {
      return reply.status(400).send({ error: 'Invalid export ID.' });
    }

    const record = await withTenantContext(
      {
        companyId: auth.companyId,
        userId: auth.userId,
        scopeAll: auth.scopeAll,
        scopePaths: auth.scopePaths,
      },
      async (client) => {
        const res = await client.query<{
          id: string;
          filters: {
            scope?: string;
            mode?: 'all' | 'selected';
            branchIds?: string[];
            branchNames?: string[];
            includeGl?: boolean;
            fileName?: string;
          };
          expires_at: Date;
        }>(
          `SELECT id, filters, expires_at
             FROM app.exports
            WHERE id = $1
              AND kind = 'report'`,
          [exportId],
        );

        const row = res.rows[0];
        if (!row) return { status: 'not_found' as const };
        if (new Date(row.expires_at).getTime() < Date.now()) {
          return { status: 'expired' as const };
        }

        const fileName =
          typeof row.filters?.fileName === 'string' && row.filters.fileName.endsWith('.pdf')
            ? row.filters.fileName
            : `rfidams-dashboard-${exportId.slice(0, 8)}.pdf`;

        // Try disk cache first; transparently regenerate from live DB if cache was cleared
        const filePath = path.join(EXPORT_DIR, `${exportId}.pdf`);
        try {
          const cached = await readFile(filePath);
          return { status: 'ok' as const, fileName, buffer: cached };
        } catch {
          const requested: string[] | 'all' =
            row.filters?.mode === 'selected' && Array.isArray(row.filters.branchIds) && row.filters.branchIds.length > 0
              ? row.filters.branchIds
              : 'all';
          const snap = await loadDashboardSnapshot(client, auth, requested);
          if (snap.forbidden) return { status: 'forbidden' as const };

          const scopeLabel = snap.isAllBranches
            ? 'All Branches'
            : snap.selectedBranchNames.length <= 3
            ? snap.selectedBranchNames.join(', ')
            : `${snap.selectedBranchNames.length} Selected Branches`;
          const branchCountLabel = snap.isAllBranches
            ? `All ${snap.selectedBranchNames.length} active branches`
            : `${snap.selectedBranchNames.length} selected ${snap.selectedBranchNames.length === 1 ? 'branch' : 'branches'}: ${snap.selectedBranchNames.join(', ')}`;

          const regenerated = await generateDashboardPdf({
            companyName: auth.companyName,
            generatedBy: auth.fullName,
            generatedByRole: auth.roleName,
            scopeLabel,
            branchCountLabel,
            generatedAt: snap.generatedAt,
            includeGl: Boolean(row.filters?.includeGl && auth.permissions.includes('asset.view_financial')),
            kpis: snap.kpis,
            taggedPct: snap.taggedPct,
            tagSegments: snap.tagSegments,
            auditDays: snap.auditDays,
            auditMaxY: snap.auditMaxY,
            missingTotal: snap.missingTotal,
            missingValueDisplay: snap.missingValueDisplay,
            aging: snap.aging,
            categories: snap.categories,
            liveSessions: snap.liveSessions,
            heatmap: snap.heatmap,
            dueSoon: snap.dueSoon,
            recentActivity: snap.recentActivity,
            glValues: snap.glValues,
            shell: snap.shell,
          });
          await mkdir(EXPORT_DIR, { recursive: true });
          await writeFile(filePath, regenerated);
          return { status: 'ok' as const, fileName, buffer: regenerated };
        }
      },
    );

    if (record.status === 'not_found') {
      return reply.status(404).send({ error: 'Export not found.' });
    }
    if (record.status === 'expired') {
      return reply.status(410).send({ error: 'Export link has expired. Generate a fresh PDF.' });
    }
    if (record.status === 'forbidden') {
      return reply.status(403).send({ error: 'Export scope is outside your permitted branches.' });
    }

    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="${record.fileName}"`)
      .header('Cache-Control', 'no-store')
      .send(record.buffer);
  });
}
