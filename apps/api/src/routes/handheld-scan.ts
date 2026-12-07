import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../middleware/auth.js';
import { requireHandheld } from '../middleware/handheld.js';
import { takeNumber } from '../lib/numbering.js';
import { HttpError, bindTag } from './handheld-tags.js';
import { fail, withCtx } from './handheld-sync.js';

/**
 * Handheld Scan (M5): the writes a scan can lead to that the audit and tag routes do not already cover.
 * Every write is safe to send twice, because the phone sends again after a lost answer.
 */

const UUID = z.string().uuid();
const EPC = z.string().trim().transform((s) => s.toUpperCase()).refine((s) => /^[0-9A-F]{8,64}$/.test(s), 'EPC must be 8–64 hex characters.');

const createBody = z.object({
  clientRef: UUID,
  name: z.string().trim().min(1, 'Give the asset a name.').max(200),
  categoryId: UUID,
  locationId: UUID,
  epc: EPC.optional(),
  tid: z.string().trim().max(64).optional(),
  scanSessionId: UUID.optional(),
});
const unknownBody = z.object({
  epc: EPC,
  tid: z.string().trim().max(64).optional(),
  locationId: UUID.optional(),
  note: z.string().trim().max(500).optional(),
  seenAt: z.string().datetime({ offset: true }).optional(),
});

export async function registerHandheldScanRoutes(app: FastifyInstance) {
  // SC-03c "A new asset": makes the asset and, when a tag was read, binds that tag to it in the same step.
  app.post('/api/handheld/assets', { preHandler: [requireHandheld, requirePermission('asset.create')] }, async (request, reply) => {
    const parsed = createBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid asset.' });
    const b = parsed.data;
    try {
      const out = await withCtx(request, async ({ client, auth, device }) => {
        const dup = (await client.query<{ id: string; asset_code: string }>(`SELECT id, asset_code FROM app.assets WHERE client_ref = $1`, [b.clientRef])).rows[0];
        if (dup) return { status: 200, body: { id: dup.id, code: dup.asset_code, duplicate: true } };
        const loc = (await client.query<{ id: string; branch_id: string; path: string }>(`SELECT id, branch_id, path::text FROM app.locations WHERE id = $1 AND is_active`, [b.locationId])).rows[0];
        if (!loc) throw new HttpError(400, 'That location was not found.');
        if (!auth.scopeAll && !auth.branchIds.includes(loc.branch_id)) throw new HttpError(403, 'That location is outside your branch scope.');
        if (!(await client.query(`SELECT 1 FROM app.categories WHERE id = $1`, [b.categoryId])).rowCount) throw new HttpError(400, 'That category was not found.');
        if (b.epc) {
          const used = (await client.query(`SELECT 1 FROM app.asset_tags WHERE upper(epc) = $1 AND state = 'active'`, [b.epc])).rowCount;
          if (used) throw new HttpError(409, 'That tag already belongs to another asset.');
        }
        let code = '';
        for (let i = 0; i < 50; i++) {
          code = await takeNumber(client, 'asset', 'AST-', loc.branch_id);
          if (!(await client.query(`SELECT 1 FROM app.assets WHERE asset_code = $1`, [code])).rowCount) break;
        }
        const id = (
          await client.query<{ id: string }>(
            `INSERT INTO app.assets (company_id, asset_code, name, category_id, branch_id, location_id, location_path, status, tag_state, barcode_value, qr_value, currency, is_active, client_ref, created_by, updated_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7::ltree, 'in_use', 'not_tagged', $2, $2, (SELECT base_currency FROM app.companies LIMIT 1), true, $8, $9, $9) RETURNING id`,
            [auth.companyId, code, b.name, b.categoryId, loc.branch_id, loc.id, loc.path, b.clientRef, auth.userId],
          )
        ).rows[0].id;
        await client.query(
          `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id, scan_session_id)
           VALUES ($1, $2, 'created', $3::jsonb, $4, $5, $6)`,
          [auth.companyId, id, JSON.stringify({ source: 'handheld_scan', device: device.name }), auth.userId, device.id, b.scanSessionId ?? null],
        );
        await client.query(
          `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, category, module, action, entity_type, entity_id, branch_id, summary)
           VALUES ($1, $2, $3, 'data', 'assets', 'asset.create', 'asset', $4, $5, $6)`,
          [auth.companyId, auth.userId, device.id, id, loc.branch_id, `Asset ${code} created from an unknown tag on ${device.name}`],
        );
        if (b.epc) {
          if (!auth.permissions.includes('tag.bind_handheld')) throw new HttpError(403, 'You may not bind tags on a handheld.');
          await bindTag(client, auth, device, { assetId: id, epc: b.epc, tid: b.tid, method: 'scan_to_bind', scanSessionId: b.scanSessionId, locked: false }, null);
        }
        return { status: 201, body: { id, code, duplicate: false } };
      });
      return reply.status(out.status).send(out.body);
    } catch (err) {
      return fail(reply, err);
    }
  });

  // SC-07 "Report unknown tag": the tag stays in the unknown list for the office to look at.
  app.post('/api/handheld/unknown-tags', { preHandler: [requireHandheld, requirePermission('asset.read')] }, async (request, reply) => {
    const parsed = unknownBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid report.' });
    const b = parsed.data;
    try {
      const out = await withCtx(request, async ({ client, auth }) => {
        const seen = b.seenAt ?? new Date().toISOString();
        const row = (
          await client.query<{ id: string; status: string }>(
            `INSERT INTO app.unknown_tags (company_id, epc, tid, first_seen_at, last_seen_at, last_location_id, seen_count, reported_by, note, created_by, updated_by)
             VALUES ($1, $2, $3, $4, $4, $5, 1, $6, $7, $6, $6)
             ON CONFLICT (company_id, epc) DO UPDATE
               SET last_seen_at = GREATEST(app.unknown_tags.last_seen_at, EXCLUDED.last_seen_at),
                   last_location_id = COALESCE(EXCLUDED.last_location_id, app.unknown_tags.last_location_id),
                   reported_by = COALESCE(app.unknown_tags.reported_by, EXCLUDED.reported_by),
                   note = COALESCE(EXCLUDED.note, app.unknown_tags.note)
             RETURNING id, status`,
            [auth.companyId, b.epc, b.tid ?? null, seen, b.locationId ?? null, auth.userId, b.note ?? null],
          )
        ).rows[0];
        return { id: row.id, status: row.status };
      });
      return reply.status(200).send(out);
    } catch (err) {
      return fail(reply, err);
    }
  });

  // The rows of an audit, so the handheld can say which decision belongs to which asset or tag.
  app.get('/api/handheld/audit-sessions/:id/results', { preHandler: [requireHandheld, requirePermission('audit.execute_handheld')] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.status(400).send({ error: 'Invalid session.' });
    try {
      return await withCtx(request, async ({ client, auth }) => {
        if (!(await client.query(`SELECT 1 FROM app.scan_sessions WHERE id = $1 AND purpose = 'audit' AND started_by = $2`, [id, auth.userId])).rowCount) throw new HttpError(404, 'Audit session not found.');
        const rows = (
          await client.query(
            `SELECT r.id, r.result::text AS result, r.asset_id, COALESCE(r.epc, a.current_epc) AS epc, r.action_taken::text AS action, r.linked_asset_id, a.asset_code, a.name AS asset_name
               FROM app.audit_results r LEFT JOIN app.assets a ON a.id = r.asset_id WHERE r.session_id = $1 ORDER BY r.created_at, r.id LIMIT 50000`,
            [id],
          )
        ).rows;
        return { rows };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // What the server made of an uploaded audit, so the handheld can show any difference from its own count.
  app.get('/api/handheld/audit-sessions/:id/result', { preHandler: [requireHandheld, requirePermission('audit.execute_handheld')] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) return reply.status(400).send({ error: 'Invalid session.' });
    try {
      const out = await withCtx(request, async ({ client, auth }) => {
        const s = (
          await client.query(
            `SELECT status::text AS status, expected_count, found_count, missing_count, misplaced_count, unknown_count, found_from_lost_count, pending_action_count, found_pct::text AS found_pct
               FROM app.scan_sessions WHERE id = $1 AND purpose = 'audit' AND started_by = $2`,
            [id, auth.userId],
          )
        ).rows[0];
        if (!s) throw new HttpError(404, 'Audit session not found.');
        return {
          status: s.status,
          expected: s.expected_count, found: s.found_count, missing: s.missing_count, misplaced: s.misplaced_count,
          unknown: s.unknown_count, foundFromLost: s.found_from_lost_count, pendingDecisions: s.pending_action_count, foundPct: Number(s.found_pct),
        };
      });
      return out;
    } catch (err) {
      return fail(reply, err);
    }
  });
}
