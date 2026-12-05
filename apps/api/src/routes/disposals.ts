import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { chainFor, whyCannotDecide } from '../lib/approvals.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { cancelDisposal, completeDisposal, createDisposal, decideDisposal, DISPOSAL_METHODS, loadDisposal, METHOD_LABEL, scheduleCollection } from '../lib/disposals.js';
import { readStoredFile } from '../lib/files.js';
import { elevated } from '../lib/missing-engine.js';
import { actorOf, approverOf, idParam, likeTerm, parse, requireBranch, tenant, branchesInView } from '../lib/operations-http.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';

/** Web API for disposals: list, detail, request, decision, collection and completion. */

const listQuery = z.object({
  status: z.enum(['all', 'pending_approval', 'approved', 'completed', 'rejected', 'cancelled']).optional().default('all'),
  branchId: z.string().uuid().optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(25),
});
const money = z.number({ invalid_type_error: 'Enter the value as a number.' }).min(0, 'The value cannot be negative.').max(1_000_000_000);
const isoDate = z.string({ required_error: 'Choose a date.' }).regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date.');
const createSchema = z.object({
  assetIds: z.array(z.string().uuid()).min(1, 'Pick at least one asset.').max(500, 'A request holds at most 500 assets.'),
  method: z.enum(DISPOSAL_METHODS, { errorMap: () => ({ message: 'Choose how the assets leave.' }) }),
  reasonCode: z.string().min(1, 'Choose a disposal reason.').max(60),
  note: z.string().trim().max(1000).nullable().optional(),
  saleValue: money.nullable().optional(),
  fileIds: z.array(z.string().uuid()).max(5, 'Attach at most 5 files.').optional(),
});
const decisionSchema = z.object({ decision: z.enum(['approved', 'rejected']), comment: z.string().trim().max(500).optional() });
const cancelSchema = z.object({ reason: z.string().trim().max(500).optional() });
const collectionSchema = z.object({ collectionDate: isoDate });
const completeSchema = z.object({
  collectedOn: isoDate,
  collectedBy: z.string({ required_error: 'Say who collected the assets.' }).trim().min(2, 'Say who collected the assets.').max(200),
  saleValue: money.nullable().optional(),
});

/** People who ask for or approve disposals see the value: nobody should approve blind. */
const canSeeValue = (auth: AuthSessionContext) => ['asset.view_financial', 'disposal.request', 'disposal.approve'].some((p) => auth.permissions.includes(p));
const mine = (auth: AuthSessionContext) => (auth.scopeAll ? null : auth.branchIds);

const NEXT_ROLE = `(SELECT r.name FROM app.approvals p JOIN app.roles r ON r.id = p.approver_role_id
                     WHERE p.entity_type = 'disposal' AND p.entity_id = d.id AND p.decision = 'pending' ORDER BY p.step LIMIT 1)`;

export function disposalStatusLabel(status: string, nextRole: string | null): string {
  if (status === 'pending_approval') return nextRole ? `Waiting for ${nextRole}` : 'Waiting approval';
  return { approved: 'Approved', completed: 'Disposed', rejected: 'Rejected', cancelled: 'Cancelled' }[status] ?? status;
}

/** "Generator 30kVA", "30 × Office chair", "140 Monitors" or "12 assets". */
function describeAssets(n: number, name: string | null, sameName: boolean, category: string | null, sameCategory: boolean): string {
  if (n === 1) return name ?? '1 asset';
  if (sameName && name) return `${n} × ${name}`;
  if (sameCategory && category) return `${n} · ${category}`;
  return `${n} assets`;
}

export const parseDisposalQuery = (value: unknown) => parse(listQuery, value);

export async function listDisposals(client: PoolClient, auth: AuthSessionContext, q: z.infer<typeof listQuery>) {
  const params: unknown[] = [mine(auth)];
  const push = (v: unknown) => `$${params.push(v)}`;
  const where = [`d.method <> 'write_off'`, `($1::uuid[] IS NULL OR d.branch_id = ANY($1))`];
  if (q.status !== 'all') where.push(`d.status = ${push(q.status)}::app.disposal_status`);
  if (q.branchId) where.push(`d.branch_id = ${push(q.branchId)}`);
  if (q.q) {
    const p = push(likeTerm(q.q));
    where.push(`(d.disposal_code ILIKE ${p} OR EXISTS (SELECT 1 FROM app.assets x WHERE x.id = ANY(d.asset_ids) AND (x.asset_code ILIKE ${p} OR x.name ILIKE ${p})))`);
  }
  const rows = (
    await client.query<{
      id: string; disposal_code: string; method: string; status: string; branch_name: string; requested_at: Date; requested_by: string; role_name: string;
      assets: number; first_name: string | null; same_name: boolean; category: string | null; same_category: boolean; book_value: string | null; sale_value: string | null;
      currency: string | null; collection_date: string | null; next_role: string | null; total: number;
    }>(
      `SELECT d.id, d.disposal_code, d.method::text, d.status::text, b.name AS branch_name, d.created_at AS requested_at, u.full_name AS requested_by, r.name AS role_name,
              cardinality(d.asset_ids) AS assets, x.first_name, x.same_name, x.category, x.same_category, d.book_value_total::text AS book_value, d.sale_value::text, d.currency,
              d.collection_date::text, ${NEXT_ROLE} AS next_role, count(*) OVER ()::int AS total
         FROM app.disposals d
         JOIN app.branches b ON b.id = d.branch_id
         JOIN app.users u ON u.id = d.requested_by
         JOIN app.roles r ON r.id = u.role_id
         LEFT JOIN LATERAL (
           SELECT min(a.name) AS first_name, count(DISTINCT a.name) = 1 AS same_name, min(c.name) AS category, count(DISTINCT a.category_id) = 1 AS same_category
             FROM app.assets a JOIN app.categories c ON c.id = a.category_id WHERE a.id = ANY(d.asset_ids)
         ) x ON true
        WHERE ${where.join(' AND ')}
        ORDER BY (d.status IN ('pending_approval', 'approved')) DESC, d.created_at DESC, d.disposal_code DESC
        LIMIT ${push(q.pageSize)} OFFSET ${push((q.page - 1) * q.pageSize)}`,
      params,
    )
  ).rows;
  const value = canSeeValue(auth);
  return {
    total: rows[0]?.total ?? 0,
    rows: rows.map((r) => ({
      id: r.id, code: r.disposal_code, branch: r.branch_name, requestedAt: r.requested_at, requestedBy: r.requested_by, requestedRole: r.role_name,
      assetCount: r.assets, assets: describeAssets(r.assets, r.first_name, r.same_name, r.category, r.same_category),
      method: r.method, methodLabel: METHOD_LABEL[r.method] ?? r.method,
      bookValue: value && r.book_value !== null ? Number(r.book_value) : null,
      saleValue: value && r.sale_value !== null ? Number(r.sale_value) : null,
      currency: r.currency, collectionDate: r.collection_date, status: r.status, statusLabel: disposalStatusLabel(r.status, r.next_role),
    })),
  };
}

async function disposalKpis(client: PoolClient, auth: AuthSessionContext, branch?: string) {
  const k = (
    await client.query<{ waiting: number; waiting_value: string; to_collect: number; next_pickup: string | null; next_method: string | null; disposed_assets: number; recovered: string; rejected: number; currency: string }>(
      `WITH d AS (SELECT * FROM app.disposals WHERE method <> 'write_off' AND ($1::uuid[] IS NULL OR branch_id = ANY($1))),
            pickup AS (SELECT collection_date, method::text FROM d WHERE status = 'approved' AND collection_date >= current_date ORDER BY collection_date LIMIT 1)
       SELECT count(*) FILTER (WHERE status = 'pending_approval')::int AS waiting,
              COALESCE(sum(book_value_total) FILTER (WHERE status = 'pending_approval'), 0)::text AS waiting_value,
              count(*) FILTER (WHERE status = 'approved')::int AS to_collect,
              (SELECT collection_date::text FROM pickup) AS next_pickup,
              (SELECT method FROM pickup) AS next_method,
              COALESCE(sum(cardinality(asset_ids)) FILTER (WHERE status = 'completed' AND completed_at >= date_trunc('year', now())), 0)::int AS disposed_assets,
              COALESCE(sum(sale_value) FILTER (WHERE status = 'completed' AND completed_at >= date_trunc('year', now())), 0)::text AS recovered,
              count(*) FILTER (WHERE status = 'rejected' AND updated_at >= date_trunc('year', now()))::int AS rejected,
              (SELECT base_currency FROM app.companies LIMIT 1) AS currency
         FROM d`,
      [branchesInView(auth, branch)],
    )
  ).rows[0];
  const value = canSeeValue(auth);
  return {
    waiting: k.waiting, waitingValue: value ? Number(k.waiting_value) : null,
    toCollect: k.to_collect, nextPickup: k.next_pickup, nextPickupMethod: k.next_method ? METHOD_LABEL[k.next_method] : null,
    disposedThisYear: k.disposed_assets, recovered: value ? Number(k.recovered) : null,
    rejectedThisYear: k.rejected, currency: k.currency,
  };
}

async function visibleOrThrow(client: PoolClient, auth: AuthSessionContext, id: string) {
  const d = await loadDisposal(client, id);
  if (!auth.scopeAll && !auth.branchIds.includes(d.branch_id)) throw new AuditHttpError(404, 'Disposal request not found.');
  return d;
}

async function disposalDetail(client: PoolClient, auth: AuthSessionContext, id: string) {
  const base = await visibleOrThrow(client, auth, id);
  const d = (
    await client.query<{
      requested_at: Date; requested_name: string; requested_role: string; approved_at: Date | null; completed_at: Date | null; collection_date: string | null; collected_by: string | null;
      closed_reason: string | null; note: string | null; reason: string | null; book_value: string | null; sale_value: string | null; currency: string | null; file_ids: string[]; next_role: string | null;
    }>(
      `SELECT d.created_at AS requested_at, u.full_name AS requested_name, r.name AS requested_role, d.approved_at, d.completed_at, d.collection_date::text, d.collected_by,
              d.closed_reason, d.evidence_note AS note, lv.label AS reason, d.book_value_total::text AS book_value, d.sale_value::text, d.currency, d.evidence_file_ids AS file_ids,
              ${NEXT_ROLE} AS next_role
         FROM app.disposals d
         JOIN app.users u ON u.id = d.requested_by
         JOIN app.roles r ON r.id = u.role_id
         LEFT JOIN app.lookup_values lv ON lv.list_type = 'disposal_reason' AND lv.code = d.reason_code
        WHERE d.id = $1`,
      [id],
    )
  ).rows[0];
  const value = canSeeValue(auth);
  const assets = (
    await elevated(client, () =>
      client.query<{ id: string; asset_code: string; name: string; status: string; location: string; book_value: string | null }>(
        `SELECT a.id, a.asset_code, a.name, a.status, l.name AS location, a.book_value::text
           FROM app.assets a JOIN app.locations l ON l.id = a.location_id WHERE a.id = ANY($1::uuid[]) ORDER BY a.asset_code`,
        [base.asset_ids],
      ),
    )
  ).rows;
  const steps = (
    await client.query<{ step: number; role: string; decision: string; by: string | null; comment: string | null; decided_at: Date | null }>(
      `SELECT p.step, r.name AS role, p.decision::text, u.full_name AS by, p.comment, p.decided_at
         FROM app.approvals p JOIN app.roles r ON r.id = p.approver_role_id LEFT JOIN app.users u ON u.id = p.approver_user_id
        WHERE p.entity_type = 'disposal' AND p.entity_id = $1 ORDER BY p.step`,
      [id],
    )
  ).rows;
  const files = (await client.query<{ id: string; original_name: string }>(`SELECT id, original_name FROM app.files WHERE id = ANY($1::uuid[]) ORDER BY created_at`, [d.file_ids])).rows;

  const has = (p: string) => auth.permissions.includes(p);
  let decide = { allowed: false, reason: null as string | null };
  if (base.status === 'pending_approval' && has('disposal.approve')) {
    const why = (await whyCannotDecide(client, 'disposal', id, base.branch_id, approverOf(auth))).reason;
    decide = { allowed: !why, reason: why };
  }
  const open = base.status === 'pending_approval' || base.status === 'approved';
  return {
    id, code: base.disposal_code, branch: base.branch_name, branchId: base.branch_id, method: base.method, methodLabel: METHOD_LABEL[base.method] ?? base.method,
    status: base.status, statusLabel: disposalStatusLabel(base.status, d.next_role),
    reason: d.reason, note: d.note, requestedAt: d.requested_at, requestedBy: d.requested_name, requestedRole: d.requested_role,
    approvedAt: d.approved_at, completedAt: d.completed_at, collectionDate: d.collection_date, collectedBy: d.collected_by, closedReason: d.closed_reason,
    bookValue: value && d.book_value !== null ? Number(d.book_value) : null,
    saleValue: value && d.sale_value !== null ? Number(d.sale_value) : null,
    currency: d.currency,
    assets: assets.map((a) => ({ id: a.id, code: a.asset_code, name: a.name, status: a.status, location: a.location, bookValue: value && a.book_value !== null ? Number(a.book_value) : null })),
    steps: steps.map((s) => ({ step: s.step, role: s.role, decision: s.decision, by: s.by, comment: s.comment, decidedAt: s.decided_at })),
    files: files.map((f) => ({ id: f.id, name: f.original_name })),
    can: {
      decide: decide.allowed,
      decideBlocked: decide.reason,
      cancel: open && has('disposal.request'),
      complete: base.status === 'approved' && has('disposal.request'),
    },
  };
}

export async function registerDisposalRoutes(app: FastifyInstance) {
  const read = [requireAuth, requirePermission('operation.read')];
  const request_ = [requireAuth, requirePermission('disposal.request')];
  const approve = [requireAuth, requirePermission('disposal.approve')];

  app.get('/api/operations/disposals', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const q = parse(listQuery, request.query);
    return withTenantContext(tenant(auth), async (client) => {
      const chain = await chainFor(client, 'disposal', 0).catch((err) => {
        if (err instanceof AuditHttpError) return [];
        throw err;
      });
      return {
        ...(await listDisposals(client, auth, q)),
        page: q.page,
        pageSize: q.pageSize,
        kpis: await disposalKpis(client, auth, q.branchId),
        chain: chain.map((c) => c.roleName),
        can: { request: auth.permissions.includes('disposal.request') },
      };
    });
  });

  app.get('/api/operations/disposals/:id', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    return withTenantContext(tenant(auth), (client) => disposalDetail(client, auth, id));
  });

  app.get('/api/operations/disposals/:id/files/:fileId', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const fileId = idParam(request.params, 'fileId');
    const file = await withTenantContext(tenant(auth), async (client) => {
      await visibleOrThrow(client, auth, id);
      const ok = await client.query(`SELECT 1 FROM app.disposals WHERE id = $1 AND $2::uuid = ANY(evidence_file_ids)`, [id, fileId]);
      if (!ok.rowCount) throw new AuditHttpError(404, 'File not found.');
      return elevated(client, () => readStoredFile(client, fileId));
    });
    return reply
      .header('content-type', file.mime)
      .header('content-disposition', `attachment; filename="${file.name.replace(/"/g, '')}"`)
      .header('x-content-type-options', 'nosniff')
      .send(file.data);
  });

  app.post('/api/operations/disposals', { preHandler: request_ }, async (request, reply) => {
    const auth = request.auth!;
    const body = parse(createSchema, request.body);
    const out = await withTenantContext(tenant(auth), (client) =>
      createDisposal(client, actorOf(auth, request.ip), { ...body, note: body.note || null }, mine(auth)),
    );
    return reply.status(201).send(out);
  });

  /** Runs one change on a request the user can see and whose branch is theirs. */
  const change = <T>(auth: AuthSessionContext, id: string, run: (client: PoolClient) => Promise<T>) =>
    withTenantContext(tenant(auth), async (client) => {
      const d = await visibleOrThrow(client, auth, id);
      requireBranch(auth, d.branch_id);
      return run(client);
    });

  app.post('/api/operations/disposals/:id/decision', { preHandler: approve }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(decisionSchema, request.body);
    return change(auth, id, (client) => decideDisposal(client, actorOf(auth, request.ip), id, approverOf(auth), body.decision, body.comment || null));
  });

  app.post('/api/operations/disposals/:id/cancel', { preHandler: request_ }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(cancelSchema, request.body);
    await change(auth, id, (client) => cancelDisposal(client, actorOf(auth, request.ip), id, body.reason || null));
    return { ok: true };
  });

  app.post('/api/operations/disposals/:id/collection', { preHandler: request_ }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(collectionSchema, request.body);
    await change(auth, id, (client) => scheduleCollection(client, actorOf(auth, request.ip), id, body.collectionDate));
    return { ok: true };
  });

  app.post('/api/operations/disposals/:id/complete', { preHandler: request_ }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(completeSchema, request.body);
    await change(auth, id, (client) => completeDisposal(client, actorOf(auth, request.ip), id, body));
    return { ok: true };
  });
}
