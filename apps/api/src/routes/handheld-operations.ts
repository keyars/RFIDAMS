import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { checkIn, checkOut, clearanceItems, findEmployee, getAssetCustodyAndUsage, logAssetUsage, updateAssetTrackingMode, webCheckOut, webReturnCheckout } from '../lib/checkouts.js';
import { assertNoAuditFreeze, assertNotLocked, history as writeAssetHistory, logOps, moveAsset, requireLookup } from '../lib/operations-engine.js';
import { actorOf, idParam, parse, tenant } from '../lib/operations-http.js';
import { elevated, recordSightings } from '../lib/missing-engine.js';
import { onceOp } from '../lib/tagging.js';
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

const dispatchSchema = z.object({
  epcs: someEpcs,
  assetIds: ids,
  carrierNote: z.string().trim().max(200).optional(),
  clientOpId: z.string().uuid().optional(),
  scannedAt,
}).refine(needSome, { message: 'Scan at least one asset.' });

const receiveSchema = z.object({
  epcs: someEpcs,
  assetIds: ids,
  toLocationId: z.string().uuid('Choose where the assets arrived.'),
  damagedEpcs: z.array(epc).max(2000).optional(),
  damagedAssetIds: ids,
  clientOpId: z.string().uuid().optional(),
  scannedAt,
}).refine(needSome, { message: 'Scan at least one asset.' });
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
  signature: z.string().max(2_000_000).optional().nullable(),
  note: z.string().trim().max(500).optional(),
  clientRef: z.string().uuid(),
  scannedAt,
}).refine(needSome, needMsg);
const checkinSchema = z.object({ epcs: someEpcs, assetIds: ids, damagedEpcs: z.array(epc).max(2000).optional(), damagedAssetIds: ids, toLocationId: z.string().uuid().optional(), scannedAt }).refine(needSome, needMsg);
const moveSchema = z.object({ epcs: someEpcs, assetIds: ids, toLocationId: z.string().uuid('Choose the new location.'), reasonCode: z.string().max(60).optional(), scannedAt }).refine(needSome, needMsg);

export async function registerHandheldOperationRoutes(app: FastifyInstance) {
  const scan = [requireHandheld, requirePermission('transfer.scan_handheld')];
  const ask = [requireHandheld, requirePermission('transfer.request')];

  const pickBranch = (auth: { scopeAll: boolean; branchIds: string[] }, deviceBranchId: string, q: unknown): string => {
    const b = (q as { branch?: string } | undefined)?.branch;
    if (b && z.string().uuid().safeParse(b).success) {
      if (!auth.scopeAll && !auth.branchIds.includes(b)) throw new AuditHttpError(403, 'Branch is outside your scope.');
      return b;
    }
    return deviceBranchId;
  };

  app.get('/api/handheld/transfers', { preHandler: scan }, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      const branchId = pickBranch(auth, device.branch_id, request.query);
      const rows = (
        await client.query<{
          id: string; transfer_code: string; from_name: string; to_name: string; from_branch_id: string; to_branch_id: string;
          to_location_id: string | null; status: string; selection_mode: string; item_count: number; needed_by: string | null;
          carrier_note: string | null; direction: string; updated_at: Date;
        }>(
          `SELECT t.id, t.transfer_code, bf.name AS from_name, bt.name AS to_name, t.from_branch_id, t.to_branch_id,
                  t.to_location_id, t.status::text, t.selection_mode, t.item_count, t.needed_by::text, t.carrier_note, t.updated_at,
                  CASE
                    WHEN t.status = 'approved' AND t.from_branch_id = $1 THEN 'out'
                    WHEN t.status IN ('in_transit', 'partially_received') AND t.to_branch_id = $1 THEN 'in'
                    ELSE 'done'
                  END AS direction
             FROM app.transfers t
             JOIN app.branches bf ON bf.id = t.from_branch_id
             JOIN app.branches bt ON bt.id = t.to_branch_id
            WHERE (t.status = 'approved' AND t.from_branch_id = $1)
               OR (t.status IN ('in_transit', 'partially_received') AND t.to_branch_id = $1)
               OR (t.status IN ('received', 'cancelled') AND (t.from_branch_id = $1 OR t.to_branch_id = $1) AND t.updated_at > now() - interval '14 days')
            ORDER BY CASE WHEN t.status IN ('approved', 'in_transit', 'partially_received') THEN 0 ELSE 1 END, t.needed_by NULLS LAST, t.created_at DESC
            LIMIT 100`,
          [branchId],
        )
      ).rows;
      const idsList = rows.map((r) => r.id);
      const items = idsList.length === 0 ? [] : (
        await elevated(client, () =>
          client.query<{
            transfer_id: string; asset_id: string; asset_code: string; name: string; epc: string | null; barcode_value: string | null;
            location_name: string | null; category_name: string | null; is_open: boolean; dispatched: boolean; received: boolean; result: string | null;
          }>(
            `SELECT i.transfer_id, a.id AS asset_id, a.asset_code, a.name, g.epc, a.barcode_value,
                    l.name AS location_name, c.name AS category_name, i.is_open, i.dispatched, i.received, i.result::text
               FROM app.transfer_items i
               JOIN app.assets a ON a.id = i.asset_id
               LEFT JOIN app.asset_tags g ON g.asset_id = a.id AND g.state = 'active'
               LEFT JOIN app.locations l ON l.id = a.location_id
               LEFT JOIN app.categories c ON c.id = a.category_id
              WHERE i.transfer_id = ANY($1::uuid[])
              ORDER BY a.asset_code`,
            [idsList],
          ),
        )
      ).rows;
      return {
        transfers: rows.map((r) => ({
          id: r.id, code: r.transfer_code, from: r.from_name, to: r.to_name, fromBranchId: r.from_branch_id, toBranchId: r.to_branch_id,
          toLocationId: r.to_location_id, status: r.status, direction: r.direction, selectionMode: r.selection_mode,
          assetCount: r.item_count, neededBy: r.needed_by, carrierNote: r.carrier_note,
          items: items
            .filter((i) => i.transfer_id === r.id && (r.direction === 'done' || i.is_open))
            .map((i) => ({
              assetId: i.asset_id, code: i.asset_code, name: i.name, epc: i.epc, barcode: i.barcode_value,
              locationName: i.location_name, categoryName: i.category_name, dispatched: i.dispatched, received: i.received, result: i.result,
            })),
        })),
      };
    });
  });

  app.get('/api/handheld/transfers/:id', { preHandler: scan }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    return withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      const branchId = pickBranch(auth, device.branch_id, request.query);
      const r = (
        await client.query<{
          id: string; transfer_code: string; from_name: string; to_name: string; from_branch_id: string; to_branch_id: string;
          to_location_id: string | null; status: string; selection_mode: string; item_count: number; needed_by: string | null; carrier_note: string | null;
        }>(
          `SELECT t.id, t.transfer_code, bf.name AS from_name, bt.name AS to_name, t.from_branch_id, t.to_branch_id,
                  t.to_location_id, t.status::text, t.selection_mode, t.item_count, t.needed_by::text, t.carrier_note
             FROM app.transfers t JOIN app.branches bf ON bf.id = t.from_branch_id JOIN app.branches bt ON bt.id = t.to_branch_id
            WHERE t.id = $1 AND (t.from_branch_id = $2 OR t.to_branch_id = $2)`,
          [id, branchId],
        )
      ).rows[0];
      if (!r) throw new AuditHttpError(404, 'Transfer not found in your working branch.');
      const items = (
        await elevated(client, () =>
          client.query<{
            asset_id: string; asset_code: string; name: string; epc: string | null; barcode_value: string | null;
            location_name: string | null; category_name: string | null; is_open: boolean; dispatched: boolean; received: boolean; result: string | null;
          }>(
            `SELECT a.id AS asset_id, a.asset_code, a.name, g.epc, a.barcode_value, l.name AS location_name, c.name AS category_name,
                    i.is_open, i.dispatched, i.received, i.result::text
               FROM app.transfer_items i JOIN app.assets a ON a.id = i.asset_id
               LEFT JOIN app.asset_tags g ON g.asset_id = a.id AND g.state = 'active'
               LEFT JOIN app.locations l ON l.id = a.location_id LEFT JOIN app.categories c ON c.id = a.category_id
              WHERE i.transfer_id = $1 ORDER BY a.asset_code`,
            [id],
          ),
        )
      ).rows;
      const direction = r.status === 'approved' && r.from_branch_id === branchId ? 'out' : ['in_transit', 'partially_received'].includes(r.status) && r.to_branch_id === branchId ? 'in' : 'done';
      return {
        transfer: {
          id: r.id, code: r.transfer_code, from: r.from_name, to: r.to_name, fromBranchId: r.from_branch_id, toBranchId: r.to_branch_id,
          toLocationId: r.to_location_id, status: r.status, direction, selectionMode: r.selection_mode, assetCount: r.item_count,
          neededBy: r.needed_by, carrierNote: r.carrier_note,
          items: items.filter((i) => direction === 'done' || i.is_open).map((i) => ({
            assetId: i.asset_id, code: i.asset_code, name: i.name, epc: i.epc, barcode: i.barcode_value,
            locationName: i.location_name, categoryName: i.category_name, dispatched: i.dispatched, received: i.received, result: i.result,
          })),
        },
      };
    });
  });

  app.post('/api/handheld/transfers', { preHandler: ask }, async (request, reply) => {
    const auth = request.auth!;
    const body = parse(requestSchema, request.body);
    const out = await withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      const branchId = pickBranch(auth, device.branch_id, request.query);
      let assetIds: string[] = [];
      if (body.epcs.length > 0) {
        const found = await resolveEpcs(client, body.epcs);
        if (found.unknown.length > 0) throw new AuditHttpError(409, `${found.unknown.length} tag(s) are not in the register.`);
        assetIds = found.assets.map((a) => a.id);
      }
      return createTransfer(client, actorOf(auth, request.ip), {
        fromBranchId: branchId,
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
      const workingBranchId = pickBranch(auth, device.branch_id, request.query);
      return onceOp(client, auth.companyId, body.clientOpId, 'transfer_dispatch', () =>
        dispatchTransfer(client, actorOf(auth, request.ip), id, {
          device, workingBranchId, epcs: body.epcs, assetIds: body.assetIds, carrierNote: body.carrierNote, at: scanTime(body.scannedAt),
        }),
      );
    });
  });

  app.post('/api/handheld/transfers/:id/receive', { preHandler: scan }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(receiveSchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      const workingBranchId = pickBranch(auth, device.branch_id, request.query);
      return onceOp(client, auth.companyId, body.clientOpId, 'transfer_receive', () =>
        receiveTransfer(client, actorOf(auth, request.ip), id, {
          device, workingBranchId, epcs: body.epcs, assetIds: body.assetIds, toLocationId: body.toLocationId,
          damagedEpcs: body.damagedEpcs, damagedAssetIds: body.damagedAssetIds, at: scanTime(body.scannedAt),
        }),
      );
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
        device, badge: body.badge, epcs: body.epcs, assetIds: body.assetIds, dueDate: body.dueDate,
        signature: body.signature ? Buffer.from(body.signature.replace(/^data:[^,]+,/, ''), 'base64') : null,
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

  // ---- Non-Scanner / Hybrid Mobile Custody, Quick Usage & Employee Search ----
  const readOps = [requireHandheld, requirePermission('asset.read')];

  app.get('/api/handheld/employees', { preHandler: readOps }, async (request) => {
    const auth = request.auth!;
    const { q } = parse(z.object({ q: z.string().trim().max(80).optional().default('') }), request.query ?? {});
    return withTenantContext(tenant(auth), async (client) => {
      await requireDevice(client, auth, request);
      const term = q ? `%${q.replace(/[%_\\]/g, '\\$&')}%` : '%';
      const rows = (
        await client.query<{ id: string; employee_code: string; full_name: string }>(
          `SELECT id, employee_code, full_name FROM app.employees
            WHERE is_active = true AND ($1 = '' OR employee_code ILIKE $2 OR full_name ILIKE $2)
            ORDER BY employee_code LIMIT 30`,
          [q, term],
        )
      ).rows;
      return { employees: rows.map((r) => ({ id: r.id, code: r.employee_code, name: r.full_name })) };
    });
  });

  app.get('/api/handheld/assets/:assetId/custody', { preHandler: readOps }, async (request) => {
    const auth = request.auth!;
    const assetId = idParam(request.params, 'assetId');
    return withTenantContext(tenant(auth), async (client) => {
      await requireDevice(client, auth, request);
      return getAssetCustodyAndUsage(client, assetId);
    });
  });

  app.post('/api/handheld/custody/checkout', { preHandler: custody }, async (request, reply) => {
    const auth = request.auth!;
    const body = parse(z.object({
      employeeId: z.string().uuid('Choose an employee.'),
      assetIds: z.array(z.string().uuid()).min(1).max(50),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      condition: z.enum(['excellent', 'good', 'fair', 'poor']).optional().nullable(),
      purpose: z.string().trim().max(240).optional().nullable(),
      note: z.string().trim().max(500).optional().nullable(),
    }), request.body);
    const out = await withTenantContext(tenant(auth), async (client) => {
      await requireDevice(client, auth, request);
      return webCheckOut(client, actorOf(auth, request.ip), { ...body, channel: 'mobile_non_scanner' });
    });
    return reply.status(201).send(out);
  });

  app.post('/api/handheld/custody/:id/return', { preHandler: custody }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params, 'id');
    const body = parse(z.object({
      condition: z.enum(['excellent', 'good', 'fair', 'poor']).optional().nullable(),
      note: z.string().trim().max(500).optional().nullable(),
    }), request.body);
    return withTenantContext(tenant(auth), async (client) => {
      await requireDevice(client, auth, request);
      return webReturnCheckout(client, actorOf(auth, request.ip), id, body);
    });
  });

  app.post('/api/handheld/assets/:assetId/usage', { preHandler: custody }, async (request) => {
    const auth = request.auth!;
    const assetId = idParam(request.params, 'assetId');
    const body = parse(z.object({
      employeeId: z.string().uuid().optional().nullable(),
      durationMinutes: z.coerce.number().int().min(1).max(43200),
      meterReading: z.coerce.number().min(0).optional().nullable(),
      meterUnit: z.string().trim().max(24).optional().nullable(),
      purpose: z.string().trim().max(240).optional().nullable(),
      conditionAfter: z.enum(['excellent', 'good', 'fair', 'poor']).optional().nullable(),
      notes: z.string().trim().max(500).optional().nullable(),
    }), request.body);
    return withTenantContext(tenant(auth), async (client) => {
      await requireDevice(client, auth, request);
      return logAssetUsage(client, actorOf(auth, request.ip), { assetId, ...body });
    });
  });

  app.patch('/api/handheld/assets/:assetId/tracking-mode', { preHandler: custody }, async (request) => {
    const auth = request.auth!;
    const assetId = idParam(request.params, 'assetId');
    const body = parse(z.object({ trackingMode: z.enum(['rfid', 'qr_barcode', 'tagless']) }), request.body);
    return withTenantContext(tenant(auth), async (client) => {
      await requireDevice(client, auth, request);
      return updateAssetTrackingMode(client, actorOf(auth, request.ip), assetId, body.trackingMode);
    });
  });

  app.patch('/api/handheld/assets/:assetId/readiness', { preHandler: custody }, async (request) => {
    const auth = request.auth!;
    const assetId = idParam(request.params, 'assetId');
    const body = parse(z.object({
      sanitizationStatus: z.enum(['ready', 'in_use', 'needs_sanitization', 'in_sterilization', 'quarantined']),
    }), request.body);
    return withTenantContext(tenant(auth), async (client) => {
      await requireDevice(client, auth, request);
      const r = (
        await client.query<{ id: string; sanitization_status: string }>(
          `UPDATE app.assets SET sanitization_status = $2, updated_by = $3 WHERE id = $1 RETURNING id, sanitization_status`,
          [assetId, body.sanitizationStatus, auth.userId],
        )
      ).rows[0];
      if (!r) throw new AuditHttpError(404, 'Asset not found.');
      await writeAssetHistory(client, actorOf(auth, request.ip), [assetId], 'updated', {
        source: 'mobile_readiness_changed',
        sanitizationStatus: body.sanitizationStatus,
      });
      return { id: r.id, sanitizationStatus: r.sanitization_status };
    });
  });

  // ---- Non-Scanner Manual & Camera-QR Checklist Audit ----
  app.get('/api/handheld/checklist/locations', { preHandler: readOps }, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      const branchId = pickBranch(auth, device.branch_id, request.query);
      const rows = (
        await client.query<{
          id: string; code: string; name: string; asset_count: number; last_verified_at: Date | null;
        }>(
          `SELECT l.id, l.code, l.name,
                  count(a.id)::int AS asset_count,
                  max(tv.verified_at) AS last_verified_at
             FROM app.locations l
             JOIN app.assets a ON a.location_id = l.id AND a.is_active = true AND a.status <> 'disposed'
             LEFT JOIN app.tagless_verifications tv ON tv.asset_id = a.id
            WHERE l.branch_id = $1 AND l.is_active = true
            GROUP BY l.id, l.code, l.name
           HAVING count(a.id) > 0
            ORDER BY count(a.id) DESC, l.name ASC`,
          [branchId],
        )
      ).rows;
      return {
        locations: rows.map((r) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          assetCount: r.asset_count,
          lastVerifiedAt: r.last_verified_at,
        })),
      };
    });
  });

  app.get('/api/handheld/checklist', { preHandler: readOps }, async (request) => {
    const auth = request.auth!;
    const q = parse(z.object({
      locationId: z.string().uuid('Choose a location to audit.'),
      q: z.string().trim().max(80).optional(),
      limit: z.coerce.number().int().min(1).max(500).optional().default(500),
    }), request.query);
    return withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      const branchId = pickBranch(auth, device.branch_id, request.query);
      const params: unknown[] = [branchId, q.locationId];
      const where = [`a.branch_id = $1`, `a.location_id = $2`, `a.is_active = true`, `a.status <> 'disposed'`];
      if (q.q) {
        const p = `$${params.push(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`)}`;
        where.push(`(a.asset_code ILIKE ${p} OR a.name ILIKE ${p} OR a.barcode_value ILIKE ${p} OR a.qr_value ILIKE ${p})`);
      }
      const rows = (
        await client.query<{
          id: string; asset_code: string; name: string; status: string; tracking_mode: string;
          barcode_value: string | null; qr_value: string | null; location_name: string;
          custodian_name: string | null; last_verified_at: Date | null; last_outcome: string | null; last_source: string | null;
        }>(
          `SELECT a.id, a.asset_code, a.name, a.status::text AS status, a.tracking_mode,
                  a.barcode_value, a.qr_value, l.name AS location_name, e.full_name AS custodian_name,
                  v.verified_at AS last_verified_at, v.outcome AS last_outcome, v.source AS last_source
             FROM app.assets a
             JOIN app.locations l ON l.id = a.location_id
             LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
             LEFT JOIN LATERAL (
               SELECT tv.verified_at, tv.outcome, tv.source
                 FROM app.tagless_verifications tv
                WHERE tv.asset_id = a.id
                ORDER BY tv.verified_at DESC
                LIMIT 1
             ) v ON true
            WHERE ${where.join(' AND ')}
            ORDER BY v.verified_at ASC NULLS FIRST, a.asset_code ASC
            LIMIT $${params.push(q.limit)}`,
          params,
        )
      ).rows;
      return {
        rows: rows.map((r) => ({
          id: r.id,
          assetCode: r.asset_code,
          name: r.name,
          status: r.status,
          trackingMode: r.tracking_mode,
          barcodeValue: r.barcode_value,
          qrValue: r.qr_value,
          locationName: r.location_name,
          custodianName: r.custodian_name,
          lastVerifiedAt: r.last_verified_at,
          lastOutcome: r.last_outcome,
          lastSource: r.last_source,
        })),
      };
    });
  });

  app.post('/api/handheld/checklist/verify', { preHandler: readOps }, async (request) => {
    const auth = request.auth!;
    const body = parse(z.object({
      items: z.array(z.object({
        assetId: z.string().uuid(),
        outcome: z.enum(['present', 'in_use', 'missing', 'damaged']),
        source: z.enum(['checklist', 'qr_scan']).optional().default('checklist'),
        note: z.string().trim().max(500).optional(),
      })).min(1).max(500),
    }), request.body);
    return withTenantContext(tenant(auth), async (client) => {
      const device = await requireDevice(client, auth, request);
      const actor = actorOf(auth, request.ip);
      const ids = body.items.map((i) => i.assetId);
      const assets = (
        await client.query<{ id: string; asset_code: string; branch_id: string; location_id: string; status: string }>(
          `SELECT id, asset_code, branch_id, location_id, status::text AS status FROM app.assets WHERE id = ANY($1::uuid[]) AND is_active = true`,
          [ids],
        )
      ).rows;
      const byId = new Map(assets.map((a) => [a.id, a]));
      const now = new Date();
      const today = now.toISOString().slice(0, 10);
      let verified = 0;
      let maintenanceOpened = 0;
      let missingFlagged = 0;
      for (const item of body.items) {
        const a = byId.get(item.assetId);
        if (!a) continue;
        await client.query(
          `INSERT INTO app.tagless_verifications (company_id, branch_id, location_id, asset_id, verified_by, source, outcome, note, verified_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [auth.companyId, a.branch_id, a.location_id, a.id, auth.userId, item.source, item.outcome, item.note ?? null, now],
        );
        if (item.outcome === 'damaged') {
          await client.query(`UPDATE app.assets SET last_seen_at = $2, condition = 'damaged', updated_by = $3 WHERE id = $1`, [a.id, now, auth.userId]);
          const hasOpen = await client.query(`SELECT 1 FROM app.maintenance_logs WHERE asset_id = $1 AND state = 'open'`, [a.id]);
          if (!hasOpen.rowCount) {
            await client.query(
              `INSERT INTO app.maintenance_logs (company_id, asset_id, schedule_id, kind, vendor_id, state, sent_on, previous_status, what_was_done, created_by, updated_by)
               VALUES ($1, $2, NULL, 'corrective'::app.maintenance_kind, NULL, 'open', $3, $4, $5, $6, $6)`,
              [auth.companyId, a.id, today, a.status, `Marked damaged during Mobile Manual/QR Audit${item.note ? `: ${item.note}` : '.'}`, auth.userId],
            );
            maintenanceOpened += 1;
          }
        } else if (item.outcome === 'missing') {
          const ins = await client.query<{ asset_id: string }>(
            `INSERT INTO app.missing_cases (company_id, asset_id, opened_by_session_id, last_seen_at, last_seen_location_id, missing_since, book_value, status, previous_status, created_by, updated_by)
             SELECT $1, x.id, NULL, x.last_seen_at, x.location_id, $2, x.book_value, 'missing', NULLIF(x.status, 'missing'), $3, $3
               FROM app.assets x
              WHERE x.id = $4 AND x.status <> 'disposed'
                AND NOT EXISTS (SELECT 1 FROM app.missing_cases mc WHERE mc.asset_id = x.id AND mc.status IN ('missing', 'watching', 'write_off_requested'))
             RETURNING asset_id`,
            [auth.companyId, now, auth.userId, a.id],
          );
          await client.query(`UPDATE app.assets SET status = 'missing', missing_since = COALESCE(missing_since, $2), updated_by = $3 WHERE id = $1 AND status <> 'disposed'`, [a.id, now, auth.userId]);
          if (ins.rowCount) missingFlagged += 1;
        } else {
          await client.query(`UPDATE app.assets SET last_seen_at = $2, updated_by = $3 WHERE id = $1`, [a.id, now, auth.userId]);
        }
        await client.query(
          `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id, occurred_at)
           VALUES ($1, $2, 'verified', $3::jsonb, $4, $5, $6)`,
          [auth.companyId, a.id, JSON.stringify({ method: item.source === 'qr_scan' ? 'Camera QR Verify' : 'Manual Checklist', outcome: item.outcome, note: item.note ?? undefined }), auth.userId, device.id, now],
        );
        verified += 1;
      }
      if (verified > 0) {
        await logOps(client, actor, 'hybrid.mobile_checklist_verified',
          `Verified ${verified} asset(s) via Mobile Manual/QR Audit${maintenanceOpened ? ` (${maintenanceOpened} maintenance opened)` : ''}${missingFlagged ? ` (${missingFlagged} flagged missing)` : ''}`,
          { type: 'branch', id: assets[0]?.branch_id ?? device.branch_id, branchId: assets[0]?.branch_id ?? device.branch_id, deviceId: device.id },
        );
      }
      return { ok: true, verified, maintenanceOpened, missingFlagged };
    });
  });
}
