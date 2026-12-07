import { emitEvent } from './webhooks.js';
import { takeNumber } from './numbering.js';
import { getAuditRules } from './settings.js';
import type { PoolClient } from 'pg';
import { elevated, getMissingSettings, openCases, recoverCases } from './missing-engine.js';

/**
 * Audit engine: task generation, expected counts, session counters, approve/reject effects.
 * All functions run inside an existing tenant transaction (withTenantContext).
 */

export class AuditHttpError extends Error {
  constructor(public statusCode: number, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

export interface ActorContext {
  companyId: string;
  userId: string;
  ip?: string | null;
}

// ---------------------------------------------------------------------------
// Numbering ({seq}, {seq:N}, {yyyy})
// ---------------------------------------------------------------------------
export async function nextNumber(client: PoolClient, kind: 'audit_plan' | 'audit_session' | 'write_off' | 'transfer' | 'checkout' | 'disposal' | 'maintenance' | 'issue', fallbackPrefix: string, branchId: string | null = null): Promise<string> {
  return takeNumber(client, kind, fallbackPrefix, branchId);
}

// ---------------------------------------------------------------------------
// Date helpers (ISO yyyy-mm-dd, UTC arithmetic)
// ---------------------------------------------------------------------------
export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function isoDow(iso: string): number {
  const d = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}
function snapToWorkingDay(iso: string, workingDays: number[]): string {
  const days = workingDays.length > 0 ? workingDays : [1, 2, 3, 4, 5, 6, 7];
  let cur = iso;
  for (let i = 0; i < 7; i++) {
    if (days.includes(isoDow(cur))) return cur;
    cur = addDays(cur, 1);
  }
  return iso;
}
export async function todayIso(client: PoolClient): Promise<string> {
  return (await client.query<{ d: string }>(`SELECT current_date::text AS d`)).rows[0].d;
}

// ---------------------------------------------------------------------------
// Location targets with rolled-up asset counts (single pass over assets)
// ---------------------------------------------------------------------------
export interface LocationTarget {
  id: string;
  parentId: string | null;
  path: string;
  name: string;
  branchId: string;
  lastAuditedAt: Date | null;
  assets: number;
  value: number;
  openMissing: number;
}

export async function loadScopedLocations(
  client: PoolClient,
  scopePaths: string[],
  categoryScope: string[],
): Promise<LocationTarget[]> {
  if (scopePaths.length === 0) return [];
  const locs = (
    await client.query<{ id: string; parent_id: string | null; path: string; name: string; branch_id: string; last_audited_at: Date | null }>(
      `SELECT id, parent_id, path::text AS path, name, branch_id, last_audited_at
         FROM app.locations
        WHERE is_active = true AND path <@ ANY($1::ltree[])
        ORDER BY path`,
      [scopePaths],
    )
  ).rows;
  const direct = (
    await client.query<{ location_id: string; cnt: number; val: string; missing: number }>(
      `SELECT a.location_id, count(*)::int AS cnt, COALESCE(sum(a.book_value), 0)::text AS val,
              count(*) FILTER (WHERE a.status = 'missing')::int AS missing
         FROM app.assets a
        WHERE a.is_active = true AND a.status NOT IN ('disposed', 'reverted', 'in_transit')
          AND a.location_path <@ ANY($1::ltree[])
          AND (cardinality($2::uuid[]) = 0 OR a.category_id = ANY($2::uuid[]))
        GROUP BY a.location_id`,
      [scopePaths, categoryScope],
    )
  ).rows;
  const byLoc = new Map(direct.map((r) => [r.location_id, r]));
  return locs.map((l) => {
    let assets = 0;
    let value = 0;
    let openMissing = 0;
    const prefix = `${l.path}.`;
    for (const other of locs) {
      if (other.id === l.id || other.path.startsWith(prefix)) {
        const d = byLoc.get(other.id);
        if (d) {
          assets += d.cnt;
          value += Number(d.val);
          openMissing += d.missing;
        }
      }
    }
    return {
      id: l.id,
      parentId: l.parent_id,
      path: l.path,
      name: l.name,
      branchId: l.branch_id,
      lastAuditedAt: l.last_audited_at,
      assets,
      value,
      openMissing,
    };
  });
}

/** Scope nodes, optionally split recursively into child locations while over the threshold. */
export function resolveTargets(
  all: LocationTarget[],
  scopePaths: string[],
  split: boolean,
  threshold: number,
): LocationTarget[] {
  const byParent = new Map<string, LocationTarget[]>();
  for (const l of all) {
    if (!l.parentId) continue;
    const arr = byParent.get(l.parentId) ?? [];
    arr.push(l);
    byParent.set(l.parentId, arr);
  }
  const out: LocationTarget[] = [];
  const visit = (node: LocationTarget) => {
    const kids = (byParent.get(node.id) ?? []).filter((k) => k.assets > 0);
    if (split && node.assets > threshold && kids.length > 0) {
      for (const k of kids) visit(k);
      // Assets directly on the parent (not in any child) still need counting
      const kidSum = kids.reduce((s, k) => s + k.assets, 0);
      if (node.assets - kidSum > 0) out.push({ ...node, assets: node.assets - kidSum });
    } else if (node.assets > 0) {
      out.push(node);
    }
  };
  // Only top-most scope nodes (ignore a scope path nested in another)
  const roots = all
    .filter((l) => scopePaths.includes(l.path))
    .filter((l) => !scopePaths.some((p) => p !== l.path && l.path.startsWith(`${p}.`)));
  for (const r of roots) visit(r);
  return out;
}

export async function expectedCountFor(client: PoolClient, locationId: string, categoryScope: string[] = []): Promise<number> {
  return (
    await client.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM app.assets a
        WHERE a.is_active = true AND a.status NOT IN ('disposed', 'reverted', 'in_transit')
          AND a.location_path <@ (SELECT path FROM app.locations WHERE id = $1)
          AND (cardinality($2::uuid[]) = 0 OR a.category_id = ANY($2::uuid[]))`,
      [locationId, categoryScope],
    )
  ).rows[0].n;
}

// ---------------------------------------------------------------------------
// Task generator
// ---------------------------------------------------------------------------
export interface PlanRow {
  id: string;
  plan_code: string;
  name: string;
  type: 'cycle_count' | 'scheduled' | 'full' | 'spot';
  location_scope: string[];
  category_scope: string[];
  cover_every_days: number | null;
  weighting: 'none' | 'value' | 'category_risk';
  working_days: number[];
  split_large_locations: boolean;
  split_threshold: number | null;
  default_assignee_user_id: string | null;
  default_assignee_team: string | null;
  default_device_id: string | null;
  starts_on: string;
  ends_on: string | null;
  status: string;
  generated_through: string | null;
}

export const PLAN_SELECT = `
  SELECT id, plan_code, name, type::text AS type, location_scope::text[] AS location_scope, category_scope,
         cover_every_days, weighting::text AS weighting, working_days, split_large_locations, split_threshold,
         default_assignee_user_id, default_assignee_team, default_device_id,
         starts_on::text AS starts_on, ends_on::text AS ends_on, status, generated_through::text AS generated_through
    FROM app.audit_plans`;

function orderTargets(targets: LocationTarget[], weighting: PlanRow['weighting']): LocationTarget[] {
  const copy = [...targets];
  if (weighting === 'value') copy.sort((a, b) => b.value - a.value || a.path.localeCompare(b.path));
  else if (weighting === 'category_risk') copy.sort((a, b) => b.openMissing - a.openMissing || b.value - a.value);
  else
    copy.sort((a, b) => {
      const at = a.lastAuditedAt ? new Date(a.lastAuditedAt).getTime() : 0;
      const bt = b.lastAuditedAt ? new Date(b.lastAuditedAt).getTime() : 0;
      return at - bt || a.path.localeCompare(b.path);
    });
  return copy;
}

export interface PlanPreview {
  targets: number;
  assets: number;
  tasksInHorizon: number;
  perWorkingDay: number;
  sample: Array<{ location: string; assets: number }>;
}

export async function previewPlan(client: PoolClient, plan: Omit<PlanRow, 'id' | 'plan_code' | 'status' | 'generated_through'>, horizonDays = 30): Promise<PlanPreview> {
  const all = await loadScopedLocations(client, plan.location_scope, plan.category_scope);
  const targets = resolveTargets(all, plan.location_scope, plan.split_large_locations, plan.split_threshold ?? 3000);
  const cover = plan.cover_every_days ?? 30;
  const workingPerWeek = Math.max(1, (plan.working_days?.length ?? 5));
  const tasksInHorizon =
    plan.type === 'full' || plan.type === 'spot' ? targets.length : Math.ceil((targets.length * horizonDays) / Math.max(1, cover));
  return {
    targets: targets.length,
    assets: targets.reduce((s, t) => s + t.assets, 0),
    tasksInHorizon,
    perWorkingDay:
      plan.type === 'full' || plan.type === 'spot'
        ? targets.length
        : Number((targets.length / Math.max(1, (cover * workingPerWeek) / 7)).toFixed(1)),
    sample: targets.slice(0, 6).map((t) => ({ location: t.name, assets: t.assets })),
  };
}

export async function generatePlanTasks(client: PoolClient, actor: ActorContext, planId: string, horizonDays = 14): Promise<number> {
  // One generator per plan at a time (held until commit), so concurrent page loads cannot create duplicate tasks
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('audit-plan-generate'), hashtext($1))`, [planId]);
  const plan = (await client.query<PlanRow>(`${PLAN_SELECT} WHERE id = $1`, [planId])).rows[0];
  if (!plan || plan.status !== 'active') return 0;
  const today = await todayIso(client);
  let horizon = addDays(today, horizonDays);
  if (plan.ends_on && plan.ends_on < horizon) horizon = plan.ends_on;
  const start = plan.starts_on > today ? plan.starts_on : today;

  const all = await loadScopedLocations(client, plan.location_scope, plan.category_scope);
  const targets = orderTargets(
    resolveTargets(all, plan.location_scope, plan.split_large_locations, plan.split_threshold ?? 3000),
    plan.weighting,
  );
  if (targets.length === 0) return 0;

  const existing = (
    await client.query<{ location_id: string; due: string; status: string }>(
      `SELECT location_id, due_date::text AS due, status::text FROM app.audit_tasks WHERE plan_id = $1`,
      [planId],
    )
  ).rows;
  const maxDue = new Map<string, string>();
  const seen = new Set<string>();
  for (const e of existing) {
    seen.add(`${e.location_id}|${e.due}`);
    if (e.status !== 'cancelled' && (!maxDue.get(e.location_id) || e.due > maxDue.get(e.location_id)!)) maxDue.set(e.location_id, e.due);
  }

  const rows: Array<{ locationId: string; due: string; expected: number }> = [];
  const cover = Math.max(1, plan.cover_every_days ?? 30);
  targets.forEach((t, i) => {
    if (plan.type === 'full' || plan.type === 'spot') {
      if (!maxDue.has(t.id)) rows.push({ locationId: t.id, due: snapToWorkingDay(start, plan.working_days), expected: t.assets });
      return;
    }
    const last = maxDue.get(t.id);
    let next = last ? addDays(last, cover) : addDays(start, Math.floor((i * cover) / targets.length));
    if (next < today) next = today;
    let guard = 0;
    while (next <= horizon && guard < 20) {
      const due = snapToWorkingDay(next, plan.working_days);
      if (due <= horizon && !seen.has(`${t.id}|${due}`)) {
        rows.push({ locationId: t.id, due, expected: t.assets });
        seen.add(`${t.id}|${due}`);
      }
      next = addDays(next, cover);
      guard += 1;
    }
  });

  const capped = rows.slice(0, 2000);
  if (capped.length > 0) {
    await client.query(
      `INSERT INTO app.audit_tasks (
         company_id, plan_id, location_id, location_path, due_date, assigned_user_id, assigned_team, assigned_device_id,
         expected_count, status, created_by, updated_by
       )
       SELECT $1, $2, x.loc, l.path, x.due, $6, $7, $8, x.expected, 'not_started', $9, $9
         FROM unnest($3::uuid[], $4::date[], $5::int[]) AS x(loc, due, expected)
         JOIN app.locations l ON l.id = x.loc`,
      [
        actor.companyId,
        planId,
        capped.map((r) => r.locationId),
        capped.map((r) => r.due),
        capped.map((r) => r.expected),
        plan.default_assignee_user_id,
        plan.default_assignee_team,
        plan.default_device_id,
        actor.userId,
      ],
    );
  }
  await client.query(`UPDATE app.audit_plans SET generated_through = $2 WHERE id = $1`, [planId, horizon]);
  return capped.length;
}

/** Idempotent top-up of all active plans (called when Today / Calendar load). */
export async function topUpActivePlans(client: PoolClient, actor: ActorContext): Promise<number> {
  const today = await todayIso(client);
  const want = addDays(today, 14);
  const plans = (
    await client.query<{ id: string }>(
      `SELECT id FROM app.audit_plans
        WHERE status = 'active' AND is_active = true
          AND (generated_through IS NULL OR generated_through < $1::date)
          AND (ends_on IS NULL OR ends_on >= current_date)`,
      [want],
    )
  ).rows;
  let n = 0;
  for (const p of plans) n += await generatePlanTasks(client, actor, p.id);
  return n;
}

// ---------------------------------------------------------------------------
// Freeze moves during audit
// ---------------------------------------------------------------------------
/**
 * Returns a message when a web move touching these location paths must wait, else null.
 * A move is frozen while a task of a "freeze moves" plan is In progress on one of the paths or above it.
 * With includeSubtree, tasks below a path also block (moving a whole location).
 */
export async function findMoveFreeze(client: PoolClient, paths: string[], includeSubtree = false): Promise<string | null> {
  if (paths.length === 0) return null;
  // The freeze applies even when the audited location is above the mover's own scope
  const prev = (await client.query<{ v: string }>(`SELECT current_setting('app.scope_all', true) AS v`)).rows[0].v;
  await client.query(`SELECT set_config('app.scope_all', 'true', true)`);
  const hit = (
    await client.query<{ location_name: string; plan_name: string }>(
      `SELECT l.name AS location_name, p.name AS plan_name
         FROM app.audit_tasks t
         JOIN app.audit_plans p ON p.id = t.plan_id AND p.freeze_moves
         JOIN app.locations l ON l.id = t.location_id
        WHERE t.status = 'in_progress'
          AND (t.location_path @> $1::ltree[] OR ($2 AND t.location_path <@ $1::ltree[]))
        LIMIT 1`,
      [paths, includeSubtree],
    )
  ).rows[0];
  await client.query(`SELECT set_config('app.scope_all', $1, true)`, [prev ?? 'false']);
  return hit ? `Moves are frozen: ${hit.location_name} is being audited (${hit.plan_name}). Try again after the count is finished.` : null;
}

// ---------------------------------------------------------------------------
// Session counters
// ---------------------------------------------------------------------------
export async function recomputeSessionCounts(client: PoolClient, sessionId: string) {
  await client.query(
    `UPDATE app.scan_sessions s
        SET found_count = c.found,
            missing_count = c.missing,
            misplaced_count = c.misplaced,
            unknown_count = c.unknown,
            found_from_lost_count = c.ffl,
            found_pct = CASE WHEN s.expected_count > 0 THEN LEAST(100, round(100.0 * (c.found + c.ffl) / s.expected_count, 2)) ELSE 0 END
       FROM (
         SELECT count(*) FILTER (WHERE result = 'found')::int AS found,
                count(*) FILTER (WHERE result = 'missing')::int AS missing,
                count(*) FILTER (WHERE result = 'misplaced')::int AS misplaced,
                count(*) FILTER (WHERE result = 'unknown')::int AS unknown,
                count(*) FILTER (WHERE result = 'found_from_lost')::int AS ffl
           FROM app.audit_results WHERE session_id = $1
       ) c
      WHERE s.id = $1`,
    [sessionId],
  );
  await client.query(
    `UPDATE app.audit_tasks t
        SET progress_pct = s.found_pct
       FROM app.scan_sessions s
      WHERE s.id = $1 AND t.id = s.audit_task_id`,
    [sessionId],
  );
}

// ---------------------------------------------------------------------------
// Approve / Reject effects
// ---------------------------------------------------------------------------
interface SessionForReview {
  id: string;
  session_code: string;
  status: string;
  started_by: string;
  audit_task_id: string | null;
  location_id: string;
  branch_id: string;
  device_id: string;
  finished_at: Date | null;
  started_at: Date;
  found_count: number;
  missing_count: number;
  expected_count: number;
  plan_id: string | null;
}

export async function loadSessionForReview(client: PoolClient, sessionId: string): Promise<SessionForReview> {
  const s = (
    await client.query<SessionForReview>(
      `SELECT s.id, s.session_code, s.status::text, s.started_by, s.audit_task_id, s.location_id, l.branch_id,
              s.device_id, s.finished_at, s.started_at, s.found_count, s.missing_count, s.expected_count, t.plan_id
         FROM app.scan_sessions s
         JOIN app.locations l ON l.id = s.location_id
         LEFT JOIN app.audit_tasks t ON t.id = s.audit_task_id
        WHERE s.id = $1 AND s.purpose = 'audit'`,
      [sessionId],
    )
  ).rows[0];
  if (!s) throw new AuditHttpError(404, 'Audit session not found.');
  return s;
}

async function ensureFollowUpWatchlist(client: PoolClient, actor: ActorContext): Promise<string> {
  const ex = (await client.query<{ id: string }>(`SELECT id FROM app.watchlists WHERE name = 'Audit follow-up' AND is_active = true LIMIT 1`)).rows[0];
  if (ex) return ex.id;
  return (
    await client.query<{ id: string }>(
      `INSERT INTO app.watchlists (company_id, name, mode, asset_ids, created_by, updated_by)
       VALUES ($1, 'Audit follow-up', 'assets', '{}', $2, $2) RETURNING id`,
      [actor.companyId, actor.userId],
    )
  ).rows[0].id;
}

async function createReAuditTask(client: PoolClient, actor: ActorContext, s: SessionForReview, dueInDays = 1): Promise<string> {
  const today = await todayIso(client);
  const task = s.audit_task_id
    ? (
        await client.query<{ plan_id: string | null; assigned_user_id: string | null; assigned_team: string | null; assigned_device_id: string | null }>(
          `SELECT plan_id, assigned_user_id, assigned_team, assigned_device_id FROM app.audit_tasks WHERE id = $1`,
          [s.audit_task_id],
        )
      ).rows[0]
    : null;
  const expected = await expectedCountFor(client, s.location_id);
  return (
    await client.query<{ id: string }>(
      `INSERT INTO app.audit_tasks (
         company_id, plan_id, location_id, location_path, due_date, assigned_user_id, assigned_team, assigned_device_id,
         expected_count, status, re_audit_of_task_id, created_by, updated_by
       )
       SELECT $1, $2, l.id, l.path, $4::date, $5, $6, $7, $8, 'not_started', $9, $10, $10
         FROM app.locations l WHERE l.id = $3
       RETURNING id`,
      [
        actor.companyId,
        task?.plan_id ?? null,
        s.location_id,
        addDays(today, dueInDays),
        task?.assigned_user_id ?? null,
        task?.assigned_team ?? null,
        task?.assigned_device_id ?? null,
        expected,
        s.audit_task_id,
        actor.userId,
      ],
    )
  ).rows[0].id;
}

export interface ApproveSummary {
  markedMissing: number;
  watchlisted: number;
  reAuditTaskId: string | null;
  recovered: number;
  moved: number;
  found: number;
}

export async function applyApproval(
  client: PoolClient,
  actor: ActorContext,
  sessionId: string,
  opts: { reviewerId: string | null; comment?: string | null; auto?: boolean },
): Promise<ApproveSummary> {
  const s = await loadSessionForReview(client, sessionId);
  if (s.status !== 'submitted') {
    throw new AuditHttpError(409, s.status === 'on_hold' ? 'This audit is on hold: decisions are still pending on the handheld.' : `Session is ${s.status}; only submitted audits can be approved.`);
  }
  if (opts.reviewerId && opts.reviewerId === s.started_by) {
    throw new AuditHttpError(403, 'You counted this audit. Another reviewer must approve it.');
  }
  const rules = await getAuditRules(client);
  // A result with many missing assets needs the reviewer to say why it is approved
  if (!opts.auto && s.expected_count > 0 && (100 * s.missing_count) / s.expected_count > rules.reviewerNoteOverPct && !opts.comment?.trim()) {
    throw new AuditHttpError(400, `${s.missing_count} of ${s.expected_count} expected assets are missing, which is over ${rules.reviewerNoteOverPct}%. Add a note before approving.`);
  }
  const when = s.finished_at ?? new Date();
  const summary: ApproveSummary = { markedMissing: 0, watchlisted: 0, reAuditTaskId: null, recovered: 0, moved: 0, found: 0 };

  // Default reviewer decision for missing rows
  await client.query(
    `UPDATE app.audit_results SET review_decision = 'mark_missing'
      WHERE session_id = $1 AND result = 'missing' AND review_decision IS NULL`,
    [sessionId],
  );

  // 1. Found assets: last seen / audited
  const found = await client.query(
    `UPDATE app.assets a
        SET last_audited_at = $2, last_seen_at = $2
       FROM app.audit_results r
      WHERE r.session_id = $1 AND r.result IN ('found', 'found_from_lost') AND r.asset_id = a.id`,
    [sessionId, when],
  );
  summary.found = found.rowCount ?? 0;
  await client.query(
    `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id, scan_session_id, occurred_at)
     SELECT $2, r.asset_id, 'audited_found', jsonb_build_object('session', $3::text), $4, $5, $1, $6
       FROM app.audit_results r WHERE r.session_id = $1 AND r.result = 'found' AND r.asset_id IS NOT NULL`,
    [sessionId, actor.companyId, s.session_code, opts.reviewerId, s.device_id, when],
  );

  // 2. Found-from-lost: normally recovered when the handheld read it. Recover here if the company
  //    setting waits for approval, or the case is still open for any other reason.
  const settings = await getMissingSettings(client);
  const stillOpen = (
    await client.query<{ id: string }>(
      `SELECT mc.id FROM app.audit_results r
         JOIN app.missing_cases mc ON mc.asset_id = r.asset_id AND mc.status IN ('missing', 'watching', 'write_off_requested')
        WHERE r.session_id = $1 AND r.result = 'found_from_lost' AND r.action_taken IN ('marked_found', 'marked_misplaced', 'none')
          AND mc.missing_since <= $2`,
      [sessionId, when],
    )
  ).rows;
  await elevated(client, () =>
    recoverCases(
      client,
      { ...actor, userId: opts.reviewerId ?? s.started_by },
      stillOpen.map((c) => ({ caseId: c.id, method: 'audit_scan' as const, locationId: s.location_id, at: new Date(when) })),
      { deviceId: s.device_id, sessionId },
    ),
  );
  summary.recovered = (
    await client.query<{ n: number }>(
      `SELECT count(DISTINCT asset_id)::int AS n FROM app.asset_history WHERE scan_session_id = $1 AND event_type = 'recovered'`,
      [sessionId],
    )
  ).rows[0].n;
  if (!settings.autoRecoverFromAudit) summary.recovered = Math.max(summary.recovered, stillOpen.length);

  // 3. Misplaced: department changed -> move asset here
  const moved = await elevated(client, () => client.query<{ asset_id: string; from_loc: string }>(
    `WITH m AS (
       SELECT r.asset_id, a.location_id AS from_loc, COALESCE(r.action_location_id, $2) AS to_loc
         FROM app.audit_results r JOIN app.assets a ON a.id = r.asset_id
        WHERE r.session_id = $1 AND r.result IN ('misplaced', 'found_from_lost')
          AND $3 <> 'ignore'
          AND (r.action_taken IN ('department_changed', 'marked_misplaced') OR (r.action_taken = 'marked_found' AND r.action_location_id IS NOT NULL) OR ($3 = 'move_automatically' AND r.result = 'misplaced' AND r.action_taken = 'none'))
          AND a.location_id IS DISTINCT FROM COALESCE(r.action_location_id, $2)
          -- Assets on an open transfer or disposal are moved by that flow, not by a count
          AND NOT EXISTS (SELECT 1 FROM app.operation_locks l WHERE l.asset_id = a.id AND l.op_type IN ('transfer', 'disposal'))
     )
     UPDATE app.assets a SET location_id = m.to_loc FROM m WHERE a.id = m.asset_id
     RETURNING a.id AS asset_id, m.from_loc`,
    [sessionId, s.location_id, rules.misplacedAction],
  ));
  summary.moved = moved.rowCount ?? 0;
  if (moved.rows.length > 0) {
    await client.query(
      `INSERT INTO app.movements (company_id, asset_id, from_location_id, to_location_id, reason_code, source, ref_id, actor_user_id, device_id, occurred_at)
       SELECT $1, x.asset_id, x.from_loc, $2, 'audit_found_here', 'audit_move_here', $3, $4, $5, $6
         FROM unnest($7::uuid[], $8::uuid[]) AS x(asset_id, from_loc)`,
      [actor.companyId, s.location_id, sessionId, opts.reviewerId ?? s.started_by, s.device_id, when, moved.rows.map((r) => r.asset_id), moved.rows.map((r) => r.from_loc)],
    );
  }
  await client.query(
    `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id, scan_session_id, occurred_at)
     SELECT $2, r.asset_id, 'audited_misplaced', jsonb_build_object('session', $3::text, 'action', r.action_taken::text), $4, $5, $1, $6
       FROM app.audit_results r WHERE r.session_id = $1 AND r.result = 'misplaced' AND r.asset_id IS NOT NULL`,
    [sessionId, actor.companyId, s.session_code, opts.reviewerId, s.device_id, when],
  );

  // 4. Missing rows by reviewer decision
  const missing = (
    await client.query<{ id: string; asset_id: string; review_decision: string; watchlist_id: string | null; book_value: string | null; last_seen_at: Date | null; location_id: string }>(
      `SELECT r.id, r.asset_id, r.review_decision, r.watchlist_id, a.book_value::text, a.last_seen_at, a.location_id
         FROM app.audit_results r JOIN app.assets a ON a.id = r.asset_id
        WHERE r.session_id = $1 AND r.result = 'missing' AND r.action_taken <> 'ignored'`,
      [sessionId],
    )
  ).rows;
  const toMark = missing.filter((m) => m.review_decision === 'mark_missing');
  summary.markedMissing = await openCases(client, actor, toMark.map((m) => m.asset_id), {
    sessionId,
    at: new Date(when),
    createdBy: opts.reviewerId ?? s.started_by,
  });
  const toWatch = missing.filter((m) => m.review_decision === 'watchlist');
  if (toWatch.length > 0) {
    const defaultWl = toWatch.some((m) => !m.watchlist_id) ? await ensureFollowUpWatchlist(client, actor) : null;
    const byWl = new Map<string, string[]>();
    for (const m of toWatch) {
      const wl = m.watchlist_id ?? defaultWl!;
      byWl.set(wl, [...(byWl.get(wl) ?? []), m.asset_id]);
    }
    for (const [wl, ids] of byWl) {
      await client.query(
        `UPDATE app.watchlists SET asset_ids = (SELECT array_agg(DISTINCT x) FROM unnest(asset_ids || $2::uuid[]) x) WHERE id = $1`,
        [wl, ids],
      );
    }
    summary.watchlisted = toWatch.length;
  }
  if (missing.some((m) => m.review_decision === 're_audit')) {
    summary.reAuditTaskId = await createReAuditTask(client, actor, s, 1);
  }
  await client.query(
    `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id, scan_session_id, occurred_at)
     SELECT $2, r.asset_id, 'audited_missing', jsonb_build_object('session', $3::text, 'decision', COALESCE(r.review_decision, r.action_taken::text)), $4, $5, $1, $6
       FROM app.audit_results r WHERE r.session_id = $1 AND r.result = 'missing' AND r.asset_id IS NOT NULL`,
    [sessionId, actor.companyId, s.session_code, opts.reviewerId, s.device_id, when],
  );

  // 5. Unknown tags linked on handheld
  await client.query(
    `UPDATE app.unknown_tags u SET status = 'bound', bound_asset_id = r.linked_asset_id
       FROM app.audit_results r
      WHERE r.session_id = $1 AND r.result = 'unknown' AND r.linked_asset_id IS NOT NULL AND u.epc = r.epc`,
    [sessionId],
  );

  // 6. Location, session, task, summary
  await client.query(
    `UPDATE app.locations SET last_audited_at = $2::timestamptz,
            next_audit_due = (($2::timestamptz)::date + COALESCE(audit_frequency_days, $3::int))
      WHERE id = $1`,
    [s.location_id, when, rules.defaultFrequencyDays],
  );
  await client.query(`UPDATE app.audit_results SET approved = true WHERE session_id = $1`, [sessionId]);
  await client.query(
    `UPDATE app.scan_sessions SET status = 'approved', reviewed_by = $2, reviewed_at = now(), review_comment = $3 WHERE id = $1`,
    [sessionId, opts.reviewerId, opts.comment?.trim() || (opts.auto ? 'Auto-approved: within tolerance' : null)],
  );
  if (s.audit_task_id) {
    await client.query(`UPDATE app.audit_tasks SET status = 'approved', approved_at = now(), progress_pct = 100 WHERE id = $1`, [s.audit_task_id]);
  }
  await client.query(
    `INSERT INTO app.summary_audit_daily (company_id, branch_id, day, found, missing, sessions)
     VALUES ($1, $2, $3::date, $4, $5, 1)
     ON CONFLICT (company_id, branch_id, day)
     DO UPDATE SET found = app.summary_audit_daily.found + EXCLUDED.found,
                   missing = app.summary_audit_daily.missing + EXCLUDED.missing,
                   sessions = app.summary_audit_daily.sessions + 1`,
    [actor.companyId, s.branch_id, new Date(when).toISOString().slice(0, 10), s.found_count, s.missing_count],
  );
  await client.query(
    `INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, branch_id, summary)
     VALUES ($1, $2, $3::inet, 'data', 'audits', 'audit.approved', 'scan_session', $4, $5, $6)`,
    [
      actor.companyId,
      opts.reviewerId,
      actor.ip ?? null,
      sessionId,
      s.branch_id,
      `${opts.auto ? 'Auto-approved' : 'Approved'} audit ${s.session_code}: ${s.found_count} found, ${s.missing_count} missing (${summary.markedMissing} marked missing, ${summary.watchlisted} watchlisted${summary.reAuditTaskId ? ', re-audit scheduled' : ''})`,
    ],
  );
  await emitEvent(client, actor.companyId, 'audit.approved', { id: sessionId, code: s.session_code, found: s.found_count, missing: s.missing_count });
  return summary;
}

export async function applyRejection(client: PoolClient, actor: ActorContext, sessionId: string, reviewerId: string, comment: string) {
  const s = await loadSessionForReview(client, sessionId);
  if (s.status !== 'submitted') throw new AuditHttpError(409, `Session is ${s.status}; only submitted audits can be rejected.`);
  if (reviewerId === s.started_by) throw new AuditHttpError(403, 'You counted this audit. Another reviewer must review it.');
  if (!comment.trim()) throw new AuditHttpError(400, 'Give a comment for the counter when rejecting.');
  await client.query(
    `UPDATE app.scan_sessions SET status = 'rejected', reviewed_by = $2, reviewed_at = now(), review_comment = $3 WHERE id = $1`,
    [sessionId, reviewerId, comment.trim()],
  );
  let reAuditTaskId: string | null = null;
  if (s.audit_task_id) {
    await client.query(`UPDATE app.audit_tasks SET status = 're_audit' WHERE id = $1`, [s.audit_task_id]);
    reAuditTaskId = await createReAuditTask(client, actor, s, 1);
  }
  await client.query(
    `INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, branch_id, summary)
     VALUES ($1, $2, $3::inet, 'data', 'audits', 'audit.rejected', 'scan_session', $4, $5, $6)`,
    [actor.companyId, reviewerId, actor.ip ?? null, sessionId, s.branch_id, `Rejected audit ${s.session_code}: ${comment.trim()} — re-audit task created`],
  );
  return { reAuditTaskId };
}

/** Called after a handheld confirms the report: auto-approve if the plan allows it and missing % is within tolerance. */
export async function maybeAutoApprove(client: PoolClient, actor: ActorContext, sessionId: string): Promise<boolean> {
  const row = (
    await client.query<{ requires_approval: boolean | null; tolerance_pct: string | null; expected_count: number; missing_count: number }>(
      `SELECT p.requires_approval, p.tolerance_pct::text, s.expected_count, s.missing_count
         FROM app.scan_sessions s
         LEFT JOIN app.audit_tasks t ON t.id = s.audit_task_id
         LEFT JOIN app.audit_plans p ON p.id = t.plan_id
        WHERE s.id = $1`,
      [sessionId],
    )
  ).rows[0];
  if (!row || row.requires_approval !== false) return false;
  const pct = row.expected_count > 0 ? (100 * row.missing_count) / row.expected_count : 0;
  if (pct > Number(row.tolerance_pct ?? 0)) return false;
  await applyApproval(client, actor, sessionId, { reviewerId: null, auto: true });
  return true;
}
