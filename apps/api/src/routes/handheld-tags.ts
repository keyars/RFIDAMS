import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { recordSightings } from '../lib/missing-engine.js';
import { assetTagged, onceOp, recountJob } from '../lib/tagging.js';
import { requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import { requireHandheld } from '../middleware/handheld.js';
import { holderOf } from './handheld-tagging.js';

/**
 * Handheld-only tag binding API (Chainway app). The web admin never calls these.
 * Requests are signed by the handheld (middleware/handheld.ts); the device must be active
 * and in one of the signed-in user's permitted branches.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EPC_RE = /^[0-9A-F]{8,64}$/;

export class HttpError extends Error {
  constructor(public statusCode: number, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

function tenant(auth: AuthSessionContext) {
  return { companyId: auth.companyId, userId: auth.userId, scopeAll: auth.scopeAll, scopePaths: auth.scopePaths };
}

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message, ...(err.extra ?? {}) });
  const pg = err as { code?: string; constraint?: string };
  if (pg.code === '23505') {
    if (pg.constraint?.includes('epc')) return reply.status(409).send({ error: 'This EPC is already active on another asset.' });
    if (pg.constraint?.includes('tid')) return reply.status(409).send({ error: 'This chip TID is already bound to another asset.' });
    return reply.status(409).send({ error: 'This asset already has an active tag. Use replace.' });
  }
  throw err;
}

export async function requireDevice(client: PoolClient, auth: AuthSessionContext, request: FastifyRequest) {
  // requireHandheld has verified the signature; this re-reads the device inside the transaction
  const deviceId = request.handheld?.id;
  if (!deviceId) throw new HttpError(401, 'Sign in on this handheld.');
  const res = await client.query<{ id: string; name: string; branch_id: string; status: string }>(
    `SELECT id, name, branch_id, status::text FROM app.devices WHERE id = $1`,
    [deviceId],
  );
  const d = res.rows[0];
  if (!d) throw new HttpError(403, 'Device is not enrolled.');
  if (d.status !== 'active') throw new HttpError(403, `Device is ${d.status.replace(/_/g, ' ')}.`);
  if (!auth.scopeAll && !auth.branchIds.includes(d.branch_id)) throw new HttpError(403, 'Device is outside your branch scope.');
  await client.query(`UPDATE app.devices SET last_seen_at = now(), current_user_id = $2 WHERE id = $1`, [d.id, auth.userId]);
  return d;
}

const bindSchema = z.object({
  assetId: z.string().uuid(),
  epc: z.string().trim().transform((s) => s.toUpperCase()).refine((s) => EPC_RE.test(s), 'EPC must be 8–64 hex characters.'),
  tid: z.string().trim().max(64).optional(),
  method: z.enum(['batch_confirm', 'scan_to_bind', 'range_assign', 'guided_queue', 'write_in_field']).default('batch_confirm'),
  printBatchItemId: z.string().uuid().optional(),
  scanSessionId: z.string().uuid().optional(),
  jobId: z.string().uuid().optional(),
  clientOpId: z.string().uuid().optional(),
  locked: z.boolean().optional().default(false),
});

const replaceSchema = bindSchema.extend({
  reason: z.string().trim().min(2).max(200).default('damaged'),
});

const problemSchema = z.object({
  assetId: z.string().uuid().optional(),
  kind: z.enum(['already_used', 'wrong_type', 'weak_read', 'other_label', 'other']).optional(),
  reason: z.string().trim().min(2).max(200),
  note: z.string().trim().max(500).optional(),
  skipped: z.boolean().optional().default(false),
  clientOpId: z.string().uuid().optional(),
});

async function refreshJobAndBatch(client: PoolClient, batchId: string | null) {
  if (!batchId) return;
  await client.query(
    `UPDATE app.print_batches pb
        SET applied_count = (SELECT count(*)::int FROM app.print_batch_items i WHERE i.print_batch_id = pb.id AND i.state = 'applied')
      WHERE pb.id = $1`,
    [batchId],
  );
  await client.query(
    `UPDATE app.tagging_jobs j
        SET done_count = s.done,
            status = CASE WHEN s.done >= j.target_count THEN 'completed'::app.tagging_job_status
                          WHEN s.done > 0 THEN 'in_progress'::app.tagging_job_status
                          ELSE j.status END
       FROM (
         SELECT count(DISTINCT i.asset_id)::int AS done
           FROM app.print_batch_items i
           JOIN app.print_batches pb ON pb.id = i.print_batch_id
          WHERE i.state = 'applied' AND (pb.id = $1 OR pb.reprint_of_batch_id = $1)
       ) s
      WHERE j.print_batch_id = $1 AND j.status IN ('open', 'in_progress')`,
    [batchId],
  );
}

export async function bindTag(
  client: PoolClient,
  auth: AuthSessionContext,
  device: { id: string; name: string; branch_id: string },
  d: z.infer<typeof bindSchema>,
  replacedTagId: string | null,
) {
  const asset = (
    await client.query<{ id: string; asset_code: string; is_active: boolean; branch_id: string }>(
      `SELECT id, asset_code, is_active, branch_id FROM app.assets WHERE id = $1`,
      [d.assetId],
    )
  ).rows[0];
  if (!asset || !asset.is_active) throw new HttpError(404, 'Asset not found in your scope.');

  // Find the print label being confirmed (explicit, or the asset's latest open printed label)
  const item = (
    await client.query<{ id: string; print_batch_id: string; tag_type_id: string; epc_planned: string | null }>(
      `SELECT i.id, i.print_batch_id, pb.tag_type_id, i.epc_planned
         FROM app.print_batch_items i
         JOIN app.print_batches pb ON pb.id = i.print_batch_id
        WHERE i.asset_id = $1 AND i.state = 'printed' AND ($2::uuid IS NULL OR i.id = $2::uuid)
        ORDER BY i.created_at DESC LIMIT 1`,
      [d.assetId, d.printBatchItemId ?? null],
    )
  ).rows[0];
  if (d.printBatchItemId && !item) throw new HttpError(409, 'That label is not open for this asset (already applied, voided, or for another asset).');

  const tagRes = await client.query<{ id: string }>(
    `INSERT INTO app.asset_tags (
       company_id, asset_id, epc, tid, state, tag_type_id, bound_at, bound_by, bound_device_id, method,
       scan_session_id, print_batch_item_id, locked, created_by, updated_by
     ) VALUES ($1, $2, $3, $4, 'active', $5, now(), $6, $7, $8::app.tag_bind_method, $9, $10, $11, $6, $6)
     RETURNING id`,
    [
      auth.companyId,
      d.assetId,
      d.epc,
      d.tid ?? null,
      item?.tag_type_id ?? null,
      auth.userId,
      device.id,
      d.method,
      d.scanSessionId ?? null,
      item?.id ?? null,
      d.locked,
    ],
  );
  const tagId = tagRes.rows[0].id;
  if (replacedTagId) {
    await client.query(`UPDATE app.asset_tags SET replaced_by_tag_id = $2 WHERE id = $1`, [replacedTagId, tagId]);
  }

  if (item) {
    await client.query(
      `UPDATE app.print_batch_items SET state = 'applied', applied_at = now(), updated_by = $2 WHERE id = $1`,
      [item.id, auth.userId],
    );
  }

  await client.query(
    `UPDATE app.assets SET tag_state = 'tagged', current_epc = $2 WHERE id = $1`,
    [d.assetId, d.epc],
  );

  await client.query(
    `UPDATE app.unknown_tags SET status = 'bound', bound_asset_id = $2 WHERE epc = $1 AND status = 'open'`,
    [d.epc, d.assetId],
  );

  await client.query(
    `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id, scan_session_id)
     VALUES ($1, $2, $3::app.asset_event_type, $4::jsonb, $5, $6, $7)`,
    [
      auth.companyId,
      d.assetId,
      replacedTagId ? 'tag_replaced' : 'tag_bound',
      JSON.stringify({ epc: d.epc, method: d.method, printBatchItemId: item?.id ?? null, device: device.name }),
      auth.userId,
      device.id,
      d.scanSessionId ?? null,
    ],
  );

  if (item) {
    // Resolve the original batch (for reprints the job belongs to the original batch)
    const orig = (
      await client.query<{ root: string }>(
        `SELECT COALESCE(reprint_of_batch_id, id) AS root FROM app.print_batches WHERE id = $1`,
        [item.print_batch_id],
      )
    ).rows[0];
    await refreshJobAndBatch(client, item.print_batch_id);
    if (orig.root !== item.print_batch_id) await refreshJobAndBatch(client, orig.root);
  }

  await client.query(
    `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, category, module, action, entity_type, entity_id, branch_id, summary)
     VALUES ($1, $2, $3, 'device', 'tags', $4, 'asset', $5, $6, $7)`,
    [
      auth.companyId,
      auth.userId,
      device.id,
      replacedTagId ? 'tag.replaced' : 'tag.bound',
      d.assetId,
      asset.branch_id,
      `${replacedTagId ? 'Replaced' : 'Bound'} RFID tag ${d.epc} on ${asset.asset_code} via ${device.name}`,
    ],
  );

  // Tagging an asset proves it is physically here
  await recordSightings(client, { companyId: auth.companyId, userId: auth.userId }, {
    device,
    locationId: null,
    source: 'tagging',
    reads: [{ epc: d.epc }],
    recover: true,
  });

  return { tagId, assetCode: asset.asset_code, printBatchItemId: item?.id ?? null, plannedEpcMatched: item?.epc_planned ? item.epc_planned === d.epc : null };
}

export async function registerHandheldTagRoutes(app: FastifyInstance) {
  const pre = [requireHandheld, requirePermission('tag.bind_handheld')];

  app.get('/api/handheld/tagging-jobs', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        const jobs = await client.query<{
          id: string;
          job_code: string;
          print_batch_id: string | null;
          batch_code: string | null;
          scope_kind: string | null;
          scope_label: string | null;
          branch_id: string | null;
          branch_name: string | null;
          method: string;
          target_count: number;
          done_count: number;
          skipped_count: number;
          problem_count: number;
          status: string;
          due_date: string | null;
        }>(
          `SELECT j.id, j.job_code, j.print_batch_id, pb.batch_code, j.scope_kind,
                  COALESCE(j.scope_label, pb.scope_label, j.filter->>'scopeLabel') AS scope_label,
                  COALESCE(j.branch_id, pb.branch_id) AS branch_id, b.name AS branch_name,
                  j.method::text, j.target_count, j.done_count, j.skipped_count, j.problem_count,
                  j.status::text, j.due_date::text
             FROM app.tagging_jobs j
             LEFT JOIN app.print_batches pb ON pb.id = j.print_batch_id
             LEFT JOIN app.branches b ON b.id = COALESCE(j.branch_id, pb.branch_id)
            WHERE j.status IN ('open', 'in_progress')
              AND (j.assigned_device_id IS NULL OR j.assigned_device_id = $1)
              AND (j.assigned_user_id IS NULL OR j.assigned_user_id = $2)
              AND COALESCE(j.branch_id, pb.branch_id) = $3
            ORDER BY j.due_date NULLS LAST, j.created_at ASC
            LIMIT 50`,
          [device.id, auth.userId, device.branch_id],
        );
        const jobIds = jobs.rows.map((j) => j.id);
        const items = jobIds.length
          ? await client.query<{
              job_id: string;
              item_id: string | null;
              sequence: number;
              asset_id: string;
              asset_code: string;
              asset_name: string;
              epc_planned: string | null;
            }>(
              `SELECT ja.job_id, i.id AS item_id, ja.sequence, a.id AS asset_id, a.asset_code, a.name AS asset_name, i.epc_planned
                 FROM app.tagging_job_assets ja
                 JOIN app.assets a ON a.id = ja.asset_id
                 LEFT JOIN app.print_batch_items i ON i.id = ja.print_batch_item_id AND i.state = 'printed'
                WHERE ja.job_id = ANY($1::uuid[]) AND ja.state = 'pending'
                ORDER BY ja.sequence
                LIMIT 2000`,
              [jobIds],
            )
          : { rows: [] };
        return {
          device: { id: device.id, name: device.name },
          jobs: jobs.rows.map((j) => ({
            id: j.id,
            code: j.job_code,
            batchCode: j.batch_code,
            scopeKind: j.scope_kind,
            scopeLabel: j.scope_label,
            branchId: j.branch_id,
            branchName: j.branch_name,
            method: j.method,
            targetCount: j.target_count,
            doneCount: j.done_count,
            skippedCount: j.skipped_count,
            problemCount: j.problem_count,
            pendingCount: Math.max(0, j.target_count - j.done_count),
            status: j.status,
            dueDate: j.due_date,
            pending: items.rows
              .filter((i) => i.job_id === j.id)
              .map((i) => ({
                printBatchItemId: i.item_id,
                sequence: i.sequence,
                assetId: i.asset_id,
                assetCode: i.asset_code,
                assetName: i.asset_name,
                epcPlanned: i.epc_planned,
              })),
          })),
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/handheld/tags/bind', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = bindSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid bind request.' });
    const d = parsed.data;
    try {
      const out = await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        return onceOp(client, auth.companyId, d.clientOpId, 'tag_bind', async () => {
          const existing = (await client.query<{ epc: string }>(`SELECT upper(epc) AS epc FROM app.asset_tags WHERE asset_id = $1 AND state = 'active'`, [d.assetId])).rows[0];
          // Sending the same bind twice (a retry after a lost answer) is a success, not a conflict
          if (existing && existing.epc === d.epc) {
            await assetTagged(client, d.assetId, { userId: auth.userId, deviceId: device.id, epc: d.epc });
            return { alreadyBound: true };
          }
          if (existing) throw new HttpError(409, 'This asset already has an active tag. Use replace.');
          const holder = await holderOf(client, d.epc);
          if (holder && holder.assetId !== d.assetId) {
            throw new HttpError(409, `This EPC is already active on ${holder.code} (${holder.name}).`, {
              holder: { assetId: holder.assetId, code: holder.code, name: holder.name, place: holder.place },
            });
          }
          const bound = await bindTag(client, auth, device, d, null);
          await assetTagged(client, d.assetId, { userId: auth.userId, deviceId: device.id, epc: d.epc });
          let job = null;
          if (d.jobId) {
            const j = (await client.query<{ id: string }>(`SELECT id FROM app.tagging_jobs WHERE id = $1 OR client_job_id = $1 LIMIT 1`, [d.jobId])).rows[0];
            if (j) job = await recountJob(client, j.id);
          }
          return job ? { ...bound, job } : bound;
        });
      });
      if ((out as { alreadyBound?: boolean }).alreadyBound) return reply.status(200).send(out);
      return reply.status(201).send(out);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/handheld/tags/replace', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = replaceSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid replace request.' });
    try {
      const out = await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        const old = (
          await client.query<{ id: string; epc: string }>(
            `UPDATE app.asset_tags
                SET state = 'replaced', ended_at = now(), end_reason = $2, updated_by = $3
              WHERE asset_id = $1 AND state = 'active'
              RETURNING id, epc`,
            [parsed.data.assetId, parsed.data.reason, auth.userId],
          )
        ).rows[0];
        if (!old) throw new HttpError(409, 'This asset has no active tag to replace. Use bind.');
        if (old.epc === parsed.data.epc) throw new HttpError(409, 'The new EPC is the same as the current tag.');
        const res = await bindTag(client, auth, device, parsed.data, old.id);
        return { ...res, replacedEpc: old.epc };
      });
      return reply.status(201).send(out);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/handheld/tagging-jobs/:id/problem', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!UUID_RE.test(id)) return reply.status(400).send({ error: 'Invalid job ID.' });
    const parsed = problemSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Give a reason.' });
    const d = parsed.data;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        return onceOp(client, auth.companyId, d.clientOpId, d.skipped ? 'tag_skip' : 'tag_problem', async () => {
          const job = (
            await client.query<{ id: string; job_code: string }>(
              `SELECT id, job_code FROM app.tagging_jobs WHERE (id = $1 OR client_job_id = $1) AND status IN ('open', 'in_progress') LIMIT 1`,
              [id],
            )
          ).rows[0];
          if (!job) throw new HttpError(404, 'Open tagging job not found.');

          if (d.assetId) {
            const row = (
              await client.query<{ state: string }>(`SELECT state FROM app.tagging_job_assets WHERE job_id = $1 AND asset_id = $2`, [job.id, d.assetId])
            ).rows[0];
            if (row) {
              if (row.state !== 'done') {
                await client.query(
                  `UPDATE app.tagging_job_assets
                      SET state = $3, problem_kind = $4, reason = $5, note = $6, device_id = $7, done_by = $8, last_op_id = $9, updated_at = now()
                    WHERE job_id = $1 AND asset_id = $2`,
                  [job.id, d.assetId, d.skipped ? 'skipped' : 'problem', d.skipped ? null : (d.kind ?? 'other'), d.reason, d.note ?? null, device.id, auth.userId, d.clientOpId ?? null],
                );
              }
              const counts = await recountJob(client, job.id);
              await client.query(
                `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, category, module, action, entity_type, entity_id, summary)
                 VALUES ($1, $2, $3, 'device', 'tags', $4, 'tagging_job', $5, $6)`,
                [
                  auth.companyId, auth.userId, device.id,
                  d.skipped ? 'tagging_job.skipped' : 'tagging_job.problem',
                  job.id,
                  `${d.skipped ? 'Skipped' : 'Problem reported'} on ${job.job_code} via ${device.name}: ${d.reason}`,
                ],
              );
              return { ok: true, problemCount: counts?.problem ?? 0, skippedCount: counts?.skipped ?? 0 };
            }
          }

          const res = await client.query<{ job_code: string; problem_count: number; skipped_count: number }>(
            `UPDATE app.tagging_jobs
                SET problem_count = problem_count + CASE WHEN $2 THEN 0 ELSE 1 END,
                    skipped_count = skipped_count + CASE WHEN $2 THEN 1 ELSE 0 END,
                    status = CASE WHEN status = 'open' THEN 'in_progress'::app.tagging_job_status ELSE status END
              WHERE id = $1 AND status IN ('open', 'in_progress')
              RETURNING job_code, problem_count, skipped_count`,
            [job.id, d.skipped],
          );
          if (!res.rows[0]) throw new HttpError(404, 'Open tagging job not found.');
          await client.query(
            `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, category, module, action, entity_type, entity_id, summary)
             VALUES ($1, $2, $3, 'device', 'tags', $4, 'tagging_job', $5, $6)`,
            [
              auth.companyId, auth.userId, device.id,
              d.skipped ? 'tagging_job.skipped' : 'tagging_job.problem',
              job.id,
              `${d.skipped ? 'Skipped' : 'Problem reported'} on ${res.rows[0].job_code} via ${device.name}: ${d.reason}`,
            ],
          );
          return { ok: true, problemCount: res.rows[0].problem_count, skippedCount: res.rows[0].skipped_count };
        });
      });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
