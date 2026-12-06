import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { ACTIVE_WATCHLIST, elevated, recordSightings, WATCHLIST_ASSETS } from '../lib/missing-engine.js';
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
}
