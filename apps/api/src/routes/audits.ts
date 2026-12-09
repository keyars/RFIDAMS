import { memoQuery } from '../lib/memo.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { toCsvRow } from '../lib/csv.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import {
  addDays,
  applyApproval,
  applyRejection,
  AuditHttpError,
  expectedCountFor,
  generatePlanTasks,
  nextNumber,
  PLAN_SELECT,
  previewPlan,
  todayIso,
  topUpActivePlans,
  type ActorContext,
  type PlanRow,
} from '../lib/audit-engine.js';
import { noticeAuditRejected } from '../lib/event-notices.js';
import { buildAuditResultPdf } from '../lib/audit-pdf.js';
import { loadCompanyPdfBranding } from '../lib/pdf-template.js';
import { readStoredFile } from '../lib/files.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

function tenant(auth: AuthSessionContext) {
  return { companyId: auth.companyId, userId: auth.userId, scopeAll: auth.scopeAll, scopePaths: auth.scopePaths };
}
function actorOf(auth: AuthSessionContext, ip?: string | null): ActorContext {
  return { companyId: auth.companyId, userId: auth.userId, ip: ip ?? null };
}
function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof AuditHttpError) return reply.status(err.statusCode).send({ error: err.message, ...(err.extra ?? {}) });
  const pg = err as { code?: string; message?: string; constraint?: string };
  if (pg.code === '23514') {
    if (pg.constraint === 'chk_scan_sessions_no_self_review') return reply.status(403).send({ error: 'You counted this audit. Another reviewer must approve it.' });
    return reply.status(409).send({ error: pg.message ?? 'This change breaks an audit rule.' });
  }
  if (pg.code === '42501') return reply.status(403).send({ error: 'Outside your permitted branch scope.' });
  if (pg.code === '23505') return reply.status(409).send({ error: 'That already exists.' });
  throw err;
}

const LOCATION_LABEL_SQL = (alias: string) =>
  `(SELECT string_agg(p.name, ' › ' ORDER BY nlevel(p.path)) FROM app.locations p WHERE ${alias}.path <@ p.path)`;

const TASK_STATUSES = ['not_started', 'in_progress', 'on_hold', 'to_review', 'approved', 're_audit', 'cancelled'];
const OPEN_STATUSES = `('not_started', 'in_progress', 'on_hold')`;

const PLAN_TYPE_LABEL: Record<string, string> = { cycle_count: 'Cycle count', scheduled: 'Scheduled', full: 'Full', spot: 'Spot' };

function ruleText(p: { type: string; cover_every_days: number | null; working_days: number[] }): string {
  if (p.type === 'full') return 'Every location once, all branches together';
  if (p.type === 'spot') return 'One-off check of chosen locations';
  const days = p.working_days?.length === 7 ? 'every day' : `${p.working_days?.length ?? 5} working days a week`;
  return `Every location every ${p.cover_every_days ?? 30} days · ${days}`;
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------
const planSchema = z.object({
  name: z.string().trim().min(2, 'Give the plan a name').max(120),
  type: z.enum(['cycle_count', 'scheduled', 'full', 'spot']),
  locationIds: z.array(z.string().uuid()).min(1, 'Choose at least one location'),
  categoryIds: z.array(z.string().uuid()).optional().default([]),
  coverEveryDays: z.number().int().min(1).max(730).nullable().optional(),
  weighting: z.enum(['none', 'value', 'category_risk']).optional().default('none'),
  workingDays: z.array(z.number().int().min(1).max(7)).min(1).optional().default([1, 2, 3, 4, 5]),
  splitLargeLocations: z.boolean().optional().default(true),
  splitThreshold: z.number().int().min(50).max(100000).nullable().optional(),
  requiresApproval: z.boolean().optional().default(true),
  tolerancePct: z.number().min(0).max(100).nullable().optional(),
  freezeMoves: z.boolean().optional().default(false),
  assigneeUserId: z.string().uuid().nullable().optional(),
  assigneeTeam: z.string().trim().max(80).nullable().optional(),
  deviceId: z.string().uuid().nullable().optional(),
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});
type PlanInput = z.infer<typeof planSchema>;

const assignSchema = z.object({
  taskIds: z.array(z.string().uuid()).min(1).max(2000),
  assignedUserId: z.string().uuid().nullable().optional(),
  assignedTeam: z.string().trim().max(80).nullable().optional(),
  assignedDeviceId: z.string().uuid().nullable().optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const decisionSchema = z.object({
  resultIds: z.array(z.string().uuid()).max(20000).optional(),
  all: z.boolean().optional(),
  decision: z.enum(['mark_missing', 're_audit', 'watchlist', 'accept']),
  watchlistId: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(300).optional(),
});

const OUTSIDE_SCOPE = 'This plan covers locations outside your branches. Ask someone with access to all of them.';

async function scopePathsFor(client: PoolClient, locationIds: string[]): Promise<string[]> {
  // Row-level security hides out-of-scope locations; never silently drop them from a plan
  const r = await client.query<{ path: string; is_active: boolean }>(`SELECT path::text, is_active FROM app.locations WHERE id = ANY($1::uuid[])`, [locationIds]);
  if (r.rows.length < new Set(locationIds).size) throw new AuditHttpError(403, OUTSIDE_SCOPE);
  return r.rows.filter((x) => x.is_active).map((x) => x.path);
}

/** Branch-limited users may only change plans that sit entirely inside their own scope. */
async function assertPlanInScope(client: PoolClient, auth: AuthSessionContext, planId: string) {
  if (auth.scopeAll) return;
  const r = await client.query<{ outside: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM unnest(p.location_scope) x WHERE NOT COALESCE(x <@ $2::ltree[], false)) AS outside
       FROM app.audit_plans p WHERE p.id = $1`,
    [planId, auth.scopePaths],
  );
  if (r.rows[0]?.outside) throw new AuditHttpError(403, OUTSIDE_SCOPE);
}

/**
 * Task generation is a company-wide system job: run it with full scope so a branch-limited
 * viewer does not generate (and mark as done) only their own branch's share of a plan.
 */
async function topUpAllPlans(auth: AuthSessionContext) {
  await withTenantContext({ ...tenant(auth), scopeAll: true }, (client) => topUpActivePlans(client, actorOf(auth)));
}

function planInputToRow(d: PlanInput, scope: string[]) {
  return {
    name: d.name,
    type: d.type,
    location_scope: scope,
    category_scope: d.categoryIds,
    cover_every_days: d.type === 'cycle_count' || d.type === 'scheduled' ? d.coverEveryDays ?? 30 : null,
    weighting: d.weighting,
    working_days: d.workingDays,
    split_large_locations: d.splitLargeLocations,
    split_threshold: d.splitThreshold ?? 3000,
    default_assignee_user_id: d.assigneeUserId ?? null,
    default_assignee_team: d.assigneeTeam ?? null,
    default_device_id: d.deviceId ?? null,
    starts_on: d.startsOn,
    ends_on: d.endsOn ?? null,
  } satisfies Omit<PlanRow, 'id' | 'plan_code' | 'status' | 'generated_through'>;
}

async function logActivity(client: PoolClient, auth: AuthSessionContext, ip: string | null, action: string, entityType: string, entityId: string | null, summary: string) {
  await client.query(
    `INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary)
     VALUES ($1, $2, $3::inet, 'data', 'audits', $4, $5, $6, $7)`,
    [auth.companyId, auth.userId, ip, action, entityType, entityId, summary],
  );
}

export async function registerAuditRoutes(app: FastifyInstance) {
  const read = [requireAuth, requirePermission('audit.read')];
  const plan = [requireAuth, requirePermission('audit.plan')];
  const approve = [requireAuth, requirePermission('audit.approve')];

  // ---- Lookups ----
  app.get('/api/audits/lookups', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      const locs = (
        await client.query<{ id: string; parent_id: string | null; path: string; name: string; type: string; depth: number; branch_id: string; branch_name: string }>(
          `SELECT l.id, l.parent_id, l.path::text, l.name, l.type::text, l.depth, l.branch_id, b.name AS branch_name
             FROM app.locations l JOIN app.branches b ON b.id = l.branch_id
            WHERE l.is_active = true ORDER BY l.path`,
        )
      ).rows;
      const direct = (
        await memoQuery<{ location_id: string; cnt: number }>(client, 
          `SELECT location_id, count(*)::int AS cnt FROM app.assets
            WHERE is_active = true AND status NOT IN ('disposed', 'reverted', 'in_transit') GROUP BY location_id`,
        )
      ).rows;
      const dmap = new Map(direct.map((d) => [d.location_id, d.cnt]));
      const locations = locs.map((l) => {
        let n = 0;
        const prefix = `${l.path}.`;
        for (const o of locs) if (o.id === l.id || o.path.startsWith(prefix)) n += dmap.get(o.id) ?? 0;
        return { id: l.id, parentId: l.parent_id, name: l.name, type: l.type, depth: l.depth, branchId: l.branch_id, branchName: l.branch_name, assets: n };
      });
      const categories = (await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.categories WHERE is_active = true ORDER BY name`)).rows;
      const auditors = (
        await client.query<{ id: string; full_name: string; role: string }>(
          `SELECT DISTINCT u.id, u.full_name, r.name AS role
             FROM app.users u
             JOIN app.roles r ON r.id = u.role_id
             JOIN app.role_permissions rp ON rp.role_id = r.id AND rp.permission_key = 'audit.execute_handheld'
            WHERE u.status = 'active'
            ORDER BY u.full_name LIMIT 300`,
        )
      ).rows;
      const devices = (
        await client.query<{ id: string; name: string; branch_id: string }>(`SELECT id, name, branch_id FROM app.devices WHERE status = 'active' ORDER BY name`)
      ).rows;
      const teams = (
        await client.query<{ team: string }>(
          `SELECT DISTINCT team FROM (
             SELECT assigned_team AS team FROM app.audit_tasks WHERE assigned_team IS NOT NULL
             UNION SELECT default_assignee_team FROM app.audit_plans WHERE default_assignee_team IS NOT NULL
           ) t ORDER BY team`,
        )
      ).rows.map((r) => r.team);
      const watchlists = (await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.watchlists WHERE is_active = true ORDER BY name`)).rows;
      const plans = (await client.query<{ id: string; name: string; type: string }>(`SELECT id, name, type::text FROM app.audit_plans WHERE status <> 'ended' ORDER BY name`)).rows;
      return {
        locations,
        categories,
        auditors: auditors.map((a) => ({ id: a.id, name: a.full_name, role: a.role })),
        devices: devices.map((d) => ({ id: d.id, name: d.name, branchId: d.branch_id })),
        teams,
        watchlists,
        plans,
        permissions: {
          plan: auth.permissions.includes('audit.plan'),
          approve: auth.permissions.includes('audit.approve'),
          financial: auth.permissions.includes('asset.view_financial'),
        },
      };
    });
  });

  // ---- Today summary ----
  app.get('/api/audits/summary', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const { branch } = request.query as { branch?: string };
    const branchId = isUuid(branch) ? branch : null;
    await topUpAllPlans(auth);
    return withTenantContext(tenant(auth), async (client) => {
      const today = await todayIso(client);
      const k = (
        await client.query<{
          due_today: number;
          due_branches: number;
          in_progress: number;
          completed_today: number;
          live: number;
          to_review: number;
          on_hold: number;
          overdue: number;
          oldest_overdue: string | null;
        }>(
          `SELECT
             count(*) FILTER (WHERE t.due_date = $1::date AND t.status <> 'cancelled')::int AS due_today,
             count(DISTINCT l.branch_id) FILTER (WHERE t.due_date = $1::date AND t.status <> 'cancelled')::int AS due_branches,
             count(*) FILTER (WHERE t.status = 'in_progress')::int AS in_progress,
             (SELECT count(*)::int FROM app.scan_sessions s JOIN app.locations sl ON sl.id = s.location_id
               WHERE s.purpose = 'audit' AND s.status = 'approved'
                 AND COALESCE(s.reviewed_at, s.submitted_at, s.finished_at, s.started_at)::date = $1::date
                 AND ($2::uuid IS NULL OR sl.branch_id = $2)) AS completed_today,
             (SELECT count(*)::int FROM app.scan_sessions s JOIN app.locations sl ON sl.id = s.location_id
               WHERE s.purpose = 'audit' AND s.status IN ('scanning', 'paused') AND ($2::uuid IS NULL OR sl.branch_id = $2)) AS live,
             count(*) FILTER (WHERE t.status = 'to_review')::int AS to_review,
             count(*) FILTER (WHERE t.status = 'on_hold')::int AS on_hold,
             count(*) FILTER (WHERE t.due_date < $1::date AND t.status IN ${OPEN_STATUSES})::int AS overdue,
             min(t.due_date) FILTER (WHERE t.due_date < $1::date AND t.status IN ${OPEN_STATUSES})::text AS oldest_overdue
           FROM app.audit_tasks t JOIN app.locations l ON l.id = t.location_id
          WHERE ($2::uuid IS NULL OR l.branch_id = $2)`,
          [today, branchId],
        )
      ).rows[0];
      const cov = (
        await client.query<{ total: number; audited: number }>(
          `SELECT count(*)::int AS total, count(*) FILTER (WHERE last_audited_at >= now() - interval '30 days')::int AS audited
             FROM app.locations WHERE is_active = true AND ($1::uuid IS NULL OR branch_id = $1)`,
          [branchId],
        )
      ).rows[0];
      const plans = (
        await client.query<{
          id: string;
          plan_code: string;
          name: string;
          type: string;
          cover_every_days: number | null;
          working_days: number[];
          scope_names: string[];
          total: number;
          done: number;
          next_due: string | null;
        }>(
          `SELECT p.id, p.plan_code, p.name, p.type::text, p.cover_every_days, p.working_days,
                  (SELECT array_agg(l.name ORDER BY l.path) FROM app.locations l WHERE l.path = ANY(p.location_scope)) AS scope_names,
                  count(t.id) FILTER (WHERE t.status <> 'cancelled' AND t.due_date BETWEEN ($1::date - COALESCE(p.cover_every_days, 3650)) AND $1::date)::int AS total,
                  count(t.id) FILTER (WHERE t.status = 'approved' AND t.due_date BETWEEN ($1::date - COALESCE(p.cover_every_days, 3650)) AND $1::date)::int AS done,
                  min(t.due_date) FILTER (WHERE t.status = 'not_started' AND t.due_date >= $1::date)::text AS next_due
             FROM app.audit_plans p
             LEFT JOIN app.audit_tasks t ON t.plan_id = p.id
             LEFT JOIN app.locations tl ON tl.id = t.location_id
            WHERE p.status = 'active' AND ($2::uuid IS NULL OR tl.branch_id = $2 OR t.id IS NULL)
            GROUP BY p.id
            ORDER BY p.name`,
          [today, branchId],
        )
      ).rows;
      const next7 = (
        await client.query<{ day: string; n: number }>(
          `SELECT d::date::text AS day, count(t.id)::int AS n
             FROM generate_series($1::date + 1, $1::date + 7, interval '1 day') d
             LEFT JOIN app.audit_tasks t ON t.due_date = d::date AND t.status <> 'cancelled'
               AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM app.locations l WHERE l.id = t.location_id AND l.branch_id = $2))
            GROUP BY d ORDER BY d`,
          [today, branchId],
        )
      ).rows;
      const oldestDays = k.oldest_overdue ? Math.round((new Date(`${today}T00:00:00Z`).getTime() - new Date(`${k.oldest_overdue}T00:00:00Z`).getTime()) / 86400000) : 0;
      return {
        today,
        kpis: {
          dueToday: k.due_today,
          dueBranches: k.due_branches,
          inProgress: k.in_progress,
          completedToday: k.completed_today,
          liveSessions: k.live,
          toReview: k.to_review,
          onHold: k.on_hold,
          overdue: k.overdue,
          oldestOverdueDays: oldestDays,
          coveragePct: cov.total > 0 ? Math.round((100 * cov.audited) / cov.total) : 0,
          coverageAudited: cov.audited,
          coverageTotal: cov.total,
        },
        activePlans: plans.map((p) => ({
          id: p.id,
          code: p.plan_code,
          name: p.name,
          type: p.type,
          typeLabel: PLAN_TYPE_LABEL[p.type] ?? p.type,
          rule: ruleText(p),
          scope: (p.scope_names ?? []).join(', ') || '—',
          progressPct: p.total > 0 ? Math.round((100 * p.done) / p.total) : 0,
          done: p.done,
          total: p.total,
          nextDue: p.next_due,
        })),
        next7,
      };
    });
  });

  // ---- Tasks ----
  app.get('/api/audits/tasks', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const qs = request.query as {
      date?: string;
      from?: string;
      to?: string;
      status?: string;
      planId?: string;
      branch?: string;
      assignee?: string;
      unassigned?: string;
      q?: string;
      page?: string;
      pageSize?: string;
    };
    const page = Math.max(1, Number(qs.page) || 1);
    const pageSize = Math.min(200, Math.max(5, Number(qs.pageSize) || 50));
    return withTenantContext(tenant(auth), async (client) => {
      const today = await todayIso(client);
      const clauses: string[] = ['$1::date IS NOT NULL'];
      const params: unknown[] = [today];
      const p = (v: unknown) => {
        params.push(v);
        return `$${params.length}`;
      };
      const dateRe = /^\d{4}-\d{2}-\d{2}$/;
      if (qs.date && dateRe.test(qs.date)) clauses.push(`t.due_date = ${p(qs.date)}::date`);
      if (qs.from && dateRe.test(qs.from)) clauses.push(`t.due_date >= ${p(qs.from)}::date`);
      if (qs.to && dateRe.test(qs.to)) clauses.push(`t.due_date <= ${p(qs.to)}::date`);
      if (qs.status === 'overdue') clauses.push(`t.due_date < $1::date AND t.status IN ${OPEN_STATUSES}`);
      else if (qs.status === 'open') clauses.push(`t.status IN ${OPEN_STATUSES}`);
      else if (qs.status && TASK_STATUSES.includes(qs.status)) clauses.push(`t.status = ${p(qs.status)}::app.audit_task_status`);
      else clauses.push(`t.status <> 'cancelled'`);
      if (isUuid(qs.planId)) clauses.push(`t.plan_id = ${p(qs.planId)}::uuid`);
      if (isUuid(qs.branch)) clauses.push(`l.branch_id = ${p(qs.branch)}::uuid`);
      if (isUuid(qs.assignee)) clauses.push(`t.assigned_user_id = ${p(qs.assignee)}::uuid`);
      if (qs.unassigned === 'true') clauses.push(`t.assigned_user_id IS NULL AND t.assigned_team IS NULL`);
      if (qs.q?.trim()) clauses.push(`(l.name ILIKE ${p(`%${qs.q.trim()}%`)} OR b.name ILIKE $${params.length})`);
      const where = clauses.join(' AND ');
      const total = (
        await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM app.audit_tasks t JOIN app.locations l ON l.id = t.location_id JOIN app.branches b ON b.id = l.branch_id WHERE ${where}`,
          params,
        )
      ).rows[0].n;
      const rows = (
        await client.query<{
          id: string;
          location_id: string;
          location_name: string;
          location_label: string;
          branch_name: string;
          plan_id: string | null;
          plan_name: string | null;
          due_date: string;
          status: string;
          expected_count: number;
          progress_pct: string;
          assignee: string | null;
          assigned_user_id: string | null;
          assigned_team: string | null;
          device_name: string | null;
          assigned_device_id: string | null;
          session_id: string | null;
          session_code: string | null;
          session_status: string | null;
          pending: number | null;
          found_count: number | null;
          missing_count: number | null;
          is_re_audit: boolean;
        }>(
          `SELECT t.id, l.id AS location_id, l.name AS location_name, ${LOCATION_LABEL_SQL('l')} AS location_label, b.name AS branch_name,
                  p.id AS plan_id, p.name AS plan_name, t.due_date::text, t.status::text, t.expected_count, t.progress_pct::text,
                  u.full_name AS assignee, t.assigned_user_id, t.assigned_team, d.name AS device_name, t.assigned_device_id,
                  s.id AS session_id, s.session_code, s.status::text AS session_status, s.pending_action_count AS pending,
                  s.found_count, s.missing_count, (t.re_audit_of_task_id IS NOT NULL) AS is_re_audit
             FROM app.audit_tasks t
             JOIN app.locations l ON l.id = t.location_id
             JOIN app.branches b ON b.id = l.branch_id
             LEFT JOIN app.audit_plans p ON p.id = t.plan_id
             LEFT JOIN app.users u ON u.id = t.assigned_user_id
             LEFT JOIN app.devices d ON d.id = t.assigned_device_id
             LEFT JOIN app.scan_sessions s ON s.id = t.latest_session_id
            WHERE ${where}
            ORDER BY t.due_date ASC, CASE t.status WHEN 'in_progress' THEN 0 WHEN 'on_hold' THEN 1 WHEN 'to_review' THEN 2 WHEN 'not_started' THEN 3 ELSE 4 END, b.name, l.path
            LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
          params,
        )
      ).rows;
      return {
        today,
        total,
        page,
        pageSize,
        items: rows.map((r) => ({
          id: r.id,
          locationId: r.location_id,
          locationName: r.location_name,
          locationLabel: r.location_label,
          branchName: r.branch_name,
          planId: r.plan_id,
          planName: r.plan_name ?? (r.is_re_audit ? 'Re-audit' : 'Spot check'),
          dueDate: r.due_date,
          status: r.status,
          overdue: r.due_date < today && ['not_started', 'in_progress', 'on_hold'].includes(r.status),
          expected: r.expected_count,
          progressPct: Number(r.progress_pct),
          assignedUserId: r.assigned_user_id,
          assignedTeam: r.assigned_team,
          assignedDeviceId: r.assigned_device_id,
          assignedLabel: [r.assignee ?? r.assigned_team, r.device_name].filter(Boolean).join(' · ') || 'Unassigned',
          sessionId: r.session_id,
          sessionCode: r.session_code,
          sessionStatus: r.session_status,
          pendingDecisions: r.pending ?? 0,
          found: r.found_count,
          missing: r.missing_count,
          isReAudit: r.is_re_audit,
        })),
      };
    });
  });

  app.get('/api/audits/tasks/:id', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid task.' });
    return withTenantContext(tenant(auth), async (client) => {
      const today = await todayIso(client);
      const t = (
        await client.query<{
          id: string;
          location_id: string;
          location_label: string;
          branch_name: string;
          plan_id: string | null;
          plan_name: string | null;
          due_date: string;
          status: string;
          expected_count: number;
          progress_pct: string;
          assigned_user_id: string | null;
          assignee: string | null;
          assigned_team: string | null;
          assigned_device_id: string | null;
          device_name: string | null;
          created_at: Date;
          started_at: Date | null;
          submitted_at: Date | null;
          approved_at: Date | null;
          cancel_reason: string | null;
          re_audit_of_task_id: string | null;
          task_code: string;
          assigner_note: string | null;
        }>(
          `SELECT t.id, t.location_id, ${LOCATION_LABEL_SQL('l')} AS location_label, b.name AS branch_name, p.id AS plan_id, p.name AS plan_name,
                  t.due_date::text, t.status::text, t.expected_count, t.progress_pct::text, t.assigned_user_id, u.full_name AS assignee,
                  t.assigned_team, t.assigned_device_id, d.name AS device_name, t.created_at, t.started_at, t.submitted_at, t.approved_at,
                  t.cancel_reason, t.re_audit_of_task_id, t.task_code, t.assigner_note
             FROM app.audit_tasks t
             JOIN app.locations l ON l.id = t.location_id
             JOIN app.branches b ON b.id = l.branch_id
             LEFT JOIN app.audit_plans p ON p.id = t.plan_id
             LEFT JOIN app.users u ON u.id = t.assigned_user_id
             LEFT JOIN app.devices d ON d.id = t.assigned_device_id
            WHERE t.id = $1`,
          [id],
        )
      ).rows[0];
      if (!t) return reply.status(404).send({ error: 'Task not found.' });
      const sessions = (
        await client.query<{ id: string; session_code: string; status: string; started_at: Date; finished_at: Date | null; found_count: number; missing_count: number; pending_action_count: number; counter: string }>(
          `SELECT s.id, s.session_code, s.status::text, s.started_at, s.finished_at, s.found_count, s.missing_count, s.pending_action_count, u.full_name AS counter
             FROM app.scan_sessions s JOIN app.users u ON u.id = s.started_by
            WHERE s.audit_task_id = $1 ORDER BY s.started_at DESC`,
          [id],
        )
      ).rows;
      const files = (
        await client.query<{ file_id: string; name: string | null; mime_type: string; size_bytes: string; caption: string | null }>(
          `SELECT f.file_id, x.original_name AS name, x.mime_type, x.size_bytes::text, f.caption FROM app.audit_task_files f JOIN app.files x ON x.id = f.file_id WHERE f.task_id = $1 ORDER BY f.created_at`,
          [id],
        )
      ).rows;
      return {
        id: t.id,
        taskCode: t.task_code,
        note: t.assigner_note,
        files: files.map((f) => ({ fileId: f.file_id, name: f.name ?? 'File', mime: f.mime_type, size: Number(f.size_bytes), caption: f.caption })),
        locationId: t.location_id,
        locationLabel: t.location_label,
        branchName: t.branch_name,
        planId: t.plan_id,
        planName: t.plan_name,
        dueDate: t.due_date,
        status: t.status,
        overdue: t.due_date < today && ['not_started', 'in_progress', 'on_hold'].includes(t.status),
        expected: t.expected_count,
        progressPct: Number(t.progress_pct),
        assignedUserId: t.assigned_user_id,
        assignedLabel: t.assignee,
        assignedTeam: t.assigned_team,
        assignedDeviceId: t.assigned_device_id,
        deviceName: t.device_name,
        cancelReason: t.cancel_reason,
        reAuditOfTaskId: t.re_audit_of_task_id,
        timeline: [
          { label: 'Created', at: t.created_at },
          { label: 'Started on handheld', at: t.started_at },
          { label: 'Count finished, on hold', at: sessions.find((s) => s.finished_at)?.finished_at ?? null },
          { label: 'Submitted for review', at: t.submitted_at },
          { label: 'Approved', at: t.approved_at },
        ].filter((e) => e.at),
        sessions: sessions.map((s) => ({
          id: s.id,
          code: s.session_code,
          status: s.status,
          startedAt: s.started_at,
          finishedAt: s.finished_at,
          found: s.found_count,
          missing: s.missing_count,
          pending: s.pending_action_count,
          countedBy: s.counter,
        })),
      };
    });
  });

  app.post('/api/audits/tasks/assign', { preHandler: plan }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = assignSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Choose tasks and who to assign them to.' });
    const d = parsed.data;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const res = await client.query(
          `UPDATE app.audit_tasks
              SET assigned_user_id = CASE WHEN $2 THEN $3::uuid ELSE assigned_user_id END,
                  assigned_team = CASE WHEN $2 THEN $4 ELSE assigned_team END,
                  assigned_device_id = CASE WHEN $5 THEN $6::uuid ELSE assigned_device_id END,
                  due_date = COALESCE($7::date, due_date),
                  updated_by = $8
            WHERE id = ANY($1::uuid[]) AND status IN ('not_started', 'in_progress', 'on_hold', 're_audit')`,
          [
            d.taskIds,
            d.assignedUserId !== undefined || d.assignedTeam !== undefined,
            d.assignedUserId ?? null,
            d.assignedTeam ?? null,
            d.assignedDeviceId !== undefined,
            d.assignedDeviceId ?? null,
            d.dueDate ?? null,
            auth.userId,
          ],
        );
        const who = d.assignedUserId
          ? (await client.query<{ full_name: string }>(`SELECT full_name FROM app.users WHERE id = $1`, [d.assignedUserId])).rows[0]?.full_name
          : d.assignedTeam;
        await logActivity(client, auth, request.ip || null, 'audit_task.assigned', 'audit_task', null, `Assigned ${res.rowCount ?? 0} audit task(s) to ${who ?? 'nobody'}${d.dueDate ? `, due ${d.dueDate}` : ''}`);
        return { ok: true, updated: res.rowCount ?? 0 };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch('/api/audits/tasks/:id', { preHandler: plan }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { dueDate?: string; assignedUserId?: string | null; assignedTeam?: string | null; assignedDeviceId?: string | null; note?: string | null };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid task.' });
    if (body.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate)) return reply.status(400).send({ error: 'Invalid date.' });
    if (body.note !== undefined && body.note !== null && (typeof body.note !== 'string' || body.note.length > 1000)) return reply.status(400).send({ error: 'The note can be at most 1,000 characters.' });
    const note = body.note === undefined ? undefined : body.note === null ? null : body.note.trim() || null;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const res = await client.query(
          `UPDATE app.audit_tasks
              SET due_date = COALESCE($2::date, due_date),
                  assigned_user_id = CASE WHEN $3 THEN $4::uuid ELSE assigned_user_id END,
                  assigned_team = CASE WHEN $3 THEN $5 ELSE assigned_team END,
                  assigned_device_id = CASE WHEN $6 THEN $7::uuid ELSE assigned_device_id END,
                  assigner_note = CASE WHEN $9 THEN $10 ELSE assigner_note END,
                  updated_by = $8
            WHERE id = $1 AND status NOT IN ('approved', 'cancelled')`,
          [
            id,
            body.dueDate ?? null,
            'assignedUserId' in body || 'assignedTeam' in body,
            body.assignedUserId ?? null,
            body.assignedTeam ?? null,
            'assignedDeviceId' in body,
            body.assignedDeviceId ?? null,
            auth.userId,
            note !== undefined,
            note ?? null,
          ],
        );
        if (!res.rowCount) throw new AuditHttpError(409, 'Approved or cancelled tasks cannot be changed.');
        await logActivity(client, auth, request.ip || null, 'audit_task.updated', 'audit_task', id, `Updated audit task${body.dueDate ? ` due date to ${body.dueDate}` : ''}${note !== undefined ? ' note' : ''}`);
        return { ok: true };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Attachments people on the floor need (a floor plan, a photo of the cabinet). The file is uploaded first with POST /api/files.
  app.post('/api/audits/tasks/:id/files', { preHandler: plan }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const body = z.object({ fileId: z.string().uuid(), caption: z.string().trim().max(200).optional() }).safeParse(request.body ?? {});
    if (!isUuid(id) || !body.success) return reply.status(400).send({ error: 'Choose a file to attach.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const t = (await client.query<{ status: string; task_code: string }>(`SELECT status::text, task_code FROM app.audit_tasks WHERE id = $1`, [id])).rows[0];
        if (!t) throw new AuditHttpError(404, 'Task not found.');
        if (['approved', 'cancelled'].includes(t.status)) throw new AuditHttpError(409, 'Approved or cancelled tasks cannot be changed.');
        const n = (await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM app.audit_task_files WHERE task_id = $1`, [id])).rows[0]!.n;
        if (Number(n) >= 10) throw new AuditHttpError(409, 'A task can have at most 10 attachments.');
        await client.query(
          `INSERT INTO app.audit_task_files (company_id, task_id, file_id, caption, created_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (task_id, file_id) DO NOTHING`,
          [auth.companyId, id, body.data.fileId, body.data.caption ?? null, auth.userId],
        );
        await logActivity(client, auth, request.ip || null, 'audit_task.updated', 'audit_task', id, `Attached a file to ${t.task_code}`);
        return reply.status(201).send({ ok: true });
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete('/api/audits/tasks/:id/files/:fileId', { preHandler: plan }, async (request, reply) => {
    const auth = request.auth!;
    const { id, fileId } = request.params as { id: string; fileId: string };
    if (!isUuid(id) || !isUuid(fileId)) return reply.status(400).send({ error: 'Invalid file.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const r = await client.query(`DELETE FROM app.audit_task_files WHERE task_id = $1 AND file_id = $2`, [id, fileId]);
        if (!r.rowCount) throw new AuditHttpError(404, 'That file is not attached.');
        await logActivity(client, auth, request.ip || null, 'audit_task.updated', 'audit_task', id, 'Removed an attachment');
        return { ok: true };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/api/audits/tasks/:id/files/:fileId', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const { id, fileId } = request.params as { id: string; fileId: string };
    if (!isUuid(id) || !isUuid(fileId)) return reply.status(400).send({ error: 'Invalid file.' });
    try {
      const file = await withTenantContext(tenant(auth), async (client) => {
        const ok = (await client.query(`SELECT 1 FROM app.audit_task_files f JOIN app.audit_tasks t ON t.id = f.task_id WHERE f.task_id = $1 AND f.file_id = $2`, [id, fileId])).rowCount;
        if (!ok) throw new AuditHttpError(404, 'File not found.');
        return readStoredFile(client, fileId);
      });
      return reply.header('content-type', file.mime).header('content-disposition', `attachment; filename="${file.name.replace(/"/g, '')}"`).send(file.data);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/audits/tasks/:id/cancel', { preHandler: plan }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const reason = String((request.body as { reason?: string } | undefined)?.reason ?? '').trim();
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid task.' });
    if (!reason) return reply.status(400).send({ error: 'Give a reason for cancelling.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const res = await client.query(
          `UPDATE app.audit_tasks SET status = 'cancelled', cancel_reason = $2, updated_by = $3 WHERE id = $1 AND status = 'not_started'`,
          [id, reason, auth.userId],
        );
        if (!res.rowCount) throw new AuditHttpError(409, 'Only tasks that have not started can be cancelled.');
        await logActivity(client, auth, request.ip || null, 'audit_task.cancelled', 'audit_task', id, `Cancelled audit task: ${reason}`);
        return { ok: true };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/audits/tasks/:id/re-audit', { preHandler: plan }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { dueDate?: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid task.' });
    try {
      const out = await withTenantContext(tenant(auth), async (client) => {
        const t = (
          await client.query<{ location_id: string; plan_id: string | null; assigned_user_id: string | null; assigned_team: string | null; assigned_device_id: string | null }>(
            `SELECT location_id, plan_id, assigned_user_id, assigned_team, assigned_device_id FROM app.audit_tasks WHERE id = $1`,
            [id],
          )
        ).rows[0];
        if (!t) throw new AuditHttpError(404, 'Task not found.');
        const today = await todayIso(client);
        const due = body.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(body.dueDate) ? body.dueDate : addDays(today, 1);
        const expected = await expectedCountFor(client, t.location_id);
        const nt = (
          await client.query<{ id: string }>(
            `INSERT INTO app.audit_tasks (company_id, plan_id, location_id, location_path, due_date, assigned_user_id, assigned_team, assigned_device_id, expected_count, status, re_audit_of_task_id, created_by, updated_by)
             SELECT $1, $2, l.id, l.path, $4::date, $5, $6, $7, $8, 'not_started', $9, $10, $10 FROM app.locations l WHERE l.id = $3 RETURNING id`,
            [auth.companyId, t.plan_id, t.location_id, due, t.assigned_user_id, t.assigned_team, t.assigned_device_id, expected, id, auth.userId],
          )
        ).rows[0];
        await logActivity(client, auth, request.ip || null, 'audit_task.re_audit', 'audit_task', nt.id, `Scheduled a re-audit due ${due}`);
        return { id: nt.id, dueDate: due };
      });
      return reply.status(201).send(out);
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Plans ----
  app.get('/api/audits/plans', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      const today = await todayIso(client);
      const rows = (
        await client.query<{
          id: string;
          plan_code: string;
          name: string;
          type: string;
          status: string;
          cover_every_days: number | null;
          working_days: number[];
          scope_names: string[];
          category_names: string[] | null;
          assignee: string | null;
          team: string | null;
          starts_on: string;
          ends_on: string | null;
          requires_approval: boolean;
          tolerance_pct: string | null;
          total: number;
          done: number;
          open: number;
          next_due: string | null;
        }>(
          `SELECT p.id, p.plan_code, p.name, p.type::text, p.status, p.cover_every_days, p.working_days,
                  (SELECT array_agg(l.name ORDER BY l.path) FROM app.locations l WHERE l.path = ANY(p.location_scope)) AS scope_names,
                  (SELECT array_agg(c.name ORDER BY c.name) FROM app.categories c WHERE c.id = ANY(p.category_scope)) AS category_names,
                  u.full_name AS assignee, p.default_assignee_team AS team, p.starts_on::text, p.ends_on::text,
                  p.requires_approval, p.tolerance_pct::text,
                  count(t.id) FILTER (WHERE t.status <> 'cancelled' AND t.due_date BETWEEN ($1::date - COALESCE(p.cover_every_days, 3650)) AND $1::date)::int AS total,
                  count(t.id) FILTER (WHERE t.status = 'approved' AND t.due_date BETWEEN ($1::date - COALESCE(p.cover_every_days, 3650)) AND $1::date)::int AS done,
                  count(t.id) FILTER (WHERE t.status IN ${OPEN_STATUSES})::int AS open,
                  min(t.due_date) FILTER (WHERE t.status = 'not_started' AND t.due_date >= $1::date)::text AS next_due
             FROM app.audit_plans p
             LEFT JOIN app.users u ON u.id = p.default_assignee_user_id
             LEFT JOIN app.audit_tasks t ON t.plan_id = p.id
              AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM app.locations tl WHERE tl.id = t.location_id AND tl.branch_id = $2))
            WHERE $2::uuid IS NULL OR EXISTS (SELECT 1 FROM unnest(p.location_scope) scope JOIN app.locations bl ON bl.path <@ scope WHERE bl.branch_id = $2)
            GROUP BY p.id, u.full_name
            ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, p.name`,
          [today, isUuid((request.query as { branch?: string }).branch) ? (request.query as { branch?: string }).branch : null],
        )
      ).rows;
      return {
        items: rows.map((r) => ({
          id: r.id,
          code: r.plan_code,
          name: r.name,
          type: r.type,
          typeLabel: PLAN_TYPE_LABEL[r.type] ?? r.type,
          status: r.status,
          scope: (r.scope_names ?? []).join(', ') || '—',
          categories: r.category_names?.join(', ') || 'All categories',
          rule: ruleText(r),
          assignedTo: r.assignee ?? r.team ?? 'Unassigned',
          startsOn: r.starts_on,
          endsOn: r.ends_on,
          requiresApproval: r.requires_approval,
          tolerancePct: r.tolerance_pct !== null ? Number(r.tolerance_pct) : null,
          progressPct: r.total > 0 ? Math.round((100 * r.done) / r.total) : 0,
          done: r.done,
          total: r.total,
          openTasks: r.open,
          nextDue: r.next_due,
        })),
      };
    });
  });

  app.get('/api/audits/plans/:id', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid plan.' });
    return withTenantContext(tenant(auth), async (client) => {
      const p = (
        await client.query<PlanRow & { requires_approval: boolean; tolerance_pct: string | null; freeze_moves: boolean; location_ids: string[] }>(
          `SELECT p.*, p.type::text AS type, p.weighting::text AS weighting, p.location_scope::text[] AS location_scope, p.starts_on::text AS starts_on, p.ends_on::text AS ends_on,
                  p.tolerance_pct::text AS tolerance_pct,
                  (SELECT array_agg(l.id) FROM app.locations l WHERE l.path = ANY(p.location_scope)) AS location_ids
             FROM app.audit_plans p WHERE p.id = $1`,
          [id],
        )
      ).rows[0];
      if (!p) return reply.status(404).send({ error: 'Plan not found.' });
      return {
        id: p.id,
        code: p.plan_code,
        name: p.name,
        type: p.type,
        status: p.status,
        locationIds: p.location_ids ?? [],
        categoryIds: p.category_scope,
        coverEveryDays: p.cover_every_days,
        weighting: p.weighting,
        workingDays: p.working_days,
        splitLargeLocations: p.split_large_locations,
        splitThreshold: p.split_threshold,
        requiresApproval: p.requires_approval,
        tolerancePct: p.tolerance_pct !== null ? Number(p.tolerance_pct) : null,
        freezeMoves: p.freeze_moves,
        assigneeUserId: p.default_assignee_user_id,
        assigneeTeam: p.default_assignee_team,
        deviceId: p.default_device_id,
        startsOn: p.starts_on,
        endsOn: p.ends_on,
      };
    });
  });

  app.post('/api/audits/plans/preview', { preHandler: plan }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = planSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid plan.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const scope = await scopePathsFor(client, parsed.data.locationIds);
        return previewPlan(client, planInputToRow(parsed.data, scope), parsed.data.coverEveryDays ?? 30);
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  async function upsertPlan(client: PoolClient, auth: AuthSessionContext, d: PlanInput, existingId: string | null) {
    const scope = await scopePathsFor(client, d.locationIds);
    if (scope.length === 0) throw new AuditHttpError(400, 'Choose at least one active location.');
    const r = planInputToRow(d, scope);
    const params = [
      r.name,
      r.type,
      scope,
      r.category_scope,
      r.cover_every_days,
      r.weighting,
      r.working_days,
      r.split_large_locations,
      r.split_threshold,
      d.requiresApproval,
      d.tolerancePct ?? null,
      d.freezeMoves,
      r.default_assignee_user_id,
      r.default_assignee_team,
      r.default_device_id,
      r.starts_on,
      r.ends_on,
      auth.userId,
    ];
    if (existingId) {
      await assertPlanInScope(client, auth, existingId);
      const res = await client.query(
        `UPDATE app.audit_plans
            SET name = $1, type = $2::app.audit_plan_type, location_scope = $3::ltree[], category_scope = $4::uuid[], cover_every_days = $5,
                weighting = $6::app.audit_weighting, working_days = $7::smallint[], split_large_locations = $8, split_threshold = $9,
                requires_approval = $10, tolerance_pct = $11, freeze_moves = $12, default_assignee_user_id = $13, default_assignee_team = $14,
                default_device_id = $15, starts_on = $16::date, ends_on = $17::date, updated_by = $18, generated_through = NULL
          WHERE id = $19`,
        [...params, existingId],
      );
      if (!res.rowCount) throw new AuditHttpError(404, 'Plan not found.');
      // Regenerate only future, not-started tasks
      await client.query(
        `DELETE FROM app.audit_tasks WHERE plan_id = $1 AND status = 'not_started' AND due_date >= current_date AND latest_session_id IS NULL`,
        [existingId],
      );
      const n = await generatePlanTasks(client, actorOf(auth), existingId);
      return { id: existingId, tasksCreated: n };
    }
    const code = await nextNumber(client, 'audit_plan', 'AP-');
    const ins = await client.query<{ id: string }>(
      `INSERT INTO app.audit_plans (
         name, type, location_scope, category_scope, cover_every_days, weighting, working_days, split_large_locations, split_threshold,
         requires_approval, tolerance_pct, freeze_moves, default_assignee_user_id, default_assignee_team, default_device_id,
         starts_on, ends_on, created_by, updated_by, company_id, plan_code, status
       ) VALUES ($1, $2::app.audit_plan_type, $3::ltree[], $4::uuid[], $5, $6::app.audit_weighting, $7::smallint[], $8, $9, $10, $11, $12, $13, $14, $15,
                 $16::date, $17::date, $18, $18, $19, $20, 'active')
       RETURNING id`,
      [...params, auth.companyId, code],
    );
    const id = ins.rows[0].id;
    const n = await generatePlanTasks(client, actorOf(auth), id);
    return { id, code, tasksCreated: n };
  }

  app.post('/api/audits/plans', { preHandler: plan }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = planSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid plan.' });
    try {
      const out = await withTenantContext(tenant(auth), async (client) => {
        const r = await upsertPlan(client, auth, parsed.data, null);
        await logActivity(client, auth, request.ip || null, 'audit_plan.created', 'audit_plan', r.id, `Created audit plan ${r.code} ${parsed.data.name} (${r.tasksCreated} tasks generated)`);
        return r;
      });
      return reply.status(201).send(out);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put('/api/audits/plans/:id', { preHandler: plan }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid plan.' });
    const parsed = planSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid plan.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const r = await upsertPlan(client, auth, parsed.data, id);
        await logActivity(client, auth, request.ip || null, 'audit_plan.updated', 'audit_plan', id, `Edited audit plan ${parsed.data.name} (future tasks regenerated: ${r.tasksCreated})`);
        return r;
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/audits/plans/:id/:action', { preHandler: plan }, async (request, reply) => {
    const auth = request.auth!;
    const { id, action } = request.params as { id: string; action: string };
    const body = (request.body ?? {}) as { reason?: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid plan.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const p = (await client.query<PlanRow>(`${PLAN_SELECT} WHERE id = $1`, [id])).rows[0];
        if (!p) throw new AuditHttpError(404, 'Plan not found.');
        await assertPlanInScope(client, auth, id);
        let summary = '';
        let extra: Record<string, unknown> = {};
        if (action === 'pause') {
          if (p.status !== 'active') throw new AuditHttpError(409, 'Only active plans can be paused.');
          await client.query(`UPDATE app.audit_plans SET status = 'paused', paused_at = now(), updated_by = $2 WHERE id = $1`, [id, auth.userId]);
          summary = `Paused audit plan ${p.name}`;
        } else if (action === 'resume') {
          if (p.status !== 'paused') throw new AuditHttpError(409, 'Only paused plans can be resumed.');
          await client.query(`UPDATE app.audit_plans SET status = 'active', paused_at = NULL, updated_by = $2 WHERE id = $1`, [id, auth.userId]);
          extra = { tasksCreated: await generatePlanTasks(client, actorOf(auth), id) };
          summary = `Resumed audit plan ${p.name}`;
        } else if (action === 'end') {
          const reason = body.reason?.trim();
          if (!reason) throw new AuditHttpError(400, 'Give a reason for ending the plan.');
          await client.query(
            `UPDATE app.audit_plans SET status = 'ended', is_active = false, ends_on = LEAST(COALESCE(ends_on, current_date), current_date), ended_reason = $2, updated_by = $3 WHERE id = $1`,
            [id, reason, auth.userId],
          );
          const c = await client.query(
            `UPDATE app.audit_tasks SET status = 'cancelled', cancel_reason = 'Plan ended: ' || $2 WHERE plan_id = $1 AND status = 'not_started' AND due_date >= current_date`,
            [id, reason],
          );
          extra = { cancelledTasks: c.rowCount ?? 0 };
          summary = `Ended audit plan ${p.name}: ${reason}`;
        } else if (action === 'generate') {
          if (p.status !== 'active') throw new AuditHttpError(409, 'Resume the plan before generating tasks.');
          await client.query(`UPDATE app.audit_plans SET generated_through = NULL WHERE id = $1`, [id]);
          extra = { tasksCreated: await generatePlanTasks(client, actorOf(auth), id, 30) };
          summary = `Generated tasks for ${p.name}`;
        } else if (action === 'duplicate') {
          const code = await nextNumber(client, 'audit_plan', 'AP-');
          const dup = await client.query<{ id: string }>(
            `INSERT INTO app.audit_plans (company_id, plan_code, name, type, location_scope, category_scope, cover_every_days, weighting, working_days,
                split_large_locations, split_threshold, requires_approval, tolerance_pct, freeze_moves, default_assignee_user_id, default_assignee_team,
                default_device_id, starts_on, ends_on, status, created_by, updated_by)
             SELECT company_id, $2, name || ' (copy)', type, location_scope, category_scope, cover_every_days, weighting, working_days,
                    split_large_locations, split_threshold, requires_approval, tolerance_pct, freeze_moves, default_assignee_user_id, default_assignee_team,
                    default_device_id, GREATEST(starts_on, current_date), ends_on, 'paused', $3, $3
               FROM app.audit_plans WHERE id = $1 RETURNING id`,
            [id, code, auth.userId],
          );
          extra = { id: dup.rows[0].id, code };
          summary = `Duplicated audit plan ${p.name} as ${code} (paused)`;
        } else {
          throw new AuditHttpError(404, 'Unknown plan action.');
        }
        await logActivity(client, auth, request.ip || null, `audit_plan.${action}`, 'audit_plan', id, summary);
        return { ok: true, ...extra };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Calendar ----
  app.get('/api/audits/calendar', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const { month, branch } = request.query as { month?: string; branch?: string };
    await topUpAllPlans(auth);
    return withTenantContext(tenant(auth), async (client) => {
      const today = await todayIso(client);
      const m = month && /^\d{4}-\d{2}$/.test(month) ? month : today.slice(0, 7);
      const rows = (
        await client.query<{ day: string; total: number; done: number; review: number; active: number; planned: number; overdue: number }>(
          `SELECT d::date::text AS day,
                  count(t.id)::int AS total,
                  count(t.id) FILTER (WHERE t.status = 'approved')::int AS done,
                  count(t.id) FILTER (WHERE t.status = 'to_review')::int AS review,
                  count(t.id) FILTER (WHERE t.status IN ('in_progress', 'on_hold'))::int AS active,
                  count(t.id) FILTER (WHERE t.status = 'not_started' AND t.due_date >= $2::date)::int AS planned,
                  count(t.id) FILTER (WHERE t.due_date < $2::date AND t.status IN ${OPEN_STATUSES})::int AS overdue
             FROM generate_series(($1 || '-01')::date, (($1 || '-01')::date + interval '1 month' - interval '1 day'), interval '1 day') d
             LEFT JOIN app.audit_tasks t ON t.due_date = d::date AND t.status NOT IN ('cancelled', 're_audit')
               AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM app.locations l WHERE l.id = t.location_id AND l.branch_id = $3))
            GROUP BY d ORDER BY d`,
          [m, today, isUuid(branch) ? branch : null],
        )
      ).rows;
      return { month: m, today, days: rows };
    });
  });

  // ---- Review queue ----
  // ---- All audit sessions (direct ad-hoc audits + scheduled task audits, newest first) ----
  app.get('/api/audits/sessions', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const qs = request.query as { branch?: string; type?: string; q?: string; page?: string; pageSize?: string };
    const page = Math.max(1, Number(qs.page ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(10, Number(qs.pageSize ?? 25) || 25));
    return withTenantContext(tenant(auth), async (client) => {
      const params: unknown[] = [];
      const p = (v: unknown) => {
        params.push(v);
        return `$${params.length}`;
      };
      const clauses = [`s.purpose = 'audit'`, `s.status <> 'abandoned'`];
      if (isUuid(qs.branch)) clauses.push(`l.branch_id = ${p(qs.branch)}::uuid`);
      if (qs.type === 'direct') clauses.push(`s.audit_task_id IS NULL`);
      else if (qs.type === 'task') clauses.push(`s.audit_task_id IS NOT NULL`);
      if (qs.q?.trim()) {
        const like = p(`%${qs.q.trim()}%`);
        clauses.push(`(s.session_code ILIKE ${like} OR l.name ILIKE ${like} OR b.name ILIKE ${like} OR u.full_name ILIKE ${like})`);
      }
      const where = clauses.join(' AND ');
      const total = (
        await client.query<{ n: number }>(
          `SELECT count(*)::int AS n
             FROM app.scan_sessions s
             JOIN app.locations l ON l.id = s.location_id
             JOIN app.branches b ON b.id = l.branch_id
             LEFT JOIN app.users u ON u.id = s.started_by
            WHERE ${where}`,
          params,
        )
      ).rows[0].n;
      const rows = (
        await client.query<{
          id: string;
          session_code: string;
          status: string;
          audit_task_id: string | null;
          plan_name: string | null;
          location_id: string;
          location_name: string;
          location_label: string;
          branch_name: string;
          expected_count: number;
          found_count: number;
          found_from_lost_count: number;
          missing_count: number;
          misplaced_count: number;
          unknown_count: number;
          counter: string | null;
          audited_at: Date | null;
          synced_at: Date | null;
        }>(
          `SELECT s.id, s.session_code, s.status::text AS status, s.audit_task_id,
                  p.name AS plan_name,
                  l.id AS location_id, l.name AS location_name, ${LOCATION_LABEL_SQL('l')} AS location_label,
                  b.name AS branch_name,
                  s.expected_count, s.found_count, s.found_from_lost_count, s.missing_count, s.misplaced_count, s.unknown_count,
                  u.full_name AS counter,
                  COALESCE(s.started_at, s.finished_at, s.created_at) AS audited_at,
                  COALESCE(s.reviewed_at, s.submitted_at, s.finished_at) AS synced_at
             FROM app.scan_sessions s
             JOIN app.locations l ON l.id = s.location_id
             JOIN app.branches b ON b.id = l.branch_id
             LEFT JOIN app.users u ON u.id = s.started_by
             LEFT JOIN app.audit_tasks t ON t.id = s.audit_task_id
             LEFT JOIN app.audit_plans p ON p.id = t.plan_id
            WHERE ${where}
            ORDER BY COALESCE(s.started_at, s.finished_at, s.created_at) DESC, s.created_at DESC
            LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
          params,
        )
      ).rows;
      return {
        total,
        page,
        pageSize,
        items: rows.map((r) => ({
          id: r.id,
          code: r.session_code,
          status: r.status,
          isDirect: r.audit_task_id === null,
          planName: r.plan_name ?? (r.audit_task_id ? 'Scheduled task' : 'Direct audit'),
          locationId: r.location_id,
          locationName: r.location_name,
          locationLabel: r.location_label,
          branchName: r.branch_name,
          expected: r.expected_count,
          found: r.found_count,
          foundFromLost: r.found_from_lost_count,
          missing: r.missing_count,
          misplaced: r.misplaced_count,
          unknown: r.unknown_count,
          countedBy: r.counter ?? 'Handheld user',
          completedAt: r.audited_at,
          syncedAt: r.synced_at,
        })),
      };
    });
  });

  app.get('/api/audits/review', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const { branch, overTolerance, planId } = request.query as { branch?: string; overTolerance?: string; planId?: string };
    const canFin = auth.permissions.includes('asset.view_financial');
    return withTenantContext(tenant(auth), async (client) => {
      const rows = (
        await client.query<{
          id: string;
          session_code: string;
          location_label: string;
          branch_name: string;
          plan_name: string | null;
          expected_count: number;
          found_count: number;
          missing_count: number;
          misplaced_count: number;
          unknown_count: number;
          missing_value: string;
          submitted_at: Date | null;
          counter: string;
          started_by: string;
          tolerance_pct: string | null;
          status: string;
          pending: number;
        }>(
          `SELECT s.id, s.session_code, ${LOCATION_LABEL_SQL('l')} AS location_label, b.name AS branch_name, p.name AS plan_name,
                  s.expected_count, s.found_count, s.missing_count, s.misplaced_count, s.unknown_count,
                  COALESCE((SELECT sum(a.book_value) FROM app.audit_results r JOIN app.assets a ON a.id = r.asset_id
                             WHERE r.session_id = s.id AND r.result = 'missing'), 0)::text AS missing_value,
                  COALESCE(s.submitted_at, s.report_confirmed_at) AS submitted_at, u.full_name AS counter, s.started_by,
                  p.tolerance_pct::text, s.status::text, s.pending_action_count AS pending
             FROM app.scan_sessions s
             JOIN app.locations l ON l.id = s.location_id
             JOIN app.branches b ON b.id = l.branch_id
             JOIN app.users u ON u.id = s.started_by
             LEFT JOIN app.audit_tasks t ON t.id = s.audit_task_id
             LEFT JOIN app.audit_plans p ON p.id = t.plan_id
            WHERE s.purpose = 'audit' AND s.status IN ('submitted', 'on_hold')
              AND ($1::uuid IS NULL OR l.branch_id = $1)
              AND ($2::uuid IS NULL OR t.plan_id = $2)
            ORDER BY CASE s.status WHEN 'submitted' THEN 0 ELSE 1 END, COALESCE(s.submitted_at, s.finished_at, s.started_at) ASC`,
          [isUuid(branch) ? branch : null, isUuid(planId) ? planId : null],
        )
      ).rows;
      const items = rows
        .map((r) => {
          const missingPct = r.expected_count > 0 ? (100 * r.missing_count) / r.expected_count : 0;
          const tol = r.tolerance_pct !== null ? Number(r.tolerance_pct) : 1;
          return {
            id: r.id,
            code: r.session_code,
            status: r.status,
            locationLabel: r.location_label,
            branchName: r.branch_name,
            planName: r.plan_name,
            expected: r.expected_count,
            found: r.found_count,
            missing: r.missing_count,
            misplaced: r.misplaced_count,
            unknown: r.unknown_count,
            pendingDecisions: r.pending,
            missingPct: Number(missingPct.toFixed(2)),
            tolerancePct: tol,
            overTolerance: missingPct > tol,
            missingValue: canFin ? Number(r.missing_value) : null,
            submittedAt: r.submitted_at,
            countedBy: r.counter,
            countedByMe: r.started_by === auth.userId,
          };
        })
        .filter((r) => overTolerance !== 'true' || r.overTolerance);
      return {
        items: items.filter((i) => i.status === 'submitted'),
        onHold: items.filter((i) => i.status === 'on_hold'),
        canApprove: auth.permissions.includes('audit.approve'),
      };
    });
  });

  // ---- Full audit board ----
  app.get('/api/audits/board', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const { planId, branch } = request.query as { planId?: string; branch?: string };
    const canFin = auth.permissions.includes('asset.view_financial');
    return withTenantContext(tenant(auth), async (client) => {
      const plans = (
        await client.query<{ id: string; name: string; plan_code: string; status: string; starts_on: string }>(
          `SELECT id, name, plan_code, status, starts_on::text FROM app.audit_plans WHERE type = 'full' ORDER BY (status = 'active') DESC, starts_on DESC`,
        )
      ).rows;
      const chosen = plans.find((p) => p.id === planId) ?? plans[0] ?? null;
      if (!chosen) return { plans: [], plan: null, branches: [], totals: null };
      const rows = (
        await client.query<{
          branch_id: string;
          branch_name: string;
          total: number;
          done: number;
          review: number;
          active: number;
          on_hold: number;
          not_started: number;
          expected: number;
          found: number;
          missing: number;
          missing_value: string;
        }>(
          `SELECT b.id AS branch_id, b.name AS branch_name,
                  count(t.id)::int AS total,
                  count(t.id) FILTER (WHERE t.status = 'approved')::int AS done,
                  count(t.id) FILTER (WHERE t.status = 'to_review')::int AS review,
                  count(t.id) FILTER (WHERE t.status = 'in_progress')::int AS active,
                  count(t.id) FILTER (WHERE t.status = 'on_hold')::int AS on_hold,
                  count(t.id) FILTER (WHERE t.status = 'not_started')::int AS not_started,
                  COALESCE(sum(t.expected_count), 0)::int AS expected,
                  COALESCE(sum(s.found_count), 0)::int AS found,
                  COALESCE(sum(s.missing_count), 0)::int AS missing,
                  COALESCE(sum((SELECT sum(a.book_value) FROM app.audit_results r JOIN app.assets a ON a.id = r.asset_id WHERE r.session_id = s.id AND r.result = 'missing')), 0)::text AS missing_value
             FROM app.audit_tasks t
             JOIN app.locations l ON l.id = t.location_id
             JOIN app.branches b ON b.id = l.branch_id
             LEFT JOIN app.scan_sessions s ON s.id = t.latest_session_id
            WHERE t.plan_id = $1 AND t.status NOT IN ('cancelled', 're_audit') AND ($2::uuid IS NULL OR b.id = $2)
            GROUP BY b.id, b.name
            ORDER BY b.name`,
          [chosen.id, isUuid(branch) ? branch : null],
        )
      ).rows;
      const branches = rows.map((r) => ({
        branchId: r.branch_id,
        branchName: r.branch_name,
        locationsDone: r.done,
        locationsTotal: r.total,
        toReview: r.review,
        inProgress: r.active,
        onHold: r.on_hold,
        notStarted: r.not_started,
        expected: r.expected,
        found: r.found,
        missing: r.missing,
        missingValue: canFin ? Number(r.missing_value) : null,
        progressPct: r.total > 0 ? Math.round((100 * r.done) / r.total) : 0,
      }));
      const sum = (k: keyof (typeof branches)[number]) => branches.reduce((s, b) => s + (Number(b[k]) || 0), 0);
      return {
        plans: plans.map((p) => ({ id: p.id, name: p.name, code: p.plan_code, status: p.status, startsOn: p.starts_on })),
        plan: { id: chosen.id, name: chosen.name, code: chosen.plan_code, status: chosen.status, startsOn: chosen.starts_on },
        branches,
        totals: {
          locationsDone: sum('locationsDone'),
          locationsTotal: sum('locationsTotal'),
          expected: sum('expected'),
          found: sum('found'),
          missing: sum('missing'),
          missingValue: canFin ? sum('missingValue') : null,
          toReview: sum('toReview'),
          inProgress: sum('inProgress'),
          onHold: sum('onHold'),
        },
      };
    });
  });

  // ---- Session result ----
  app.get('/api/audits/sessions/:id', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid session.' });
    const canFin = auth.permissions.includes('asset.view_financial');
    return withTenantContext(tenant(auth), async (client) => {
      const s = (
        await client.query<{
          id: string;
          session_code: string;
          status: string;
          location_id: string;
          location_name: string;
          location_label: string;
          branch_name: string;
          audit_task_id: string | null;
          plan_name: string | null;
          tolerance_pct: string | null;
          requires_approval: boolean | null;
          counter: string;
          started_by: string;
          device_name: string;
          started_at: Date;
          finished_at: Date | null;
          submitted_at: Date | null;
          duration_seconds: number | null;
          expected_count: number;
          found_count: number;
          missing_count: number;
          misplaced_count: number;
          unknown_count: number;
          found_from_lost_count: number;
          tags_read_count: number;
          total_reads: number;
          rfid_power_dbm: number | null;
          read_mode: string;
          location_chosen_by: string;
          pending_action_count: number;
          report_generated_at: Date | null;
          report_confirmed_at: Date | null;
          confirmer: string | null;
          counter_note: string | null;
          reviewer_note: string | null;
          reviewer: string | null;
          reviewed_at: Date | null;
          review_comment: string | null;
          signature_file_id: string | null;
          found_pct: string;
          missing_value: string;
        }>(
          `SELECT s.id, s.session_code, s.status::text, s.location_id, l.name AS location_name, ${LOCATION_LABEL_SQL('l')} AS location_label,
                  b.name AS branch_name, s.audit_task_id, p.name AS plan_name, p.tolerance_pct::text, p.requires_approval,
                  u.full_name AS counter, s.started_by, d.name AS device_name, s.started_at, s.finished_at, s.submitted_at, s.duration_seconds,
                  s.expected_count, s.found_count, s.missing_count, s.misplaced_count, s.unknown_count, s.found_from_lost_count,
                  s.tags_read_count, s.total_reads, s.rfid_power_dbm, s.read_mode, s.location_chosen_by, s.pending_action_count,
                  s.report_generated_at, s.report_confirmed_at, cu.full_name AS confirmer, s.counter_note, s.reviewer_note,
                  ru.full_name AS reviewer, s.reviewed_at, s.review_comment, s.signature_file_id, s.found_pct::text,
                  COALESCE((SELECT sum(a.book_value) FROM app.audit_results r JOIN app.assets a ON a.id = r.asset_id WHERE r.session_id = s.id AND r.result = 'missing'), 0)::text AS missing_value
             FROM app.scan_sessions s
             JOIN app.locations l ON l.id = s.location_id
             JOIN app.branches b ON b.id = l.branch_id
             JOIN app.users u ON u.id = s.started_by
             JOIN app.devices d ON d.id = s.device_id
             LEFT JOIN app.users cu ON cu.id = s.report_confirmed_by
             LEFT JOIN app.users ru ON ru.id = s.reviewed_by
             LEFT JOIN app.audit_tasks t ON t.id = s.audit_task_id
             LEFT JOIN app.audit_plans p ON p.id = t.plan_id
            WHERE s.id = $1 AND s.purpose = 'audit'`,
          [id],
        )
      ).rows[0];
      if (!s) return reply.status(404).send({ error: 'Audit session not found.' });
      const prev = (
        await client.query<{ session_code: string; missing_count: number; found_count: number; expected_count: number; finished_at: Date | null }>(
          `SELECT session_code, missing_count, found_count, expected_count, finished_at FROM app.scan_sessions
            WHERE location_id = $1 AND purpose = 'audit' AND status = 'approved' AND id <> $2 AND started_at < $3
            ORDER BY started_at DESC LIMIT 1`,
          [s.location_id, s.id, s.started_at],
        )
      ).rows[0];
      const decisions = (
        await client.query<{ review_decision: string | null; n: number }>(
          `SELECT review_decision, count(*)::int AS n FROM app.audit_results WHERE session_id = $1 AND result = 'missing' GROUP BY 1`,
          [id],
        )
      ).rows;

      // Build comprehensive Audit Activity timeline (asset history + handheld decisions + session milestones)
      const [histRows, actionRows] = await Promise.all([
        client.query<{
          id: string;
          event_type: string;
          payload: Record<string, unknown> | null;
          occurred_at: Date;
          asset_id: string | null;
          asset_code: string | null;
          asset_name: string | null;
          actor: string | null;
        }>(
          `SELECT h.id, h.event_type, h.payload, h.occurred_at, h.asset_id, a.asset_code, a.name AS asset_name, u.full_name AS actor
             FROM app.asset_history h
             LEFT JOIN app.assets a ON a.id = h.asset_id
             LEFT JOIN app.users u ON u.id = h.actor_user_id
            WHERE h.scan_session_id = $1
            ORDER BY h.occurred_at DESC
            LIMIT 100`,
          [id],
        ),
        client.query<{
          id: string;
          result: string;
          action_taken: string;
          action_note: string | null;
          action_at: Date | null;
          epc: string | null;
          asset_id: string | null;
          asset_code: string | null;
          asset_name: string | null;
          actor: string | null;
        }>(
          `SELECT r.id, r.result::text, r.action_taken::text, r.action_note, r.action_at, r.epc,
                  r.asset_id, a.asset_code, a.name AS asset_name, u.full_name AS actor
             FROM app.audit_results r
             LEFT JOIN app.assets a ON a.id = r.asset_id
             LEFT JOIN app.users u ON u.id = r.action_by
            WHERE r.session_id = $1 AND r.action_taken <> 'none'
            ORDER BY r.action_at DESC NULLS LAST
            LIMIT 200`,
          [id],
        ),
      ]);

      const activity: Array<{
        id: string;
        kind: string;
        badge: string;
        summary: string;
        actor: string | null;
        at: string | null;
        assetId?: string | null;
        assetCode?: string | null;
      }> = [];

      if (s.reviewed_at) {
        activity.push({
          id: `ms-approved`,
          kind: 'approved',
          badge: 'Approved',
          summary: s.reviewer ? `Approved by ${s.reviewer}` : 'Auto-approved upon completion',
          actor: s.reviewer ?? 'Automatic approval',
          at: s.reviewed_at.toISOString(),
        });
      }
      if (s.report_confirmed_at) {
        activity.push({
          id: `ms-confirmed`,
          kind: 'confirmed',
          badge: 'Submitted',
          summary: `Audit report confirmed (${s.found_count + s.found_from_lost_count} of ${s.expected_count} found${s.missing_count > 0 ? `, ${s.missing_count} missing` : ''})`,
          actor: s.confirmer ?? s.counter,
          at: s.report_confirmed_at.toISOString(),
        });
      }
      for (const h of histRows.rows) {
        const p = h.payload ?? {};
        const summary =
          typeof p.summary === 'string' && p.summary
            ? p.summary
            : `${h.event_type.replace(/_/g, ' ')}${h.asset_code ? ` · ${h.asset_code} (${h.asset_name ?? 'Asset'})` : ''}`;
        activity.push({
          id: `hist-${h.id}`,
          kind: h.event_type,
          badge: h.event_type.replace(/_/g, ' '),
          summary,
          actor: h.actor ?? s.counter,
          at: h.occurred_at.toISOString(),
          assetId: h.asset_id,
          assetCode: h.asset_code,
        });
      }
      let ignoredUnknownCount = 0;
      const ACTION_TEXT: Record<string, string> = {
        confirmed_missing: 'Confirmed missing',
        department_changed: 'Moved to this location',
        flagged_to_return: 'Flagged to return',
        marked_found: 'Marked found here',
        marked_misplaced: 'Marked misplaced',
        linked_existing_asset: 'Linked tag to asset',
        created_new_asset: 'Created new asset',
        reported: 'Reported unknown tag',
      };
      for (const a of actionRows.rows) {
        if (a.result === 'unknown' && a.action_taken === 'ignored') {
          ignoredUnknownCount++;
          continue;
        }
        const label = ACTION_TEXT[a.action_taken] ?? a.action_taken.replace(/_/g, ' ');
        const target = a.asset_code ? `${a.asset_code} · ${a.asset_name ?? 'Asset'}` : a.epc ?? 'Tag';
        activity.push({
          id: `act-${a.id}`,
          kind: a.action_taken,
          badge: label,
          summary: `${target}${a.action_note ? ` — ${a.action_note}` : ''}`,
          actor: a.actor ?? s.counter,
          at: (a.action_at ?? s.finished_at ?? s.started_at)?.toISOString() ?? null,
          assetId: a.asset_id,
          assetCode: a.asset_code,
        });
      }
      if (ignoredUnknownCount > 0) {
        activity.push({
          id: `act-ignored-unknown`,
          kind: 'ignored',
          badge: 'Ignored',
          summary: `Ignored ${ignoredUnknownCount} unknown tag${ignoredUnknownCount === 1 ? '' : 's'} not belonging to any asset`,
          actor: s.confirmer ?? s.counter,
          at: (s.report_confirmed_at ?? s.finished_at)?.toISOString() ?? null,
        });
      }
      if (s.started_at) {
        activity.push({
          id: `ms-started`,
          kind: 'started',
          badge: 'Started',
          summary: `Started audit in ${s.location_name} on ${s.device_name}`,
          actor: s.counter,
          at: s.started_at.toISOString(),
        });
      }
      const missingPct = s.expected_count > 0 ? (100 * s.missing_count) / s.expected_count : 0;
      const tol = s.tolerance_pct !== null ? Number(s.tolerance_pct) : 1;
      const isCounter = s.started_by === auth.userId;
      const canApprovePerm = auth.permissions.includes('audit.approve');
      return {
        id: s.id,
        code: s.session_code,
        status: s.status,
        locationId: s.location_id,
        locationName: s.location_name,
        locationLabel: s.location_label,
        branchName: s.branch_name,
        taskId: s.audit_task_id,
        planName: s.plan_name,
        tolerancePct: tol,
        missingPct: Number(missingPct.toFixed(2)),
        overTolerance: missingPct > tol,
        foundPct: Number(s.found_pct),
        counts: {
          expected: s.expected_count,
          found: s.found_count,
          missing: s.missing_count,
          misplaced: s.misplaced_count,
          unknown: s.unknown_count,
          foundFromLost: s.found_from_lost_count,
        },
        missingValue: canFin ? Number(s.missing_value) : null,
        pendingDecisions: s.pending_action_count,
        decisionCounts: Object.fromEntries(decisions.map((d) => [d.review_decision ?? 'mark_missing', d.n])),
        previous: prev
          ? { code: prev.session_code, missing: prev.missing_count, found: prev.found_count, expected: prev.expected_count, finishedAt: prev.finished_at }
          : null,
        session: {
          countedBy: s.counter,
          handheld: s.device_name,
          startedAt: s.started_at,
          finishedAt: s.finished_at,
          submittedAt: s.submitted_at,
          durationSeconds: s.duration_seconds,
          tagsRead: s.tags_read_count,
          totalReads: s.total_reads,
          powerDbm: s.rfid_power_dbm,
          readMode: s.read_mode,
          locationChosenBy: s.location_chosen_by,
          reportGeneratedAt: s.report_generated_at,
          reportConfirmedAt: s.report_confirmed_at,
          reportConfirmedBy: s.confirmer,
          counterNote: s.counter_note ?? s.reviewer_note,
          hasSignature: !!s.signature_file_id,
        },
        review: { reviewer: s.reviewer, reviewedAt: s.reviewed_at, comment: s.review_comment },
        activity,
        canReview: canApprovePerm && !isCounter && s.status === 'submitted',
        reviewBlockedReason: !canApprovePerm
          ? 'Your role cannot approve audits.'
          : isCounter
            ? 'You counted this audit. Another reviewer must approve it.'
            : s.status === 'on_hold'
              ? `On hold: ${s.pending_action_count} decision(s) still pending on the handheld, or the report is not confirmed.`
              : s.status !== 'submitted'
                ? `This audit is ${s.status}.`
                : null,
      };
    });
  });

  app.get('/api/audits/sessions/:id/results', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const qs = request.query as { result?: string; page?: string; pageSize?: string; q?: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid session.' });
    const result = ['missing', 'misplaced', 'unknown', 'found', 'found_from_lost'].includes(qs.result ?? '') ? qs.result! : 'missing';
    const page = Math.max(1, Number(qs.page) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(qs.pageSize) || 50));
    const canFin = auth.permissions.includes('asset.view_financial');
    return withTenantContext(tenant(auth), async (client) => {
      const params: unknown[] = [id, result];
      let qClause = '';
      if (qs.q?.trim()) {
        params.push(`%${qs.q.trim()}%`);
        qClause = `AND (a.asset_code ILIKE $3 OR a.name ILIKE $3 OR COALESCE(r.epc, '') ILIKE $3)`;
      }
      const total = (
        await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM app.audit_results r LEFT JOIN app.assets a ON a.id = r.asset_id WHERE r.session_id = $1 AND r.result::text = $2 ${qClause}`,
          params,
        )
      ).rows[0].n;
      const rows = (
        await client.query<{
          id: string;
          asset_id: string | null;
          asset_code: string | null;
          asset_name: string | null;
          category: string | null;
          custodian: string | null;
          last_seen_at: Date | null;
          last_seen_location: string | null;
          home_location: string | null;
          book_value: string | null;
          epc: string | null;
          action_taken: string;
          review_decision: string | null;
          watchlist_name: string | null;
          linked_asset_code: string | null;
          action_location: string | null;
          read_count: number | null;
          rssi_best: number | null;
          seen_at: Date | null;
          asset_status: string | null;
        }>(
          `SELECT r.id, a.id AS asset_id, a.asset_code, a.name AS asset_name, c.name AS category, e.full_name AS custodian,
                  a.last_seen_at, ll.name AS last_seen_location, hl.name AS home_location,
                  COALESCE(r.book_value, a.book_value)::text AS book_value, r.epc, r.action_taken::text, r.review_decision,
                  w.name AS watchlist_name, la.asset_code AS linked_asset_code, al.name AS action_location,
                  r.read_count, r.rssi_best, r.seen_at, a.status AS asset_status
             FROM app.audit_results r
             LEFT JOIN app.assets a ON a.id = r.asset_id
             LEFT JOIN app.categories c ON c.id = a.category_id
             LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
             LEFT JOIN app.locations ll ON ll.id = a.location_id
             LEFT JOIN app.locations hl ON hl.id = r.home_location_id
             LEFT JOIN app.watchlists w ON w.id = r.watchlist_id
             LEFT JOIN app.assets la ON la.id = r.linked_asset_id
             LEFT JOIN app.locations al ON al.id = r.action_location_id
            WHERE r.session_id = $1 AND r.result::text = $2 ${qClause}
            ORDER BY COALESCE(r.book_value, a.book_value) DESC NULLS LAST, a.asset_code NULLS LAST, r.epc
            LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
          params,
        )
      ).rows;
      return {
        result,
        total,
        page,
        pageSize,
        items: rows.map((r) => ({
          id: r.id,
          assetId: r.asset_id,
          assetCode: r.asset_code,
          assetName: r.asset_name,
          category: r.category,
          custodian: r.custodian,
          lastSeenAt: r.last_seen_at,
          lastSeenLocation: r.last_seen_location,
          homeLocation: r.home_location,
          value: canFin && r.book_value !== null ? Number(r.book_value) : null,
          epc: r.epc,
          actionTaken: r.action_taken,
          reviewDecision: r.review_decision ?? (result === 'missing' ? 'mark_missing' : null),
          watchlistName: r.watchlist_name,
          linkedAssetCode: r.linked_asset_code,
          actionLocation: r.action_location,
          readCount: r.read_count,
          rssi: r.rssi_best,
          seenAt: r.seen_at,
          assetStatus: r.asset_status,
        })),
      };
    });
  });

  app.patch('/api/audits/sessions/:id/decisions', { preHandler: approve }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid session.' });
    const parsed = decisionSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Choose a decision.' });
    const d = parsed.data;
    if (!d.all && !d.resultIds?.length) return reply.status(400).send({ error: 'Choose items.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const s = (await client.query<{ status: string; started_by: string }>(`SELECT status::text, started_by FROM app.scan_sessions WHERE id = $1`, [id])).rows[0];
        if (!s) throw new AuditHttpError(404, 'Audit session not found.');
        if (s.status !== 'submitted') throw new AuditHttpError(409, 'Decisions can only be changed while the audit is waiting for approval.');
        if (s.started_by === auth.userId) throw new AuditHttpError(403, 'You counted this audit. Another reviewer must decide.');
        const res = await client.query(
          `UPDATE app.audit_results
              SET review_decision = $3, watchlist_id = CASE WHEN $3 = 'watchlist' THEN $4::uuid ELSE NULL END,
                  review_note = COALESCE($5, review_note), updated_by = $6
            WHERE session_id = $1 AND result = 'missing' AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))`,
          [id, d.all ? null : d.resultIds, d.decision, d.watchlistId ?? null, d.note ?? null, auth.userId],
        );
        return { ok: true, updated: res.rowCount ?? 0 };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/audits/sessions/:id/approve', { preHandler: approve }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const comment = String((request.body as { comment?: string } | undefined)?.comment ?? '');
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid session.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const r = await applyApproval(client, actorOf(auth, request.ip), id, { reviewerId: auth.userId, comment });
        return { ok: true, ...r };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/audits/sessions/:id/reject', { preHandler: approve }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const comment = String((request.body as { comment?: string } | undefined)?.comment ?? '');
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid session.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const r = await applyRejection(client, actorOf(auth, request.ip), id, auth.userId, comment);
        await noticeAuditRejected(client, auth.companyId, id, auth.userId, comment);
        return { ok: true, ...r };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/audits/sessions/:id/re-audit', { preHandler: plan }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { dueDate?: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid session.' });
    try {
      const out = await withTenantContext(tenant(auth), async (client) => {
        const s = (await client.query<{ location_id: string; audit_task_id: string | null }>(`SELECT location_id, audit_task_id FROM app.scan_sessions WHERE id = $1`, [id])).rows[0];
        if (!s) throw new AuditHttpError(404, 'Audit session not found.');
        const today = await todayIso(client);
        const due = body.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(body.dueDate) ? body.dueDate : addDays(today, 1);
        const expected = await expectedCountFor(client, s.location_id);
        const nt = (
          await client.query<{ id: string }>(
            `INSERT INTO app.audit_tasks (company_id, plan_id, location_id, location_path, due_date, assigned_user_id, assigned_team, assigned_device_id, expected_count, status, re_audit_of_task_id, created_by, updated_by)
             SELECT $1, t.plan_id, l.id, l.path, $3::date, t.assigned_user_id, t.assigned_team, t.assigned_device_id, $4, 'not_started', t.id, $5, $5
               FROM app.locations l LEFT JOIN app.audit_tasks t ON t.id = $6
              WHERE l.id = $2 RETURNING id`,
            [auth.companyId, s.location_id, due, expected, auth.userId, s.audit_task_id],
          )
        ).rows[0];
        await logActivity(client, auth, request.ip || null, 'audit_task.re_audit', 'audit_task', nt.id, `Scheduled re-audit due ${due}`);
        return { id: nt.id, dueDate: due };
      });
      return reply.status(201).send(out);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/api/audits/sessions/:id/export', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid session.' });
    const canFin = auth.permissions.includes('asset.view_financial');
    const format = (request.query as { format?: string }).format === 'pdf' ? 'pdf' : 'csv';
    const out = await withTenantContext(tenant(auth), async (client) => {
      const s = (await client.query<{
        session_code: string;
        location_label: string;
        status: string;
        expected_count: number;
        found_count: number;
        missing_count: number;
        misplaced_count: number;
        unknown_count: number;
        found_from_lost_count: number;
        started_at: Date | null;
        counter: string | null;
        handheld: string | null;
        plan_name: string | null;
      }>(
        `SELECT s.session_code, s.status::text, s.expected_count, s.found_count, s.missing_count, s.misplaced_count, s.unknown_count,
                s.found_from_lost_count, s.started_at, u.full_name AS counter, d.name AS handheld, p.name AS plan_name,
                ${LOCATION_LABEL_SQL('l')} AS location_label
           FROM app.scan_sessions s
           JOIN app.locations l ON l.id = s.location_id
           LEFT JOIN app.users u ON u.id = s.started_by
           LEFT JOIN app.devices d ON d.id = s.device_id
           LEFT JOIN app.audit_tasks t ON t.id = s.audit_task_id
           LEFT JOIN app.audit_plans p ON p.id = t.plan_id
          WHERE s.id = $1`,
        [id],
      )).rows[0];
      if (!s) return null;
      const rows = (
        await client.query<{ result: string; asset_code: string | null; name: string | null; epc: string | null; action_taken: string; review_decision: string | null; book_value: string | null; custodian: string | null; home: string | null }>(
          `SELECT r.result::text, a.asset_code, a.name, r.epc, r.action_taken::text, r.review_decision, COALESCE(r.book_value, a.book_value)::text AS book_value,
                  e.full_name AS custodian, hl.name AS home
             FROM app.audit_results r
             LEFT JOIN app.assets a ON a.id = r.asset_id
             LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
             LEFT JOIN app.locations hl ON hl.id = r.home_location_id
            WHERE r.session_id = $1
            ORDER BY CASE r.result WHEN 'missing' THEN 0 WHEN 'misplaced' THEN 1 WHEN 'unknown' THEN 2 WHEN 'found_from_lost' THEN 3 ELSE 4 END, a.asset_code`,
          [id],
        )
      ).rows;
      const header = ['Result', 'Asset Code', 'Asset Name', 'EPC', 'Custodian', 'Home Location', 'Handheld Action', 'Reviewer Decision', ...(canFin ? ['Book Value'] : [])];
      const lines = [
        toCsvRow([`Audit ${s.session_code}`, s.location_label]),
        toCsvRow(header),
        ...rows.map((r) =>
          toCsvRow([r.result, r.asset_code ?? '', r.name ?? '', r.epc ?? '', r.custodian ?? '', r.home ?? '', r.action_taken, r.review_decision ?? '', ...(canFin ? [r.book_value ?? ''] : [])]),
        ),
      ];
      await logActivity(client, auth, request.ip || null, 'audit.exported', 'scan_session', id, `Exported audit result ${s.session_code} as ${format.toUpperCase()} (${rows.length} rows)`);
      const branding = format === 'pdf' ? await loadCompanyPdfBranding(client) : null;
      const body =
        format === 'pdf'
          ? await buildAuditResultPdf(rows, {
              companyName: branding?.companyName ?? auth.companyName,
              generatedBy: auth.fullName,
              code: s.session_code,
              location: s.location_label,
              planName: s.plan_name,
              countedBy: s.counter,
              handheld: s.handheld,
              auditedAt: s.started_at,
              status: s.status,
              counts: { expected: s.expected_count, found: s.found_count, missing: s.missing_count, misplaced: s.misplaced_count, unknown: s.unknown_count, foundFromLost: s.found_from_lost_count },
              includeFinancial: canFin,
              primaryColour: branding?.primaryColour,
              templateBuffer: branding?.templateBuffer ?? null,
            })
          : `\uFEFF${lines.join('\r\n')}\r\n`;
      return { body, fileName: `${s.session_code}-result.${format}` };
    });
    if (!out) return reply.status(404).send({ error: 'Audit session not found.' });
    return reply
      .header('Content-Type', format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${out.fileName}"`)
      .send(out.body);
  });
}
