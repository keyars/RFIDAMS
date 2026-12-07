import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { ACTIVE_WATCHLIST, elevated, OPEN_CASE, recordSightings, recoverCases, WATCHLIST_ASSETS } from '../lib/missing-engine.js';
import { moveAsset } from '../lib/operations-engine.js';
import { onceOp } from '../lib/tagging.js';
import { requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import { requireHandheld } from '../middleware/handheld.js';
import { HttpError, requireDevice } from './handheld-tags.js';

/**
 * Handheld-only API for reads outside an audit (find, look-up, move) and for the watch list.
 */

const sightingSchema = z.object({
  locationId: z.string().uuid().optional(),
  source: z.enum(['find', 'lookup', 'move']).default('lookup'),
  reads: z
    .array(
      z.object({
        epc: z.string().trim().transform((s) => s.toUpperCase()).refine((s) => /^[0-9A-F]{8,64}$/.test(s), 'EPC must be 8–64 hex characters.'),
        rssi: z.number().int().min(-127).max(20).optional(),
        seenAt: z.string().datetime().optional(),
      }),
    )
    .min(1)
    .max(2000),
});

const tenant = (auth: AuthSessionContext) => ({ companyId: auth.companyId, userId: auth.userId, scopeAll: auth.scopeAll, scopePaths: auth.scopePaths });

export async function registerHandheldSightingRoutes(app: FastifyInstance) {
  const pre = [requireHandheld, requirePermission('asset.read')];

  app.get('/api/handheld/watchlist', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        const rows = await elevated(client, () =>
          client.query<{ epc: string; asset_code: string; name: string }>(
            `SELECT DISTINCT t.epc, a.asset_code, a.name
               FROM app.watchlists w
               ${WATCHLIST_ASSETS('w', 'a')}
               JOIN app.asset_tags t ON t.asset_id = a.id AND t.state = 'active'
              WHERE ${ACTIVE_WATCHLIST('w')} AND (cardinality(w.push_branch_ids) = 0 OR $1::uuid = ANY(w.push_branch_ids))
              ORDER BY a.asset_code LIMIT 5000`,
            [device.branch_id],
          ),
        );
        return { items: rows.rows.map((r) => ({ epc: r.epc, assetCode: r.asset_code, name: r.name })) };
      });
    } catch (err) {
      if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  app.post('/api/handheld/sightings', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = sightingSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid reads.' });
    const d = parsed.data;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        if (d.locationId) {
          const loc = await client.query(`SELECT 1 FROM app.locations WHERE id = $1 AND is_active = true`, [d.locationId]);
          if (!loc.rowCount) throw new HttpError(404, 'Location not found in your branches.');
        }
        const out = await recordSightings(client, { companyId: auth.companyId, userId: auth.userId, ip: request.ip }, {
          device,
          locationId: d.locationId ?? null,
          source: d.source,
          reads: d.reads,
          recover: true,
        });
        await client.query(`UPDATE app.devices SET last_sync_at = now() WHERE id = $1`, [device.id]);
        return { alerts: out.notes, recovered: out.recovered, watchlistHits: out.hits };
      });
    } catch (err) {
      if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  const recoverSchema = z.object({
    recoveryMethod: z.enum(['signal_finder', 'barcode', 'visual']).default('signal_finder'),
    locationId: z.string().uuid().optional(),
    moveToLocation: z.boolean().optional().default(false),
    condition: z.enum(['good', 'damaged']).optional().default('good'),
    note: z.string().trim().max(300).optional(),
    rssi: z.number().int().min(-127).max(20).optional(),
    clientOpId: z.string().uuid().optional(),
  });

  app.post('/api/handheld/missing/:assetId/recover', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const { assetId } = request.params as { assetId: string };
    if (!z.string().uuid().safeParse(assetId).success) return reply.status(400).send({ error: 'Invalid asset ID.' });
    const parsed = recoverSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid recovery request.' });
    const d = parsed.data;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        return onceOp(client, auth.companyId, d.clientOpId, 'find_recover', async () => {
          const asset = (
            await client.query<{ id: string; asset_code: string; branch_id: string; location_id: string; current_epc: string | null }>(
              `SELECT id, asset_code, branch_id, location_id, current_epc FROM app.assets WHERE id = $1 AND is_active = true`,
              [assetId],
            )
          ).rows[0];
          if (!asset) throw new HttpError(404, 'Asset not found in your scope.');
          const locId = d.locationId ?? asset.location_id;
          if (d.locationId) {
            const loc = await client.query(`SELECT 1 FROM app.locations WHERE id = $1 AND is_active = true`, [d.locationId]);
            if (!loc.rowCount) throw new HttpError(404, 'Location not found in your branches.');
          }
          const actor = { companyId: auth.companyId, userId: auth.userId, ip: request.ip };
          const methodMap = { signal_finder: 'watchlist_hit', barcode: 'lookup_scan', visual: 'manual' } as const;
          const now = new Date();
          const openCases = (
            await client.query<{ id: string }>(`SELECT id FROM app.missing_cases WHERE asset_id = $1 AND status IN ${OPEN_CASE}`, [asset.id])
          ).rows;
          const noteText = [d.recoveryMethod === 'signal_finder' ? 'Signal finder' : d.recoveryMethod === 'barcode' ? 'Barcode / QR' : 'Visual check', d.note].filter(Boolean).join(': ');
          const recovered = openCases.length
            ? await recoverCases(
                client,
                actor,
                openCases.map((c) => ({ caseId: c.id, method: methodMap[d.recoveryMethod], locationId: locId, at: now })),
                { deviceId: device.id, note: noteText },
              )
            : [];
          if (d.condition === 'damaged') {
            await client.query(`UPDATE app.assets SET condition = 'damaged', last_seen_at = $2, last_seen_device_id = $3, last_seen_location_id = $4 WHERE id = $1`, [asset.id, now, device.id, locId]);
          } else {
            await client.query(`UPDATE app.assets SET last_seen_at = $2, last_seen_device_id = $3, last_seen_location_id = $4 WHERE id = $1`, [asset.id, now, device.id, locId]);
          }
          let moved = false;
          if (d.moveToLocation && d.locationId && d.locationId !== asset.location_id) {
            await moveAsset(client, actor, { assetId: asset.id, toLocationId: d.locationId, source: 'mobile_move', deviceId: device.id, at: now });
            moved = true;
          }
          if (asset.current_epc) {
            await recordSightings(client, actor, { device, locationId: locId, source: 'find', reads: [{ epc: asset.current_epc, rssi: d.rssi }], recover: false });
          }
          return { ok: true, assetId: asset.id, assetCode: asset.asset_code, recovered: recovered.length > 0, moved, condition: d.condition };
        });
      });
    } catch (err) {
      if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message });
      throw err;
    }
  });

  const notFoundSchema = z.object({
    locationId: z.string().uuid().optional(),
    note: z.string().trim().min(1, 'Add a short note.').max(300),
    clientOpId: z.string().uuid().optional(),
  });

  app.post('/api/handheld/missing/:assetId/not-found', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const { assetId } = request.params as { assetId: string };
    if (!z.string().uuid().safeParse(assetId).success) return reply.status(400).send({ error: 'Invalid asset ID.' });
    const parsed = notFoundSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid note.' });
    const d = parsed.data;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        return onceOp(client, auth.companyId, d.clientOpId, 'find_not_found', async () => {
          const asset = (
            await client.query<{ id: string; asset_code: string; branch_id: string }>(`SELECT id, asset_code, branch_id FROM app.assets WHERE id = $1 AND is_active = true`, [assetId])
          ).rows[0];
          if (!asset) throw new HttpError(404, 'Asset not found in your scope.');
          const locName = d.locationId
            ? (await client.query<{ name: string }>(`SELECT name FROM app.locations WHERE id = $1`, [d.locationId])).rows[0]?.name ?? null
            : null;
          await client.query(
            `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id)
             VALUES ($1, $2, 'updated', $3::jsonb, $4, $5)`,
            [auth.companyId, asset.id, JSON.stringify({ kind: 'search_not_found', locationId: d.locationId ?? null, locationName: locName, note: d.note, device: device.name }), auth.userId, device.id],
          );
          await client.query(
            `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, category, module, action, entity_type, entity_id, branch_id, summary)
             VALUES ($1, $2, $3, 'device', 'missing', 'missing.search_not_found', 'asset', $4, $5, $6)`,
            [auth.companyId, auth.userId, device.id, asset.id, asset.branch_id, `Searched for ${asset.asset_code}${locName ? ` in ${locName}` : ''} via ${device.name}: ${d.note}`],
          );
          return { ok: true, assetId: asset.id, locationName: locName };
        });
      });
    } catch (err) {
      if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message });
      throw err;
    }
  });
}
