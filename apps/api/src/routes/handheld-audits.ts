import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import { requireHandheld } from '../middleware/handheld.js';
import { HttpError, requireDevice } from './handheld-tags.js';
import { chosenBranch } from './handheld-branches.js';
import {
  AuditHttpError,
  expectedCountFor,
  maybeAutoApprove,
  nextNumber,
  recomputeSessionCounts,
  todayIso,
  addDays,
} from '../lib/audit-engine.js';
import { noticeAuditSubmitted } from '../lib/event-notices.js';
import { readStoredFile } from '../lib/files.js';
import { elevated, getMissingSettings, recordSightings } from '../lib/missing-engine.js';

/**
 * Handheld-only audit counting API (Chainway app). The web admin never counts.
 * Flow: start → reads (batches) → finish (final report, On hold) → resolve each item → confirm → Submitted.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EPC_RE = /^[0-9A-F]{8,64}$/;

function tenant(auth: AuthSessionContext) {
  return { companyId: auth.companyId, userId: auth.userId, scopeAll: auth.scopeAll, scopePaths: auth.scopePaths };
}
function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof HttpError || err instanceof AuditHttpError) return reply.status(err.statusCode).send({ error: err.message });
  const pg = err as { code?: string; constraint?: string; message?: string };
  if (pg.code === '23514') {
    if (pg.constraint?.startsWith('chk_audit_results')) return reply.status(400).send({ error: 'That action is not allowed for this kind of result.' });
    return reply.status(409).send({ error: pg.message ?? 'Audit rule violated.' });
  }
  if (pg.code === '42501') return reply.status(403).send({ error: 'Outside your permitted branch scope.' });
  throw err;
}

const startSchema = z.object({
  taskId: z.string().uuid().optional(),
  locationId: z.string().uuid().optional(),
  clientSessionId: z.string().uuid(),
  powerDbm: z.number().int().min(5).max(30).optional(),
  readMode: z.enum(['continuous', 'single']).optional().default('continuous'),
  locationChosenBy: z.enum(['list', 'search', 'location_tag_scan', 'qr_scan']).optional().default('list'),
  appVersion: z.string().max(40).optional(),
  /** When the counter really began, for an audit uploaded later from a handheld that was offline. */
  startedAt: z.string().datetime({ offset: true }).optional(),
});

const readsSchema = z.object({
  reads: z
    .array(
      z.object({
        epc: z.string().trim().transform((s) => s.toUpperCase()),
        tid: z.string().max(64).optional(),
        rssi: z.number().int().min(-127).max(20).optional(),
        readCount: z.number().int().min(1).max(100000).optional().default(1),
        antenna: z.number().int().min(0).max(16).optional(),
        seenAt: z.string().datetime().optional(),
        /** The asset's barcode or QR, when its tag did not answer and the counter read the label instead (A-03). */
        barcode: z.string().trim().min(1).max(120).optional(),
      }),
    )
    .min(1)
    .max(5000),
});

const resolveSchema = z.object({
  items: z
    .array(
      z.object({
        resultId: z.string().uuid(),
        action: z.enum(['confirmed_missing', 'linked_existing_asset', 'created_new_asset', 'marked_found', 'marked_misplaced', 'department_changed', 'flagged_to_return', 'reported', 'ignored', 'tag_assigned', 'tag_changed', 'seen_no_tag', 'not_here']),
        linkedAssetId: z.string().uuid().optional(),
        actionLocationId: z.string().uuid().optional(),
        note: z.string().trim().max(500).optional(),
      }),
    )
    .max(20000)
    .optional(),
  bulk: z
    .object({
      result: z.enum(['missing', 'unknown', 'misplaced', 'found_from_lost', 'not_tagged']),
      action: z.enum(['confirmed_missing', 'marked_found', 'marked_misplaced', 'department_changed', 'flagged_to_return', 'reported', 'ignored', 'seen_no_tag', 'not_here']),
    })
    .optional(),
});

async function loadSession(client: import('pg').PoolClient, id: string, userId: string) {
  const s = (
    await client.query<{ id: string; status: string; started_by: string; location_id: string; location_path: string; audit_task_id: string | null; device_id: string; started_at: Date; pending_action_count: number; session_code: string }>(
      `SELECT id, status::text, started_by, location_id, location_path::text, audit_task_id, device_id, started_at, pending_action_count, session_code
         FROM app.scan_sessions WHERE id = $1 AND purpose = 'audit'`,
      [id],
    )
  ).rows[0];
  if (!s) throw new HttpError(404, 'Audit session not found.');
  if (s.started_by !== userId) throw new HttpError(403, 'Only the counter who started this session can change it.');
  return s;
}

export async function registerHandheldAuditRoutes(app: FastifyInstance) {
  const pre = [requireHandheld, requirePermission('audit.execute_handheld')];

  app.get('/api/handheld/audit-tasks', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        const today = await todayIso(client);
        const rows = (
          await client.query<{ id: string; location_id: string; location_name: string; due_date: string; status: string; expected_count: number; plan_name: string | null; latest_session_id: string | null }>(
            `SELECT t.id, l.id AS location_id, l.name AS location_name, t.due_date::text, t.status::text, t.expected_count, p.name AS plan_name, t.latest_session_id
               FROM app.audit_tasks t
               JOIN app.locations l ON l.id = t.location_id
               LEFT JOIN app.audit_plans p ON p.id = t.plan_id
              WHERE t.status IN ('not_started', 'in_progress', 'on_hold')
                AND t.due_date <= $1::date
                AND l.branch_id = $2
                AND (t.assigned_user_id IS NULL OR t.assigned_user_id = $3)
                AND (t.assigned_device_id IS NULL OR t.assigned_device_id = $4)
              ORDER BY t.due_date, l.path
              LIMIT 200`,
            [addDays(today, 7), chosenBranch(request, auth, device.branch_id), auth.userId, device.id],
          )
        ).rows;
        return {
          device: { id: device.id, name: device.name },
          tasks: rows.map((r) => ({
            id: r.id,
            locationId: r.location_id,
            locationName: r.location_name,
            dueDate: r.due_date,
            status: r.status,
            expected: r.expected_count,
            planName: r.plan_name,
            sessionId: r.latest_session_id,
            overdue: r.due_date < today,
          })),
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/api/handheld/audit-tasks/:id/expected', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const qs = request.query as { page?: string; pageSize?: string };
    if (!UUID_RE.test(id)) return reply.status(400).send({ error: 'Invalid task.' });
    const page = Math.max(1, Number(qs.page) || 1);
    const pageSize = Math.min(5000, Math.max(100, Number(qs.pageSize) || 1000));
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        await requireDevice(client, auth, request);
        const t = (await client.query<{ location_path: string }>(`SELECT location_path::text FROM app.audit_tasks WHERE id = $1`, [id])).rows[0];
        if (!t) throw new HttpError(404, 'Task not found.');
        const rows = (
          await client.query<{ id: string; asset_code: string; name: string; current_epc: string | null; status: string }>(
            `SELECT id, asset_code, name, current_epc, status FROM app.assets
              WHERE is_active = true AND status NOT IN ('disposed', 'reverted', 'in_transit') AND location_path <@ $1::ltree
              ORDER BY asset_code LIMIT $2 OFFSET $3`,
            [t.location_path, pageSize, (page - 1) * pageSize],
          )
        ).rows;
        return { page, pageSize, items: rows.map((r) => ({ assetId: r.id, assetCode: r.asset_code, name: r.name, epc: r.current_epc, status: r.status })) };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- A task's attachment, for T-02 (only for tasks this handheld can see) ----
  app.get('/api/handheld/audit-tasks/:id/files/:fileId', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const p = z.object({ id: z.string().uuid(), fileId: z.string().uuid() }).safeParse(request.params);
    if (!p.success) return reply.status(400).send({ error: 'Invalid file.' });
    try {
      const out = await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        const ok = (await client.query(
          `SELECT 1 FROM app.audit_task_files f JOIN app.audit_tasks t ON t.id = f.task_id JOIN app.files x ON x.id = f.file_id
            WHERE f.task_id = $1 AND f.file_id = $2 AND x.scanned_status <> 'infected'
              AND (t.assigned_user_id IS NULL OR t.assigned_user_id = $3) AND (t.assigned_device_id IS NULL OR t.assigned_device_id = $4)`,
          [p.data.id, p.data.fileId, auth.userId, device.id],
        )).rowCount;
        if (!ok) throw new HttpError(404, 'That file is not available.');
        return readStoredFile(client, p.data.fileId);
      });
      return reply.header('content-type', out.mime).header('cache-control', 'private, max-age=3600').send(out.data);
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- My audits: sessions this person started in the last N days, on any handheld (A-07) ----
  app.get('/api/handheld/audit-sessions', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const q = z.object({ mine: z.string().optional(), days: z.coerce.number().int().min(1).max(365).default(90) }).safeParse(request.query ?? {});
    if (!q.success || q.data.mine !== '1') return reply.status(400).send({ error: 'Only your own audits can be listed here (mine=1).' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        const rows = (await client.query<{
          id: string; session_code: string; status: string; task_id: string | null; task_code: string | null; task_status: string | null; location_id: string; location_name: string; location_path: string;
          started_at: string; finished_at: string | null; submitted_at: string | null; reviewed_at: string | null; expected_count: number; found_count: number; found_from_lost_count: number | null;
          missing_count: number; found_pct: string | null; review_comment: string | null; reviewer_name: string | null; device_id: string; device_name: string | null;
        }>(
          `SELECT s.id, s.session_code, s.status::text AS status, s.audit_task_id AS task_id, t.task_code, t.status::text AS task_status, s.location_id, l.name AS location_name, l.path::text AS location_path,
                  s.started_at, s.finished_at, s.submitted_at, s.reviewed_at, s.expected_count, s.found_count, s.found_from_lost_count, s.missing_count, s.found_pct::text AS found_pct,
                  s.review_comment, r.full_name AS reviewer_name, s.device_id, d.name AS device_name
             FROM app.scan_sessions s
             JOIN app.locations l ON l.id = s.location_id
             LEFT JOIN app.audit_tasks t ON t.id = s.audit_task_id
             LEFT JOIN app.users r ON r.id = s.reviewed_by
             LEFT JOIN app.devices d ON d.id = s.device_id
            WHERE s.purpose = 'audit' AND s.started_by = $1 AND s.status <> 'abandoned' AND s.started_at > now() - make_interval(days => $2)
            ORDER BY COALESCE(s.submitted_at, s.started_at) DESC LIMIT 300`,
          [auth.userId, q.data.days],
        )).rows;
        return {
          serverTime: new Date().toISOString(),
          sessions: rows.map((r) => ({
            id: r.id, code: r.session_code, status: r.status, taskId: r.task_id, taskCode: r.task_code, taskStatus: r.task_status,
            locationId: r.location_id, locationName: r.location_name, locationPath: r.location_path,
            startedAt: r.started_at, finishedAt: r.finished_at, submittedAt: r.submitted_at, reviewedAt: r.reviewed_at,
            expected: r.expected_count, found: r.found_count + (r.found_from_lost_count ?? 0), missing: r.missing_count, foundPct: r.found_pct === null ? null : Number(r.found_pct),
            comment: r.review_comment, reviewer: r.reviewer_name, onThisDevice: r.device_id === device.id, deviceName: r.device_name,
            canReAudit: r.status === 'rejected' && r.task_status === 're_audit',
          })),
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Start (idempotent by clientSessionId) ----
  app.post('/api/handheld/audit-sessions', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const parsed = startSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid start request.' });
    const d = parsed.data;
    try {
      const out = await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        const existing = (
          await client.query<{ id: string; session_code: string; status: string; expected_count: number }>(
            `SELECT id, session_code, status::text, expected_count FROM app.scan_sessions WHERE client_session_id = $1`,
            [d.clientSessionId],
          )
        ).rows[0];
        if (existing) return { id: existing.id, code: existing.session_code, status: existing.status, expected: existing.expected_count, resumed: true };

        let locationId = d.locationId ?? null;
        if (d.taskId) {
          const t = (await client.query<{ location_id: string; status: string }>(`SELECT location_id, status::text FROM app.audit_tasks WHERE id = $1`, [d.taskId])).rows[0];
          if (!t) throw new HttpError(404, 'Task not found.');
          if (!['not_started', 'in_progress', 're_audit'].includes(t.status)) throw new HttpError(409, `This task is ${t.status.replace(/_/g, ' ')} and cannot be counted now.`);
          const open = (
            await client.query<{ id: string }>(
              `SELECT id FROM app.scan_sessions WHERE audit_task_id = $1 AND status IN ('scanning', 'paused', 'finished', 'on_hold')`,
              [d.taskId],
            )
          ).rows[0];
          if (open) throw new HttpError(409, 'This task already has an open session on a handheld.');
          locationId = t.location_id;
        }
        if (!locationId) throw new HttpError(400, 'Choose a task or a location.');
        const expected = await expectedCountFor(client, locationId);
        const code = await nextNumber(client, 'audit_session', 'AUD-');
        const s = (
          await client.query<{ id: string }>(
            `INSERT INTO app.scan_sessions (
               company_id, session_code, purpose, audit_task_id, location_id, location_path, location_chosen_by, started_by, device_id,
               rfid_power_dbm, read_mode, status, started_at, expected_count, client_session_id, app_version, created_by, updated_by
             )
             SELECT $1, $2, 'audit', $3, l.id, l.path, $5, $6, $7, $8, $9, 'scanning', LEAST(now(), COALESCE($13::timestamptz, now())), $10, $11, $12, $6, $6
               FROM app.locations l WHERE l.id = $4
             RETURNING id`,
            [auth.companyId, code, d.taskId ?? null, locationId, d.locationChosenBy, auth.userId, device.id, d.powerDbm ?? null, d.readMode, expected, d.clientSessionId, d.appVersion ?? null, d.startedAt ?? null],
          )
        ).rows[0];
        if (d.taskId) {
          await client.query(
            `UPDATE app.audit_tasks SET status = 'in_progress', started_at = COALESCE(started_at, now()), latest_session_id = $2, expected_count = $3, progress_pct = 0,
                    assigned_device_id = COALESCE(assigned_device_id, $4), assigned_user_id = COALESCE(assigned_user_id, $5)
              WHERE id = $1`,
            [d.taskId, s.id, expected, device.id, auth.userId],
          );
        }
        await client.query(
          `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, category, module, action, entity_type, entity_id, summary)
           VALUES ($1, $2, $3, 'device', 'audits', 'audit.started', 'scan_session', $4, $5)`,
          [auth.companyId, auth.userId, device.id, s.id, `Started audit ${code} on ${device.name} (${expected} expected)`],
        );
        return { id: s.id, code, status: 'scanning', expected, resumed: false };
      });
      return reply.status(201).send(out);
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Reads (classified on the server) ----
  app.post('/api/handheld/audit-sessions/:id/reads', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!UUID_RE.test(id)) return reply.status(400).send({ error: 'Invalid session.' });
    const parsed = readsSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid reads.' });
    const reads = parsed.data.reads.filter((r) => EPC_RE.test(r.epc));
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        const s = await loadSession(client, id, auth.userId);
        if (!['scanning', 'paused'].includes(s.status)) throw new HttpError(409, `Session is ${s.status}; reads are closed.`);
        if (s.status === 'paused') await client.query(`UPDATE app.scan_sessions SET status = 'scanning' WHERE id = $1`, [id]);
        // Merge duplicates in the batch
        const merged = new Map<string, { epc: string; tid?: string; rssi?: number; readCount: number; antenna?: number; seenAt: string; barcode?: string }>();
        for (const r of reads) {
          const cur = merged.get(r.epc);
          const seenAt = r.seenAt ?? new Date().toISOString();
          if (cur) {
            cur.readCount += r.readCount;
            if (r.rssi !== undefined && (cur.rssi === undefined || r.rssi > cur.rssi)) cur.rssi = r.rssi;
            if (r.barcode && !cur.barcode) cur.barcode = r.barcode;
          } else merged.set(r.epc, { epc: r.epc, tid: r.tid, rssi: r.rssi, readCount: r.readCount, antenna: r.antenna, seenAt, barcode: r.barcode });
        }
        const list = Array.from(merged.values());
        const epcs = list.map((r) => r.epc);
        // Matched across all branches: an asset from elsewhere must not look like an unknown tag
        const locTags = new Map(
          (await elevated(client, () => client.query<{ id: string; epc: string }>(`SELECT id, upper(location_tag_epc) AS epc FROM app.locations WHERE upper(location_tag_epc) = ANY($1::text[])`, [epcs]))).rows.map((r) => [r.epc, r.id]),
        );
        const assets = new Map(
          (
            await elevated(client, () => client.query<{ epc: string; asset_id: string; location_id: string; in_scope: boolean; lost: boolean; book_value: string | null }>(
              `SELECT t.epc, a.id AS asset_id, a.location_id, (a.location_path <@ $2::ltree) AS in_scope,
                      (a.status = 'missing' OR EXISTS (SELECT 1 FROM app.missing_cases mc WHERE mc.asset_id = a.id AND mc.status IN ('missing', 'watching', 'write_off_requested'))) AS lost,
                      a.book_value::text
                 FROM app.asset_tags t JOIN app.assets a ON a.id = t.asset_id
                WHERE t.state = 'active' AND t.epc = ANY($1::text[]) AND a.is_active = true`,
              [epcs, s.location_path],
            ))
          ).rows.map((r) => [r.epc, r]),
        );
        let locationTagReads = 0;
        let totalReads = 0;
        const counts = { found: 0, misplaced: 0, unknown: 0, found_from_lost: 0 };
        for (const r of list) {
          totalReads += r.readCount;
          const locTag = locTags.get(r.epc);
          const asset = assets.get(r.epc);
          let cls: 'found' | 'misplaced' | 'unknown' | 'found_from_lost' | 'location_tag';
          if (locTag) cls = 'location_tag';
          else if (asset) cls = asset.lost ? 'found_from_lost' : asset.in_scope ? 'found' : 'misplaced';
          else cls = 'unknown';
          await client.query(
            `INSERT INTO app.scan_reads (company_id, session_id, epc, tid, asset_id, location_tag_id, classification, rssi_best, read_count, antenna, first_seen_at, last_seen_at, device_id, barcode_value)
             VALUES ($1, $2, $3, $4, $5, $6, $7::app.read_classification, $8, $9, $10, $11, $11, $12, $13)
             ON CONFLICT DO NOTHING`,
            [auth.companyId, id, r.epc, r.tid ?? null, asset?.asset_id ?? null, locTag ?? null, cls, r.rssi ?? null, r.readCount, r.antenna ?? null, r.seenAt, device.id, r.barcode ?? null],
          );
          if (cls === 'location_tag') {
            locationTagReads += 1;
            continue;
          }
          counts[cls] += 1;
          if (asset) {
            await client.query(
              `INSERT INTO app.audit_results (company_id, session_id, asset_id, epc, result, home_location_id, book_value, read_count, rssi_best, seen_at, created_by, updated_by)
               VALUES ($1, $2, $3, $4, $5::app.audit_result, $6, $7, $8, $9, $10, $11, $11)
               ON CONFLICT (session_id, asset_id) WHERE asset_id IS NOT NULL
               DO UPDATE SET read_count = GREATEST(COALESCE(app.audit_results.read_count, 0), EXCLUDED.read_count),
                             rssi_best = GREATEST(app.audit_results.rssi_best, EXCLUDED.rssi_best)`,
              [auth.companyId, id, asset.asset_id, r.epc, cls, cls === 'misplaced' ? asset.location_id : null, asset.book_value, r.readCount, r.rssi ?? null, r.seenAt, auth.userId],
            );
          } else {
            await client.query(
              `INSERT INTO app.audit_results (company_id, session_id, epc, result, read_count, rssi_best, seen_at, created_by, updated_by)
               VALUES ($1, $2, $3, 'unknown', $4, $5, $6, $7, $7)
               ON CONFLICT (session_id, epc) WHERE asset_id IS NULL
               DO UPDATE SET read_count = GREATEST(COALESCE(app.audit_results.read_count, 0), EXCLUDED.read_count)`,
              [auth.companyId, id, r.epc, r.readCount, r.rssi ?? null, r.seenAt, auth.userId],
            );
            await client.query(
              `INSERT INTO app.unknown_tags (company_id, epc, tid, first_seen_at, last_seen_at, last_location_id, seen_count, reported_by, created_by, updated_by)
               VALUES ($1, $2, $3, $4, $4, $5, 1, $6, $6, $6)
               ON CONFLICT (company_id, epc) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at, last_location_id = EXCLUDED.last_location_id,
                                                           seen_count = app.unknown_tags.seen_count + (CASE WHEN app.unknown_tags.last_seen_at = EXCLUDED.last_seen_at THEN 0 ELSE 1 END)`,
              [auth.companyId, r.epc, r.tid ?? null, r.seenAt, s.location_id, auth.userId],
            );
          }
        }
        await client.query(
          `UPDATE app.scan_sessions
              SET total_reads = total_reads + $2,
                  location_tag_count = location_tag_count + $3,
                  tags_read_count = (SELECT count(*)::int FROM app.audit_results WHERE session_id = $1) + location_tag_count + $3
            WHERE id = $1`,
          [id, totalReads, locationTagReads],
        );
        await recomputeSessionCounts(client, id);
        // After classification, so a recovered asset still shows as "found from lost" in this session
        const settings = await getMissingSettings(client);
        const sightings = await recordSightings(client, { companyId: auth.companyId, userId: auth.userId, ip: request.ip }, {
          device,
          locationId: s.location_id,
          sessionId: id,
          source: 'audit',
          reads: list.filter((r) => !locTags.has(r.epc)),
          recover: settings.autoRecoverFromAudit,
        });
        await client.query(`UPDATE app.devices SET last_sync_at = now() WHERE id = $1`, [device.id]);
        const now = (
          await client.query<{ found_count: number; expected_count: number; found_pct: string; misplaced_count: number; unknown_count: number; found_from_lost_count: number }>(
            `SELECT found_count, expected_count, found_pct::text, misplaced_count, unknown_count, found_from_lost_count FROM app.scan_sessions WHERE id = $1`,
            [id],
          )
        ).rows[0];
        return {
          accepted: list.length,
          batch: { ...counts, locationTags: locationTagReads },
          alerts: sightings.notes,
          session: {
            found: now.found_count,
            expected: now.expected_count,
            foundPct: Number(now.found_pct),
            misplaced: now.misplaced_count,
            unknown: now.unknown_count,
            foundFromLost: now.found_from_lost_count,
          },
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Finish: missing = expected − found; final report; On hold ----
  app.post('/api/handheld/audit-sessions/:id/finish', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const finishBody = z.object({ durationSeconds: z.number().int().min(0).max(86400 * 7).optional() }).safeParse(request.body ?? {});
    const { id } = request.params as { id: string };
    if (!UUID_RE.test(id)) return reply.status(400).send({ error: 'Invalid session.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        await requireDevice(client, auth, request);
        const s = await loadSession(client, id, auth.userId);
        if (!['scanning', 'paused'].includes(s.status)) throw new HttpError(409, `Session is already ${s.status}.`);
        await client.query(
          `INSERT INTO app.audit_results (company_id, session_id, asset_id, epc, result, home_location_id, book_value, created_by, updated_by)
           SELECT $1, $2, a.id, a.current_epc, 'missing', a.location_id, a.book_value, $4, $4
             FROM app.assets a
            WHERE a.is_active = true AND a.status NOT IN ('disposed', 'reverted', 'in_transit') AND a.location_path <@ $3::ltree
              AND NOT EXISTS (SELECT 1 FROM app.audit_results r WHERE r.session_id = $2 AND r.asset_id = a.id)
           ON CONFLICT DO NOTHING`,
          [auth.companyId, id, s.location_path, auth.userId],
        );
        await recomputeSessionCounts(client, id);
        await client.query(
          `UPDATE app.scan_sessions
              SET status = 'on_hold', finished_at = now(), report_generated_at = now(),
                  duration_seconds = COALESCE($2::int, GREATEST(0, EXTRACT(EPOCH FROM (now() - started_at))::int))
            WHERE id = $1`,
          [id, finishBody.success ? finishBody.data.durationSeconds ?? null : null],
        );
        if (s.audit_task_id) {
          await client.query(`UPDATE app.audit_tasks SET status = 'on_hold' WHERE id = $1`, [s.audit_task_id]);
        }
        const r = (
          await client.query<{ expected_count: number; found_count: number; missing_count: number; misplaced_count: number; unknown_count: number; found_from_lost_count: number; pending_action_count: number; found_pct: string }>(
            `SELECT expected_count, found_count, missing_count, misplaced_count, unknown_count, found_from_lost_count, pending_action_count, found_pct::text FROM app.scan_sessions WHERE id = $1`,
            [id],
          )
        ).rows[0];
        return {
          status: 'on_hold',
          report: {
            expected: r.expected_count,
            found: r.found_count,
            missing: r.missing_count,
            misplaced: r.misplaced_count,
            unknown: r.unknown_count,
            foundFromLost: r.found_from_lost_count,
            foundPct: Number(r.found_pct),
          },
          pendingDecisions: r.pending_action_count,
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Resolve pending items ----
  app.post('/api/handheld/audit-sessions/:id/resolve', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    if (!UUID_RE.test(id)) return reply.status(400).send({ error: 'Invalid session.' });
    const parsed = resolveSchema.safeParse(request.body ?? {});
    if (!parsed.success || (!parsed.data.items?.length && !parsed.data.bulk)) return reply.status(400).send({ error: 'Give the items and actions.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        await requireDevice(client, auth, request);
        const s = await loadSession(client, id, auth.userId);
        if (s.status !== 'on_hold') throw new HttpError(409, 'Finish the audit before resolving items.');
        let updated = 0;
        if (parsed.data.bulk) {
          const b = parsed.data.bulk;
          const res = await client.query(
            `UPDATE app.audit_results
                SET action_taken = $3::app.audit_action, action_by = $4, action_at = now(),
                    action_location_id = CASE WHEN $3 = 'department_changed' THEN $5::uuid ELSE action_location_id END, updated_by = $4
              WHERE session_id = $1 AND result = $2::app.audit_result AND action_taken = 'none'`,
            [id, b.result, b.action, auth.userId, s.location_id],
          );
          updated += res.rowCount ?? 0;
        }
        for (const it of parsed.data.items ?? []) {
          const res = await client.query(
            `UPDATE app.audit_results
                SET action_taken = $3::app.audit_action, action_by = $4, action_at = now(),
                    linked_asset_id = $5, action_location_id = CASE WHEN $3 = 'department_changed' THEN COALESCE($6::uuid, $7::uuid) ELSE $6::uuid END,
                    action_note = $8, updated_by = $4
              WHERE session_id = $1 AND id = $2`,
            [id, it.resultId, it.action, auth.userId, it.linkedAssetId ?? null, it.actionLocationId ?? null, s.location_id, it.note ?? null],
          );
          updated += res.rowCount ?? 0;
        }
        // An unknown tag the counter chose to ignore is closed on the unknown-tags list; one that was reported stays open with their note.
        await client.query(
          `UPDATE app.unknown_tags u SET status = 'ignored'
            WHERE u.status = 'open' AND u.epc IN (SELECT r.epc FROM app.audit_results r WHERE r.session_id = $1 AND r.result = 'unknown' AND r.action_taken = 'ignored')`,
          [id],
        );
        await client.query(
          `UPDATE app.unknown_tags u SET note = COALESCE(r.action_note, u.note)
             FROM app.audit_results r WHERE r.session_id = $1 AND r.result = 'unknown' AND r.action_taken = 'reported' AND r.action_note IS NOT NULL AND u.epc = r.epc`,
          [id],
        );
        const pending = (await client.query<{ n: number }>(`SELECT pending_action_count AS n FROM app.scan_sessions WHERE id = $1`, [id])).rows[0].n;
        return { updated, pendingDecisions: pending };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Confirm final report → Submitted (DB enforces pending = 0) ----
  app.post('/api/handheld/audit-sessions/:id/confirm', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { note?: string };
    if (!UUID_RE.test(id)) return reply.status(400).send({ error: 'Invalid session.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        const device = await requireDevice(client, auth, request);
        const s = await loadSession(client, id, auth.userId);
        if (s.status !== 'on_hold') throw new HttpError(409, `Session is ${s.status}; only an on-hold final report can be confirmed.`);
        const cleanNote = body.note?.trim() || null;
        // Default any undecided unknown tags to 'ignored' so far-away/stray reads never block audit submission
        await client.query(
          `UPDATE app.audit_results
              SET action_taken = 'ignored', updated_by = $2
            WHERE session_id = $1 AND result = 'unknown' AND action_taken = 'none'`,
          [id, auth.userId],
        );
        await client.query(
          `UPDATE app.scan_sessions
              SET status = 'submitted', submitted_at = now(), report_confirmed_by = $2, report_confirmed_at = now(), counter_note = $3
            WHERE id = $1`,
          [id, auth.userId, cleanNote],
        );
        if (s.audit_task_id) {
          await client.query(`UPDATE app.audit_tasks SET status = 'to_review', submitted_at = now() WHERE id = $1`, [s.audit_task_id]);
        }
        await client.query(
          `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, category, module, action, entity_type, entity_id, summary)
           VALUES ($1, $2, $3, 'device', 'audits', 'audit.submitted', 'scan_session', $4, $5)`,
          [auth.companyId, auth.userId, device.id, id, `Confirmed final report and submitted audit ${s.session_code}`],
        );
        const auto = await maybeAutoApprove(client, { companyId: auth.companyId, userId: auth.userId, ip: request.ip }, id);
        if (!auto) await noticeAuditSubmitted(client, auth.companyId, id);
        return { status: auto ? 'approved' : 'submitted', autoApproved: auto };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/handheld/audit-sessions/:id/abandon', { preHandler: pre }, async (request, reply) => {
    const auth = request.auth!;
    const { id } = request.params as { id: string };
    const reason = String((request.body as { reason?: string } | undefined)?.reason ?? '').trim();
    if (!UUID_RE.test(id)) return reply.status(400).send({ error: 'Invalid session.' });
    if (!reason) return reply.status(400).send({ error: 'Give a reason.' });
    try {
      return await withTenantContext(tenant(auth), async (client) => {
        await requireDevice(client, auth, request);
        const s = await loadSession(client, id, auth.userId);
        if (!['scanning', 'paused', 'on_hold'].includes(s.status)) throw new HttpError(409, `Session is ${s.status}.`);
        await client.query(`UPDATE app.scan_sessions SET status = 'abandoned', review_comment = $2, finished_at = COALESCE(finished_at, now()) WHERE id = $1`, [id, reason]);
        if (s.audit_task_id) {
          await client.query(`UPDATE app.audit_tasks SET status = 'not_started', progress_pct = 0 WHERE id = $1`, [s.audit_task_id]);
        }
        return { ok: true };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
