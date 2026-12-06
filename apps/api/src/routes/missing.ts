import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { chainFor, whyCannotDecide } from '../lib/approvals.js';
import { addDays, AuditHttpError, expectedCountFor, todayIso, type ActorContext } from '../lib/audit-engine.js';
import { toCsvRow } from '../lib/csv.js';
import { branchesInView, viewBranch } from '../lib/operations-http.js';
import {
  ACTIVE_WATCHLIST,
  ageBuckets,
  ageSql,
  cancelWriteOff,
  createWriteOffs,
  decideWriteOff,
  elevated,
  getMissingSettings,
  groupByBranch,
  loadOpenCases,
  logMissing,
  OPEN_CASE,
  recoverCases,
  WATCHLIST_ASSETS,
} from '../lib/missing-engine.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';

/**
 * Web API for Missing: workbench, watchlists, recovered, write-offs and rules.
 * Case queries join app.assets, whose row policy limits them to the user's branches.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

const tenant = (auth: AuthSessionContext) => ({ companyId: auth.companyId, userId: auth.userId, scopeAll: auth.scopeAll, scopePaths: auth.scopePaths });
const actorOf = (auth: AuthSessionContext, ip?: string | null): ActorContext => ({ companyId: auth.companyId, userId: auth.userId, ip: ip ?? null });

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof AuditHttpError) return reply.status(err.statusCode).send({ error: err.message });
  const pg = err as { code?: string; message?: string };
  if (pg.code === '42501') return reply.status(403).send({ error: 'Outside your permitted branch scope.' });
  if (pg.code === '23514') return reply.status(409).send({ error: pg.message ?? 'This change breaks a rule.' });
  if (pg.code === '23505') return reply.status(409).send({ error: 'That already exists.' });
  throw err;
}

const DAYS_SQL = `GREATEST(0, floor(extract(epoch FROM now() - mc.missing_since) / 86400))::int`;
const PATH_LABEL = (col: string) =>
  `(SELECT string_agg(p.name, ' › ' ORDER BY nlevel(p.path)) FROM app.locations l JOIN app.locations p ON l.path <@ p.path WHERE l.id = ${col})`;

const REAUDIT_OPEN = `EXISTS (SELECT 1 FROM app.audit_tasks t WHERE t.id = mc.reaudit_task_id AND t.status IN ('not_started', 'in_progress', 'on_hold'))`;
const ON_WATCHLIST = `EXISTS (SELECT 1 FROM app.watchlists w WHERE ${ACTIVE_WATCHLIST('w')} AND app.watchlist_has_asset(w, a))`;
/** Status shown in the workbench: first match wins. */
const DISPLAY_STATUS = `CASE WHEN mc.status = 'write_off_requested' THEN 'write_off_requested'
                             WHEN ${REAUDIT_OPEN} THEN 'reaudit_planned'
                             WHEN ${ON_WATCHLIST} THEN 'on_watchlist'
                             ELSE 'investigating' END`;
const HOW_LABEL: Record<string, string> = { watchlist_hit: 'Watchlist', audit_scan: 'Audit', lookup_scan: 'Find', transfer_receive: 'Transfer', manual: 'Manual' };
const STATUS_LABEL: Record<string, string> = { write_off_requested: 'Write-off requested', reaudit_planned: 'Re-audit planned', on_watchlist: 'On watchlist', investigating: 'Investigating' };

const canSeeValue = (auth: AuthSessionContext) => auth.permissions.includes('asset.view_financial');
/** Approvers and requesters see the value of write-off requests: nobody should approve blind. */
const canSeeRequestValue = (auth: AuthSessionContext) =>
  canSeeValue(auth) || auth.permissions.includes('writeoff.request') || auth.permissions.includes('writeoff.approve');

const listQuery = z.object({
  age: z.string().optional(),
  branchId: z.string().uuid().optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(25),
  sort: z.enum(['days_desc', 'days_asc', 'value_desc', 'code']).optional().default('days_asc'),
});

const idsSchema = z.array(z.string().uuid()).min(1, 'Select at least one asset.').max(500, 'Select at most 500 assets at a time.');
const reAuditSchema = z.object({ caseIds: idsSchema, dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), assigneeUserId: z.string().uuid().nullable().optional() });
const recoverSchema = z.object({ caseIds: idsSchema, note: z.string().trim().min(3, 'Say how the asset was found.').max(500), locationId: z.string().uuid().nullable().optional() });

const filterSchema = z.object({
  branchIds: z.array(z.string().uuid()).max(100).optional(),
  locationIds: z.array(z.string().uuid()).max(100).optional(),
  categoryIds: z.array(z.string().uuid()).max(100).optional(),
  subCategoryIds: z.array(z.string().uuid()).max(100).optional(),
  manufacturerIds: z.array(z.string().uuid()).max(100).optional(),
  minBookValue: z.number().min(0).nullable().optional(),
  maxBookValue: z.number().min(0).nullable().optional(),
  minDaysMissing: z.number().int().min(0).max(3650).nullable().optional(),
  custom: z.record(z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), z.union([z.string().max(200), z.number(), z.boolean()])).optional(),
});
type WatchFilter = z.infer<typeof filterSchema>;

const watchlistSchema = z.object({
  name: z.string().trim().min(2, 'Give the watchlist a name.').max(120),
  mode: z.enum(['assets', 'filter']),
  assetIds: z.array(z.string().uuid()).max(2000).optional().default([]),
  filter: filterSchema.optional(),
  pushBranchIds: z.array(z.string().uuid()).max(100).optional().default([]),
  stopAfterDays: z.number().int().min(1).max(3650).nullable().optional(),
  stopAfter: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  alertUserIds: z.array(z.string().uuid()).max(50).optional().default([]),
  alertBranchManager: z.boolean().optional().default(true),
});

const writeOffSchema = z.object({ caseIds: idsSchema, reasonCode: z.string().min(1, 'Choose a reason.').max(60), note: z.string().trim().max(2000).optional() });
const decisionSchema = z.object({ decision: z.enum(['approved', 'rejected']), comment: z.string().trim().max(500).optional() });
const rulesSchema = z.object({
  ageBucketDays: z.array(z.number().int().min(1).max(3650)).min(1).max(6),
  writeoffSuggestAfterDays: z.number().int().min(0).max(3650),
  defaultWatchDays: z.number().int().min(1).max(3650),
  hitDedupeMinutes: z.number().int().min(1).max(1440),
  liveRefreshSeconds: z.number().int().min(5).max(600),
  approvalRoleIds: z.array(z.string().uuid()).min(1, 'The chain needs at least one step.').max(4),
});

/** Strip empty arrays / nulls so a stored filter only holds real conditions. */
function cleanFilter(f: WatchFilter): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(f).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0) && !(typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0)),
  );
}

// ---------------------------------------------------------------------------
// Workbench query
// ---------------------------------------------------------------------------
async function caseWhere(client: PoolClient, q: { age?: string; branchId?: string; q?: string }) {
  const params: unknown[] = [];
  const where = [`mc.status IN ${OPEN_CASE}`];
  const push = (v: unknown) => `$${params.push(v)}`;
  if (q.branchId) where.push(`a.branch_id = ${push(q.branchId)}`);
  if (q.q) {
    const p = push(`%${q.q.replace(/[%_\\]/g, '\\$&')}%`);
    where.push(`(a.asset_code ILIKE ${p} OR a.name ILIKE ${p} OR a.serial_number ILIKE ${p} OR a.current_epc ILIKE ${p})`);
  }
  if (q.age) {
    const bucket = ageBuckets((await getMissingSettings(client)).ageBucketDays).find((b) => b.key === q.age);
    if (bucket) where.push(ageSql('mc.missing_since', bucket));
  }
  return { where: where.join(' AND '), params };
}

interface CaseRow {
  id: string;
  asset_id: string;
  asset_code: string;
  name: string;
  category: string | null;
  sub_category: string | null;
  branch_id: string;
  branch_name: string;
  last_seen_at: Date | null;
  missing_since: Date;
  last_seen_path: string | null;
  days: number;
  book_value: string | null;
  status: string;
  reason_code: string | null;
}

async function queryCases(client: PoolClient, where: string, params: unknown[], order: string, limit: number, offset: number) {
  return (
    await client.query<CaseRow>(
      `SELECT mc.id, mc.asset_id, a.asset_code, a.name, c.name AS category, sc.name AS sub_category, a.branch_id, b.name AS branch_name,
              mc.last_seen_at, mc.missing_since, ${PATH_LABEL('COALESCE(mc.last_seen_location_id, a.location_id)')} AS last_seen_path,
              ${DAYS_SQL} AS days, mc.book_value::text, ${DISPLAY_STATUS} AS status, mc.reason_code
         FROM app.missing_cases mc
         JOIN app.assets a ON a.id = mc.asset_id
         JOIN app.branches b ON b.id = a.branch_id
         LEFT JOIN app.categories c ON c.id = a.category_id
         LEFT JOIN app.sub_categories sc ON sc.id = a.sub_category_id
        WHERE ${where}
        ORDER BY ${order}
        LIMIT ${limit} OFFSET ${offset}`,
      params,
    )
  ).rows;
}

const CASE_ORDER: Record<string, string> = {
  days_desc: 'mc.missing_since ASC, a.asset_code',
  days_asc: 'mc.missing_since DESC, a.asset_code',
  value_desc: 'mc.book_value DESC NULLS LAST, a.asset_code',
  code: 'a.asset_code',
};

// ---------------------------------------------------------------------------
// Watchlists
// ---------------------------------------------------------------------------
interface WatchlistRow {
  id: string;
  updated_at: Date;
  name: string;
  mode: 'assets' | 'filter';
  asset_ids: string[];
  filter: WatchFilter | null;
  push_branch_ids: string[];
  stop_after: string | null;
  alert_user_ids: string[];
  alert_branch_manager: boolean;
  is_active: boolean;
  expired: boolean;
  created_at: Date;
  created_by: string | null;
}

const WATCHLIST_COLS = `w.id, w.name, w.mode, w.asset_ids, w.filter, w.push_branch_ids, w.stop_after::text, w.alert_user_ids, w.alert_branch_manager,
  w.is_active, (w.stop_after IS NOT NULL AND w.stop_after < current_date) AS expired, w.created_at, w.updated_at, w.created_by`;

const watchVisible = (auth: AuthSessionContext, w: WatchlistRow) =>
  auth.scopeAll || w.created_by === auth.userId || w.push_branch_ids.length === 0 || w.push_branch_ids.some((b) => auth.branchIds.includes(b));
const watchEditable = (auth: AuthSessionContext, w: WatchlistRow) =>
  auth.permissions.includes('missing.manage') &&
  (auth.scopeAll || (w.push_branch_ids.length > 0 && w.push_branch_ids.every((b) => auth.branchIds.includes(b))));

async function visibleWatchlists(client: PoolClient, auth: AuthSessionContext, branch: string | null = null): Promise<WatchlistRow[]> {
  const rows = (await client.query<WatchlistRow>(`SELECT ${WATCHLIST_COLS} FROM app.watchlists w ORDER BY w.is_active DESC, w.created_at DESC`)).rows;
  // With a branch picked: the lists that reach its handhelds (no push branches means every branch)
  return rows.filter((w) => watchVisible(auth, w) && (!branch || w.push_branch_ids.length === 0 || w.push_branch_ids.includes(branch)));
}

const WATCH_COUNTS = new Map<string, { at: number; assets: number; found: number }>();

async function ruleText(client: PoolClient, w: WatchlistRow, matched: number): Promise<string> {
  if (w.mode === 'assets') return `Fixed list · ${w.asset_ids.length.toLocaleString('en-US')} asset${w.asset_ids.length === 1 ? '' : 's'}`;
  const f = w.filter ?? {};
  const names = async (table: string, ids?: string[]) =>
    ids?.length ? (await client.query<{ name: string }>(`SELECT name FROM app.${table} WHERE id = ANY($1::uuid[]) ORDER BY name`, [ids])).rows.map((r) => r.name).join(', ') : '';
  const what = [await names('categories', f.categoryIds), await names('sub_categories', f.subCategoryIds), await names('manufacturers', f.manufacturerIds)].filter(Boolean).join(' · ');
  const where = [await names('branches', f.branchIds), await names('locations', f.locationIds)].filter(Boolean).join(', ');
  const extra: string[] = [];
  if (f.minBookValue != null) extra.push(`value from ${f.minBookValue.toLocaleString('en-US')}`);
  if (f.maxBookValue != null) extra.push(`value up to ${f.maxBookValue.toLocaleString('en-US')}`);
  if (f.minDaysMissing != null) extra.push(`missing ${f.minDaysMissing}+ days`);
  for (const [k, v] of Object.entries(f.custom ?? {})) extra.push(`${k.replace(/_/g, ' ')} = ${String(v)}`);
  const desc = [what || (where ? 'Missing assets' : ''), where ? `in ${where}` : '', ...extra].filter(Boolean).join(' · ');
  return `Filter · ${desc || `updates itself (${matched.toLocaleString('en-US')} now)`}`;
}

/** Branch-limited users may only push to, and filter on, their own branches. */
function scopedWatchInput(auth: AuthSessionContext, d: z.infer<typeof watchlistSchema>) {
  const filter = d.mode === 'filter' ? cleanFilter(d.filter ?? {}) : null;
  let push = d.pushBranchIds;
  if (!auth.scopeAll) {
    const outside = [...push, ...((filter?.branchIds as string[] | undefined) ?? [])].some((b) => !auth.branchIds.includes(b));
    if (outside) throw new AuditHttpError(403, 'You can only use your own branches in a watchlist.');
    if (push.length === 0) push = auth.branchIds;
    if (push.length === 0) throw new AuditHttpError(403, 'You have no branch to push this watchlist to.');
    if (filter && !filter.branchIds) filter.branchIds = auth.branchIds;
  }
  return { filter, push };
}

async function assertAssetsVisible(client: PoolClient, assetIds: string[]) {
  const n = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.assets WHERE id = ANY($1::uuid[]) AND is_active = true`, [assetIds])).rows[0].n;
  if (n !== new Set(assetIds).size) throw new AuditHttpError(403, 'Some of the selected assets are outside your branches.');
}

async function matchCount(client: PoolClient, mode: 'assets' | 'filter', assetIds: string[], filter: Record<string, unknown> | null): Promise<number> {
  const res =
    mode === 'assets'
      ? await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.assets WHERE id = ANY($1::uuid[]) AND is_active = true`, [assetIds])
      : await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM app.missing_cases m JOIN app.assets a ON a.id = m.asset_id
            WHERE m.status IN ${OPEN_CASE} AND a.is_active = true
              AND app.watchlist_has_asset(jsonb_populate_record(NULL::app.watchlists, jsonb_build_object('mode', 'filter', 'filter', $1::jsonb)), a)`,
          [JSON.stringify(filter ?? {})],
        );
  return res.rows[0].n;
}

// ---------------------------------------------------------------------------
// Write-off list
// ---------------------------------------------------------------------------
async function listWriteOffs(client: PoolClient, auth: AuthSessionContext, id?: string, branch: string | null = null) {
  const rows = (
    await client.query<{
      id: string; disposal_code: string; asset_ids: string[]; status: string; book_value_total: string | null; currency: string | null;
      reason_code: string; reason_label: string | null; evidence_note: string | null; created_at: Date; completed_at: Date | null;
      requested_by: string; requester_name: string; requester_role: string; branch_id: string | null; branch_name: string | null;
    }>(
      `SELECT d.id, d.disposal_code, d.asset_ids, d.status::text, d.book_value_total::text, d.currency, d.reason_code, lv.label AS reason_label,
              d.evidence_note, d.created_at, d.completed_at, d.requested_by, u.full_name AS requester_name, r.name AS requester_role,
              d.branch_id, b.name AS branch_name
         FROM app.disposals d
         JOIN app.users u ON u.id = d.requested_by
         JOIN app.roles r ON r.id = u.role_id
         LEFT JOIN app.branches b ON b.id = d.branch_id
         LEFT JOIN app.lookup_values lv ON lv.list_type = 'write_off_reason' AND lv.code = d.reason_code
        WHERE d.method = 'write_off' AND ($1::boolean OR d.branch_id = ANY($2::uuid[])) AND ($3::uuid IS NULL OR d.id = $3)
          AND ($4::uuid IS NULL OR d.branch_id = $4)
        ORDER BY d.created_at DESC
        LIMIT 200`,
      [auth.scopeAll, auth.branchIds, id ?? null, branch],
    )
  ).rows;
  if (rows.length === 0) return [];
  const steps = (
    await client.query<{ entity_id: string; step: number; role_name: string; decision: string; approver: string | null; comment: string | null; decided_at: Date | null }>(
      `SELECT p.entity_id, p.step, r.name AS role_name, p.decision::text, u.full_name AS approver, p.comment, p.decided_at
         FROM app.approvals p
         LEFT JOIN app.roles r ON r.id = p.approver_role_id
         LEFT JOIN app.users u ON u.id = p.approver_user_id
        WHERE p.entity_type = 'write_off' AND p.entity_id = ANY($1::uuid[])
        ORDER BY p.step`,
      [rows.map((r) => r.id)],
    )
  ).rows;
  const assets = (
    await elevated(client, () =>
      client.query<{ id: string; asset_code: string; name: string }>(`SELECT id, asset_code, name FROM app.assets WHERE id = ANY($1::uuid[])`, [rows.flatMap((r) => r.asset_ids)]),
    )
  ).rows;
  const byAsset = new Map(assets.map((a) => [a.id, a]));
  const showValue = canSeeRequestValue(auth);

  const out = [];
  for (const r of rows) {
    const mine = steps.filter((s) => s.entity_id === r.id);
    const pending = mine.find((s) => s.decision === 'pending');
    let canDecide = false;
    let blockedReason: string | null = null;
    if (r.status === 'pending_approval' && auth.permissions.includes('writeoff.approve')) {
      const why = await whyCannotDecide(client, 'write_off', r.id, r.branch_id, { userId: auth.userId, roleId: auth.roleId, roleName: auth.roleName });
      canDecide = !why.reason;
      blockedReason = why.reason;
    }
    const items = r.asset_ids.map((x) => ({ assetId: x, assetCode: byAsset.get(x)?.asset_code ?? '—', name: byAsset.get(x)?.name ?? '' }));
    out.push({
      id: r.id,
      code: r.disposal_code,
      status: r.status,
      statusLabel:
        r.status === 'pending_approval' ? `Waiting for ${pending?.role_name ?? 'approval'}`
          : r.status === 'completed' ? 'Approved'
          : r.status === 'rejected' ? 'Rejected' : 'Cancelled',
      requestedBy: r.requester_name,
      requesterRole: r.requester_role,
      branchName: r.branch_name,
      createdAt: r.created_at,
      completedAt: r.completed_at,
      assetCount: items.length,
      assets: items,
      bookValue: showValue && r.book_value_total !== null ? Number(r.book_value_total) : null,
      currency: r.currency,
      reason: r.reason_label ?? r.reason_code,
      note: r.evidence_note,
      steps: mine.map((s) => ({ step: s.step, roleName: s.role_name, decision: s.decision, approver: s.approver, comment: s.comment, decidedAt: s.decided_at })),
      canDecide,
      blockedReason,
      canCancel: r.status === 'pending_approval' && r.requested_by === auth.userId,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Recovered list
// ---------------------------------------------------------------------------
const recoveredQuery = z.object({
  branchId: z.string().uuid().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(25),
});

async function queryRecovered(client: PoolClient, q: z.infer<typeof recoveredQuery>, limit: number, offset: number) {
  const params = [q.branchId ?? null, q.from ?? null, q.to ?? null];
  const where = `mc.status = 'recovered' AND ($1::uuid IS NULL OR a.branch_id = $1)
     AND mc.recovered_at >= COALESCE($2::date, date_trunc('month', current_date)::date)
     AND ($3::date IS NULL OR mc.recovered_at < $3::date + 1)`;
  const total = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.missing_cases mc JOIN app.assets a ON a.id = mc.asset_id WHERE ${where}`, params)).rows[0].n;
  const rows = (
    await client.query<{ id: string; asset_id: string; asset_code: string; name: string; found_at: string | null; method: string; days: number; recovered_at: Date; device: string | null; by_name: string | null; note: string | null }>(
      `SELECT mc.id, mc.asset_id, a.asset_code, a.name, ${PATH_LABEL('mc.recovered_location_id')} AS found_at, mc.recovered_method::text AS method,
              GREATEST(0, floor(extract(epoch FROM mc.recovered_at - mc.missing_since) / 86400))::int AS days,
              mc.recovered_at, d.name AS device, u.full_name AS by_name, mc.recovery_note AS note
         FROM app.missing_cases mc
         JOIN app.assets a ON a.id = mc.asset_id
         LEFT JOIN app.devices d ON d.id = mc.recovered_device_id
         LEFT JOIN app.users u ON u.id = mc.recovered_by
        WHERE ${where}
        ORDER BY mc.recovered_at DESC
        LIMIT ${limit} OFFSET ${offset}`,
      params,
    )
  ).rows;
  return {
    total,
    items: rows.map((r) => ({
      id: r.id, assetId: r.asset_id, assetCode: r.asset_code, name: r.name, foundAt: r.found_at, method: r.method, how: HOW_LABEL[r.method] ?? r.method,
      daysMissing: r.days, recoveredAt: r.recovered_at, device: r.device, by: r.by_name, note: r.note,
    })),
  };
}

export async function registerMissingRoutes(app: FastifyInstance) {
  const read = [requireAuth, requirePermission('missing.read')];
  const manage = [requireAuth, requirePermission('missing.manage')];

  // ---- Summary: tabs, KPIs, age chips, branch bars, live hits ----
  app.get('/api/missing/summary', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const branchId = (request.query as { branchId?: string }).branchId;
    const branch = isUuid(branchId) ? branchId : null;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const settings = await getMissingSettings(client);
        const buckets = ageBuckets(settings.ageBucketDays);
        const open = (
          await client.query<Record<string, string | number | null>>(
            `SELECT count(*)::int AS total, count(DISTINCT a.branch_id)::int AS branches, COALESCE(sum(mc.book_value), 0)::text AS value,
                    ${buckets.map((b, i) => `count(*) FILTER (WHERE ${ageSql('mc.missing_since', b)})::int AS b${i}`).join(', ')}
               FROM app.missing_cases mc JOIN app.assets a ON a.id = mc.asset_id
              WHERE mc.status IN ${OPEN_CASE} AND ($1::uuid IS NULL OR a.branch_id = $1)`,
            [branch],
          )
        ).rows[0];
        const rec = (
          await client.query<{ total: number; watch: number }>(
            `SELECT count(*)::int AS total, count(*) FILTER (WHERE mc.recovered_method = 'watchlist_hit')::int AS watch
               FROM app.missing_cases mc JOIN app.assets a ON a.id = mc.asset_id
              WHERE mc.status = 'recovered' AND mc.recovered_at >= date_trunc('month', current_date) AND ($1::uuid IS NULL OR a.branch_id = $1)`,
            [branch],
          )
        ).rows[0];
        const byBranch = (
          await client.query<{ id: string; name: string; n: number; value: string }>(
            `SELECT b.id, b.name, count(*)::int AS n, COALESCE(sum(mc.book_value), 0)::text AS value
               FROM app.missing_cases mc JOIN app.assets a ON a.id = mc.asset_id JOIN app.branches b ON b.id = a.branch_id
              WHERE mc.status IN ${OPEN_CASE} AND ($1::uuid IS NULL OR a.branch_id = $1) GROUP BY b.id, b.name ORDER BY n DESC, b.name`,
            [branch],
          )
        ).rows;
        const hits = (
          await client.query<{ id: string; asset_id: string; asset_code: string; name: string; seen_at: Date; source: string; recovered: boolean; device: string | null; location: string | null; list: string }>(
            `SELECT h.id, a.id AS asset_id, a.asset_code, a.name, h.seen_at, h.source, h.marked_recovered AS recovered, d.name AS device,
                    ${PATH_LABEL('h.seen_location_id')} AS location, w.name AS list
               FROM app.watchlist_hits h
               JOIN app.assets a ON a.id = h.asset_id AND a.is_active
               JOIN app.watchlists w ON w.id = h.watchlist_id
               LEFT JOIN app.devices d ON d.id = h.device_id
              WHERE $1::uuid IS NULL OR a.branch_id = $1
              ORDER BY h.seen_at DESC LIMIT 6`,
            [branch],
          )
        ).rows;
        const lists = await visibleWatchlists(client, auth, branch);
        const writeOffs = (
          await client.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM app.disposals WHERE method = 'write_off' AND ($1::uuid[] IS NULL OR branch_id = ANY($1))`,
            [branchesInView(auth, branch)],
          )
        ).rows[0].n;
        const recAll = (
          await client.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM app.missing_cases mc JOIN app.assets a ON a.id = mc.asset_id
              WHERE mc.status = 'recovered' AND mc.recovered_at >= date_trunc('month', current_date) AND ($1::uuid IS NULL OR a.branch_id = $1)`,
            [branch],
          )
        ).rows[0].n;
        const openAll = byBranch.reduce((s, r) => s + r.n, 0);
        const currency = (await client.query<{ c: string }>(`SELECT base_currency AS c FROM app.companies LIMIT 1`)).rows[0].c;
        const last = buckets.length - 1;
        return {
          currency,
          tabs: { workbench: openAll, watchlists: lists.filter((w) => w.is_active && !w.expired).length, recovered: recAll, writeOffs },
          kpis: {
            missingNow: open.total as number,
            branches: open.branches as number,
            bookValue: canSeeValue(auth) ? Number(open.value) : null,
            oldest: { label: buckets[last].label, count: open[`b${last}`] as number },
            recoveredThisMonth: rec.total,
            recoveredThroughWatchlists: rec.watch,
          },
          ages: buckets.map((b, i) => ({ key: b.key, label: b.label, count: open[`b${i}`] as number })),
          byBranch: byBranch.map((r) => ({ id: r.id, name: r.name, count: r.n, value: canSeeValue(auth) ? Number(r.value) : null })),
          hits: hits.map((h) => ({ id: h.id, assetId: h.asset_id, assetCode: h.asset_code, name: h.name, seenAt: h.seen_at, source: h.source, recovered: h.recovered, device: h.device, location: h.location, watchlist: h.list })),
          refreshSeconds: settings.liveRefreshSeconds,
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Options for windows and filters ----
  app.get('/api/missing/options', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const settings = await getMissingSettings(client);
        const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await client.query<T>(sql, params)).rows;
        const reasons = await q<{ list_type: string; code: string; label: string }>(
          `SELECT list_type, code, label FROM app.lookup_values WHERE list_type IN ('missing_reason', 'write_off_reason') AND is_active = true ORDER BY sort_order, label`,
        );
        const branches = await q<{ id: string; name: string; devices: number }>(
          `SELECT b.id, b.name, (SELECT count(*)::int FROM app.devices d WHERE d.branch_id = b.id AND d.status = 'active') AS devices
             FROM app.branches b WHERE b.is_active = true AND ($1::boolean OR b.id = ANY($2::uuid[])) ORDER BY b.name`,
          [auth.scopeAll, auth.branchIds],
        );
        const categories = await q(`SELECT id, name FROM app.categories WHERE is_active = true ORDER BY name`);
        const subCategories = await q(`SELECT id, name, category_id AS "categoryId" FROM app.sub_categories WHERE is_active = true ORDER BY name`);
        const manufacturers = await q(`SELECT id, name FROM app.manufacturers WHERE is_active = true ORDER BY name`);
        const customFields = await q(`SELECT DISTINCT ON (key) key, label, field_type AS "type", options FROM app.custom_field_defs WHERE is_active = true ORDER BY key`);
        const locations = await q(`SELECT id, name, branch_id AS "branchId", depth FROM app.locations WHERE is_active = true ORDER BY path`);
        const users = await q(
          `SELECT u.id, u.full_name AS name, r.name AS role FROM app.users u JOIN app.roles r ON r.id = u.role_id
            WHERE u.status = 'active' AND u.signs_in_on::text <> 'handheld' ORDER BY u.full_name LIMIT 200`,
        );
        const assignees = await q(
          `SELECT u.id, u.full_name AS name FROM app.users u
             JOIN app.role_permissions p ON p.role_id = u.role_id AND p.permission_key = 'audit.execute_handheld'
            WHERE u.status = 'active' ORDER BY u.full_name LIMIT 300`,
        );
        const roles = await q(`SELECT id, name FROM app.roles ORDER BY name`);
        let chain: Awaited<ReturnType<typeof chainFor>> = [];
        try {
          chain = await chainFor(client, 'write_off', 0);
        } catch {
          chain = [];
        }
        const currency = (await q<{ c: string }>(`SELECT base_currency AS c FROM app.companies LIMIT 1`))[0].c;
        return {
          currency,
          missingReasons: reasons.filter((r) => r.list_type === 'missing_reason').map((r) => ({ code: r.code, label: r.label })),
          writeOffReasons: reasons.filter((r) => r.list_type === 'write_off_reason').map((r) => ({ code: r.code, label: r.label })),
          branches,
          allDevices: branches.reduce((s, b) => s + b.devices, 0),
          scopeAll: auth.scopeAll,
          categories,
          subCategories,
          manufacturers,
          customFields,
          locations,
          users,
          assignees,
          roles,
          chain: chain.map((c) => ({ step: c.step, roleId: c.roleId, roleName: c.roleName })),
          settings,
          permissions: {
            manage: auth.permissions.includes('missing.manage'),
            requestWriteOff: auth.permissions.includes('writeoff.request'),
            approveWriteOff: auth.permissions.includes('writeoff.approve'),
            rules: auth.permissions.includes('settings.manage'),
            viewValue: canSeeValue(auth),
          },
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Cases ----
  app.get('/api/missing/cases', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = listQuery.safeParse(request.query ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid filters.' });
    const q = parsed.data;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const { where, params } = await caseWhere(client, q);
        const total = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.missing_cases mc JOIN app.assets a ON a.id = mc.asset_id WHERE ${where}`, params)).rows[0].n;
        const rows = await queryCases(client, where, params, CASE_ORDER[q.sort], q.pageSize, (q.page - 1) * q.pageSize);
        return {
          total,
          page: q.page,
          pageSize: q.pageSize,
          items: rows.map((r) => ({
            id: r.id,
            assetId: r.asset_id,
            assetCode: r.asset_code,
            name: r.name,
            category: [r.category, r.sub_category].filter(Boolean).join(' · '),
            branchId: r.branch_id,
            branchName: r.branch_name,
            lastSeenAt: r.last_seen_at,
            missingSince: r.missing_since,
            lastSeenPath: r.last_seen_path,
            days: r.days,
            bookValue: canSeeValue(auth) && r.book_value !== null ? Number(r.book_value) : null,
            status: r.status,
            statusLabel: STATUS_LABEL[r.status],
            reasonCode: r.reason_code,
          })),
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch('/api/missing/cases/:id', { preHandler: manage }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const parsed = z.object({ reasonCode: z.string().max(60).nullable() }).safeParse(request.body ?? {});
    if (!isUuid(id) || !parsed.success) return reply.status(400).send({ error: 'Invalid change.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const code = parsed.data.reasonCode;
        if (code) {
          const ok = await client.query(`SELECT 1 FROM app.lookup_values WHERE list_type = 'missing_reason' AND code = $1 AND is_active = true`, [code]);
          if (!ok.rowCount) throw new AuditHttpError(400, 'Choose a reason from the list.');
        }
        const c = (await loadOpenCases(client, [id], true))[0];
        await client.query(`UPDATE app.missing_cases SET reason_code = $2, updated_by = $3 WHERE id = $1`, [id, code, auth.userId]);
        await logMissing(client, actorOf(auth, request.ip), 'missing.reason_set', `Set missing reason on ${c.assetCode}`, { type: 'asset', id: c.assetId, branchId: c.branchId });
        return { ok: true };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/missing/cases/re-audit', { preHandler: manage }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = reAuditSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' });
    const d = parsed.data;
    try {
      const out = await withTenantContext(tenant(auth), async (client) => {
        const cases = await loadOpenCases(client, d.caseIds, true);
        const today = await todayIso(client);
        const due = d.dueDate ?? addDays(today, 1);
        if (due < today) throw new AuditHttpError(400, 'The due date cannot be in the past.');
        const locs = (
          await client.query<{ id: string; location_id: string }>(
            `SELECT mc.id, COALESCE(mc.last_seen_location_id, a.location_id) AS location_id
               FROM app.missing_cases mc JOIN app.assets a ON a.id = mc.asset_id WHERE mc.id = ANY($1::uuid[])`,
            [cases.map((c) => c.caseId)],
          )
        ).rows;
        const byLoc = new Map<string, string[]>();
        for (const r of locs) byLoc.set(r.location_id, [...(byLoc.get(r.location_id) ?? []), r.id]);
        let created = 0;
        let reused = 0;
        for (const [locationId, ids] of byLoc) {
          let taskId = (
            await client.query<{ id: string }>(`SELECT id FROM app.audit_tasks WHERE location_id = $1 AND status IN ('not_started', 'in_progress') ORDER BY due_date LIMIT 1`, [locationId])
          ).rows[0]?.id;
          if (taskId) reused += 1;
          else {
            const expected = await expectedCountFor(client, locationId);
            const ins = await client.query<{ id: string }>(
              `INSERT INTO app.audit_tasks (company_id, location_id, location_path, due_date, assigned_user_id, expected_count, status, created_by, updated_by)
               SELECT $1, l.id, l.path, $3::date, $4, $5, 'not_started', $6, $6 FROM app.locations l WHERE l.id = $2 AND l.is_active = true RETURNING id`,
              [auth.companyId, locationId, due, d.assigneeUserId ?? null, expected, auth.userId],
            );
            taskId = ins.rows[0]?.id;
            if (!taskId) throw new AuditHttpError(409, 'One of the last seen locations is no longer active or is outside your branches.');
            created += 1;
          }
          await client.query(`UPDATE app.missing_cases SET reaudit_task_id = $2, updated_by = $3 WHERE id = ANY($1::uuid[])`, [ids, taskId, auth.userId]);
        }
        await logMissing(client, actorOf(auth, request.ip), 'missing.reaudit_planned', `Planned re-audit for ${cases.length} missing asset(s): ${created} new task(s), ${reused} already open`, { type: 'missing_case', id: cases[0].caseId, branchId: cases[0].branchId });
        return { tasksCreated: created, tasksReused: reused, cases: cases.length };
      });
      return reply.status(201).send(out);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/missing/cases/recover', { preHandler: manage }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = recoverSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' });
    const d = parsed.data;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const cases = await loadOpenCases(client, d.caseIds, true);
        if (d.locationId) {
          const loc = await client.query(`SELECT 1 FROM app.locations WHERE id = $1 AND is_active = true`, [d.locationId]);
          if (!loc.rowCount) throw new AuditHttpError(403, 'That location is outside your branches.');
        }
        const done = await recoverCases(
          client,
          actorOf(auth, request.ip),
          cases.map((c) => ({ caseId: c.caseId, method: 'manual' as const, locationId: d.locationId ?? null, at: new Date() })),
          { note: d.note },
        );
        return { recovered: done.length };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Recovered ----
  app.get('/api/missing/recovered', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = recoveredQuery.safeParse(request.query ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid filters.' });
    const q = parsed.data;
    try {
      return await withTenantContext(tenant(auth), async (client) => ({
        page: q.page,
        pageSize: q.pageSize,
        ...(await queryRecovered(client, q, q.pageSize, (q.page - 1) * q.pageSize)),
      }));
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Watchlists ----
  app.get('/api/missing/watchlists', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const branch = viewBranch(request.query);
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const lists = await visibleWatchlists(client, auth, branch);
        const devices = (await client.query<{ branch_id: string; n: number }>(`SELECT branch_id, count(*)::int AS n FROM app.devices WHERE status = 'active' GROUP BY 1`)).rows;
        const hitTotals = new Map((await client.query<{ id: string; n: number }>(`SELECT watchlist_id AS id, count(*)::int AS n FROM app.watchlist_hits GROUP BY 1`)).rows.map((r) => [r.id, r.n]));
        const items = [];
        for (const w of lists) {
          // Counting is the slow part and changes slowly: a list's counts are kept for a minute (and dropped when the list is edited)
          const cacheKey = `${auth.companyId}:${w.id}:${new Date(w.updated_at).getTime()}:${hitTotals.get(w.id) ?? 0}:${branch ?? ''}`;
          let counts = WATCH_COUNTS.get(cacheKey);
          if (!counts || counts.at < Date.now() - 60_000) {
            const assets = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.watchlists w ${WATCHLIST_ASSETS('w', 'a')} WHERE w.id = $1 AND ($2::uuid IS NULL OR a.branch_id = $2)`, [w.id, branch])).rows[0].n;
            const found = (await client.query<{ n: number }>(`SELECT count(DISTINCT h.asset_id)::int AS n FROM app.watchlist_hits h JOIN app.assets a ON a.id = h.asset_id WHERE h.watchlist_id = $1 AND ($2::uuid IS NULL OR a.branch_id = $2)`, [w.id, branch])).rows[0].n;
            counts = { at: Date.now(), assets, found };
            if (WATCH_COUNTS.size > 5000) WATCH_COUNTS.clear();
            WATCH_COUNTS.set(cacheKey, counts);
          }
          const { assets, found } = counts;
          items.push({
            id: w.id,
            name: w.name,
            mode: w.mode,
            rule: await ruleText(client, w, assets),
            assets,
            handhelds: devices.filter((d) => (!branch || d.branch_id === branch) && (w.push_branch_ids.length === 0 || w.push_branch_ids.includes(d.branch_id))).reduce((s, d) => s + d.n, 0),
            found,
            status: !w.is_active ? 'Stopped' : w.expired ? 'Expired' : 'Active',
            createdAt: w.created_at,
            stopAfter: w.stop_after,
            canEdit: watchEditable(auth, w),
            filter: w.filter,
            assetIds: w.mode === 'assets' ? w.asset_ids : [],
            pushBranchIds: w.push_branch_ids,
            alertUserIds: w.alert_user_ids,
            alertBranchManager: w.alert_branch_manager,
          });
        }
        return { items };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/missing/watchlists/preview', { preHandler: manage }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = watchlistSchema.partial({ name: true }).safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid watchlist.' });
    const d = watchlistSchema.parse({ ...parsed.data, name: 'preview' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const { filter, push } = scopedWatchInput(auth, d);
        const handhelds = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.devices WHERE status = 'active' AND (cardinality($1::uuid[]) = 0 OR branch_id = ANY($1::uuid[]))`, [push])).rows[0].n;
        return { assets: await matchCount(client, d.mode, d.assetIds, filter), handhelds };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  const saveWatchlist = async (auth: AuthSessionContext, ip: string, body: unknown, id: string | null) => {
    const parsed = watchlistSchema.safeParse(body ?? {});
    if (!parsed.success) throw new AuditHttpError(400, parsed.error.issues[0]?.message ?? 'Invalid watchlist.');
    const d = parsed.data;
    return withTenantContext(tenant(auth), async (client) => {
      const { filter, push } = scopedWatchInput(auth, d);
      if (d.mode === 'assets') {
        if (d.assetIds.length === 0) throw new AuditHttpError(400, 'Select the assets to watch, or use a filter.');
        await assertAssetsVisible(client, d.assetIds);
      }
      const today = await todayIso(client);
      const stopAfter = d.stopAfter ?? (d.stopAfterDays ? addDays(today, d.stopAfterDays) : null);
      const values = [d.name, d.mode, d.mode === 'assets' ? d.assetIds : [], filter ? JSON.stringify(filter) : null, push, stopAfter, d.alertUserIds, d.alertBranchManager, auth.userId];
      let savedId = id;
      if (id) {
        const cur = (await client.query<WatchlistRow>(`SELECT ${WATCHLIST_COLS} FROM app.watchlists w WHERE w.id = $1 FOR UPDATE`, [id])).rows[0];
        if (!cur) throw new AuditHttpError(404, 'Watchlist not found.');
        if (!watchEditable(auth, cur)) throw new AuditHttpError(403, 'This watchlist covers branches outside yours.');
        await client.query(
          `UPDATE app.watchlists SET name = $1, mode = $2, asset_ids = $3::uuid[], filter = $4::jsonb, push_branch_ids = $5::uuid[], stop_after = $6::date,
                  alert_user_ids = $7::uuid[], alert_branch_manager = $8, is_active = true, updated_by = $9 WHERE id = $10`,
          [...values, id],
        );
      } else {
        savedId = (
          await client.query<{ id: string }>(
            `INSERT INTO app.watchlists (company_id, name, mode, asset_ids, filter, push_branch_ids, stop_after, alert_user_ids, alert_branch_manager, alert_channels, created_by, updated_by)
             VALUES ($10, $1, $2, $3::uuid[], $4::jsonb, $5::uuid[], $6::date, $7::uuid[], $8, '{in_app,handheld}', $9, $9) RETURNING id`,
            [...values, auth.companyId],
          )
        ).rows[0].id;
      }
      await logMissing(client, actorOf(auth, ip), id ? 'watchlist.updated' : 'watchlist.created', `${id ? 'Updated' : 'Created'} watchlist ${d.name}`, { type: 'watchlist', id: savedId });
      return { id: savedId!, assets: await matchCount(client, d.mode, d.assetIds, filter) };
    });
  };

  app.post('/api/missing/watchlists', { preHandler: manage }, async (request, reply) => {
    try {
      return reply.status(201).send(await saveWatchlist(request.auth!, request.ip, request.body, null));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put('/api/missing/watchlists/:id', { preHandler: manage }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid watchlist.' });
    try {
      return await saveWatchlist(request.auth!, request.ip, request.body, id);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/missing/watchlists/:id/stop', { preHandler: manage }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid watchlist.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const cur = (await client.query<WatchlistRow>(`SELECT ${WATCHLIST_COLS} FROM app.watchlists w WHERE w.id = $1 FOR UPDATE`, [id])).rows[0];
        if (!cur) throw new AuditHttpError(404, 'Watchlist not found.');
        if (!watchEditable(auth, cur)) throw new AuditHttpError(403, 'This watchlist covers branches outside yours.');
        await client.query(`UPDATE app.watchlists SET is_active = false, updated_by = $2 WHERE id = $1`, [id, auth.userId]);
        await logMissing(client, actorOf(auth, request.ip), 'watchlist.stopped', `Stopped watchlist ${cur.name}`, { type: 'watchlist', id });
        return { ok: true };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Write-offs ----
  app.get('/api/missing/writeoffs', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    try {
      return await withTenantContext(tenant(auth), async (client) => ({ items: await listWriteOffs(client, auth, undefined, viewBranch(request.query)) }));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/missing/writeoffs/preview', { preHandler: [requireAuth, requirePermission('writeoff.request')] }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = z.object({ caseIds: idsSchema }).safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const cases = await loadOpenCases(client, parsed.data.caseIds);
        const settings = await getMissingSettings(client);
        const groups = [];
        for (const g of groupByBranch(cases)) {
          groups.push({ branchName: g.branchName, assets: g.items.length, value: g.value, chain: (await chainFor(client, 'write_off', g.value)).map((c) => c.roleName) });
        }
        const young = cases.filter((c) => c.days < settings.writeoffSuggestAfterDays);
        const planned = cases.filter((c) => c.reauditPlanned).length;
        const warnings: string[] = [];
        if (young.length > 0) {
          warnings.push(`${young.length} of ${cases.length} selected asset(s) have been missing for fewer than ${settings.writeoffSuggestAfterDays} days. Policy suggests waiting, but you can still request it.`);
        }
        if (planned > 0) warnings.push(`A re-audit is planned for ${planned} of them.`);
        const taken = cases.filter((c) => c.requested).map((c) => c.assetCode);
        return {
          items: cases.map((c) => ({ caseId: c.caseId, assetCode: c.assetCode, name: c.name, days: c.days, value: c.bookValue, requested: c.requested })),
          groups,
          warnings,
          alreadyRequested: taken,
          total: Math.round(cases.reduce((s, c) => s + c.bookValue, 0) * 100) / 100,
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/missing/writeoffs', { preHandler: [requireAuth, requirePermission('writeoff.request')] }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = writeOffSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' });
    try {
      const created = await withTenantContext(tenant(auth), (client) =>
        createWriteOffs(client, actorOf(auth, request.ip), { caseIds: parsed.data.caseIds, reasonCode: parsed.data.reasonCode, note: parsed.data.note || null }),
      );
      return reply.status(201).send({ requests: created });
    } catch (err) {
      return fail(reply, err);
    }
  });

  const inScope = async (client: PoolClient, auth: AuthSessionContext, id: string) => {
    const ok = await client.query(`SELECT 1 FROM app.disposals WHERE id = $1 AND method = 'write_off' AND ($2::boolean OR branch_id = ANY($3::uuid[]))`, [id, auth.scopeAll, auth.branchIds]);
    if (!ok.rowCount) throw new AuditHttpError(404, 'Write-off request not found.');
  };

  app.post('/api/missing/writeoffs/:id/decision', { preHandler: [requireAuth, requirePermission('writeoff.approve')] }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const parsed = decisionSchema.safeParse(request.body ?? {});
    if (!isUuid(id) || !parsed.success) return reply.status(400).send({ error: 'Invalid decision.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        await inScope(client, auth, id);
        return decideWriteOff(client, actorOf(auth, request.ip), id, { userId: auth.userId, roleId: auth.roleId, roleName: auth.roleName }, parsed.data.decision, parsed.data.comment || null);
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/missing/writeoffs/:id/cancel', { preHandler: [requireAuth, requirePermission('writeoff.request')] }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid request.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        await inScope(client, auth, id);
        await cancelWriteOff(client, actorOf(auth, request.ip), id);
        return { ok: true };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Missing rules (age buckets, policy days, approval chain) ----
  app.put('/api/missing/rules', { preHandler: [requireAuth, requirePermission('settings.manage')] }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = rulesSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Check the values.' });
    const d = parsed.data;
    const days = Array.from(new Set(d.ageBucketDays)).sort((a, b) => a - b);
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const roles = (await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.roles WHERE id = ANY($1::uuid[])`, [d.approvalRoleIds])).rows;
        for (const roleId of d.approvalRoleIds) {
          const role = roles.find((r) => r.id === roleId);
          if (!role) throw new AuditHttpError(400, 'Unknown role in the approval chain.');
          const can = await client.query(`SELECT 1 FROM app.role_permissions WHERE role_id = $1 AND permission_key = 'writeoff.approve'`, [roleId]);
          if (!can.rowCount) throw new AuditHttpError(400, `${role.name} does not have permission to approve write-offs.`);
        }
        const before = (await client.query<{ s: unknown }>(`SELECT settings->'missing' AS s FROM app.companies LIMIT 1`)).rows[0].s;
        const after = {
          age_bucket_days: days,
          writeoff_suggest_after_days: d.writeoffSuggestAfterDays,
          default_watch_days: d.defaultWatchDays,
          hit_dedupe_minutes: d.hitDedupeMinutes,
          live_refresh_seconds: d.liveRefreshSeconds,
        };
        await client.query(`UPDATE app.companies SET settings = jsonb_set(settings, '{missing}', $1::jsonb)`, [JSON.stringify(after)]);
        const steps = d.approvalRoleIds.map((role_id, i) => ({ step: i + 1, role_id }));
        // Requests already in progress keep the chain they started with
        const upd = await client.query(`UPDATE app.approval_rules SET steps = $1::jsonb, updated_by = $2 WHERE entity_type = 'write_off' AND COALESCE(min_value, 0) = 0`, [JSON.stringify(steps), auth.userId]);
        if (!upd.rowCount) {
          await client.query(
            `INSERT INTO app.approval_rules (company_id, entity_type, min_value, steps, requires_two_people, created_by, updated_by) VALUES ($1, 'write_off', 0, $2::jsonb, true, $3, $3)`,
            [auth.companyId, JSON.stringify(steps), auth.userId],
          );
        }
        await client.query(`INSERT INTO app.settings_history (company_id, section, before, after, changed_by) VALUES ($1, 'audit_rules', $2::jsonb, $3::jsonb, $4)`, [
          auth.companyId, JSON.stringify({ missing: before }), JSON.stringify({ missing: { ...after, approval_steps: steps } }), auth.userId,
        ]);
        await logMissing(client, actorOf(auth, request.ip), 'settings.missing_rules', 'Changed the Missing rules', { type: 'company', id: auth.companyId, category: 'settings' });
        return { ok: true };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- CSV export of the current tab ----
  app.get('/api/missing/export', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const tab = String((request.query as { tab?: string }).tab ?? 'workbench');
    if (!['workbench', 'watchlists', 'recovered', 'write-offs'].includes(tab)) return reply.status(400).send({ error: 'Unknown export.' });
    const lq = listQuery.safeParse(request.query ?? {});
    const rq = recoveredQuery.safeParse(request.query ?? {});
    if (!lq.success || !rq.success) return reply.status(400).send({ error: 'Invalid filters.' });
    try {
      const rows = await withTenantContext(tenant(auth), async (client) => {
        const value = canSeeValue(auth);
        let out: unknown[][];
        if (tab === 'workbench') {
          const { where, params } = await caseWhere(client, lq.data);
          const items = await queryCases(client, where, params, CASE_ORDER[lq.data.sort], 50_000, 0);
          out = [
            ['Asset code', 'Name', 'Category', 'Branch', 'Last seen at', 'Last seen location', 'Missing since', 'Days', ...(value ? ['Book value'] : []), 'Status', 'Reason'],
            ...items.map((r) => [r.asset_code, r.name, [r.category, r.sub_category].filter(Boolean).join(' · '), r.branch_name, r.last_seen_at?.toISOString() ?? '', r.last_seen_path ?? '', r.missing_since.toISOString(), r.days, ...(value ? [r.book_value] : []), STATUS_LABEL[r.status], r.reason_code ?? '']),
          ];
        } else if (tab === 'recovered') {
          const r = await queryRecovered(client, rq.data, 50_000, 0);
          out = [
            ['Asset code', 'Name', 'Found at', 'How', 'Days missing', 'Recovered at', 'Handheld', 'By', 'Note'],
            ...r.items.map((x) => [x.assetCode, x.name, x.foundAt ?? '', x.how, x.daysMissing, new Date(x.recoveredAt).toISOString(), x.device ?? '', x.by ?? '', x.note ?? '']),
          ];
        } else if (tab === 'write-offs') {
          const items = await listWriteOffs(client, auth, undefined, viewBranch(request.query));
          out = [
            ['Request', 'Branch', 'Requested by', 'Date', 'Assets', ...(value ? ['Book value'] : []), 'Reason', 'Status'],
            ...items.map((x) => [x.code, x.branchName ?? '', x.requestedBy, new Date(x.createdAt).toISOString(), x.assets.map((a) => a.assetCode).join(' '), ...(value ? [x.bookValue] : []), x.reason, x.statusLabel]),
          ];
        } else {
          const lists = await visibleWatchlists(client, auth, viewBranch(request.query));
          out = [['Watchlist', 'Type', 'Stops after', 'Active', 'Created']];
          for (const w of lists) out.push([w.name, w.mode === 'assets' ? 'Fixed list' : 'Filter', w.stop_after ?? '', w.is_active && !w.expired ? 'Yes' : 'No', w.created_at.toISOString()]);
        }
        await logMissing(client, actorOf(auth, request.ip), 'missing.exported', `Exported missing ${tab} (${out.length - 1} rows)`, { type: 'export', id: null, category: 'export' });
        return out;
      });
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="missing-${tab}-${new Date().toISOString().slice(0, 10)}.csv"`)
        .send(`﻿${rows.map(toCsvRow).join('\r\n')}`);
    } catch (err) {
      return fail(reply, err);
    }
  });
}
