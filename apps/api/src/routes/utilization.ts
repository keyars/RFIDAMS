import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { actorOf, idParam, parse, tenant } from '../lib/operations-http.js';
import { history } from '../lib/operations-engine.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';

/**
 * Phase H2 Routes:
 * - Multi-Metric Usage, Idle High-Value Alerts & Cost-per-Use / TCO Analytics
 * - Breakdown SLA & Equipment Uptime % Tracker (MTTR / MTBF)
 * - 1-Tap Readiness / Sanitization Status Updates
 */

const summaryQuerySchema = z.object({
  branchId: z.string().uuid().optional().or(z.literal('').transform(() => undefined)),
  idleDays: z.coerce.number().int().min(1).max(365).optional().default(30),
});

const createDowntimeSchema = z.object({
  vendorName: z.string().trim().max(160).nullable().optional(),
  slaTargetHours: z.number().int().min(1).max(720).nullable().optional().default(8),
  cause: z.string().trim().min(2, 'Describe the breakdown or issue cause.').max(500),
  quarantineAsset: z.boolean().optional().default(true),
});

const updateDowntimeSchema = z.object({
  action: z.enum(['vendor_responded', 'restored']),
  resolution: z.string().trim().max(500).nullable().optional(),
  repairCost: z.number().finite().min(0).nullable().optional(),
  markAssetReady: z.boolean().optional().default(true),
});

const readinessSchema = z.object({
  sanitizationStatus: z.enum(['ready', 'in_use', 'needs_sanitization', 'in_sterilization', 'quarantined']),
});

function ensureCanManage(auth: AuthSessionContext) {
  if (!auth.permissions.includes('asset.update') && !auth.permissions.includes('maintenance.manage') && !auth.permissions.includes('checkout.manage')) {
    throw new AuditHttpError(403, 'Missing permission to update asset readiness or downtime.');
  }
}

export async function registerUtilizationRoutes(app: FastifyInstance) {
  const readGuard = { preHandler: [requireAuth, requirePermission('asset.read')] };
  const authGuard = { preHandler: [requireAuth] };

  // 1. GET /api/utilization/summary
  app.get('/api/utilization/summary', readGuard, async (request) => {
    const auth = request.auth!;
    const q = parse(summaryQuerySchema, request.query ?? {});
    const nowMs = Date.now();
    const windowHours = 90 * 24; // 90-day uptime observation window

    return withTenantContext(tenant(auth), async (client) => {
      const compRes = await client.query<{ base_currency: string }>(
        `SELECT COALESCE(base_currency, 'USD') AS base_currency FROM app.companies WHERE id = $1`,
        [auth.companyId],
      );
      const currency = compRes.rows[0]?.base_currency ?? 'USD';

      const [assetRows, contractRows, maintRows, downtimeRows] = await Promise.all([
        client.query<{
          id: string;
          asset_code: string;
          name: string;
          branch_id: string;
          branch_name: string;
          location_name: string;
          risk_tier: string;
          sanitization_status: string;
          status: string;
          usage_count: number;
          total_usage_minutes: number;
          last_used_at: string | null;
          cost: string | null;
          currency: string | null;
        }>(
          `SELECT a.id, a.asset_code, a.name, a.branch_id, b.name AS branch_name, l.name AS location_name,
                  a.risk_tier, a.sanitization_status, a.status,
                  a.usage_count, a.total_usage_minutes,
                  a.last_used_at::text AS last_used_at,
                  a.cost::text AS cost, a.currency
             FROM app.assets a
             JOIN app.branches b ON b.id = a.branch_id
             JOIN app.locations l ON l.id = a.location_id
            WHERE a.is_active = true
              AND a.status <> 'disposed'
              AND ($1::uuid IS NULL OR a.branch_id = $1)
            ORDER BY a.cost DESC NULLS LAST, a.asset_code ASC
            LIMIT 200`,
          [q.branchId ?? null],
        ),
        client.query<{ asset_id: string; total_cost: string }>(
          `SELECT asset_id, COALESCE(sum(annual_cost), 0)::text AS total_cost
             FROM app.asset_contracts
            WHERE status = 'active'
            GROUP BY asset_id`,
        ),
        client.query<{ asset_id: string; total_cost: string }>(
          `SELECT asset_id, COALESCE(sum(cost), 0)::text AS total_cost
             FROM app.maintenance_logs
            GROUP BY asset_id`,
        ),
        client.query<{
          id: string;
          asset_id: string;
          asset_code: string;
          asset_name: string;
          location_name: string;
          reported_at: string;
          vendor_responded_at: string | null;
          restored_at: string | null;
          downtime_minutes: number;
          vendor_name: string | null;
          sla_target_hours: number | null;
          sla_breached: boolean;
          cause: string | null;
          resolution: string | null;
          repair_cost: string | null;
          currency: string | null;
          status: string;
        }>(
          `SELECT d.id, d.asset_id, a.asset_code, a.name AS asset_name, l.name AS location_name,
                  d.reported_at::text AS reported_at,
                  d.vendor_responded_at::text AS vendor_responded_at,
                  d.restored_at::text AS restored_at,
                  d.downtime_minutes, d.vendor_name, d.sla_target_hours, d.sla_breached,
                  d.cause, d.resolution, d.repair_cost::text AS repair_cost, d.currency, d.status
             FROM app.asset_downtime_logs d
             JOIN app.assets a ON a.id = d.asset_id
             JOIN app.locations l ON l.id = a.location_id
            WHERE a.is_active = true
              AND ($1::uuid IS NULL OR a.branch_id = $1)
            ORDER BY (CASE WHEN d.status = 'open' THEN 0 WHEN d.status = 'vendor_responded' THEN 1 ELSE 2 END),
                     d.reported_at DESC
            LIMIT 100`,
          [q.branchId ?? null],
        ),
      ]);

      const contractByAsset = new Map<string, number>();
      for (const r of contractRows.rows) contractByAsset.set(r.asset_id, Number(r.total_cost));
      const maintByAsset = new Map<string, number>();
      for (const r of maintRows.rows) maintByAsset.set(r.asset_id, Number(r.total_cost));
      const downtimeMinsByAsset = new Map<string, number>();
      const downtimeCntByAsset = new Map<string, number>();
      const downtimeRepairByAsset = new Map<string, number>();

      let openBreakdowns = 0;
      let slaBreaches = 0;
      let totalRestoredMins = 0;
      let restoredCount = 0;

      const downtimeLogs = downtimeRows.rows.map((d) => {
        const repMs = Date.parse(d.reported_at);
        const respMs = d.vendor_responded_at ? Date.parse(d.vendor_responded_at) : null;
        const openHrs = d.status !== 'restored' ? Math.max(0, (nowMs - repMs) / 3_600_000) : 0;
        const respHrs = respMs !== null ? Number(((respMs - repMs) / 3_600_000).toFixed(1)) : null;
        const liveMins = d.status === 'restored' ? d.downtime_minutes : Math.round(openHrs * 60);
        const breached = d.sla_breached || (d.status === 'open' && d.sla_target_hours !== null && openHrs > d.sla_target_hours);

        if (d.status !== 'restored') openBreakdowns += 1;
        if (breached) slaBreaches += 1;
        if (d.status === 'restored' && d.downtime_minutes > 0) {
          totalRestoredMins += d.downtime_minutes;
          restoredCount += 1;
        }

        downtimeMinsByAsset.set(d.asset_id, (downtimeMinsByAsset.get(d.asset_id) ?? 0) + liveMins);
        downtimeCntByAsset.set(d.asset_id, (downtimeCntByAsset.get(d.asset_id) ?? 0) + 1);
        downtimeRepairByAsset.set(d.asset_id, (downtimeRepairByAsset.get(d.asset_id) ?? 0) + Number(d.repair_cost ?? 0));

        return {
          id: d.id,
          assetId: d.asset_id,
          assetCode: d.asset_code,
          assetName: d.asset_name,
          locationName: d.location_name,
          reportedAt: d.reported_at,
          vendorRespondedAt: d.vendor_responded_at,
          restoredAt: d.restored_at,
          downtimeHours: Number((liveMins / 60).toFixed(1)),
          responseHours: respHrs,
          vendorName: d.vendor_name,
          slaTargetHours: d.sla_target_hours,
          slaBreached: breached,
          cause: d.cause,
          resolution: d.resolution,
          repairCost: Number(d.repair_cost ?? 0),
          currency: d.currency ?? currency,
          status: d.status,
        };
      });

      let idleHighValueCount = 0;
      let totalTco = 0;
      let totalDowntimeHoursAll = 0;

      const assets = assetRows.rows.map((a) => {
        const purchaseCost = Number(a.cost ?? 0);
        const contractSpend = contractByAsset.get(a.id) ?? 0;
        const repairCost = (maintByAsset.get(a.id) ?? 0) + (downtimeRepairByAsset.get(a.id) ?? 0);
        const tco = purchaseCost + contractSpend + repairCost;
        const usageCount = Number(a.usage_count ?? 0);
        const costPerUse = usageCount > 0 ? Number((tco / usageCount).toFixed(2)) : null;
        const repairRatioPct = purchaseCost > 0 ? Number(((repairCost / purchaseCost) * 100).toFixed(1)) : 0;
        const recommendation: 'replace_review' | 'watch' | 'healthy' =
          repairRatioPct >= 50 ? 'replace_review' : repairRatioPct >= 25 ? 'watch' : 'healthy';

        const daysSinceUsed = a.last_used_at ? Math.max(0, Math.floor((nowMs - Date.parse(a.last_used_at)) / 86_400_000)) : null;
        const isIdle = (daysSinceUsed !== null && daysSinceUsed >= q.idleDays) || (daysSinceUsed === null && usageCount === 0);
        if (isIdle && purchaseCost >= 1000) idleHighValueCount += 1;

        const dtHours = (downtimeMinsByAsset.get(a.id) ?? 0) / 60;
        totalDowntimeHoursAll += dtHours;
        const uptimePct = Number(Math.max(0, Math.min(100, ((windowHours - dtHours) / windowHours) * 100)).toFixed(2));
        totalTco += tco;

        return {
          assetId: a.id,
          assetCode: a.asset_code,
          assetName: a.name,
          branchName: a.branch_name,
          locationName: a.location_name,
          riskTier: a.risk_tier,
          sanitizationStatus: a.sanitization_status,
          usageCount,
          totalUsageHours: Number(((a.total_usage_minutes ?? 0) / 60).toFixed(1)),
          lastUsedAt: a.last_used_at,
          daysSinceUsed,
          isIdle,
          purchaseCost: Number(purchaseCost.toFixed(2)),
          contractSpend: Number(contractSpend.toFixed(2)),
          repairCost: Number(repairCost.toFixed(2)),
          tco: Number(tco.toFixed(2)),
          costPerUse,
          repairRatioPct,
          recommendation,
          uptimePct,
          downtimeCount: downtimeCntByAsset.get(a.id) ?? 0,
          currency: a.currency ?? currency,
        };
      });

      const totalWindowHours = Math.max(1, assets.length * windowHours);
      const portfolioUptimePct = Number(Math.max(0, Math.min(100, ((totalWindowHours - totalDowntimeHoursAll) / totalWindowHours) * 100)).toFixed(2));
      const avgMttrHours = restoredCount > 0 ? Number((totalRestoredMins / restoredCount / 60).toFixed(1)) : 0;
      const totalFailures = downtimeRows.rows.length;
      const avgMtbfDays = totalFailures > 0 ? Number(((assets.length * 90) / totalFailures).toFixed(1)) : 90;

      return {
        summary: {
          portfolioUptimePct,
          avgMttrHours,
          avgMtbfDays,
          idleHighValueCount,
          openBreakdowns,
          slaBreaches,
          totalTco: Number(totalTco.toFixed(2)),
          currency,
        },
        assets,
        downtimeLogs,
      };
    });
  });

  // 2. POST /api/assets/:id/downtime
  app.post('/api/assets/:id/downtime', authGuard, async (request, reply) => {
    const auth = request.auth!;
    ensureCanManage(auth);
    const assetId = idParam(request.params);
    const body = parse(createDowntimeSchema, request.body);

    const created = await withTenantContext(tenant(auth), async (client) => {
      const a = (await client.query<{ id: string; currency: string | null }>(`SELECT id, currency FROM app.assets WHERE id = $1`, [assetId])).rows[0];
      if (!a) throw new AuditHttpError(404, 'Asset not found.');

      const res = await client.query<{ id: string; status: string; reported_at: string }>(
        `INSERT INTO app.asset_downtime_logs (
           company_id, asset_id, vendor_name, sla_target_hours, cause, currency, status, reported_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,'open',$7,$7)
         RETURNING id, status, reported_at::text AS reported_at`,
        [auth.companyId, assetId, body.vendorName || null, body.slaTargetHours, body.cause, a.currency ?? 'USD', auth.userId],
      );

      if (body.quarantineAsset) {
        await client.query(`UPDATE app.assets SET sanitization_status = 'quarantined', updated_by = $2 WHERE id = $1`, [assetId, auth.userId]);
      }

      await history(client, actorOf(auth, request.ip), [assetId], 'updated', {
        source: 'downtime_reported',
        cause: body.cause,
        slaTargetHours: body.slaTargetHours,
      });

      return { id: res.rows[0].id, status: res.rows[0].status, reportedAt: res.rows[0].reported_at };
    });

    return reply.status(201).send(created);
  });

  // 3. PATCH /api/utilization/downtime/:logId
  app.patch('/api/utilization/downtime/:logId', authGuard, async (request) => {
    const auth = request.auth!;
    ensureCanManage(auth);
    const { logId } = parse(z.object({ logId: z.string().uuid() }), request.params);
    const body = parse(updateDowntimeSchema, request.body);

    return withTenantContext(tenant(auth), async (client) => {
      const row = (
        await client.query<{ id: string; asset_id: string; reported_at: string; sla_target_hours: number | null; status: string }>(
          `SELECT id, asset_id, reported_at::text AS reported_at, sla_target_hours, status
             FROM app.asset_downtime_logs WHERE id = $1 FOR UPDATE`,
          [logId],
        )
      ).rows[0];
      if (!row) throw new AuditHttpError(404, 'Downtime record not found.');

      const nowMs = Date.now();
      const repMs = Date.parse(row.reported_at);
      const elapsedHrs = Math.max(0, (nowMs - repMs) / 3_600_000);
      const breached = row.sla_target_hours !== null && elapsedHrs > row.sla_target_hours;

      if (body.action === 'vendor_responded') {
        await client.query(
          `UPDATE app.asset_downtime_logs
              SET status = 'vendor_responded',
                  vendor_responded_at = COALESCE(vendor_responded_at, now()),
                  sla_breached = sla_breached OR $2,
                  resolution = COALESCE($3, resolution),
                  updated_by = $4
            WHERE id = $1`,
          [logId, breached, body.resolution ?? null, auth.userId],
        );
      } else {
        const downMins = Math.max(1, Math.round(elapsedHrs * 60));
        await client.query(
          `UPDATE app.asset_downtime_logs
              SET status = 'restored',
                  vendor_responded_at = COALESCE(vendor_responded_at, now()),
                  restored_at = now(),
                  downtime_minutes = $2,
                  resolution = COALESCE($3, resolution),
                  repair_cost = COALESCE($4, repair_cost),
                  updated_by = $5
            WHERE id = $1`,
          [logId, downMins, body.resolution ?? null, body.repairCost ?? null, auth.userId],
        );
        if (body.markAssetReady) {
          await client.query(`UPDATE app.assets SET sanitization_status = 'ready', updated_by = $2 WHERE id = $1`, [row.asset_id, auth.userId]);
        }
      }

      await history(client, actorOf(auth, request.ip), [row.asset_id], 'updated', {
        source: `downtime_${body.action}`,
        logId,
        repairCost: body.repairCost ?? null,
      });

      return { ok: true, id: logId, status: body.action };
    });
  });

  // 4. PATCH /api/assets/:id/readiness (1-tap Sanitization / Readiness update)
  app.patch('/api/assets/:id/readiness', authGuard, async (request) => {
    const auth = request.auth!;
    ensureCanManage(auth);
    const assetId = idParam(request.params);
    const body = parse(readinessSchema, request.body);

    return withTenantContext(tenant(auth), async (client) => {
      const res = await client.query<{ id: string; sanitization_status: string }>(
        `UPDATE app.assets SET sanitization_status = $2, updated_by = $3 WHERE id = $1 RETURNING id, sanitization_status`,
        [assetId, body.sanitizationStatus, auth.userId],
      );
      if (!res.rows[0]) throw new AuditHttpError(404, 'Asset not found.');
      await history(client, actorOf(auth, request.ip), [assetId], 'updated', {
        source: 'readiness_changed',
        sanitizationStatus: body.sanitizationStatus,
      });
      return { id: assetId, sanitizationStatus: res.rows[0].sanitization_status };
    });
  });
}
