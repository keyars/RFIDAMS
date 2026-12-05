import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { whyCannotDecide } from '../lib/approvals.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { elevated } from '../lib/missing-engine.js';
import { getOperationsSettings } from '../lib/operations-engine.js';
import { actorOf, approverOf, idParam, likeTerm, parse, requireBranch, tenant, branchesInView } from '../lib/operations-http.js';
import { cancelTransfer, createTransfer, decideTransfer, loadTransfer, resolveDiscrepancy, type TransferRow } from '../lib/transfers.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import { visibleTransfer } from './operations.js';

/** Web API for transfers: list, detail, request, approve, cancel, resolve and the delivery note. */

const STATUS_LABEL: Record<string, string> = {
  requested: 'Waiting approval', approved: 'Approved', in_transit: 'In transit', received: 'Received', partially_received: 'Partly received', cancelled: 'Cancelled',
};
const RESULT_LABEL: Record<string, string> = { received: 'Received', missing: 'Not received', extra: 'Extra', damaged: 'Damaged' };
export const RESOLUTION_LABEL: Record<string, string> = { found_at_destination: 'Found at destination', returned_to_sender: 'Returned to sender', declared_missing: 'Declared missing' };

/** "Requested" while the assets are still to be chosen on the handheld. */
export function transferStatusLabel(t: { status: string; selection_mode: string; item_count: number; rejected?: boolean }): string {
  if (t.status === 'requested' && t.selection_mode === 'on_handheld' && t.item_count === 0) return 'Requested';
  if (t.status === 'cancelled' && t.rejected) return 'Rejected';
  return STATUS_LABEL[t.status] ?? t.status;
}

const listQuery = z.object({
  status: z.enum(['all', 'requested', 'approved', 'in_transit', 'discrepancy', 'received', 'cancelled']).optional().default('all'),
  branchId: z.string().uuid().optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(25),
});

const createSchema = z.object({
  fromBranchId: z.string().uuid('Choose the sending branch.'),
  toBranchId: z.string().uuid('Choose the receiving branch.'),
  toLocationId: z.string().uuid().nullable().optional(),
  reasonCode: z.string().min(1, 'Choose a transfer reason.').max(60),
  neededBy: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  selectionMode: z.enum(['register', 'on_handheld']),
  assetIds: z.array(z.string().uuid()).max(500, 'A transfer holds at most 500 assets.').optional().default([]),
  notes: z.string().trim().max(1000).nullable().optional(),
  carrierNote: z.string().trim().max(200).nullable().optional(),
});
const decisionSchema = z.object({ decision: z.enum(['approved', 'rejected']), comment: z.string().trim().max(500).optional() });
const cancelSchema = z.object({ reason: z.string().trim().max(500).optional() });
const resolveSchema = z.object({
  itemIds: z.array(z.string().uuid()).min(1, 'Select at least one item.').max(500),
  resolution: z.enum(['found_at_destination', 'returned_to_sender', 'declared_missing']),
  note: z.string().trim().min(3, 'Add a note saying what happened.').max(500),
});

const REJECTED = `EXISTS (SELECT 1 FROM app.approvals ap WHERE ap.entity_type = 'transfer' AND ap.entity_id = t.id AND ap.decision = 'rejected')`;

export function transferFilter(auth: AuthSessionContext, q: z.infer<typeof listQuery>) {
  const params: unknown[] = [auth.scopeAll ? null : auth.branchIds];
  const push = (v: unknown) => `$${params.push(v)}`;
  const where = [visibleTransfer('t', '$1')];
  if (q.status === 'discrepancy') where.push(`t.discrepancy_count > 0`);
  else if (q.status !== 'all') where.push(`t.status = ${push(q.status)}::app.transfer_status`);
  if (q.branchId) {
    const p = push(q.branchId);
    where.push(`(t.from_branch_id = ${p} OR t.to_branch_id = ${p})`);
  }
  if (q.q) {
    const p = push(likeTerm(q.q));
    where.push(`(t.transfer_code ILIKE ${p} OR bf.name ILIKE ${p} OR bt.name ILIKE ${p})`);
  }
  return { where: where.join(' AND '), params, push };
}
export const parseTransferQuery = (value: unknown) => parse(listQuery, value);

export async function listTransfers(client: PoolClient, auth: AuthSessionContext, q: z.infer<typeof listQuery>) {
  const f = transferFilter(auth, q);
  const rows = (
    await client.query<{
      id: string; transfer_code: string; from_name: string; to_name: string; reason: string | null; item_count: number; discrepancy_count: number;
      status: string; selection_mode: string; requested_at: Date; requested_by: string; role_name: string; rejected: boolean; total: number;
    }>(
      `SELECT t.id, t.transfer_code, bf.name AS from_name, bt.name AS to_name, lv.label AS reason, t.item_count, t.discrepancy_count,
              t.status::text, t.selection_mode, t.created_at AS requested_at, u.full_name AS requested_by, r.name AS role_name, ${REJECTED} AS rejected,
              count(*) OVER ()::int AS total
         FROM app.transfers t
         JOIN app.branches bf ON bf.id = t.from_branch_id
         JOIN app.branches bt ON bt.id = t.to_branch_id
         JOIN app.users u ON u.id = t.requested_by
         JOIN app.roles r ON r.id = u.role_id
         LEFT JOIN app.lookup_values lv ON lv.list_type = 'transfer_reason' AND lv.code = t.reason_code
        WHERE ${f.where}
        ORDER BY (t.status IN ('requested', 'approved', 'in_transit') OR t.discrepancy_count > 0) DESC, t.created_at DESC
        LIMIT ${f.push(q.pageSize)} OFFSET ${f.push((q.page - 1) * q.pageSize)}`,
      f.params,
    )
  ).rows;
  return {
    total: rows[0]?.total ?? 0,
    rows: rows.map((r) => ({
      id: r.id, code: r.transfer_code, from: r.from_name, to: r.to_name, reason: r.reason, assets: r.item_count, discrepancies: r.discrepancy_count,
      status: r.status, statusLabel: transferStatusLabel(r), requestedAt: r.requested_at, requestedBy: r.requested_by, requestedRole: r.role_name,
    })),
  };
}

async function visibleOrThrow(client: PoolClient, auth: AuthSessionContext, id: string, lock = false): Promise<TransferRow> {
  const t = await loadTransfer(client, id, lock);
  if (!auth.scopeAll && !auth.branchIds.includes(t.from_branch_id) && !auth.branchIds.includes(t.to_branch_id)) throw new AuditHttpError(404, 'Transfer not found.');
  return t;
}

async function transferDetail(client: PoolClient, auth: AuthSessionContext, id: string) {
  const base = await visibleOrThrow(client, auth, id);
  const t = (
    await client.query<{
      requested_at: Date; approved_at: Date | null; dispatched_at: Date | null; received_at: Date | null; needed_by: string | null; item_count: number;
      discrepancy_count: number; carrier_note: string | null; closed_reason: string | null; notes: string | null; reason: string | null;
      requested_name: string; requested_role: string; approved_name: string | null; dispatch_device: string | null; receive_device: string | null; to_location: string | null; rejected: boolean;
    }>(
      `SELECT t.created_at AS requested_at, t.approved_at, t.dispatched_at, t.received_at, t.needed_by::text, t.item_count, t.discrepancy_count, t.carrier_note, t.closed_reason, t.notes,
              lv.label AS reason, u.full_name AS requested_name, r.name AS requested_role, au.full_name AS approved_name,
              dd.name AS dispatch_device, rd.name AS receive_device, tl.name AS to_location, ${REJECTED} AS rejected
         FROM app.transfers t
         JOIN app.users u ON u.id = t.requested_by
         JOIN app.roles r ON r.id = u.role_id
         LEFT JOIN app.users au ON au.id = t.approved_by
         LEFT JOIN app.devices dd ON dd.id = t.dispatch_device_id
         LEFT JOIN app.devices rd ON rd.id = t.receive_device_id
         LEFT JOIN app.lookup_values lv ON lv.list_type = 'transfer_reason' AND lv.code = t.reason_code
         LEFT JOIN LATERAL (SELECT name FROM app.locations WHERE id = t.to_location_id) tl ON true
        WHERE t.id = $1`,
      [id],
    )
  ).rows[0];

  // Items must show for both ends, whatever branch the asset is registered in now
  const items = (
    await elevated(client, () =>
      client.query<{
        id: string; asset_id: string; asset_code: string; name: string; dispatched: boolean; dispatched_at: Date | null; received: boolean; received_at: Date | null;
        result: string | null; resolution: string | null; resolution_note: string | null; resolved_by: string | null;
      }>(
        `SELECT i.id, i.asset_id, a.asset_code, a.name, i.dispatched, i.dispatched_at, i.received, i.received_at, NULLIF(i.result::text, 'pending') AS result, i.resolution, i.resolution_note, u.full_name AS resolved_by
           FROM app.transfer_items i
           JOIN app.assets a ON a.id = i.asset_id
           LEFT JOIN app.users u ON u.id = i.resolved_by
          WHERE i.transfer_id = $1
          ORDER BY (i.result IN ('missing', 'extra', 'damaged') AND i.resolution IS NULL) DESC NULLS LAST, a.asset_code
          LIMIT 1000`,
        [id],
      ),
    )
  ).rows;

  const has = (p: string) => auth.permissions.includes(p);
  const inFrom = auth.scopeAll || auth.branchIds.includes(base.from_branch_id);
  let approve: { allowed: boolean; reason: string | null } = { allowed: false, reason: null };
  if (base.status === 'requested' && has('transfer.approve')) {
    const why = inFrom ? (await whyCannotDecide(client, 'transfer', id, base.from_branch_id, approverOf(auth))).reason : 'The sending branch approves this transfer.';
    approve = { allowed: !why, reason: why };
  }
  const settings = await getOperationsSettings(client);
  const open = items.filter((i) => ['missing', 'extra', 'damaged'].includes(i.result ?? '') && !i.resolution);
  const lost = items.filter((i) => i.result === 'missing');

  return {
    id, code: base.transfer_code, from: base.from_name, to: base.to_name, fromBranchId: base.from_branch_id, toBranchId: base.to_branch_id, toLocation: t.to_location,
    status: base.status, statusLabel: transferStatusLabel({ status: base.status, selection_mode: base.selection_mode, item_count: t.item_count, rejected: t.rejected }),
    selectionMode: base.selection_mode, assetCount: t.item_count, discrepancyCount: t.discrepancy_count,
    reason: t.reason, notes: t.notes, neededBy: t.needed_by, carrierNote: t.carrier_note, closedReason: t.closed_reason,
    requestedAt: t.requested_at, requestedBy: t.requested_name, requestedRole: t.requested_role,
    approvedAt: t.approved_at, approvedBy: t.approved_name,
    dispatchedAt: t.dispatched_at, dispatchDevice: t.dispatch_device,
    receivedAt: t.received_at, receiveDevice: t.receive_device,
    overdue: base.status === 'in_transit' && !!t.dispatched_at && Date.now() - t.dispatched_at.getTime() > settings.transferOverdueDays * 86_400_000,
    dispatchedCount: items.filter((i) => i.dispatched).length,
    receivedCount: items.filter((i) => i.dispatched && i.received).length,
    notReceivedCount: lost.length,
    unresolvedCount: open.length,
    items: items.map((i) => ({
      id: i.id, assetId: i.asset_id, code: i.asset_code, name: i.name, dispatched: i.dispatched, dispatchedAt: i.dispatched_at, received: i.received, receivedAt: i.received_at,
      result: i.result,
      resultLabel: i.result ? RESULT_LABEL[i.result] : i.dispatched ? 'On the way' : base.dispatch_device_id || t.dispatched_at ? 'Not sent' : 'Waiting',
      resolution: i.resolution ? RESOLUTION_LABEL[i.resolution] : null, resolutionNote: i.resolution_note, resolvedBy: i.resolved_by,
      needsResolution: ['missing', 'extra', 'damaged'].includes(i.result ?? '') && !i.resolution,
    })),
    can: {
      decide: approve.allowed,
      decideBlocked: approve.reason,
      cancel: ['requested', 'approved'].includes(base.status) && has('transfer.request') && inFrom,
      resolve: open.length > 0 && has('transfer.approve') && (auth.scopeAll || auth.branchIds.includes(base.to_branch_id) || inFrom),
    },
  };
}

async function deliveryNote(client: PoolClient, auth: AuthSessionContext, id: string): Promise<{ name: string; pdf: Buffer }> {
  const d = await transferDetail(client, auth, id);
  const company = (await client.query<{ name: string }>(`SELECT name FROM app.companies LIMIT 1`)).rows[0]?.name ?? '';
  const lines = d.items.filter((i) => (d.dispatchedAt ? i.dispatched : true));
  if (d.status === 'requested' || d.status === 'cancelled') throw new AuditHttpError(409, 'A delivery note is available once the transfer is approved.');

  const doc = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const day = (v: Date | null) => (v ? v.toISOString().slice(0, 10) : '—');
  doc.font('Helvetica-Bold').fontSize(18).text(`Delivery note ${d.code}`);
  doc.font('Helvetica').fontSize(10).fillColor('#475569').text(company).moveDown(0.8).fillColor('#0B1B3F');
  const facts: Array<[string, string]> = [
    ['From', d.from], ['To', d.toLocation ? `${d.to} (${d.toLocation})` : d.to], ['Reason', d.reason ?? '—'],
    ['Approved by', d.approvedBy ? `${d.approvedBy} on ${day(d.approvedAt)}` : '—'], ['Scanned out', day(d.dispatchedAt)], ['Carrier note', d.carrierNote ?? '—'],
  ];
  for (const [k, v] of facts) doc.font('Helvetica-Bold').text(`${k}: `, { continued: true }).font('Helvetica').text(v);
  doc.moveDown().font('Helvetica-Bold').fontSize(12).text(d.dispatchedAt ? `${lines.length} assets sent` : `${lines.length} assets listed (not yet scanned out)`).moveDown(0.5);

  const row = (a: string, b: string, c: string, bold = false) => {
    if (doc.y > 760) doc.addPage();
    const y = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
    doc.text(a, 48, y, { width: 90 });
    doc.text(b, 140, y, { width: 320, height: 11, ellipsis: true });
    doc.text(c, 470, y, { width: 77 });
    doc.y = y + 15;
  };
  row('Asset', 'Description', 'Received', true);
  lines.forEach((i) => row(i.code, i.name, '[   ]'));
  doc.x = 48;
  if (doc.y > 700) doc.addPage();
  doc.moveDown(2).font('Helvetica').fontSize(10).text('Sent by: ______________________      Carried by: ______________________').moveDown(1.5).text('Received by: ___________________      Date: ______________________');
  doc.end();
  return { name: `${d.code}-delivery-note.pdf`, pdf: await done };
}

export async function registerTransferRoutes(app: FastifyInstance) {
  const read = [requireAuth, requirePermission('operation.read')];
  const request_ = [requireAuth, requirePermission('transfer.request')];
  const approve = [requireAuth, requirePermission('transfer.approve')];

  app.get('/api/operations/transfers', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const q = parse(listQuery, request.query);
    return withTenantContext(tenant(auth), async (client) => {
      const settings = await getOperationsSettings(client);
      const kpis = (
        await client.query<{
          waiting: number; oldest_days: number | null; in_transit: number; on_road: number; late: number; discrepancies: number; received: number; received_assets: number;
        }>(
          `SELECT count(*) FILTER (WHERE status = 'requested')::int AS waiting,
                  max(current_date - created_at::date) FILTER (WHERE status = 'requested') AS oldest_days,
                  count(*) FILTER (WHERE status = 'in_transit')::int AS in_transit,
                  COALESCE(sum(item_count) FILTER (WHERE status = 'in_transit'), 0)::int AS on_road,
                  count(*) FILTER (WHERE status = 'in_transit' AND dispatched_at < now() - make_interval(days => $2::int))::int AS late,
                  count(*) FILTER (WHERE discrepancy_count > 0)::int AS discrepancies,
                  count(*) FILTER (WHERE received_at >= date_trunc('month', now()))::int AS received,
                  COALESCE(sum(item_count - discrepancy_count) FILTER (WHERE received_at >= date_trunc('month', now())), 0)::int AS received_assets
             FROM app.transfers t WHERE ${visibleTransfer('t', '$1')}`,
          [branchesInView(auth, q.branchId), settings.transferOverdueDays],
        )
      ).rows[0];
      return {
        ...(await listTransfers(client, auth, q)),
        page: q.page,
        pageSize: q.pageSize,
        kpis: {
          waiting: kpis.waiting, oldestDays: kpis.oldest_days, inTransit: kpis.in_transit, assetsOnRoad: kpis.on_road, late: kpis.late,
          discrepancies: kpis.discrepancies, received: kpis.received, receivedAssets: kpis.received_assets,
        },
      };
    });
  });

  app.get('/api/operations/transfers/:id', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    return withTenantContext(tenant(auth), (client) => transferDetail(client, auth, id));
  });

  app.get('/api/operations/transfers/:id/delivery-note', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const out = await withTenantContext(tenant(auth), (client) => deliveryNote(client, auth, id));
    return reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="${out.name}"`).send(out.pdf);
  });

  app.post('/api/operations/transfers', { preHandler: request_ }, async (request, reply) => {
    const auth = request.auth!;
    const body = parse(createSchema, request.body);
    requireBranch(auth, body.fromBranchId, 'You can only send assets from your own branches.');
    const out = await withTenantContext(tenant(auth), (client) => createTransfer(client, actorOf(auth, request.ip), body));
    return reply.status(201).send({ id: out.id, code: out.code });
  });

  app.post('/api/operations/transfers/:id/decision', { preHandler: approve }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(decisionSchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      const t = await visibleOrThrow(client, auth, id);
      requireBranch(auth, t.from_branch_id, 'The sending branch approves this transfer.');
      return decideTransfer(client, actorOf(auth, request.ip), id, approverOf(auth), body.decision, body.comment || null);
    });
  });

  app.post('/api/operations/transfers/:id/cancel', { preHandler: request_ }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(cancelSchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      const t = await visibleOrThrow(client, auth, id);
      requireBranch(auth, t.from_branch_id, 'Only the sending branch can cancel this transfer.');
      await cancelTransfer(client, actorOf(auth, request.ip), id, body.reason || null);
      return { ok: true };
    });
  });

  app.post('/api/operations/transfers/:id/resolve', { preHandler: approve }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(resolveSchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      await visibleOrThrow(client, auth, id);
      return resolveDiscrepancy(client, actorOf(auth, request.ip), id, body);
    });
  });
}
