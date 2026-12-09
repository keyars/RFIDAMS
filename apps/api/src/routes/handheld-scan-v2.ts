import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { requireHandheld } from '../middleware/handheld.js';
import { HttpError } from './handheld-tags.js';
import { withCtx } from './handheld-sync.js';

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message });
  if (err instanceof z.ZodError) return reply.status(400).send({ error: err.issues[0]?.message ?? 'Invalid request payload.' });
  const pg = err as { code?: string; message?: string };
  if (pg.code === '42501') return reply.status(403).send({ error: 'Outside your permitted branch scope.' });
  if (pg.code === '23505') return reply.status(409).send({ error: 'Duplicate record conflict.' });
  throw err;
}

const UUID = z.string().uuid();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLIENT_ID = z.string().trim().min(1).max(120);
const EPC = z.string().trim().min(4).max(64).transform((s) => s.toUpperCase());
const REPLACE_REASON = z.enum(['damaged', 'lost', 'wrong_tag', 'other']);
const TAG_METHOD = z.enum(['batch_confirm', 'scan_to_bind', 'range_assign', 'guided_queue', 'write_in_field', 'code_then_tag', 'label_code_scan']);

const batchItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('tag_link'),
    clientId: CLIENT_ID,
    assetId: UUID,
    epc: EPC,
    labelCode: z.string().trim().max(120).optional(),
    method: TAG_METHOD.default('scan_to_bind'),
    source: z.enum(['rfid', 'label_code']).default('rfid'),
    sessionId: CLIENT_ID.optional(),
    moveFromAssetId: UUID.optional(),
    replaceReason: REPLACE_REASON.optional(),
    replaceNote: z.string().trim().max(300).optional(),
  }),
  z.object({
    kind: z.literal('tag_replace'),
    clientId: CLIENT_ID.optional(),
    assetId: UUID,
    oldTagId: UUID.optional(),
    epc: EPC,
    labelCode: z.string().trim().max(120).optional(),
    reason: REPLACE_REASON,
    note: z.string().trim().max(300).optional(),
  }),
  z.object({
    kind: z.literal('tag_link_undo'),
    tagLinkClientId: CLIENT_ID,
    sessionId: CLIENT_ID.optional(),
  }),
  z.object({
    kind: z.literal('tag_move'),
    clientId: CLIENT_ID.optional(),
    epc: EPC,
    fromAssetId: UUID,
    toAssetId: UUID,
  }),
  z.object({
    kind: z.literal('labels_applied'),
    clientId: CLIENT_ID.optional(),
    printBatchId: UUID,
    epcs: z.array(EPC).min(1).max(500),
  }),
  z.object({
    kind: z.literal('untagged_decision'),
    clientId: CLIENT_ID.optional(),
    sessionId: CLIENT_ID,
    assetId: UUID,
    action: z.enum(['seen_no_tag', 'not_here']),
  }),
  z.object({
    kind: z.literal('asset_verified'),
    clientId: CLIENT_ID.optional(),
    assetId: UUID,
    locationId: UUID.optional(),
    source: z.enum(['rfid', 'label_code', 'asset_code']).default('rfid'),
    at: z.string().datetime().optional(),
  }),
]);

const batchSchema = z.object({
  clientBatchId: UUID,
  items: z.array(batchItemSchema).min(1).max(100),
});

type BatchItem = z.infer<typeof batchItemSchema>;

async function applyTagLink(
  client: PoolClient,
  auth: { companyId: string; userId: string },
  device: { id: string; name: string },
  item: Extract<BatchItem, { kind: 'tag_link' }>,
): Promise<{ status: 'applied' | 'conflict'; reason?: string; tagId?: string }> {
  // Check if EPC is already active on another asset
  const holder = (
    await client.query<{ id: string; asset_id: string; asset_code: string }>(
      `SELECT t.id, t.asset_id, a.asset_code
         FROM app.asset_tags t JOIN app.assets a ON a.id = t.asset_id
        WHERE t.epc = $1 AND t.state = 'active' LIMIT 1`,
      [item.epc],
    )
  ).rows[0];
  if (holder) {
    if (holder.asset_id === item.assetId) return { status: 'applied', tagId: holder.id };
    if (item.moveFromAssetId !== holder.asset_id) {
      return { status: 'conflict', reason: `Tag ${item.epc} is already active on ${holder.asset_code}` };
    }
    await client.query(
      `UPDATE app.asset_tags SET state = 'replaced', ended_at = now(), end_reason = 'Moved to another asset', updated_by = $2 WHERE id = $1`,
      [holder.id, auth.userId],
    );
    await client.query(`UPDATE app.assets SET tag_state = 'not_tagged', current_epc = NULL, updated_by = $2 WHERE id = $1`, [holder.asset_id, auth.userId]);
  }

  // Check if target asset already has an active tag
  const existing = (
    await client.query<{ id: string; epc: string }>(
      `SELECT id, epc FROM app.asset_tags WHERE asset_id = $1 AND state = 'active' LIMIT 1`,
      [item.assetId],
    )
  ).rows[0];
  if (existing && !item.replaceReason) {
    return { status: 'conflict', reason: `Asset already has active tag ${existing.epc}; replace_reason is required` };
  }

  if (existing) {
    await client.query(
      `UPDATE app.asset_tags
          SET state = 'replaced', ended_at = now(),
              replace_reason = $2::app.tag_replace_reason, replace_note = $3, end_reason = $2, updated_by = $4
        WHERE id = $1`,
      [existing.id, item.replaceReason, item.replaceNote ?? null, auth.userId],
    );
  }

  const labelBarcode = item.source === 'label_code' && item.labelCode ? item.labelCode : null;
  const labelQr = item.source === 'label_code' && item.labelCode ? item.labelCode : null;
  // Only bind scan_session_id FK if the session already exists on the server as a valid UUID
  let serverSessionId: string | null = null;
  if (item.sessionId && UUID_RE.test(item.sessionId)) {
    const sess = (await client.query<{ id: string }>('SELECT id FROM app.scan_sessions WHERE id = $1 LIMIT 1', [item.sessionId])).rows[0];
    if (sess) serverSessionId = sess.id;
  }
  const inserted = (
    await client.query<{ id: string }>(
      `INSERT INTO app.asset_tags (company_id, asset_id, epc, state, bound_at, bound_by, bound_device_id, method, scan_session_id, label_barcode, label_qr, created_by, updated_by)
       VALUES ($1, $2, $3, 'active', now(), $4, $5, $6::app.tag_bind_method, $7, $8, $9, $4, $4) RETURNING id`,
      [auth.companyId, item.assetId, item.epc, auth.userId, device.id, item.method, serverSessionId, labelBarcode, labelQr],
    )
  ).rows[0]!;

  if (existing) {
    await client.query(`UPDATE app.asset_tags SET replaced_by_tag_id = $2, updated_by = $3 WHERE id = $1`, [existing.id, inserted.id, auth.userId]);
  }

  await client.query(
    `UPDATE app.assets SET tag_state = 'tagged', current_epc = $2, updated_by = $3 WHERE id = $1`,
    [item.assetId, item.epc, auth.userId],
  );
  await client.query(
    `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id)
     VALUES ($1, $2, $3::app.asset_event_type, $4::jsonb, $5, $6)`,
    [
      auth.companyId,
      item.assetId,
      existing ? 'tag_replaced' : 'tag_bound',
      JSON.stringify({
        clientId: item.clientId,
        epc: item.epc,
        method: item.method,
        source: item.source,
        sessionId: item.sessionId ?? null,
        replaceReason: item.replaceReason ?? null,
        replaceNote: item.replaceNote ?? null,
        device: device.name,
      }),
      auth.userId,
      device.id,
    ],
  );
  return { status: 'applied', tagId: inserted.id };
}

export function registerHandheldScanV2Routes(app: FastifyInstance) {
  const pre = [requireHandheld];

  // ---- §4.1 & §4.3: Open print batches for the working branch ------------------------------------------------
  const printBatchesHandler = async (request: any, reply: any) => {
    try {
      return await withCtx(request, async ({ client, branchId }) => {
        const batches = (
          await client.query<{
            id: string; batch_code: string; status: string; created_at: Date; total_items: number; applied_items: number;
          }>(
            `SELECT b.id, b.batch_code, b.status::text AS status, b.created_at,
                    (SELECT count(*)::int FROM app.print_batch_items i WHERE i.print_batch_id = b.id AND i.state <> 'voided') AS total_items,
                    (SELECT count(*)::int FROM app.print_batch_items i WHERE i.print_batch_id = b.id AND i.state = 'applied') AS applied_items
               FROM app.print_batches b
              WHERE b.status = 'ready'
                AND b.applied_count < b.asset_count
                AND EXISTS (
                  SELECT 1 FROM app.print_batch_items i JOIN app.assets a ON a.id = i.asset_id
                   WHERE i.print_batch_id = b.id AND a.branch_id = $1
                )
              ORDER BY b.created_at DESC LIMIT 50`,
            [branchId],
          )
        ).rows;

        const batchIds = batches.map((b) => b.id);
        const items = batchIds.length
          ? (
              await client.query<{
                id: string; print_batch_id: string; asset_id: string; epc_planned: string; label_barcode: string | null; label_qr: string | null; state: string; location_id: string | null; location_name: string | null;
              }>(
                `SELECT i.id, i.print_batch_id, i.asset_id, i.epc_planned, i.label_barcode, i.label_qr, i.state::text AS state,
                        a.location_id, l.name AS location_name
                   FROM app.print_batch_items i
                   JOIN app.assets a ON a.id = i.asset_id
                   LEFT JOIN app.locations l ON l.id = a.location_id
                  WHERE i.print_batch_id = ANY($1::uuid[]) AND a.branch_id = $2 AND i.state <> 'voided'
                  ORDER BY i.sequence ASC LIMIT 20000`,
                [batchIds, branchId],
              )
            ).rows
          : [];

        return {
          serverTime: new Date().toISOString(),
          batches: batches.map((b) => ({
            id: b.id,
            batchCode: b.batch_code,
            status: b.status,
            createdAt: b.created_at.toISOString(),
            totalItems: b.total_items,
            appliedItems: b.applied_items,
          })),
          items: items.map((i) => ({
            id: i.id,
            printBatchId: i.print_batch_id,
            assetId: i.asset_id,
            epcPlanned: i.epc_planned,
            labelBarcode: i.label_barcode ?? i.epc_planned,
            labelQr: i.label_qr ?? i.epc_planned,
            state: i.state,
            locationId: i.location_id,
            locationName: i.location_name,
          })),
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  };
  app.get('/api/handheld/sync/print-batches', { preHandler: pre }, printBatchesHandler);
  app.get('/api/handheld/sync/print_batches', { preHandler: pre }, printBatchesHandler);

  // ---- §4.3: Online lookup by QR, barcode, or EPC (5-step priority order per §6) -----------------------------
  app.get('/api/handheld/assets/lookup', { preHandler: pre }, async (request, reply) => {
    const q = z.object({ code: z.string().trim().min(1).max(200) }).safeParse(request.query ?? {});
    if (!q.success) return reply.status(400).send({ error: 'Provide a code to look up.' });
    const raw = q.data.code;
    const upper = raw.toUpperCase();
    try {
      return await withCtx(request, async ({ client }) => {
        // 1. asset_tags.label_qr / label_barcode / epc (active or replaced)
        const tag = (
          await client.query<{
            tag_id: string; epc: string; state: string; replace_reason: string | null; replace_note: string | null; asset_id: string; asset_code: string; asset_name: string; status: string; location_id: string | null; location_name: string | null;
          }>(
            `SELECT t.id AS tag_id, t.epc, t.state::text AS state, t.replace_reason::text AS replace_reason, t.replace_note,
                    a.id AS asset_id, a.asset_code, a.name AS asset_name,
                    a.status::text AS status, a.location_id, l.name AS location_name
               FROM app.asset_tags t
               JOIN app.assets a ON a.id = t.asset_id
               LEFT JOIN app.locations l ON l.id = a.location_id
              WHERE t.state IN ('active', 'replaced')
                AND (upper(coalesce(t.label_qr, '')) = $1 OR upper(coalesce(t.label_barcode, '')) = $1 OR upper(t.epc) = $1)
              ORDER BY CASE WHEN t.state = 'active' THEN 0 ELSE 1 END, t.bound_at DESC LIMIT 1`,
            [upper],
          )
        ).rows[0];
        if (tag) {
          return {
            kind: tag.state === 'replaced' ? 'old_tag' : 'asset',
            epc: tag.epc,
            tagId: tag.tag_id,
            replaceReason: tag.replace_reason,
            replaceNote: tag.replace_note,
            asset: { id: tag.asset_id, code: tag.asset_code, name: tag.asset_name, status: tag.status, locationId: tag.location_id, locationName: tag.location_name },
          };
        }

        // 2. print_batch_items.label_qr / label_barcode / epc_planned
        const pbi = (
          await client.query<{ id: string; print_batch_id: string; epc_planned: string; asset_id: string; asset_code: string; asset_name: string; state: string }>(
            `SELECT i.id, i.print_batch_id, i.epc_planned, i.asset_id, a.asset_code, a.name AS asset_name, i.state::text AS state
               FROM app.print_batch_items i JOIN app.assets a ON a.id = i.asset_id
              WHERE upper(coalesce(i.label_qr, '')) = $1 OR upper(coalesce(i.label_barcode, '')) = $1 OR upper(i.epc_planned) = $1
              LIMIT 1`,
            [upper],
          )
        ).rows[0];
        if (pbi) {
          return {
            kind: 'print_item',
            epc: pbi.epc_planned,
            printBatchId: pbi.print_batch_id,
            itemId: pbi.id,
            state: pbi.state,
            asset: { id: pbi.asset_id, code: pbi.asset_code, name: pbi.asset_name },
          };
        }

        // 3. assets.barcode_value / qr_value / asset_code
        const asset = (
          await client.query<{ id: string; asset_code: string; name: string; status: string; tag_state: string; current_epc: string | null; location_id: string | null; location_name: string | null }>(
            `SELECT a.id, a.asset_code, a.name, a.status::text AS status, a.tag_state::text AS tag_state, a.current_epc, a.location_id, l.name AS location_name
               FROM app.assets a LEFT JOIN app.locations l ON l.id = a.location_id
              WHERE a.is_active AND (upper(coalesce(a.barcode_value, '')) = $1 OR upper(coalesce(a.qr_value, '')) = $1 OR upper(a.asset_code) = $1)
              LIMIT 1`,
            [upper],
          )
        ).rows[0];
        if (asset) {
          return {
            kind: 'asset',
            epc: asset.current_epc,
            asset: { id: asset.id, code: asset.asset_code, name: asset.name, status: asset.status, tagState: asset.tag_state, locationId: asset.location_id, locationName: asset.location_name },
          };
        }

        // 4. locations.location_tag_qr / code
        const loc = (
          await client.query<{ id: string; branch_id: string; code: string | null; name: string; path: string }>(
            `SELECT id, branch_id, code, name, path::text AS path
               FROM app.locations
              WHERE is_active AND (upper(coalesce(location_tag_qr, '')) = $1 OR upper(coalesce(code, '')) = $1)
              LIMIT 1`,
            [upper],
          )
        ).rows[0];
        if (loc) {
          return { kind: 'location', location: { id: loc.id, branchId: loc.branch_id, code: loc.code, name: loc.name, path: loc.path } };
        }

        return { kind: 'none', code: raw };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- §4.2 & §4.3: Unified Scan v2 push batches (idempotent on clientBatchId) -------------------------------
  app.post('/api/handheld/sync/batches', { preHandler: pre }, async (request, reply) => {
    try {
      const b = batchSchema.parse(request.body ?? {});
      return await withCtx(request, async ({ client, auth, device }) => {
        const dup = (
          await client.query<{ id: string; applied_count: number; rejected_count: number; status: string }>(
            'SELECT id, applied_count, rejected_count, status::text FROM app.sync_batches WHERE client_batch_id = $1 LIMIT 1',
            [b.clientBatchId],
          )
        ).rows[0];
        if (dup) {
          return { ok: true, batchId: dup.id, applied: dup.applied_count, conflicts: dup.rejected_count, repeated: true, results: [] };
        }

        const batchId = (
          await client.query<{ id: string }>(
            `INSERT INTO app.sync_batches (company_id, device_id, user_id, client_batch_id, direction, item_count, applied_count, rejected_count, status, client_created_at, created_by, updated_by)
             VALUES ($1, $2, $3, $4, 'up', $5, 0, 0, 'received', now(), $3, $3) RETURNING id`,
            [auth.companyId, device.id, auth.userId, b.clientBatchId, b.items.length],
          )
        ).rows[0]!.id;

        let applied = 0;
        let conflicts = 0;
        const results: Array<{ index: number; kind: string; status: 'applied' | 'conflict'; reason?: string }> = [];

        for (let idx = 0; idx < b.items.length; idx++) {
          const item = b.items[idx]!;
          if (item.kind === 'tag_link') {
            const r = await applyTagLink(client, auth, device, item);
            if (r.status === 'applied') {
              applied++;
              results.push({ index: idx, kind: item.kind, status: 'applied' });
            } else {
              conflicts++;
              await client.query(
                `INSERT INTO app.sync_conflicts (company_id, batch_id, entity_type, entity_id, client_payload, resolution, created_by, updated_by)
                 VALUES ($1, $2, 'asset', $3, $4::jsonb, 'manual', $5, $5)`,
                [auth.companyId, batchId, item.assetId, JSON.stringify({ ...item, serverReason: r.reason }), auth.userId],
              );
              results.push({ index: idx, kind: item.kind, status: 'conflict', reason: r.reason });
            }
          } else if (item.kind === 'tag_replace') {
            const r = await applyTagLink(client, auth, device, {
              kind: 'tag_link',
              clientId: item.clientId ?? b.clientBatchId,
              assetId: item.assetId,
              epc: item.epc,
              labelCode: item.labelCode,
              method: 'scan_to_bind',
              source: item.labelCode ? 'label_code' : 'rfid',
              replaceReason: item.reason,
              replaceNote: item.note,
            });
            if (r.status === 'applied') {
              applied++;
              results.push({ index: idx, kind: item.kind, status: 'applied' });
            } else {
              conflicts++;
              results.push({ index: idx, kind: item.kind, status: 'conflict', reason: r.reason });
            }
          } else if (item.kind === 'tag_link_undo') {
            const hist = (
              await client.query<{ asset_id: string; payload: Record<string, any> }>(
                `SELECT asset_id, payload FROM app.asset_history
                  WHERE event_type = 'tag_bound' AND payload->>'clientId' = $1
                  ORDER BY occurred_at DESC LIMIT 1`,
                [item.tagLinkClientId],
              )
            ).rows[0];
            if (!hist || (item.sessionId && hist.payload?.sessionId && hist.payload.sessionId !== item.sessionId)) {
              conflicts++;
              results.push({ index: idx, kind: item.kind, status: 'conflict', reason: 'Tag link not found in this session' });
            } else {
              await client.query(
                `UPDATE app.asset_tags SET state = 'replaced', ended_at = now(), end_reason = 'Undo in session', updated_by = $2
                  WHERE asset_id = $1 AND epc = $3 AND state = 'active'`,
                [hist.asset_id, auth.userId, hist.payload.epc],
              );
              await client.query(`UPDATE app.assets SET tag_state = 'not_tagged', current_epc = NULL, updated_by = $2 WHERE id = $1`, [hist.asset_id, auth.userId]);
              applied++;
              results.push({ index: idx, kind: item.kind, status: 'applied' });
            }
          } else if (item.kind === 'tag_move') {
            const r = await applyTagLink(client, auth, device, {
              kind: 'tag_link',
              clientId: item.clientId ?? b.clientBatchId,
              assetId: item.toAssetId,
              epc: item.epc,
              method: 'scan_to_bind',
              source: 'rfid',
              moveFromAssetId: item.fromAssetId,
            });
            if (r.status === 'applied') { applied++; results.push({ index: idx, kind: item.kind, status: 'applied' }); }
            else { conflicts++; results.push({ index: idx, kind: item.kind, status: 'conflict', reason: r.reason }); }
          } else if (item.kind === 'labels_applied') {
            const matched = (
              await client.query<{ id: string; asset_id: string; epc_planned: string; label_barcode: string | null; label_qr: string | null }>(
                `UPDATE app.print_batch_items
                    SET state = 'applied', applied_at = now(), updated_by = $3
                  WHERE print_batch_id = $1 AND upper(epc_planned) = ANY($2::text[]) AND state = 'printed'
                  RETURNING id, asset_id, epc_planned, label_barcode, label_qr`,
                [item.printBatchId, item.epcs, auth.userId],
              )
            ).rows;
            for (const m of matched) {
              await client.query(
                `UPDATE app.asset_tags SET state = 'replaced', ended_at = now(), end_reason = 'Replaced by batch confirm', updated_by = $2
                  WHERE asset_id = $1 AND state = 'active'`,
                [m.asset_id, auth.userId],
              );
              await client.query(
                `INSERT INTO app.asset_tags (company_id, asset_id, epc, label_barcode, label_qr, state, bound_at, bound_by, bound_device_id, method, print_batch_item_id, created_by, updated_by)
                 VALUES ($1, $2, $3, $4, $5, 'active', now(), $6, $7, 'batch_confirm', $8, $6, $6)`,
                [auth.companyId, m.asset_id, m.epc_planned, m.label_barcode ?? m.epc_planned, m.label_qr ?? m.epc_planned, auth.userId, device.id, m.id],
              );
              await client.query(
                `UPDATE app.assets SET tag_state = 'tagged', current_epc = $2, updated_by = $3 WHERE id = $1`,
                [m.asset_id, m.epc_planned, auth.userId],
              );
            }
            if (matched.length > 0) {
              await client.query(
                `UPDATE app.print_batches
                    SET applied_count = (SELECT count(*)::int FROM app.print_batch_items WHERE print_batch_id = $1 AND state = 'applied'),
                        updated_by = $2
                  WHERE id = $1`,
                [item.printBatchId, auth.userId],
              );
            }
            applied++;
            results.push({ index: idx, kind: item.kind, status: 'applied' });
          } else if (item.kind === 'untagged_decision') {
            const hasServerSess =
              UUID_RE.test(item.sessionId) &&
              Boolean((await client.query('SELECT 1 FROM app.scan_sessions WHERE id = $1 LIMIT 1', [item.sessionId])).rows[0]);
            if (hasServerSess) {
              const updated = await client.query(
                `UPDATE app.audit_results SET action_taken = $3::app.audit_action, updated_by = $4
                  WHERE session_id = $1 AND asset_id = $2`,
                [item.sessionId, item.assetId, item.action, auth.userId],
              );
              if (!updated.rowCount) {
                await client.query(
                  `INSERT INTO app.audit_results (company_id, session_id, asset_id, result, action_taken, created_by, updated_by)
                   VALUES ($1, $2, $3, 'not_tagged', $4::app.audit_action, $5, $5)`,
                  [auth.companyId, item.sessionId, item.assetId, item.action, auth.userId],
                );
              }
            } else {
              await client.query(
                `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id)
                 VALUES ($1, $2, 'verified', $3::jsonb, $4, $5)`,
                [auth.companyId, item.assetId, JSON.stringify({ kind: 'untagged_decision', action: item.action, localSessionId: item.sessionId, device: device.name }), auth.userId, device.id],
              );
            }
            applied++;
            results.push({ index: idx, kind: item.kind, status: 'applied' });
          } else if (item.kind === 'asset_verified') {
            const seenAt = item.at ?? new Date().toISOString();
            await client.query(
              `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id)
               VALUES ($1, $2, 'verified', $3::jsonb, $4, $5)`,
              [auth.companyId, item.assetId, JSON.stringify({ locationId: item.locationId ?? null, source: item.source, at: seenAt, device: device.name }), auth.userId, device.id],
            );
            if (item.locationId) {
              await client.query(
                `UPDATE app.assets SET last_seen_at = $2, last_seen_location_id = $3, last_seen_device_id = $4, updated_by = $5 WHERE id = $1`,
                [item.assetId, seenAt, item.locationId, device.id, auth.userId],
              );
            }
            applied++;
            results.push({ index: idx, kind: item.kind, status: 'applied' });
          }
        }

        const batchStatus = conflicts === 0 ? 'applied' : applied === 0 ? 'rejected' : 'partially_applied';
        await client.query(
          `UPDATE app.sync_batches SET applied_count = $2, rejected_count = $3, status = $4::app.sync_batch_status WHERE id = $1`,
          [batchId, applied, conflicts, batchStatus],
        );
        await client.query(`UPDATE app.devices SET last_sync_at = now(), last_seen_at = now() WHERE id = $1`, [device.id]);

        return { ok: true, batchId, applied, conflicts, repeated: false, results };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
