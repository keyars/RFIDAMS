import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { requireHandheld } from '../middleware/handheld.js';
import { getAuditRules, loadCompany } from '../lib/settings.js';
import { HttpError, requireDevice } from './handheld-tags.js';
import { chosenBranch } from './handheld-branches.js';
import { fail, MISSING_AGE_BANDS_DAYS, tenant } from './handheld-sync.js';

/**
 * Handheld dashboard numbers (MOBILE_APP.md M3). Branch-wide aggregates the handheld does not hold rows for.
 * Everything is worked out in the branch's time zone (company time zone when the branch has none), and the
 * reply says which range it used, so the app shows what the server counted and never guesses a week or month.
 * Money is returned only to people with asset.view_financial.
 */

const PERIODS = ['today', 'week', 'month'] as const;
const FINISHED = `('submitted', 'approved')`;

type Zone = { tz: string; today: string };
async function zoneOf(client: PoolClient, branchId: string): Promise<Zone> {
  const company = await loadCompany(client);
  const b = (await client.query<{ time_zone: string | null }>(`SELECT time_zone FROM app.branches WHERE id = $1`, [branchId])).rows[0];
  const tz = b?.time_zone ?? company.time_zone;
  const today = (await client.query<{ d: string }>(`SELECT (now() AT TIME ZONE $1)::date::text AS d`, [tz])).rows[0].d;
  return { tz, today };
}

/** Start of today / this week (Monday) / this month in the zone, as a timestamptz. */
async function periodStart(client: PoolClient, tz: string, period: (typeof PERIODS)[number]): Promise<{ from: string; to: string }> {
  const unit = period === 'today' ? 'day' : period === 'week' ? 'week' : 'month';
  const r = (await client.query<{ f: string; t: string }>(`SELECT (date_trunc($2, now() AT TIME ZONE $1) AT TIME ZONE $1)::text AS f, now()::text AS t`, [tz, unit])).rows[0];
  return { from: r.f, to: r.t };
}

async function ctx<T>(request: import('fastify').FastifyRequest, fn: (c: { client: PoolClient; userId: string; branchId: string; money: boolean; zone: Zone }) => Promise<T>): Promise<T> {
  const auth = request.auth!;
  return withTenantContext(tenant(auth), async (client) => {
    const device = await requireDevice(client, auth, request);
    const branchId = chosenBranch(request, auth, device.branch_id);
    return fn({ client, userId: auth.userId, branchId, money: auth.permissions.includes('asset.view_financial'), zone: await zoneOf(client, branchId) });
  });
}

const widgetKeys = ['active_task', 'data_cards', 'my_audits', 'audit_progress', 'found_vs_missing', 'category_coverage', 'scans_per_hour', 'lists', 'quick_actions'] as const;
const layoutSchema = z.object({
  widgets: z.array(z.object({ key: z.enum(widgetKeys), visible: z.boolean(), order: z.number().int().min(0).max(50) })).max(20),
});

export async function registerHandheldDashboardRoutes(app: FastifyInstance) {
  const pre = [requireHandheld];

  // ---- D-01 cards and charts ---------------------------------------------------------------------------------
  app.get('/api/handheld/dashboard/summary', { preHandler: pre }, async (request, reply) => {
    try {
      const { period } = z.object({ period: z.enum(PERIODS).default('today') }).parse(request.query ?? {});
      return await ctx(request, async ({ client, branchId, money, zone }) => {
        const range = await periodStart(client, zone.tz, period);
        const rules = await getAuditRules(client);
        const sessionWhere = `s.purpose = 'audit' AND s.status IN ${FINISHED} AND l.branch_id = $1`;

        const audited = (
          await client.query<{ sessions: number; locations: number; found: number; expected: number }>(
            `SELECT count(*)::int AS sessions, count(DISTINCT s.location_id)::int AS locations, COALESCE(sum(s.found_count + s.found_from_lost_count), 0)::int AS found, COALESCE(sum(s.expected_count), 0)::int AS expected
               FROM app.scan_sessions s JOIN app.locations l ON l.id = s.location_id
              WHERE ${sessionWhere} AND COALESCE(s.finished_at, s.submitted_at) >= $2::timestamptz`,
            [branchId, range.from],
          )
        ).rows[0];

        const missing = (
          await client.query<{ total: number; fresh: number; value: string | null }>(
            `SELECT count(*)::int AS total, count(*) FILTER (WHERE m.missing_since >= $2::timestamptz)::int AS fresh, ${money ? 'sum(m.book_value)' : 'NULL'}::text AS value
               FROM app.missing_cases m JOIN app.assets a ON a.id = m.asset_id
              WHERE a.branch_id = $1 AND m.status IN ('missing', 'watching', 'write_off_requested')`,
            [branchId, range.from],
          )
        ).rows[0];

        const results = (
          await client.query<{ result: string; n: number }>(
            `SELECT r.result::text AS result, count(*)::int AS n
               FROM app.audit_results r JOIN app.scan_sessions s ON s.id = r.session_id JOIN app.locations l ON l.id = s.location_id
              WHERE ${sessionWhere} AND COALESCE(s.finished_at, s.submitted_at) >= $2::timestamptz AND r.result IN ('misplaced', 'unknown')
              GROUP BY 1`,
            [branchId, range.from],
          )
        ).rows;
        const misplacedTop = (
          await client.query<{ id: string; name: string; n: number }>(
            `SELECT l.id, l.name, count(*)::int AS n
               FROM app.audit_results r JOIN app.scan_sessions s ON s.id = r.session_id JOIN app.locations l ON l.id = s.location_id
              WHERE ${sessionWhere} AND COALESCE(s.finished_at, s.submitted_at) >= $2::timestamptz AND r.result = 'misplaced'
              GROUP BY l.id, l.name ORDER BY n DESC, l.name LIMIT 1`,
            [branchId, range.from],
          )
        ).rows[0] ?? null;

        const coverage = (
          await client.query<{ total: number; on_time: number; overdue: number; due_week: number }>(
            `SELECT count(*)::int AS total,
                    count(*) FILTER (WHERE CASE WHEN l.next_audit_due IS NULL THEN l.last_audited_at IS NOT NULL ELSE l.next_audit_due >= $2::date END)::int AS on_time,
                    count(*) FILTER (WHERE l.next_audit_due < $2::date)::int AS overdue,
                    count(*) FILTER (WHERE l.next_audit_due >= $2::date AND l.next_audit_due < $2::date + 7)::int AS due_week
               FROM app.locations l WHERE l.branch_id = $1 AND l.is_active AND l.expected_asset_count > 0`,
            [branchId, zone.today],
          )
        ).rows[0];

        const daily = (
          await client.query<{ day: string; found: number; missing: number }>(
            `SELECT d::date::text AS day,
                    COALESCE(sum(s.found_count + s.found_from_lost_count), 0)::int AS found, COALESCE(sum(s.missing_count), 0)::int AS missing
               FROM generate_series($2::date - 13, $2::date, '1 day') d
               LEFT JOIN app.scan_sessions s ON s.purpose = 'audit' AND s.status IN ${FINISHED}
                    AND (COALESCE(s.finished_at, s.submitted_at) AT TIME ZONE $3)::date = d::date
                    AND EXISTS (SELECT 1 FROM app.locations l WHERE l.id = s.location_id AND l.branch_id = $1)
              GROUP BY d ORDER BY d`,
            [branchId, zone.today, zone.tz],
          )
        ).rows;

        const categories = (
          await client.query<{ id: string; name: string; colour: string | null; total: number; audited: number }>(
            `SELECT c.id, c.name, c.colour, count(a.id)::int AS total,
                    count(a.id) FILTER (WHERE a.last_audited_at > now() - interval '30 days')::int AS audited
               FROM app.categories c JOIN app.assets a ON a.category_id = c.id AND a.branch_id = $1 AND a.is_active AND a.status <> 'disposed'
              WHERE c.is_active GROUP BY c.id, c.name, c.colour, c.sort_order ORDER BY c.sort_order, c.name LIMIT 12`,
            [branchId],
          )
        ).rows;

        return {
          serverTime: new Date().toISOString(),
          period, from: range.from, to: range.to, timeZone: zone.tz, today: zone.today,
          audited: { sessions: audited.sessions, locations: audited.locations, found: audited.found },
          accuracy: { found: audited.found, expected: audited.expected, pct: audited.expected > 0 ? Math.min(100, Math.round((1000 * audited.found) / audited.expected) / 10) : null },
          missing: { total: missing.total, new: missing.fresh, value: missing.value === null ? null : Number(missing.value) },
          misplaced: { count: results.find((r) => r.result === 'misplaced')?.n ?? 0, topLocation: misplacedTop ? { id: misplacedTop.id, name: misplacedTop.name, count: misplacedTop.n } : null },
          unknown: { count: results.find((r) => r.result === 'unknown')?.n ?? 0 },
          coverage: {
            total: coverage.total, onTime: coverage.on_time, overdue: coverage.overdue, dueThisWeek: coverage.due_week,
            pct: coverage.total > 0 ? Math.round((1000 * coverage.on_time) / coverage.total) / 10 : null,
            targetPct: null as number | null,
          },
          foundVsMissing: daily,
          categoryCoverage: categories.map((c) => ({ id: c.id, name: c.name, colour: c.colour, total: c.total, audited: c.audited, pct: c.total > 0 ? Math.round((1000 * c.audited) / c.total) / 10 : 0 })),
          currency: money ? (await loadCompany(client)).base_currency : null,
          rules: { defaultFrequencyDays: rules.defaultFrequencyDays },
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- D-03 coverage by location -------------------------------------------------------------------------------
  app.get('/api/handheld/dashboard/coverage', { preHandler: pre }, async (request, reply) => {
    try {
      return await ctx(request, async ({ client, userId, branchId, zone }) => {
        const rows = (
          await client.query(
            `SELECT l.id, l.parent_id, l.path::text AS path, l.depth, l.name, l.expected_asset_count, l.last_audited_at, l.next_audit_due::text AS next_audit_due,
                    CASE WHEN l.next_audit_due IS NULL THEN (CASE WHEN l.last_audited_at IS NULL THEN 'never' ELSE 'on_time' END)
                         WHEN l.next_audit_due < $2::date THEN 'overdue'
                         WHEN l.next_audit_due < $2::date + 7 THEN 'due_soon' ELSE 'on_time' END AS state,
                    (SELECT s.found_pct FROM app.scan_sessions s WHERE s.location_id = l.id AND s.purpose = 'audit' AND s.status = 'approved' ORDER BY s.finished_at DESC NULLS LAST LIMIT 1) AS last_found_pct,
                    t.id AS task_id, t.status::text AS task_status, t.progress_pct AS task_progress, (t.assigned_user_id IS NULL OR t.assigned_user_id = $3) AS task_is_mine
               FROM app.locations l
               LEFT JOIN LATERAL (SELECT * FROM app.audit_tasks x WHERE x.location_id = l.id AND x.status IN ('not_started', 'in_progress', 'on_hold', 're_audit') ORDER BY x.due_date LIMIT 1) t ON true
              WHERE l.branch_id = $1 AND l.is_active AND (l.expected_asset_count > 0 OR t.id IS NOT NULL)
              ORDER BY l.path LIMIT 2000`,
            [branchId, zone.today, userId],
          )
        ).rows;
        return { serverTime: new Date().toISOString(), today: zone.today, timeZone: zone.tz, rows };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- D-04 missing and misplaced ------------------------------------------------------------------------------
  app.get('/api/handheld/dashboard/missing', { preHandler: pre }, async (request, reply) => {
    try {
      return await ctx(request, async ({ client, branchId, money, zone }) => {
        const [b1, b2, b3] = MISSING_AGE_BANDS_DAYS;
        const age = `floor(extract(epoch FROM (now() - m.missing_since)) / 86400)::int`;
        const bands = (
          await client.query<{ a: number; b: number; c: number; d: number }>(
            `SELECT count(*) FILTER (WHERE ${age} <= $2)::int AS a, count(*) FILTER (WHERE ${age} > $2 AND ${age} <= $3)::int AS b,
                    count(*) FILTER (WHERE ${age} > $3 AND ${age} <= $4)::int AS c, count(*) FILTER (WHERE ${age} > $4)::int AS d
               FROM app.missing_cases m JOIN app.assets a ON a.id = m.asset_id
              WHERE a.branch_id = $1 AND m.status IN ('missing', 'watching', 'write_off_requested')`,
            [branchId, b1, b2, b3],
          )
        ).rows[0];
        const groups = (
          await client.query(
            `SELECT l.id AS location_id, l.name, l.path::text AS path, count(*)::int AS count, ${money ? 'sum(m.book_value)' : 'NULL::numeric'} AS value,
                    max(${age}) AS oldest_days, count(*) FILTER (WHERE (m.missing_since AT TIME ZONE $2)::date = $3::date)::int AS new_today
               FROM app.missing_cases m JOIN app.assets a ON a.id = m.asset_id JOIN app.locations l ON l.id = a.location_id
              WHERE a.branch_id = $1 AND m.status IN ('missing', 'watching', 'write_off_requested')
              GROUP BY l.id, l.name, l.path ORDER BY count(*) DESC, l.name LIMIT 500`,
            [branchId, zone.tz, zone.today],
          )
        ).rows;
        const misplaced = (
          await client.query(
            `SELECT r.id, r.asset_id, a.asset_code, a.name AS asset_name, a.location_id AS home_location_id, hl.name AS home_location_name,
                    s.location_id AS seen_location_id, sl.name AS seen_location_name, COALESCE(r.seen_at, s.finished_at) AS seen_at
               FROM app.audit_results r
               JOIN app.scan_sessions s ON s.id = r.session_id JOIN app.locations sl ON sl.id = s.location_id
               JOIN app.assets a ON a.id = r.asset_id LEFT JOIN app.locations hl ON hl.id = a.location_id
              WHERE r.result = 'misplaced' AND s.purpose = 'audit' AND s.status IN ${FINISHED} AND sl.branch_id = $1
                AND COALESCE(r.seen_at, s.finished_at) > now() - interval '30 days' AND r.action_taken NOT IN ('department_changed')
              ORDER BY seen_at DESC LIMIT 500`,
            [branchId],
          )
        ).rows;
        const unknown = (
          await client.query(
            `SELECT r.id, r.epc, sl.id AS seen_location_id, sl.name AS seen_location_name, COALESCE(r.seen_at, s.finished_at) AS seen_at
               FROM app.audit_results r
               JOIN app.scan_sessions s ON s.id = r.session_id JOIN app.locations sl ON sl.id = s.location_id
              WHERE r.result = 'unknown' AND r.asset_id IS NULL AND s.purpose = 'audit' AND s.status IN ${FINISHED} AND sl.branch_id = $1
                AND COALESCE(r.seen_at, s.finished_at) > now() - interval '30 days'
              ORDER BY seen_at DESC LIMIT 500`,
            [branchId],
          )
        ).rows;
        return {
          serverTime: new Date().toISOString(), ageBandsDays: MISSING_AGE_BANDS_DAYS,
          bands: [bands.a, bands.b, bands.c, bands.d],
          missingTotal: bands.a + bands.b + bands.c + bands.d, groups, misplaced, unknown,
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- D-05 my performance ---------------------------------------------------------------------------------------
  app.get('/api/handheld/dashboard/performance', { preHandler: pre }, async (request, reply) => {
    try {
      const { days } = z.object({ days: z.coerce.number().int().refine((n) => n === 7 || n === 30, 'Use 7 or 30.').default(7) }).parse(request.query ?? {});
      return await ctx(request, async ({ client, userId, zone }) => {
        const mine = `s.started_by = $1 AND s.purpose = 'audit' AND s.status NOT IN ('abandoned', 'scanning', 'paused') AND (COALESCE(s.finished_at, s.started_at) AT TIME ZONE $3)::date > $2::date - $4::int`;
        const tot = (
          await client.query<{ audits: number; waiting: number; scanned: number; found: number; expected: number; reads: number; seconds: number }>(
            `SELECT count(*)::int AS audits, count(*) FILTER (WHERE s.status = 'submitted')::int AS waiting, COALESCE(sum(s.tags_read_count), 0)::int AS scanned,
                    COALESCE(sum(s.found_count + s.found_from_lost_count), 0)::int AS found, COALESCE(sum(s.expected_count), 0)::int AS expected,
                    COALESCE(sum(s.total_reads), 0)::int AS reads, COALESCE(sum(s.duration_seconds), 0)::int AS seconds
               FROM app.scan_sessions s WHERE ${mine}`,
            [userId, zone.today, zone.tz, days],
          )
        ).rows[0];
        const perDay = (
          await client.query<{ day: string; items: number }>(
            `SELECT d::date::text AS day, COALESCE(sum(s.tags_read_count), 0)::int AS items
               FROM generate_series($2::date - ($4::int - 1), $2::date, '1 day') d
               LEFT JOIN app.scan_sessions s ON s.started_by = $1 AND s.purpose = 'audit' AND s.status NOT IN ('abandoned', 'scanning', 'paused')
                    AND (COALESCE(s.finished_at, s.started_at) AT TIME ZONE $3)::date = d::date
              GROUP BY d ORDER BY d`,
            [userId, zone.today, zone.tz, days],
          )
        ).rows;
        const best = perDay.reduce<{ day: string; items: number } | null>((b, r) => (r.items > 0 && (!b || r.items > b.items) ? r : b), null);
        return {
          serverTime: new Date().toISOString(), days, today: zone.today, timeZone: zone.tz,
          auditsDone: tot.audits, waitingApproval: tot.waiting, itemsScanned: tot.scanned,
          accuracyPct: tot.expected > 0 ? Math.min(100, Math.round((1000 * tot.found) / tot.expected) / 10) : null,
          scansPerHour: tot.seconds > 0 ? Math.round((tot.reads * 3600) / tot.seconds) : null,
          perDay, bestDay: best,
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- D-06 layout, saved per person for the handheld ----------------------------------------------------------
  app.get('/api/handheld/dashboard/layout', { preHandler: pre }, async (request, reply) => {
    try {
      return await ctx(request, async ({ client, userId }) => {
        const row = (await client.query<{ widgets: unknown }>(`SELECT widgets FROM app.dashboard_layouts WHERE user_id = $1 AND client = 'handheld'`, [userId])).rows[0];
        return { widgets: row?.widgets ?? null, keys: widgetKeys };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put('/api/handheld/dashboard/layout', { preHandler: pre }, async (request, reply) => {
    try {
      const body = layoutSchema.safeParse(request.body ?? {});
      if (!body.success) throw new HttpError(400, 'That layout is not valid.');
      const auth = request.auth!;
      return await ctx(request, async ({ client, userId }) => {
        await client.query(
          `INSERT INTO app.dashboard_layouts (company_id, user_id, client, widgets, created_by, updated_by) VALUES ($1, $2, 'handheld', $3::jsonb, $2, $2)
           ON CONFLICT (user_id, client) DO UPDATE SET widgets = EXCLUDED.widgets, updated_by = EXCLUDED.updated_by`,
          [auth.companyId, userId, JSON.stringify(body.data.widgets)],
        );
        return { ok: true };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
