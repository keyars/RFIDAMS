import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { checkIn, checkOut, clearanceItems, findEmployee } from '../lib/checkouts.js';
import { assertNoAuditFreeze, assertNotLocked, logOps, moveAsset, requireLookup } from '../lib/operations-engine.js';
import { actorOf, idParam, parse, tenant } from '../lib/operations-http.js';
import { elevated, recordSightings } from '../lib/missing-engine.js';
import { createTransfer, dispatchTransfer, receiveTransfer, resolveEpcs, resolveTargets } from '../lib/transfers.js';
import { requirePermission } from '../middleware/auth.js';
import { requireHandheld } from '../middleware/handheld.js';
import { requireDevice } from './handheld-tags.js';

/**
 * Handheld API for operations (signed by the handheld). Uploads keep their own scan time and are
 * safe to send again: a repeated upload from the same device returns the current state.
 */

const epc = z.string().trim().transform((s) => s.toUpperCase());
const epcs = z.array(epc).min(1, 'Scan at least one tag.').max(2000);
const someEpcs = z.array(epc).max(2000).optional().default([]);
const ids = z.array(z.string().uuid()).max(2000).optional().default([]);
const needSome = (v: { epcs: unknown[]; assetIds: unknown[] }) => v.epcs.length + v.assetIds.length > 0;
const needMsg = { message: 'Choose at least one asset.' };
const scannedAt = z.string().datetime({ offset: true }).optional();
/** Handheld clocks can run ahead; never record a time in the future. */
export const scanTime = (v?: string) => new Date(Math.min(v ? Date.parse(v) : Date.now(), Date.now()));

const dispatchSchema = z.object({ epcs, carrierNote: z.string().trim().max(200).optional(), scannedAt });
const receiveSchema = z.object({ epcs, toLocationId: z.string().uuid('Choose where the assets arrived.'), damagedEpcs: z.array(epc).max(2000).optional(), scannedAt });
const requestSchema = z.object({
  toBranchId: z.string().uuid(),
  reasonCode: z.string().min(1).max(60),
  epcs: z.array(epc).max(500).optional().default([]),
  clientRef: z.string().uuid(),
});

const checkoutSchema = z.object({
  badge: z.string().trim().min(1, 'Scan the employee badge.').max(120),
  epcs: z.array(epc).max(100).optional().default([]),
  assetIds: z.array(z.string().uuid()).max(100).optional().default([]),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  signature: z.string().min(1, 'The employee must sign for the assets.').max(2_000_000),
  note: z.string().trim().max(500).optional(),
  clientRef: z.string().uuid(),
  scannedAt,
}).refine(needSome, needMsg);
const checkinSchema = z.object({ epcs: someEpcs, assetIds: ids, damagedEpcs: z.array(epc).max(2000).optional(), damagedAssetIds: ids, toLocationId: z.string().uuid().optional(), scannedAt }).refine(needSome, needMsg);
const moveSchema = z.object({ epcs: someEpcs, assetIds: ids, toLocationId: z.string().uuid('Choose the new location.'), reasonCode: z.string().max(60).optional(), scannedAt }).refine(needSome, needMsg);

export async function registerHandheldOperationRoutes(app: FastifyInstance) {
  const scan = [requireHandheld, requirePermission('transfer.scan_handheld')];
  const ask = [requireHandheld, requirePermission('transfer.request')];

  app.get('/api/handheld/transfers', { preHandler: scan }, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      const rows = (
        await client.query<{ id: string; transfer_code: string; from_name: string; to_name: string; status: string; selection_mode: string; item_count: number; direction: string; to_branch_id: string }>(
          `SELECT t.id, t.transfer_code, bf.name AS from_name, bt.name AS to_name, t.status::text, t.selection_mode, t.item_count, t.to_branch_id,
                  CASE WHEN t.status = 'approved' THEN 'out' ELSE 'in' END AS direction
             FROM app.transfers t
             JOIN app.branches bf ON bf.id = t.from_branch_id
             JOIN app.branches bt ON bt.id = t.to_branch_id
            WHERE (t.status = 'approved' AND t.from_branch_id = $1) OR (t.status = 'in_transit' AND t.to_branch_id = $1)
            ORDER BY t.created_at LIMIT 100`,
          [device.branch_id],
        )
      ).rows;
      const items = (
        await elevated(client, () =>
          client.query<{ transfer_id: string; asset_code: string; name: string; epc: string | null }>(
            `SELECT i.transfer_id, a.asset_code, a.name, g.epc
               FROM app.transfer_items i JOIN app.assets a ON a.id = i.asset_id
               LEFT JOIN app.asset_tags g ON g.asset_id = a.id AND g.state = 'active'
              WHERE i.transfer_id = ANY($1::uuid[]) AND i.is_open ORDER BY a.asset_code`,
            [rows.map((r) => r.id)],
          ),
        )
      ).rows;
      return {
        transfers: rows.map((r) => ({
          id: r.id, code: r.transfer_code, from: r.from_name, to: r.to_name, toBranchId: r.to_branch_id, status: r.status, direction: r.direction,
          selectionMode: r.selection_mode, assetCount: r.item_count,
          items: items.filter((i) => i.transfer_id === r.id).map((i) => ({ code: i.asset_code, name: i.name, epc: i.epc })),
        })),
      };
    });
  });

  app.post('/api/handheld/transfers', { preHandler: ask }, async (request, reply) => {
    const auth = request.auth!;
    const body = parse(requestSchema, request.body);
    const out = await withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      let assetIds: string[] = [];
      if (body.epcs.length > 0) {
        const found = await resolveEpcs(client, body.epcs);
        if (found.unknown.length > 0) throw new AuditHttpError(409, `${found.unknown.length} tag(s) are not in the register.`);
        assetIds = found.assets.map((a) => a.id);
      }
      return createTransfer(client, actorOf(auth, request.ip), {
        fromBranchId: device.branch_id,
        toBranchId: body.toBranchId,
        reasonCode: body.reasonCode,
        selectionMode: assetIds.length > 0 ? 'register' : 'on_handheld',
        assetIds,
        clientRef: body.clientRef,
        deviceId: device.id,
      });
    });
    return reply.status(out.repeated ? 200 : 201).send(out);
  });

  app.post('/api/handheld/transfers/:id/dispatch', { preHandler: scan }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(dispatchSchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      return dispatchTransfer(client, actorOf(auth, request.ip), id, { device, epcs: body.epcs, carrierNote: body.carrierNote, at: scanTime(body.scannedAt) });
    });
  });

  app.post('/api/handheld/transfers/:id/receive', { preHandler: scan }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(receiveSchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      return receiveTransfer(client, actorOf(auth, request.ip), id, { device, epcs: body.epcs, toLocationId: body.toLocationId, damagedEpcs: body.damagedEpcs, at: scanTime(body.scannedAt) });
    });
  });

  const custody = [requireHandheld, requirePermission('checkout.manage')];

  app.get('/api/handheld/checkouts', { preHandler: custody }, async (request) => {
    const auth = request.auth!;
    const { badge } = parse(z.object({ badge: z.string().trim().min(1, 'Scan the employee badge.') }), request.query);
    return withTenantContext(tenant(auth), async (client) => {
      await requireDevice(client, auth, request);
      const e = await findEmployee(client, badge);
      const held = (await clearanceItems(client, e.id)).filter((i) => i.how !== 'returned');
      return {
        employee: { id: e.id, code: e.employee_code, name: e.full_name, jobTitle: e.job_title, branch: e.branch_name, leftOn: e.left_on, canReceive: e.is_active && !e.has_left },
        held: held.map((i) => ({ code: i.asset_code, name: i.name, how: i.how })),
      };
    });
  });

  app.post('/api/handheld/checkouts', { preHandler: custody }, async (request, reply) => {
    const auth = request.auth!;
    const body = parse(checkoutSchema, request.body);
    const out = await withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      return checkOut(client, actorOf(auth, request.ip), {
        device, badge: body.badge, epcs: body.epcs, assetIds: body.assetIds, dueDate: body.dueDate, signature: Buffer.from(body.signature.replace(/^data:[^,]+,/, ''), 'base64'),
        note: body.note, clientRef: body.clientRef, at: scanTime(body.scannedAt),
      });
    });
    return reply.status(out.repeated ? 200 : 201).send(out);
  });

  app.post('/api/handheld/checkins', { preHandler: custody }, async (request) => {
    const auth = request.auth!;
    const body = parse(checkinSchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      return checkIn(client, actorOf(auth, request.ip), { device, epcs: body.epcs, assetIds: body.assetIds, damagedEpcs: body.damagedEpcs, damagedAssetIds: body.damagedAssetIds, toLocationId: body.toLocationId, at: scanTime(body.scannedAt) });
    });
  });

  /** Moves within the handheld's branch. Between branches it takes a transfer. */
  app.post('/api/handheld/moves', { preHandler: scan }, async (request) => {
    const auth = request.auth!;
    const body = parse(moveSchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      const actor = actorOf(auth, request.ip);
      const at = scanTime(body.scannedAt);
      if (body.reasonCode) await requireLookup(client, 'move_reason', body.reasonCode, 'Unknown move reason.');
      const loc = (await client.query<{ branch_id: string; name: string }>(`SELECT branch_id, name FROM app.locations WHERE id = $1 AND is_active = true`, [body.toLocationId])).rows[0];
      if (!loc || loc.branch_id !== device.branch_id) throw new AuditHttpError(400, 'Choose a location in this branch.');
      const found = await resolveTargets(client, body.epcs, body.assetIds);
      const wrong = found.assets.filter((a) => a.branch_id !== device.branch_id);
      if (wrong.length > 0) throw new AuditHttpError(409, `${wrong.slice(0, 5).map((a) => a.asset_code).join(', ')} registered in another branch. Use a transfer.`);
      const ids = found.assets.filter((a) => a.status !== 'disposed').map((a) => a.id);
      await assertNotLocked(client, ids, ['transfer', 'disposal'], 'move the asset');
      await assertNoAuditFreeze(client, [body.toLocationId, ...found.assets.map((a) => a.location_id)]);
      await recordSightings(client, actor, { device, locationId: body.toLocationId, source: 'move', reads: body.epcs.map((e) => ({ epc: e, seenAt: at.toISOString() })), recover: true });
      let moved = 0;
      for (const id of ids) {
        if (await moveAsset(client, actor, { assetId: id, toLocationId: body.toLocationId, source: 'mobile_move', deviceId: device.id, reasonCode: body.reasonCode, at })) moved++;
      }
      if (moved > 0) await logOps(client, actor, 'asset.moved', `Moved ${moved} asset(s) to ${loc.name}`, { type: 'location', id: body.toLocationId, branchId: device.branch_id, deviceId: device.id });
      return { moved, unknown: found.unknown };
    });
  });
}
