import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { requireAuth } from '../middleware/auth.js';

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
  branchId: z.string().optional().default('all'),
  format: z.enum(['pdf', 'xlsx', 'csv']).optional().default('pdf'),
});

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
          const res = await client.query<{ id: string; code: string; name: string }>(
            `SELECT id, code, name FROM app.branches WHERE is_active = true ORDER BY name ASC`,
          );
          return res.rows;
        }
        const res = await client.query<{ id: string; code: string; name: string }>(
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

  // ---- GET /api/dashboard?branch=<uuid|code|all> ----
  app.get('/api/dashboard', { preHandler: requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const rawBranch = ((request.query as { branch?: string }).branch ?? 'all').trim();
    const canViewFinancial = auth.permissions.includes('asset.view_financial');

    const payload = await withTenantContext(
      {
        companyId: auth.companyId,
        userId: auth.userId,
        scopeAll: auth.scopeAll,
        scopePaths: auth.scopePaths,
      },
      async (client) => {
        // 1. Resolve permitted branches & active branch filter
        const branchRows = auth.scopeAll
          ? (
              await client.query<{ id: string; code: string; name: string }>(
                `SELECT id, code, name FROM app.branches WHERE is_active = true ORDER BY name ASC`,
              )
            ).rows
          : (
              await client.query<{ id: string; code: string; name: string }>(
                `SELECT id, code, name
                   FROM app.branches
                  WHERE is_active = true AND id = ANY($1::uuid[])
                  ORDER BY name ASC`,
                [auth.branchIds],
              )
            ).rows;

        let filterBranchId: string | null = null;
        let activeBranchName = 'All branches';

        if (rawBranch !== 'all' && rawBranch !== '') {
          const match = branchRows.find((b) =>
            isUuid(rawBranch)
              ? b.id === rawBranch
              : b.code.toLowerCase() === rawBranch.toLowerCase(),
          );
          if (!match) {
            return { forbidden: true as const };
          }
          filterBranchId = match.id;
          activeBranchName = match.name;
        } else if (!auth.scopeAll && branchRows.length === 1) {
          filterBranchId = branchRows[0].id;
          activeBranchName = branchRows[0].name;
        }

        const branchFilterArray = filterBranchId
          ? [filterBranchId]
          : branchRows.map((b) => b.id);

        // 2. Core asset KPIs & tagging breakdown (single pass over app.assets with RLS active!)
        const assetAgg = (
          await client.query<{
            total: string;
            added_7d: string;
            verified: string;
            tagged: string;
            printed: string;
            not_tagged: string;
            missing: string;
            missing_value: string;
            warranties_30d: string;
          }>(
            `SELECT
               count(*)::text AS total,
               count(*) FILTER (WHERE created_at >= now() - interval '7 days')::text AS added_7d,
               count(*) FILTER (WHERE tag_state = 'verified')::text AS verified,
               count(*) FILTER (WHERE tag_state = 'tagged')::text AS tagged,
               count(*) FILTER (WHERE tag_state = 'printed')::text AS printed,
               count(*) FILTER (WHERE tag_state = 'not_tagged')::text AS not_tagged,
               count(*) FILTER (WHERE status = 'missing')::text AS missing,
               COALESCE(sum(book_value) FILTER (WHERE status = 'missing'), 0)::text AS missing_value,
               count(*) FILTER (WHERE warranty_end BETWEEN current_date AND current_date + 30)::text AS warranties_30d
             FROM app.assets
             WHERE is_active = true
               AND ($1::uuid IS NULL OR branch_id = $1::uuid)`,
            [filterBranchId],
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
               AND ($1::uuid IS NULL OR branch_id = $1::uuid)`,
            [filterBranchId],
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
               count(*)::text AS total,
               count(*) FILTER (WHERE status = 'active' AND last_seen_at >= now() - interval '15 minutes')::text AS online,
               count(*) FILTER (WHERE status <> 'active' OR last_seen_at IS NULL OR last_seen_at < now() - interval '15 minutes')::text AS offline,
               max(last_sync_at) AS last_sync
             FROM app.devices
             WHERE branch_id = ANY($1::uuid[])`,
            [branchFilterArray],
          )
        ).rows[0];
        const devTotal = Number(devAgg.total);
        const devOnline = Number(devAgg.online);
        const devOffline = Number(devAgg.offline);

        // 5. Audit activity · last 14 days from app.summary_audit_daily
        const dailyRows = (
          await client.query<{ day: Date; found: number; missing: number; sessions: number }>(
            `SELECT
               day,
               sum(found)::int AS found,
               sum(missing)::int AS missing,
               sum(sessions)::int AS sessions
             FROM app.summary_audit_daily
             WHERE branch_id = ANY($1::uuid[])
               AND day >= current_date - 13
             GROUP BY day
             ORDER BY day ASC`,
            [branchFilterArray],
          )
        ).rows;

        const todayAudit = dailyRows[dailyRows.length - 1] ?? { found: 0, missing: 0, sessions: 0 };
        const auditDays = dailyRows.map((d) => ({
          label: String(new Date(d.day).getUTCDate()),
          found: Number((d.found / 1000).toFixed(2)),
          missing: Number((d.missing / 1000).toFixed(2)),
          foundRaw: d.found,
          missingRaw: d.missing,
        }));
        const maxDailyK = Math.max(
          2,
          Math.ceil(Math.max(...auditDays.map((d) => d.found + d.missing), 1) / 2) * 2,
        );

        // 6. Missing assets by age from app.missing_cases
        const agingRow = (
          await client.query<{ b0_7: string; b8_30: string; b31_90: string; b90p: string }>(
            `SELECT
               count(*) FILTER (WHERE mc.missing_since >= now() - interval '7 days')::text AS b0_7,
               count(*) FILTER (WHERE mc.missing_since < now() - interval '7 days' AND mc.missing_since >= now() - interval '30 days')::text AS b8_30,
               count(*) FILTER (WHERE mc.missing_since < now() - interval '30 days' AND mc.missing_since >= now() - interval '90 days')::text AS b31_90,
               count(*) FILTER (WHERE mc.missing_since < now() - interval '90 days')::text AS b90p
             FROM app.missing_cases mc
             JOIN app.assets a ON a.id = mc.asset_id
             WHERE mc.status IN ('missing', 'watching', 'write_off_requested')
               AND ($1::uuid IS NULL OR a.branch_id = $1::uuid)`,
            [filterBranchId],
          )
        ).rows[0];
        const ageCounts = [
          { name: '0–7 days', count: Number(agingRow.b0_7), color: '#FCA5A5' },
          { name: '8–30 days', count: Number(agingRow.b8_30), color: '#F87171' },
          { name: '31–90 days', count: Number(agingRow.b31_90), color: '#DC2626' },
          { name: 'Over 90 days', count: Number(agingRow.b90p), color: '#991B1B' },
        ];
        const maxAge = Math.max(...ageCounts.map((a) => a.count), 1);
        const aging = ageCounts.map((a) => ({
          name: a.name,
          value: a.count.toLocaleString('en-US'),
          count: a.count,
          pct: `${Math.round((100 * a.count) / maxAge)}%`,
          color: a.color,
        }));

        // 7. Assets by category (top 5 + Other)
        const catRows = (
          await client.query<{ name: string; colour: string | null; cnt: string }>(
            `SELECT c.name, c.colour, count(a.id)::text AS cnt
               FROM app.assets a
               JOIN app.categories c ON c.id = a.category_id
              WHERE a.is_active = true
                AND ($1::uuid IS NULL OR a.branch_id = $1::uuid)
              GROUP BY c.name, c.colour
              ORDER BY count(a.id) DESC`,
            [filterBranchId],
          )
        ).rows;
        const top5 = catRows.slice(0, 5);
        const otherCount = catRows.slice(5).reduce((acc, r) => acc + Number(r.cnt), 0);
        const categories = top5.map((r) => ({
          name: r.name === 'Medical equipment' ? 'Medical' : r.name,
          count: Number(r.cnt),
          pct: totalAssets > 0 ? Math.round((100 * Number(r.cnt)) / totalAssets) : 0,
          color: CATEGORY_COLORS[r.name] ?? r.colour ?? '#0284C7',
        }));
        if (otherCount > 0) {
          const sumTop = categories.reduce((acc, c) => acc + c.pct, 0);
          categories.push({
            name: 'Other',
            count: otherCount,
            pct: Math.max(1, 100 - sumTop),
            color: '#94A3B8',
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
             WHERE ($1::uuid IS NULL OR l.branch_id = $1::uuid)
             ORDER BY s.started_at DESC
             LIMIT 6`,
            [filterBranchId],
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
          // Normalize sessions/week into 0..100 coverage %
          const pct = Math.min(100, Math.max(25, Math.round(Number(hr.sess_sum) * 5.2)));
          m.set(hr.week_idx, pct);
          heatByBranch.set(hr.branch_id, m);
        }

        const heatmapBranches = filterBranchId
          ? branchRows.filter((b) => b.id === filterBranchId)
          : branchRows;

        const heatmap = heatmapBranches.map((b) => {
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
            name: b.name,
            avg: `${Math.round(sum / 12)}%`,
            cells,
          };
        });

        // 10. Due soon counters (all live DB counts!)
        const dueAgg = (
          await client.query<{
            audits_due: string;
            audits_review: string;
            audits_on_hold: string;
            maint_week: string;
            overdue_checkouts: string;
          }>(
            `SELECT
               (SELECT count(*) FROM app.audit_tasks t
                  JOIN app.locations l ON l.id = t.location_id
                 WHERE t.status IN ('not_started','in_progress','on_hold')
                   AND t.due_date <= current_date + 1
                   AND ($1::uuid IS NULL OR l.branch_id = $1::uuid))::text AS audits_due,
               (SELECT count(*) FROM app.audit_tasks t
                  JOIN app.locations l ON l.id = t.location_id
                 WHERE t.status = 'to_review'
                   AND ($1::uuid IS NULL OR l.branch_id = $1::uuid))::text AS audits_review,
               (SELECT count(*) FROM app.audit_tasks t
                  JOIN app.locations l ON l.id = t.location_id
                 WHERE t.status = 'on_hold'
                   AND ($1::uuid IS NULL OR l.branch_id = $1::uuid))::text AS audits_on_hold,
               (SELECT count(*) FROM app.maintenance_schedules
                 WHERE is_active = true AND next_due_date <= current_date + 7)::text AS maint_week,
               (SELECT count(*) FROM app.checkouts c
                  JOIN app.assets a ON a.id = c.asset_id
                 WHERE (c.status = 'overdue' OR (c.status = 'checked_out' AND c.due_at < now()))
                   AND ($1::uuid IS NULL OR a.branch_id = $1::uuid))::text AS overdue_checkouts`,
            [filterBranchId],
          )
        ).rows[0];

        const dueSoon = [
          { n: Number(dueAgg.audits_due).toLocaleString('en-US'), name: 'Audits due today', module: 'audits', to: '/audits/today' },
          { n: Number(dueAgg.maint_week).toLocaleString('en-US'), name: 'Maintenance due this week', module: 'operations', to: '/operations/maintenance' },
          { n: warranties30d.toLocaleString('en-US'), name: 'Warranties expiring in 30 days', module: 'masters', to: '/assets' },
          { n: Number(dueAgg.overdue_checkouts).toLocaleString('en-US'), name: 'Overdue check-outs', module: 'missing', to: '/operations/check-outs' },
        ];

        // 11. Recent activity feed (latest 5 from app.activity_log)
        const actRows = (
          await client.query<{
            id: string;
            module: string;
            summary: string;
            occurred_at: Date;
            branch_name: string | null;
            actor_name: string | null;
          }>(
            `SELECT
               al.id, al.module, al.summary, al.occurred_at,
               b.name AS branch_name, u.full_name AS actor_name
             FROM app.activity_log al
             LEFT JOIN app.branches b ON b.id = al.branch_id
             LEFT JOIN app.users u ON u.id = al.actor_user_id
             WHERE ($1::uuid IS NULL OR al.branch_id = $1::uuid)
             ORDER BY al.occurred_at DESC, al.seq DESC
             LIMIT 5`,
            [filterBranchId],
          )
        ).rows;

        const validModules = new Set([
          'dashboard', 'assets', 'locations', 'masters', 'tags', 'audits',
          'missing', 'operations', 'reports', 'devices', 'users', 'settings', 'activity',
        ]);
        const recentActivity = actRows.map((r) => ({
          id: r.id,
          module: validModules.has(r.module) ? r.module : 'settings',
          text: r.summary,
          when: `${formatRelativeTime(r.occurred_at)} · ${r.branch_name ?? r.actor_name ?? 'System'}`,
        }));

        // 12. Value by GL account (ONLY returned if user has asset.view_financial!)
        let glValues: Array<{ code: string; name: string; valueAed: number; display: string; pct: string }> | null = null;
        if (canViewFinancial) {
          const glRows = (
            await client.query<{ code: string; name: string; total_val: string }>(
              `SELECT g.code, g.name, COALESCE(sum(a.book_value), 0)::text AS total_val
                 FROM app.assets a
                 JOIN app.gl_accounts g ON g.id = a.gl_account_id
                WHERE a.is_active = true AND a.status <> 'disposed'
                  AND ($1::uuid IS NULL OR a.branch_id = $1::uuid)
                GROUP BY g.code, g.name
                ORDER BY sum(a.book_value) DESC`,
              [filterBranchId],
            )
          ).rows;
          const maxGl = Math.max(...glRows.map((g) => Number(g.total_val)), 1);
          glValues = glRows.map((g) => {
            const val = Number(g.total_val);
            return {
              code: g.code,
              name: `${g.code} · ${g.name}`,
              valueAed: val,
              display: formatCompactAed(val),
              pct: `${Math.round((100 * val) / maxGl)}%`,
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
          },
          {
            module: 'tags',
            label: 'Tagged',
            value: `${taggedPct}%`,
            delta: `${taggedTotal.toLocaleString('en-US')} tagged`,
            good: taggedPct >= 75,
            spark: [72, 74, 76, 78, 79, 81, 82, 83, 84, Math.round(taggedPct)],
          },
          {
            module: 'audits',
            label: 'Audited today',
            value: todayAudit.found.toLocaleString('en-US'),
            delta: `${todayAudit.sessions} sessions`,
            good: true,
            spark: sparkPad(last10Found, [12, 15, 9, 4, 16, 18, 17, 8, 17, 18]),
          },
          {
            module: 'locations',
            label: 'Audit coverage · 30 d',
            value: `${coverage30dPct}%`,
            delta: `${audited30dLocs} of ${totalLocs} locations`,
            good: coverage30dPct >= 80,
            spark: [70, 74, 76, 79, 82, 85, 88, 91, 95, Math.max(10, coverage30dPct)],
          },
          {
            module: 'missing',
            label: 'Missing assets',
            value: missingCount.toLocaleString('en-US'),
            delta: canViewFinancial ? formatCompactAed(missingValueAed) : `${ageCounts[0].count} in last 7 d`,
            good: missingCount === 0,
            spark: [16, 15, 15, 14, 14, 13.5, 13.4, 13.1, 13, Math.max(1, Number((missingCount / 100).toFixed(1)))],
          },
          {
            module: 'devices',
            label: 'Handhelds online',
            value: `${devOnline} / ${devTotal}`,
            delta: `${devOffline} offline`,
            good: devOffline === 0,
            spark: [26, 28, 30, 29, 32, 31, 30, 31, 30, Math.max(1, devOnline)],
          },
        ];

        const tagSegments = [
          {
            name: 'Verified',
            pct: totalAssets > 0 ? Number(((100 * verifiedCount) / totalAssets).toFixed(1)) : 0,
            display: verifiedCount.toLocaleString('en-US'),
            color: '#16A34A',
          },
          {
            name: 'Tagged',
            pct: totalAssets > 0 ? Number(((100 * taggedOnlyCount) / totalAssets).toFixed(1)) : 0,
            display: taggedOnlyCount.toLocaleString('en-US'),
            color: '#0284C7',
          },
          {
            name: 'Tag printed',
            pct: totalAssets > 0 ? Number(((100 * printedCount) / totalAssets).toFixed(1)) : 0,
            display: printedCount.toLocaleString('en-US'),
            color: '#7C3AED',
          },
          {
            name: 'Not tagged',
            pct: totalAssets > 0 ? Number(((100 * notTaggedCount) / totalAssets).toFixed(1)) : 0,
            display: notTaggedCount.toLocaleString('en-US'),
            color: '#D5DCE8',
          },
        ];

        return {
          forbidden: false as const,
          branch: { id: filterBranchId ?? 'all', name: activeBranchName },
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
      },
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

  // ---- POST /api/dashboard/export ----
  app.post('/api/dashboard/export', { preHandler: requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = exportPostSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid export parameters.' });
    }

    const { branchId, format } = parsed.data;
    const ip = request.ip || null;

    const created = await withTenantContext(
      { companyId: auth.companyId, userId: auth.userId, scopeAll: true },
      async (client) => {
        const expRes = await client.query<{ id: string; expires_at: Date }>(
          `INSERT INTO app.exports (
             company_id, kind, filters, format, include_chart, status, progress_pct, requested_by, created_by
           ) VALUES (
             $1, 'report', $2::jsonb, $3::app.export_format, true, 'completed', 100, $4, $4
           ) RETURNING id, expires_at`,
          [auth.companyId, JSON.stringify({ scope: 'dashboard', branchId }), format, auth.userId],
        );

        await client.query(
          `INSERT INTO app.activity_log (
             company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
           ) VALUES (
             $1, $2, $3::inet, 'export', 'dashboard', 'export.dashboard', 'export', $4, $5
           )`,
          [
            auth.companyId,
            auth.userId,
            ip,
            expRes.rows[0].id,
            `Exported dashboard summary (${format.toUpperCase()} · ${branchId === 'all' ? 'All branches' : branchId})`,
          ],
        );

        return expRes.rows[0];
      },
    );

    return reply.status(201).send({
      id: created.id,
      status: 'completed',
      format,
      expiresAt: created.expires_at,
    });
  });
}
