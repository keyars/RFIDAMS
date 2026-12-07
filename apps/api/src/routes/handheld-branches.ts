import type { FastifyInstance, FastifyRequest } from 'fastify';
import { withTenantContext } from '../db.js';
import { requireHandheld } from '../middleware/handheld.js';
import type { AuthSessionContext } from '../middleware/auth.js';
import { HttpError } from './handheld-tags.js';

/** Which branches the signed-in person may work in on this handheld, for the app's branch choice (S-06). */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The branch a handheld call is for. The app sends `?branch=<id>` after the person chose one; without it the
 * handheld's own branch is used. The branch must be one the person and the handheld are both allowed.
 */
export function chosenBranch(request: FastifyRequest, auth: AuthSessionContext, fallback: string): string {
  const asked = (request.query as { branch?: string } | undefined)?.branch;
  if (asked === undefined || asked === '') return fallback;
  if (!UUID_RE.test(asked)) throw new HttpError(400, 'The branch is not valid.');
  if (!auth.scopeAll && !auth.branchIds.includes(asked)) throw new HttpError(403, 'You cannot work in that branch on this handheld.');
  return asked;
}

export async function registerHandheldBranchRoutes(app: FastifyInstance) {
  app.get('/api/handheld/branches', { preHandler: [requireHandheld] }, async (request, reply) => {
    const auth = request.auth!;
    const device = request.handheld!;
    try {
      return await withTenantContext({ companyId: auth.companyId, userId: auth.userId, scopeAll: auth.scopeAll, scopePaths: auth.scopePaths }, async (client) => {
        const today = (await client.query<{ d: string }>(`SELECT current_date::text AS d`)).rows[0].d;
        const rows = (
          await client.query<{ id: string; code: string; name: string; tasks: number; task_locations: number; assets: number }>(
            `SELECT b.id, b.code, b.name,
                    (SELECT count(*)::int FROM app.audit_tasks t JOIN app.locations l ON l.id = t.location_id
                      WHERE l.branch_id = b.id AND t.status IN ('not_started', 'in_progress', 'on_hold') AND t.due_date <= $3::date
                        AND (t.assigned_user_id IS NULL OR t.assigned_user_id = $2) AND (t.assigned_device_id IS NULL OR t.assigned_device_id = $4)) AS tasks,
                    (SELECT count(DISTINCT t.location_id)::int FROM app.audit_tasks t JOIN app.locations l ON l.id = t.location_id
                      WHERE l.branch_id = b.id AND t.status IN ('not_started', 'in_progress', 'on_hold') AND t.due_date <= $3::date
                        AND (t.assigned_user_id IS NULL OR t.assigned_user_id = $2) AND (t.assigned_device_id IS NULL OR t.assigned_device_id = $4)) AS task_locations,
                    (SELECT count(*)::int FROM app.assets a WHERE a.branch_id = b.id AND a.status <> 'disposed') AS assets
               FROM app.branches b
              WHERE b.is_active AND ($1::uuid[] IS NULL OR b.id = ANY($1))
              ORDER BY b.name`,
            [auth.scopeAll ? null : auth.branchIds, auth.userId, today, device.id],
          )
        ).rows;
        const home = (await client.query<{ branch_id: string }>(`SELECT branch_id FROM app.devices WHERE id = $1`, [device.id])).rows[0]?.branch_id ?? null;
        return {
          deviceBranchId: home,
          branches: rows.map((r) => ({ id: r.id, code: r.code, name: r.name, tasksToday: r.tasks, taskLocations: r.task_locations, assets: r.assets })),
        };
      });
    } catch (err) {
      if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message });
      throw err;
    }
  });
}
