import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import { requireHandheld } from '../middleware/handheld.js';
import { takeNumber } from '../lib/numbering.js';
import {
  MAX_JOB_ASSETS, SCOPE_KINDS, TaggingError, fillJobAssets, jobAssets, listScopes, onceOp, recountJob, scopeCount, scopeLabel, type ScopeKind,
} from '../lib/tagging.js';
import { HttpError, bindTag } from './handheld-tags.js';
import { withCtx } from './handheld-sync.js';

/**
 * M6 Tag assign on the handheld: what to tag (TA-01), the job and its frozen list, and what happened to each asset
 * (skipped, problem, back to pending), moving a tag from one asset to another, and who holds a tag.
 */

const UUID = z.string().uuid();
const EPC_RE = /^[0-9A-F]{8,64}$/;
const epc = z.string().trim().transform((s) => s.toUpperCase()).refine((s) => EPC_RE.test(s), 'EPC must be 8–64 hex characters.');
const METHODS = ['batch_confirm', 'scan_to_bind', 'guided_queue'] as const;
const PROBLEM_KINDS = ['already_used', 'wrong_type', 'weak_read', 'other_label', 'other'] as const;

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof HttpError || err instanceof TaggingError) return reply.status(err.statusCode).send({ error: err.message });
  const pg = err as { code?: string; constraint?: string };
  if (pg.code === '23505' && pg.constraint?.includes('epc')) return reply.status(409).send({ error: 'This tag is already active on another asset.' });
  throw err;
}

/** A job this handheld may work on: in the working branch, for this person or this handheld or nobody. By server id or the handheld's own id. */
export async function findJob(client: PoolClient, auth: AuthSessionContext, deviceId: string, branchId: string, id: string) {
  const j = (await client.query<{ id: string; job_code: string; status: string; branch_id: string | null; method: string; scope_label: string | null; print_batch_id: string | null }>(
    `SELECT j.id, j.job_code, j.status::text, j.branch_id, j.method::text, j.scope_label, j.print_batch_id FROM app.tagging_jobs j
      WHERE (j.id = $1 OR j.client_job_id = $1) AND (j.branch_id = $2 OR j.branch_id IS NULL)
        AND (j.assigned_user_id IS NULL OR j.assigned_user_id = $3) AND (j.assigned_device_id IS NULL OR j.assigned_device_id = $4)
      LIMIT 1`, [id, branchId, auth.userId, deviceId])).rows[0];
  if (!j) throw new HttpError(404, 'This tagging job is not open for you on this handheld.');
  return j;
}

async function jobReply(client: PoolClient, jobId: string) {
  const counts = await recountJob(client, jobId);
  const j = (await client.query(
    `SELECT j.id, j.job_code AS code, j.client_job_id AS "clientJobId", j.status::text AS status, j.method::text AS method, j.scope_kind AS "scopeKind", j.scope_label AS "scopeLabel",
            j.due_date::text AS "dueDate", pb.batch_code AS "batchCode", j.target_count AS "targetCount", j.done_count AS "doneCount", j.skipped_count AS "skippedCount", j.problem_count AS "problemCount"
       FROM app.tagging_jobs j LEFT JOIN app.print_batches pb ON pb.id = j.print_batch_id WHERE j.id = $1`, [jobId])).rows[0];
  return { job: { ...j, status: counts?.status ?? j.status }, assets: await jobAssets(client, jobId) };
}

export async function registerHandheldTaggingRoutes(app: FastifyInstance) {
  const pre = [requireHandheld, requirePermission('tag.bind_handheld')];

  // ---- TA-01: the choices of one kind, and the count of one choice ------------------------------------------
  app.get('/api/handheld/tagging/scopes', { preHandler: pre }, async (request, reply) => {
    const q = z.object({ kind: z.enum(SCOPE_KINDS as [ScopeKind, ...ScopeKind[]]) }).safeParse(request.query ?? {});
    if (!q.success) return reply.status(400).send({ error: 'Choose location, category, sub_category or print_batch.' });
    try {
      return await withCtx(request, async ({ client, branchId }) => ({ kind: q.data.kind, options: await listScopes(client, branchId, q.data.kind) }));
    } catch (err) { return fail(reply, err); }
  });

  app.get('/api/handheld/tagging/count', { preHandler: pre }, async (request, reply) => {
    const q = z.object({ kind: z.enum(SCOPE_KINDS as [ScopeKind, ...ScopeKind[]]), id: UUID }).safeParse(request.query ?? {});
    if (!q.success) return reply.status(400).send({ error: 'Choose what to tag.' });
    try {
      return await withCtx(request, async ({ client, branchId }) => scopeCount(client, branchId, q.data.kind, q.data.id));
    } catch (err) { return fail(reply, err); }
  });

  // ---- A job made on the handheld for this person, with its frozen list -------------------------------------
  const createSchema = z.object({
    clientJobId: UUID,
    scope: z.object({ kind: z.enum(SCOPE_KINDS as [ScopeKind, ...ScopeKind[]]), id: UUID }),
    method: z.enum(METHODS).default('guided_queue'),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  });
  app.post('/api/handheld/tagging-jobs', { preHandler: pre }, async (request, reply) => {
    const parsed = createSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid tagging job.' });
    const d = parsed.data;
    try {
      const out = await withCtx(request, async ({ client, auth, device, branchId }) => {
        const existing = (await client.query<{ id: string }>(`SELECT id FROM app.tagging_jobs WHERE client_job_id = $1`, [d.clientJobId])).rows[0];
        if (existing) return { created: false, ...(await jobReply(client, existing.id)) };
        const count = await scopeCount(client, branchId, d.scope.kind, d.scope.id);
        if (count.need === 0) throw new HttpError(400, 'Nothing to tag here: every asset already has a tag.');
        if (count.need > MAX_JOB_ASSETS) throw new HttpError(400, `${count.need.toLocaleString('en-US')} assets is too many for one job (at most ${MAX_JOB_ASSETS.toLocaleString('en-US')}). Choose a smaller place or a category.`);
        const code = await takeNumber(client, 'tagging_job', 'TJ-', branchId);
        const label = await scopeLabel(client, d.scope.kind, d.scope.id);
        const job = (await client.query<{ id: string }>(
          `INSERT INTO app.tagging_jobs (company_id, job_code, branch_id, scope_kind, scope_label, location_id, print_batch_id, filter, method, target_count, due_date, status,
                                         assigned_user_id, assigned_device_id, client_job_id, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::app.tag_bind_method, $10, $11, 'open', $12, $13, $14, $12, $12) RETURNING id`,
          [auth.companyId, code, branchId, d.scope.kind, label, d.scope.kind === 'location' ? d.scope.id : null, d.scope.kind === 'print_batch' ? d.scope.id : null,
            JSON.stringify({ branch: branchId, scope: d.scope, scopeLabel: label, from: 'handheld' }), d.method, count.need, d.dueDate ?? null, auth.userId, device.id, d.clientJobId],
        )).rows[0]!;
        await fillJobAssets(client, job.id, { kind: d.scope.kind, id: d.scope.id, branchId });
        await client.query(
          `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, category, module, action, entity_type, entity_id, branch_id, summary)
           VALUES ($1, $2, $3, 'device', 'tags', 'tagging_job.created', 'tagging_job', $4, $5, $6)`,
          [auth.companyId, auth.userId, device.id, job.id, branchId, `Started tagging job ${code} for ${count.need.toLocaleString('en-US')} assets (${label}) on ${device.name}`],
        );
        return { created: true, ...(await jobReply(client, job.id)) };
      });
      return reply.status(out.created ? 201 : 200).send(out);
    } catch (err) { return fail(reply, err); }
  });

  app.get('/api/handheld/tagging-jobs/:id/assets', { preHandler: pre }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID.safeParse(id).success) return reply.status(400).send({ error: 'Invalid job.' });
    try {
      return await withCtx(request, async ({ client, auth, device, branchId }) => jobReply(client, (await findJob(client, auth, device.id, branchId, id)).id));
    } catch (err) { return fail(reply, err); }
  });

  // ---- What happened to one asset: skipped, a problem, or back to "to tag" ---------------------------------
  const markSchema = z.object({
    kind: z.enum(PROBLEM_KINDS).optional(),
    reason: z.string().trim().min(1).max(200).optional(),
    note: z.string().trim().max(500).optional(),
    clientOpId: UUID.optional(),
  });
  for (const action of ['skip', 'problem', 'reset'] as const) {
    app.post(`/api/handheld/tagging-jobs/:id/assets/:assetId/${action}`, { preHandler: pre }, async (request, reply) => {
      const { id, assetId } = request.params as { id: string; assetId: string };
      if (!UUID.safeParse(id).success || !UUID.safeParse(assetId).success) return reply.status(400).send({ error: 'Invalid job or asset.' });
      const parsed = markSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' });
      const d = parsed.data;
      if (action === 'skip' && !d.reason) return reply.status(400).send({ error: 'Say why this asset is skipped.' });
      if (action === 'problem' && !d.kind) return reply.status(400).send({ error: 'Say what the problem is.' });
      try {
        return await withCtx(request, async ({ client, auth, device, branchId }) => {
          const job = await findJob(client, auth, device.id, branchId, id);
          return onceOp(client, auth.companyId, d.clientOpId, `tag_${action}`, async () => {
            if (!['open', 'in_progress'].includes(job.status)) throw new HttpError(409, `Job ${job.job_code} is ${job.status.replace(/_/g, ' ')}.`);
            const row = (await client.query<{ state: string }>(`SELECT state FROM app.tagging_job_assets WHERE job_id = $1 AND asset_id = $2`, [job.id, assetId])).rows[0];
            if (!row) throw new HttpError(404, 'This asset is not in the job.');
            // A tagged asset stays done: a late skip from another handheld does not undo a bind
            if (row.state !== 'done') {
              await client.query(
                `UPDATE app.tagging_job_assets SET state = $3, problem_kind = $4, reason = $5, note = $6, device_id = $7, done_by = $8, last_op_id = $9, updated_at = now() WHERE job_id = $1 AND asset_id = $2`,
                [job.id, assetId, action === 'reset' ? 'pending' : action === 'skip' ? 'skipped' : 'problem', action === 'problem' ? d.kind : null,
                  action === 'reset' ? null : d.reason ?? null, action === 'reset' ? null : d.note ?? null, device.id, auth.userId, d.clientOpId ?? null],
              );
              if (action !== 'reset') {
                const code = (await client.query<{ asset_code: string }>(`SELECT asset_code FROM app.assets WHERE id = $1`, [assetId])).rows[0]?.asset_code ?? 'asset';
                await client.query(
                  `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, category, module, action, entity_type, entity_id, branch_id, summary)
                   VALUES ($1, $2, $3, 'device', 'tags', $4, 'tagging_job', $5, $6, $7)`,
                  [auth.companyId, auth.userId, device.id, action === 'skip' ? 'tagging_job.skipped' : 'tagging_job.problem', job.id, branchId,
                    `${action === 'skip' ? 'Skipped' : 'Tag problem on'} ${code} in ${job.job_code} via ${device.name}: ${d.reason ?? d.kind}`],
                );
              }
            }
            const counts = await recountJob(client, job.id);
            return { ok: true, state: row.state === 'done' ? 'done' : action === 'reset' ? 'pending' : action === 'skip' ? 'skipped' : 'problem', job: counts };
          });
        });
      } catch (err) { return fail(reply, err); }
    });
  }

  app.post('/api/handheld/tagging-jobs/:id/finish', { preHandler: pre }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID.safeParse(id).success) return reply.status(400).send({ error: 'Invalid job.' });
    try {
      return await withCtx(request, async ({ client, auth, device, branchId }) => {
        const job = await findJob(client, auth, device.id, branchId, id);
        await client.query(`UPDATE app.tagging_jobs SET finished_at = now(), updated_by = $2 WHERE id = $1`, [job.id, auth.userId]);
        const counts = await recountJob(client, job.id);
        await client.query(
          `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, category, module, action, entity_type, entity_id, branch_id, summary)
           VALUES ($1, $2, $3, 'device', 'tags', 'tagging_job.finished', 'tagging_job', $4, $5, $6)`,
          [auth.companyId, auth.userId, device.id, job.id, branchId, `Tagging run on ${job.job_code} ended on ${device.name}: ${counts?.done ?? 0} of ${counts?.target ?? 0} tagged, ${counts?.skipped ?? 0} skipped, ${counts?.problem ?? 0} problems`],
        );
        return { ok: true, job: counts };
      });
    } catch (err) { return fail(reply, err); }
  });

  // ---- Who holds a tag (TA-04 "Already used") ---------------------------------------------------------------
  app.get('/api/handheld/tags/lookup', { preHandler: pre }, async (request, reply) => {
    const q = z.object({ epc }).safeParse(request.query ?? {});
    if (!q.success) return reply.status(400).send({ error: 'Give a tag number (EPC).' });
    try {
      return await withCtx(request, async ({ client }) => ({ epc: q.data.epc, holder: await holderOf(client, q.data.epc) }));
    } catch (err) { return fail(reply, err); }
  });

  // ---- Move a tag from the asset that has it to another (TA-04 "Move this tag to …") -------------------------
  const moveSchema = z.object({ epc, toAssetId: UUID, reason: z.string().trim().min(2).max(200).default('Tag moved during tagging'), jobId: UUID.optional(), clientOpId: UUID.optional() });
  app.post('/api/handheld/tags/move', { preHandler: pre }, async (request, reply) => {
    const parsed = moveSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid move.' });
    const d = parsed.data;
    try {
      const out = await withCtx(request, async ({ client, auth, device }) => onceOp(client, auth.companyId, d.clientOpId, 'tag_move', async () => {
        const holder = await holderOf(client, d.epc);
        if (!holder) throw new HttpError(409, 'No asset has this tag now. Bind it instead.');
        if (holder.assetId === d.toAssetId) return { ok: true, already: true, fromAssetId: holder.assetId };
        if (!auth.scopeAll && !auth.branchIds.includes(holder.branchId)) throw new HttpError(403, `${holder.code} is outside your branches, so its tag cannot be moved from here.`);
        const to = (await client.query<{ asset_code: string; is_active: boolean }>(`SELECT asset_code, is_active FROM app.assets WHERE id = $1`, [d.toAssetId])).rows[0];
        if (!to?.is_active) throw new HttpError(404, 'Asset not found in your scope.');
        if ((await client.query(`SELECT 1 FROM app.asset_tags WHERE asset_id = $1 AND state = 'active'`, [d.toAssetId])).rowCount) throw new HttpError(409, `${to.asset_code} already has a tag. Use Replace tag.`);
        await client.query(`UPDATE app.asset_tags SET state = 'replaced', ended_at = now(), end_reason = $2, updated_by = $3 WHERE id = $1`, [holder.tagId, `Moved to ${to.asset_code}: ${d.reason}`.slice(0, 200), auth.userId]);
        await client.query(`UPDATE app.assets SET tag_state = 'not_tagged', current_epc = NULL WHERE id = $1`, [holder.assetId]);
        await client.query(
          `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id) VALUES ($1, $2, 'tag_replaced', $3::jsonb, $4, $5)`,
          [auth.companyId, holder.assetId, JSON.stringify({ epc: d.epc, movedTo: to.asset_code, reason: d.reason, device: device.name }), auth.userId, device.id],
        );
        // The asset that lost its tag needs one again in any open job that holds it
        const jobs = (await client.query<{ job_id: string }>(
          `UPDATE app.tagging_job_assets ja SET state = 'pending', epc = NULL, done_at = NULL, updated_at = now() FROM app.tagging_jobs j
            WHERE ja.asset_id = $1 AND j.id = ja.job_id AND j.status IN ('open', 'in_progress', 'completed') AND ja.state = 'done' RETURNING ja.job_id`, [holder.assetId])).rows;
        for (const j of jobs) {
          await client.query(`UPDATE app.tagging_jobs SET status = 'in_progress' WHERE id = $1 AND status = 'completed'`, [j.job_id]);
          await recountJob(client, j.job_id);
        }
        const res = await bindTag(client, auth, device, { assetId: d.toAssetId, epc: d.epc, method: 'scan_to_bind', locked: false }, null);
        const { assetTagged } = await import('../lib/tagging.js');
        await assetTagged(client, d.toAssetId, { userId: auth.userId, deviceId: device.id, epc: d.epc });
        return { ok: true, fromAssetId: holder.assetId, fromCode: holder.code, toCode: res.assetCode, tagId: res.tagId };
      }));
      return reply.status(201).send(out);
    } catch (err) { return fail(reply, err); }
  });
}

export async function holderOf(client: PoolClient, epcValue: string) {
  const r = (await client.query<{ tag_id: string; asset_id: string; asset_code: string; name: string; branch_id: string; place: string | null }>(
    `SELECT t.id AS tag_id, a.id AS asset_id, a.asset_code, a.name, a.branch_id, concat_ws(' · ', p.name, l.name) AS place
       FROM app.asset_tags t JOIN app.assets a ON a.id = t.asset_id
       LEFT JOIN app.locations l ON l.id = a.location_id LEFT JOIN app.locations p ON p.id = l.parent_id
      WHERE upper(t.epc) = $1 AND t.state = 'active' LIMIT 1`, [epcValue.toUpperCase()])).rows[0];
  return r ? { tagId: r.tag_id, assetId: r.asset_id, code: r.asset_code, name: r.name, branchId: r.branch_id, place: r.place || null } : null;
}
