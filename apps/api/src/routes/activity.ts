import { createReadStream } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { ACTOR_JOINS, activityWhere, linksFor, logActivity, MODULE_LABELS, presentRow, ROW_COLUMNS, type ActivityDbRow } from '../lib/activity.js';
import { buildActivityExport, countForExport, MAX_EXPORT_ROWS } from '../lib/activity-export.js';
import { runChainCheck } from '../lib/activity-integrity.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { storedPath } from '../lib/files.js';
import { parse, tenant } from '../lib/operations-http.js';
import { loadCompany, view } from '../lib/settings.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';

const uuid = z.string().uuid();
const filterShape = {
  tab: z.enum(['all', 'sec', 'data']).default('all'),
  q: z.string().trim().max(100).optional(),
  period: z.enum(['24h', '7d', '30d', '90d', '12m', 'all']).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  user: z.union([uuid, z.literal('system')]).optional(),
  module: z.string().max(30).optional(),
  branch: uuid.optional(),
  category: z.enum(['data', 'security', 'export', 'sign_in', 'device', 'settings']).optional(),
  failed: z.enum(['1', 'true']).optional().transform((v) => !!v),
  entity: z.string().regex(/^[a-z_-]{1,30}(:[0-9a-f-]{36})?$/).optional(),
};
const listSchema = z.object({ ...filterShape, cursor: z.string().regex(/^\d{1,18}$/).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });
const exportSchema = z.object({
  format: z.enum(['csv', 'xlsx', 'json']),
  includeChanges: z.boolean().default(true),
  includeIps: z.boolean().default(true),
  filters: z.object({ ...filterShape, failed: z.boolean().optional() }).partial().default({}),
});

const STALE_HOURS = 36;

export async function registerActivityRoutes(app: FastifyInstance) {
  const read = { preHandler: [requireAuth, requirePermission('activity.read')] };
  const exp = { preHandler: [requireAuth, requirePermission('activity.export')] };
  const run = <T>(request: FastifyRequest, fn: (client: PoolClient, auth: AuthSessionContext) => Promise<T>) => withTenantContext(tenant(request.auth!), (client) => fn(client, request.auth!));
  const who = (auth: AuthSessionContext, request: FastifyRequest) => ({ companyId: auth.companyId, userId: auth.userId, ip: request.ip });

  app.get('/api/activity', read, async (request) => {
    const q = parse(listSchema, request.query);
    return run(request, async (client, auth) => {
      const w = activityWhere(auth, q);
      const args = [...w.args];
      let cursorSql = '';
      if (q.cursor) { args.push(q.cursor); cursorSql = ` AND al.seq < $${args.length}::bigint`; }
      args.push(q.limit + 1);
      const rows = (await client.query<ActivityDbRow>(`SELECT ${ROW_COLUMNS} FROM app.activity_log al ${ACTOR_JOINS} WHERE ${w.sql}${cursorSql} ORDER BY al.seq DESC LIMIT $${args.length}`, args)).rows;
      const more = rows.length > q.limit;
      const page = rows.slice(0, q.limit);
      const link = await linksFor(client, page);
      const out: Record<string, unknown> = {
        items: page.map((r) => presentRow(r, auth.scopeAll || (r.branch_id && auth.branchIds.includes(r.branch_id)) ? link(r) : null)),
        nextCursor: more ? page[page.length - 1].seq : null,
      };
      if (!q.cursor) {
        const c = activityWhere(auth, q, { ignoreTab: true });
        const t = (await client.query<{ all: number; sec: number; data: number }>(
          `SELECT count(*)::int AS "all",
                  count(*) FILTER (WHERE al.category IN ('security', 'sign_in', 'export'))::int AS sec,
                  count(*) FILTER (WHERE al.category IN ('data', 'settings', 'device'))::int AS data
             FROM app.activity_log al WHERE ${c.sql}`, c.args,
        )).rows[0];
        out.counts = t;
        out.retentionMonths = view(await loadCompany(client)).retention.activityLogMonths;
      }
      return out;
    });
  });

  app.get('/api/activity/filters', read, async (request) =>
    run(request, async (client, auth) => {
      const users = (await client.query<{ id: string; name: string }>(`SELECT id::text, full_name AS name FROM app.users ORDER BY full_name LIMIT 500`)).rows;
      const branches = (await client.query<{ id: string; name: string }>(
        auth.scopeAll ? `SELECT id::text, name FROM app.branches ORDER BY name` : `SELECT id::text, name FROM app.branches WHERE id = ANY($1::uuid[]) ORDER BY name`,
        auth.scopeAll ? [] : [auth.branchIds],
      )).rows;
      const used = (await client.query<{ module: string }>(`SELECT DISTINCT module FROM app.activity_log`)).rows.map((r) => r.module);
      const modules = [...new Set([...used, ...Object.keys(MODULE_LABELS)])].sort().map((m) => ({ key: m, label: MODULE_LABELS[m] ?? m }));
      return { users, branches, modules };
    }),
  );

  app.get('/api/activity/integrity', read, async (request) =>
    run(request, async (client, auth) => {
      const checks = (await client.query(`SELECT id, checked_at, from_seq::text, to_seq::text, ok, problem, problem_seq::text, kind, duration_ms FROM app.activity_log_checks ORDER BY checked_at DESC LIMIT 10`)).rows;
      const last = checks[0];
      const ageHours = last ? (Date.now() - new Date(last.checked_at).getTime()) / 3_600_000 : null;
      const state = !last ? 'never' : !last.ok ? 'red' : ageHours! > STALE_HOURS ? 'amber' : 'green';
      return {
        state,
        lastCheckedAt: last?.checked_at ?? null,
        problem: last && !last.ok ? { kind: last.problem, event: last.problem_seq ? `EV-${last.problem_seq}` : null } : null,
        scope: auth.scopeAll ? 'company' : 'branches',
        canCheck: auth.permissions.includes('activity.export'),
        checks: checks.map((c) => ({ id: c.id, at: c.checked_at, fromSeq: c.from_seq, toSeq: c.to_seq, ok: c.ok, problem: c.problem, kind: c.kind, durationMs: c.duration_ms })),
      };
    }),
  );

  app.post('/api/activity/integrity/check', exp, async (request) =>
    run(request, async (client, auth) => {
      if ((await client.query(`SELECT 1 FROM app.activity_log_checks WHERE kind = 'manual' AND checked_at > now() - interval '1 minute'`)).rowCount) throw new AuditHttpError(429, 'The log was checked a moment ago. Wait a minute and try again.');
      const r = await runChainCheck(client, auth.companyId, 'manual', true);
      await logActivity(client, who(auth, request), { category: 'security', module: 'activity', action: 'activity.integrity_checked', summary: r.ok ? 'Checked the activity log: no gaps or edits found' : `Checked the activity log: problem found around EV-${r.problemSeq}` });
      return { ok: r.ok, problem: r.problem, event: r.problemSeq ? `EV-${r.problemSeq}` : null, checkedAt: r.checkedAt };
    }),
  );

  app.get('/api/activity/:id', read, async (request) => {
    const id = (request.params as { id: string }).id;
    if (!/^\d{1,18}$/.test(id)) throw new AuditHttpError(400, 'Invalid event.');
    return run(request, async (client, auth) => {
      const w = activityWhere(auth, {});
      const args = [...w.args, id];
      const r = (await client.query<ActivityDbRow>(`SELECT ${ROW_COLUMNS} FROM app.activity_log al ${ACTOR_JOINS} WHERE ${w.sql} AND al.seq = $${args.length}::bigint`, args)).rows[0];
      if (!r) throw new AuditHttpError(404, 'That event was not found.');
      const link = await linksFor(client, [r]);
      const last = (await client.query<{ ok: boolean; checked_at: Date; to_seq: string }>(`SELECT ok, checked_at, to_seq::text FROM app.activity_log_checks ORDER BY checked_at DESC LIMIT 1`)).rows[0];
      const row = presentRow(r, auth.scopeAll || (r.branch_id && auth.branchIds.includes(r.branch_id)) ? link(r) : null, true);
      return { ...row, integrity: { position: Number(r.seq), hashStart: r.hash.slice(0, 12), lastCheck: last ? { at: last.checked_at, ok: last.ok, covered: BigInt(r.seq) <= BigInt(last.to_seq) } : null } };
    });
  });

  // ---- Export ----
  app.post('/api/activity/export', exp, async (request, reply) => {
    const b = parse(exportSchema, request.body);
    const out = await run(request, async (client, auth) => {
      const recent = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.exports WHERE kind = 'activity_log' AND requested_by = $1 AND created_at > now() - interval '1 hour'`, [auth.userId])).rows[0].n;
      if (recent >= 5) throw new AuditHttpError(429, 'You have made 5 exports in the last hour. Try again later.');
      const filters = { ...b.filters, failed: !!b.filters.failed };
      const n = await countForExport(client, auth, filters);
      if (n === 0) throw new AuditHttpError(400, 'There is nothing to export for these choices.');
      if (n > MAX_EXPORT_ROWS) throw new AuditHttpError(400, `That is ${n.toLocaleString('en-US')} entries. Choose a shorter period; the limit is ${MAX_EXPORT_ROWS.toLocaleString('en-US')}.`);
      const id = (await client.query<{ id: string }>(
        `INSERT INTO app.exports (company_id, kind, format, filters, include_diffs, include_ips, status, requested_by, created_by, title, row_count)
         VALUES ($1, 'activity_log', $2::app.export_format, $3::jsonb, $4, $5, 'queued', $6, $6, 'Activity log', $7) RETURNING id`,
        [auth.companyId, b.format, JSON.stringify(filters), b.includeChanges, b.includeIps, auth.userId, n],
      )).rows[0].id;
      await logActivity(client, who(auth, request), { category: 'export', module: 'activity', action: 'activity.export_requested', entityType: 'export', entityId: id, summary: `Requested ${b.format.toUpperCase()} export of ${n.toLocaleString('en-US')} activity log entries${b.includeChanges ? '' : ' without before and after values'}${b.includeIps ? '' : ' without IP addresses'}` });
      return { id, filters, auth };
    });
    void withTenantContext(tenant(out.auth), async (client) => {
      await client.query(`UPDATE app.exports SET status = 'running' WHERE id = $1`, [out.id]);
      try {
        const r = await buildActivityExport(client, { companyId: out.auth.companyId, userId: out.auth.userId, auth: out.auth }, out.filters, { format: b.format, includeChanges: b.includeChanges, includeIps: b.includeIps });
        await client.query(`UPDATE app.exports SET status = 'completed', progress_pct = 100, row_count = $2, file_id = $3 WHERE id = $1`, [out.id, r.rows, r.fileId]);
      } catch (e) {
        await client.query(`UPDATE app.exports SET status = 'failed', error = $2 WHERE id = $1`, [out.id, (e as Error).message.slice(0, 300)]);
      }
    }).catch((e) => console.error('Activity export failed:', (e as Error).message));
    return reply.status(202).send({ id: out.id });
  });

  app.get('/api/activity/exports', exp, async (request) =>
    run(request, async (client, auth) => ({
      items: (await client.query(
        `SELECT e.id, e.format::text AS format, e.status::text AS status, e.row_count::int AS rows, e.created_at, e.expires_at, e.error, e.include_diffs, e.include_ips
           FROM app.exports e WHERE e.kind = 'activity_log' AND e.requested_by = $1 ORDER BY e.created_at DESC LIMIT 10`, [auth.userId],
      )).rows.map((r) => ({ id: r.id, format: r.format, status: r.status, rows: r.rows, at: r.created_at, expiresAt: r.expires_at, error: r.error, includeChanges: r.include_diffs, includeIps: r.include_ips })),
    })),
  );

  app.get('/api/activity/exports/:id/download', exp, async (request, reply) => {
    const id = (request.params as { id: string }).id;
    if (!uuid.safeParse(id).success) throw new AuditHttpError(400, 'Invalid id.');
    const f = await run(request, async (client, auth) => {
      const r = (await client.query<{ object_key: string; original_name: string; mime_type: string; expires_at: Date; status: string; rows: number }>(
        `SELECT f.object_key, f.original_name, f.mime_type, e.expires_at, e.status::text AS status, e.row_count::int AS rows
           FROM app.exports e JOIN app.files f ON f.id = e.file_id WHERE e.id = $1 AND e.kind = 'activity_log' AND e.requested_by = $2`, [id, auth.userId],
      )).rows[0];
      if (!r || r.status !== 'completed') throw new AuditHttpError(404, 'This export is not available.');
      if (new Date(r.expires_at) <= new Date()) throw new AuditHttpError(410, 'This export has expired. Make a new one.');
      await logActivity(client, who(auth, request), { category: 'export', module: 'activity', action: 'activity.export_downloaded', entityType: 'export', entityId: id, summary: `Downloaded the activity log export (${r.rows.toLocaleString('en-US')} entries)` });
      return r;
    });
    return reply.header('content-type', f.mime_type).header('content-disposition', `attachment; filename="${f.original_name}"`).header('x-content-type-options', 'nosniff').send(createReadStream(storedPath(f.object_key)));
  });
}
