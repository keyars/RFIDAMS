import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { holdersOf } from '../lib/event-notices.js';
import { notify } from '../lib/notify.js';
import { actorOf, idParam, likeTerm, parse, tenant } from '../lib/operations-http.js';
import { history } from '../lib/operations-engine.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';

/**
 * Phase H4 Routes:
 * - Parent–Child Equipment Kits & Accessories (Crash Cart + Defib, Ultrasound + Probes, etc.)
 * - Manufacturer Recall Search & 1-Click Quarantine Broadcast
 */

function ensureCanManage(auth: AuthSessionContext) {
  if (!auth.permissions.includes('asset.update') && !auth.permissions.includes('maintenance.manage')) {
    throw new AuditHttpError(403, 'Missing permission: asset.update or maintenance.manage');
  }
}

const attachChildSchema = z.object({
  childAssetId: z.string().uuid(),
});

const recallPreviewSchema = z.object({
  q: z.string().trim().min(2, 'Type at least 2 characters to search.').max(100),
  serialPrefix: z.string().trim().max(80).optional().default(''),
});

const createRecallSchema = z.object({
  title: z.string().trim().min(3, 'Enter a recall title.').max(160),
  searchQuery: z.string().trim().min(2, 'Enter a manufacturer, model, or asset keyword.').max(100),
  serialPrefix: z.string().trim().max(80).optional().default(''),
  reason: z.string().trim().min(3, 'Enter the recall reason or advisory reference.').max(500),
});

const resolveRecallSchema = z.object({
  restoreReady: z.boolean().optional().default(true),
});

export async function registerPhaseH4Routes(app: FastifyInstance) {
  const readGuard = { preHandler: [requireAuth, requirePermission('asset.read')] };
  const authGuard = { preHandler: [requireAuth] };

  // ---- 1. GET /api/assets/:id/kit ----
  app.get('/api/assets/:id/kit', readGuard, async (request) => {
    const auth = request.auth!;
    const assetId = idParam(request.params);

    return withTenantContext(tenant(auth), async (client) => {
      const self = (
        await client.query<{ id: string; branch_id: string; parent_asset_id: string | null }>(
          `SELECT id, branch_id, parent_asset_id FROM app.assets WHERE id = $1`,
          [assetId],
        )
      ).rows[0];
      if (!self) throw new AuditHttpError(404, 'Asset not found.');

      const [parentRes, childrenRes, candidatesRes] = await Promise.all([
        self.parent_asset_id
          ? client.query<{ id: string; asset_code: string; name: string; location_name: string; sanitization_status: string }>(
              `SELECT a.id, a.asset_code, a.name, l.name AS location_name, a.sanitization_status
                 FROM app.assets a JOIN app.locations l ON l.id = a.location_id
                WHERE a.id = $1`,
              [self.parent_asset_id],
            )
          : Promise.resolve({ rows: [] }),
        client.query<{
          id: string; asset_code: string; name: string; serial_number: string | null;
          location_name: string; status: string; sanitization_status: string; next_calibration_due: string | null;
        }>(
          `SELECT a.id, a.asset_code, a.name, a.serial_number, l.name AS location_name,
                  a.status, a.sanitization_status, a.next_calibration_due::text AS next_calibration_due
             FROM app.assets a
             JOIN app.locations l ON l.id = a.location_id
            WHERE a.parent_asset_id = $1 AND a.is_active = true
            ORDER BY a.asset_code ASC`,
          [assetId],
        ),
        client.query<{ id: string; asset_code: string; name: string; location_name: string }>(
          `SELECT a.id, a.asset_code, a.name, l.name AS location_name
             FROM app.assets a
             JOIN app.locations l ON l.id = a.location_id
            WHERE a.branch_id = $1
              AND a.is_active = true
              AND a.status <> 'disposed'
              AND a.id <> $2
              AND a.parent_asset_id IS NULL
              AND a.id IS DISTINCT FROM $3
            ORDER BY a.asset_code ASC
            LIMIT 60`,
          [self.branch_id, assetId, self.parent_asset_id],
        ),
      ]);

      return {
        parent: parentRes.rows[0]
          ? {
              id: parentRes.rows[0].id,
              assetCode: parentRes.rows[0].asset_code,
              name: parentRes.rows[0].name,
              locationName: parentRes.rows[0].location_name,
              sanitizationStatus: parentRes.rows[0].sanitization_status,
            }
          : null,
        children: childrenRes.rows.map((c) => ({
          id: c.id,
          assetCode: c.asset_code,
          name: c.name,
          serialNumber: c.serial_number,
          locationName: c.location_name,
          status: c.status,
          sanitizationStatus: c.sanitization_status,
          nextCalibrationDue: c.next_calibration_due,
        })),
        candidates: candidatesRes.rows.map((c) => ({
          id: c.id,
          assetCode: c.asset_code,
          name: c.name,
          locationName: c.location_name,
        })),
      };
    });
  });

  // ---- 2. POST /api/assets/:id/kit/attach ----
  app.post('/api/assets/:id/kit/attach', authGuard, async (request, reply) => {
    const auth = request.auth!;
    ensureCanManage(auth);
    const parentId = idParam(request.params);
    const { childAssetId } = parse(attachChildSchema, request.body);
    if (parentId === childAssetId) throw new AuditHttpError(400, 'An asset cannot be attached to itself.');

    await withTenantContext(tenant(auth), async (client) => {
      const check = await client.query<{ id: string; parent_asset_id: string | null }>(
        `SELECT id, parent_asset_id FROM app.assets WHERE id = ANY($1::uuid[]) AND is_active = true`,
        [[parentId, childAssetId]],
      );
      if (check.rows.length < 2) throw new AuditHttpError(404, 'Parent or accessory asset not found.');

      const parentRow = check.rows.find((r) => r.id === parentId);
      if (parentRow?.parent_asset_id === childAssetId) {
        throw new AuditHttpError(409, 'Circular kit link is not allowed.');
      }

      await client.query(`UPDATE app.assets SET parent_asset_id = $2, updated_by = $3 WHERE id = $1`, [childAssetId, parentId, auth.userId]);
      await history(client, actorOf(auth, request.ip), [parentId, childAssetId], 'updated', {
        source: 'kit_attached',
        parentAssetId: parentId,
        childAssetId,
      });
    });

    return reply.status(201).send({ ok: true, parentAssetId: parentId, childAssetId });
  });

  // ---- 3. DELETE /api/assets/:id/kit/:childAssetId ----
  app.delete('/api/assets/:id/kit/:childAssetId', authGuard, async (request) => {
    const auth = request.auth!;
    ensureCanManage(auth);
    const { id: parentId, childAssetId } = parse(z.object({ id: z.string().uuid(), childAssetId: z.string().uuid() }), request.params);

    await withTenantContext(tenant(auth), async (client) => {
      const res = await client.query(
        `UPDATE app.assets SET parent_asset_id = NULL, updated_by = $3 WHERE id = $1 AND parent_asset_id = $2`,
        [childAssetId, parentId, auth.userId],
      );
      if (!res.rowCount) throw new AuditHttpError(404, 'Accessory link not found.');
      await history(client, actorOf(auth, request.ip), [parentId, childAssetId], 'updated', {
        source: 'kit_detached',
        parentAssetId: parentId,
        childAssetId,
      });
    });

    return { ok: true };
  });

  // ---- 4. GET /api/recalls ----
  app.get('/api/recalls', readGuard, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      const rows = (
        await client.query<{
          id: string; title: string; search_query: string; serial_prefix: string | null;
          reason: string; affected_asset_ids: string[]; affected_count: number;
          status: string; created_at: string; resolved_at: string | null;
          issued_by_name: string | null; resolved_by_name: string | null;
        }>(
          `SELECT r.id, r.title, r.search_query, r.serial_prefix, r.reason,
                  r.affected_asset_ids, r.affected_count, r.status,
                  r.created_at::text AS created_at, r.resolved_at::text AS resolved_at,
                  u1.full_name AS issued_by_name, u2.full_name AS resolved_by_name
             FROM app.recall_events r
             LEFT JOIN app.users u1 ON u1.id = r.issued_by
             LEFT JOIN app.users u2 ON u2.id = r.resolved_by
            ORDER BY (CASE WHEN r.status = 'active' THEN 0 ELSE 1 END), r.created_at DESC
            LIMIT 50`,
        )
      ).rows;

      return {
        recalls: rows.map((r) => ({
          id: r.id,
          title: r.title,
          searchQuery: r.search_query,
          serialPrefix: r.serial_prefix,
          reason: r.reason,
          affectedAssetIds: r.affected_asset_ids,
          affectedCount: r.affected_count,
          status: r.status,
          createdAt: r.created_at,
          resolvedAt: r.resolved_at,
          issuedByName: r.issued_by_name,
          resolvedByName: r.resolved_by_name,
        })),
      };
    });
  });

  // ---- 5. GET /api/recalls/preview?q=&serialPrefix= ----
  app.get('/api/recalls/preview', readGuard, async (request) => {
    const auth = request.auth!;
    const { q, serialPrefix } = parse(recallPreviewSchema, request.query ?? {});

    return withTenantContext(tenant(auth), async (client) => {
      const term = likeTerm(q);
      const sp = serialPrefix ? `${serialPrefix.replace(/[%_\\]/g, '\\$&')}%` : null;
      const rows = (
        await client.query<{
          id: string; asset_code: string; name: string; serial_number: string | null;
          udi_code: string | null; location_name: string; branch_name: string;
          sanitization_status: string; manufacturer_name: string | null; model_name: string | null;
        }>(
          `SELECT a.id, a.asset_code, a.name, a.serial_number, a.udi_code,
                  l.name AS location_name, b.name AS branch_name, a.sanitization_status,
                  m.name AS manufacturer_name, mo.name AS model_name
             FROM app.assets a
             JOIN app.locations l ON l.id = a.location_id
             JOIN app.branches b ON b.id = a.branch_id
             LEFT JOIN app.manufacturers m ON m.id = a.manufacturer_id
             LEFT JOIN app.models mo ON mo.id = a.model_id
            WHERE a.is_active = true
              AND a.status <> 'disposed'
              AND (
                a.name ILIKE $1 OR a.asset_code ILIKE $1
                OR COALESCE(a.serial_number, '') ILIKE $1
                OR COALESCE(a.udi_code, '') ILIKE $1
                OR COALESCE(m.name, '') ILIKE $1
                OR COALESCE(mo.name, '') ILIKE $1
              )
              AND ($2::text IS NULL OR COALESCE(a.serial_number, '') ILIKE $2)
            ORDER BY a.asset_code ASC
            LIMIT 100`,
          [term, sp],
        )
      ).rows;

      return {
        matches: rows.map((r) => ({
          id: r.id,
          assetCode: r.asset_code,
          name: r.name,
          serialNumber: r.serial_number,
          udiCode: r.udi_code,
          locationName: r.location_name,
          branchName: r.branch_name,
          sanitizationStatus: r.sanitization_status,
          manufacturerName: r.manufacturer_name,
          modelName: r.model_name,
        })),
      };
    });
  });

  // ---- 6. POST /api/recalls/quarantine (1-click quarantine broadcast) ----
  app.post('/api/recalls/quarantine', authGuard, async (request, reply) => {
    const auth = request.auth!;
    ensureCanManage(auth);
    const body = parse(createRecallSchema, request.body);

    const out = await withTenantContext(tenant(auth), async (client) => {
      const term = likeTerm(body.searchQuery);
      const sp = body.serialPrefix ? `${body.serialPrefix.replace(/[%_\\]/g, '\\$&')}%` : null;

      const matched = (
        await client.query<{ id: string }>(
          `SELECT a.id
             FROM app.assets a
             LEFT JOIN app.manufacturers m ON m.id = a.manufacturer_id
             LEFT JOIN app.models mo ON mo.id = a.model_id
            WHERE a.is_active = true
              AND a.status <> 'disposed'
              AND (
                a.name ILIKE $1 OR a.asset_code ILIKE $1
                OR COALESCE(a.serial_number, '') ILIKE $1
                OR COALESCE(a.udi_code, '') ILIKE $1
                OR COALESCE(m.name, '') ILIKE $1
                OR COALESCE(mo.name, '') ILIKE $1
              )
              AND ($2::text IS NULL OR COALESCE(a.serial_number, '') ILIKE $2)`,
          [term, sp],
        )
      ).rows.map((r) => r.id);

      if (matched.length === 0) {
        throw new AuditHttpError(400, 'No active assets match this recall search.');
      }

      await client.query(
        `UPDATE app.assets SET sanitization_status = 'quarantined', updated_by = $2 WHERE id = ANY($1::uuid[])`,
        [matched, auth.userId],
      );

      const rec = (
        await client.query<{ id: string; affected_count: number; status: string }>(
          `INSERT INTO app.recall_events (
             company_id, title, search_query, serial_prefix, reason,
             affected_asset_ids, affected_count, status, issued_by
           ) VALUES ($1,$2,$3,$4,$5,$6::uuid[],$7,'active',$8)
           RETURNING id, affected_count, status`,
          [auth.companyId, body.title, body.searchQuery, body.serialPrefix || null, body.reason, matched, matched.length, auth.userId],
        )
      ).rows[0];

      await history(client, actorOf(auth, request.ip), matched, 'updated', {
        source: 'recall_quarantine',
        recallId: rec.id,
        title: body.title,
        reason: body.reason,
      });

      const admins = await holdersOf(client, 'settings.manage', null);
      if (admins.length > 0) {
        await notify(
          client,
          auth.companyId,
          'recall_quarantine',
          admins,
          `Recall Quarantine: ${body.title}`,
          `${matched.length} matching asset(s) were quarantined immediately. Reason: ${body.reason}`,
          { link: '/operations/recalls' },
        );
      }

      return { id: rec.id, affectedCount: rec.affected_count, status: rec.status };
    });

    return reply.status(201).send(out);
  });

  // ---- 7. POST /api/recalls/:id/resolve ----
  app.post('/api/recalls/:id/resolve', authGuard, async (request) => {
    const auth = request.auth!;
    ensureCanManage(auth);
    const id = idParam(request.params);
    const { restoreReady } = parse(resolveRecallSchema, request.body ?? {});

    return withTenantContext(tenant(auth), async (client) => {
      const r = (
        await client.query<{ id: string; affected_asset_ids: string[]; status: string }>(
          `UPDATE app.recall_events
              SET status = 'resolved', resolved_by = $2, resolved_at = now()
            WHERE id = $1 AND status = 'active'
            RETURNING id, affected_asset_ids, status`,
          [id, auth.userId],
        )
      ).rows[0];
      if (!r) throw new AuditHttpError(404, 'Active recall event not found.');

      if (restoreReady && r.affected_asset_ids.length > 0) {
        await client.query(
          `UPDATE app.assets SET sanitization_status = 'ready', updated_by = $2 WHERE id = ANY($1::uuid[]) AND sanitization_status = 'quarantined'`,
          [r.affected_asset_ids, auth.userId],
        );
        await history(client, actorOf(auth, request.ip), r.affected_asset_ids, 'updated', {
          source: 'recall_resolved',
          recallId: r.id,
        });
      }

      return { ok: true, id: r.id, status: r.status, restored: restoreReady ? r.affected_asset_ids.length : 0 };
    });
  });
}
