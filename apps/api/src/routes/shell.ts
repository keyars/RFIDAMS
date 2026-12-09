import { deviceFleetSql, deviceOnlineSql } from '../lib/devices.js';
import type { FastifyInstance } from 'fastify';
import { withTenantContext } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { OPEN_CASE } from '../lib/missing-engine.js';
import { branchesInView, viewBranch } from '../lib/operations-http.js';

/** Small numbers every page shows in the sidebar. */
export async function registerShellRoutes(app: FastifyInstance) {
  app.get('/api/shell/stats', { preHandler: requireAuth }, async (request) => {
    const auth = request.auth!;
    const branch = viewBranch(request.query, 'branch');
    const view = branchesInView(auth, branch);
    return withTenantContext({ companyId: auth.companyId, userId: auth.userId, scopeAll: auth.scopeAll, scopePaths: auth.scopePaths }, async (client) => {
      const missing = auth.permissions.includes('missing.read')
        ? (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.missing_cases mc JOIN app.assets a ON a.id = mc.asset_id WHERE mc.status IN ${OPEN_CASE} AND ($1::uuid[] IS NULL OR a.branch_id = ANY($1))`, [view])).rows[0].n
        : 0;
      const d = (
        await client.query<{ total: number; online: number; scanning: number; last_sync: Date | null }>(
          // Same definitions as the dashboard, so the sidebar reads the same on every page
          `SELECT count(*) FILTER (WHERE ${deviceFleetSql('d')})::int AS total,
                  count(*) FILTER (WHERE ${deviceOnlineSql('d')})::int AS online,
                  (SELECT count(DISTINCT s.device_id)::int
                     FROM app.live_scan_sessions s
                     JOIN app.locations l ON l.id = s.location_id
                    WHERE s.status = 'scanning'
                      AND COALESCE(s.updated_at, s.started_at) >= now() - interval '30 minutes'
                      AND ($1::uuid[] IS NULL OR l.branch_id = ANY($1))) AS scanning,
                  max(d.last_sync_at) AS last_sync
             FROM app.devices d WHERE $1::uuid[] IS NULL OR d.branch_id = ANY($1)`,
          [view],
        )
      ).rows[0];
      return { missingCount: missing, handheldsTotal: d.total, handheldsOnline: d.online, handheldsScanning: d.scanning, lastSyncAt: d.last_sync };
    });
  });
}
