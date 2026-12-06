import { memoQuery } from '../lib/memo.js';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { chainFor } from '../lib/approvals.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { getOperationsSettings, logOps, unavailableReason, type OperationAsset } from '../lib/operations-engine.js';
import { actorOf, likeTerm, parse, tenant, branchesInView, viewBranch } from '../lib/operations-http.js';
import { elevated } from '../lib/missing-engine.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';

/** Shared Operations reads: tab counts, form options and the asset picker. */

const pickQuery = z.object({
  branchId: z.string().uuid().optional(),
  q: z.string().trim().max(80).optional(),
  availableOnly: z.enum(['true', 'false']).optional().default('true'),
  page: z.coerce.number().int().min(1).optional().default(1),
});

const days = (label: string, min: number, max: number) =>
  z.number({ invalid_type_error: `${label}: enter a number.`, required_error: `${label}: enter a number.` }).int(`${label}: use whole numbers.`).min(min, `${label}: at least ${min}.`).max(max, `${label}: at most ${max}.`);
const chainIds = (label: string) => z.array(z.string().uuid()).min(1, `${label} needs at least one step.`).max(4, `${label} can have at most 4 steps.`);
const rulesSchema = z.object({
  transferRoleIds: chainIds('The transfer chain'),
  disposalRoleIds: chainIds('The disposal chain'),
  defaultCheckoutDays: days('Default check-out length', 1, 365),
  dueSoonDays: days('Due-soon window', 1, 90),
  transferOverdueDays: days('Transfer late after', 1, 90),
  maintenanceDueSoonDays: days('Maintenance due window', 1, 90),
  contractWarningDays: days('Contract warning', 1, 365),
  liveRefreshSeconds: days('Refresh interval', 5, 600),
});
const CHAINS = [
  { entity: 'transfer', permission: 'transfer.approve', word: 'transfers' },
  { entity: 'disposal', permission: 'disposal.approve', word: 'disposals' },
] as const;

/** The role names of an approval chain, or an empty list when none is set up. */
async function chainNames(client: PoolClient, entity: 'transfer' | 'disposal') {
  try {
    return await chainFor(client, entity, 0);
  } catch (err) {
    if (err instanceof AuditHttpError) return [];
    throw err;
  }
}

/** Transfers visible to a user: either end is one of their branches. */
export const visibleTransfer = (alias: string, p: string) => `(${p}::uuid[] IS NULL OR ${alias}.from_branch_id = ANY(${p}) OR ${alias}.to_branch_id = ANY(${p}))`;

export async function registerOperationsRoutes(app: FastifyInstance) {
  const read = [requireAuth, requirePermission('operation.read')];

  app.get('/api/operations/summary', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      const settings = await getOperationsSettings(client);
      const mine = branchesInView(auth, viewBranch(request.query));
      const row = (
        await memoQuery<{ transfers: number; checkouts: number; maintenance: number; disposals: number }>(client, 
          `SELECT
             (SELECT count(*)::int FROM app.transfers t
               WHERE ${visibleTransfer('t', '$1')} AND (t.status IN ('requested', 'approved', 'in_transit')
                     OR (t.status = 'partially_received' AND t.discrepancy_count > 0))) AS transfers,
             (SELECT count(*)::int FROM app.checkouts c JOIN app.assets a ON a.id = c.asset_id WHERE c.checked_in_at IS NULL AND c.status <> 'lost' AND ($1::uuid[] IS NULL OR a.branch_id = ANY($1))) AS checkouts,
             (SELECT count(*)::int FROM app.maintenance_due d JOIN app.maintenance_schedules s ON s.id = d.schedule_id AND s.is_active
                JOIN app.assets a ON a.id = d.asset_id
               WHERE d.next_due_date <= current_date + $2::int AND ($1::uuid[] IS NULL OR a.branch_id = ANY($1))) AS maintenance,
             (SELECT count(*)::int FROM app.disposals d
               WHERE d.status IN ('pending_approval', 'approved') AND d.method <> 'write_off' AND ($1::uuid[] IS NULL OR d.branch_id = ANY($1))) AS disposals`,
          [mine, settings.maintenanceDueSoonDays],
        )
      ).rows[0];
      return { counts: row, liveRefreshSeconds: settings.liveRefreshSeconds };
    });
  });

  app.get('/api/operations/options', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      // Destination branches and locations may be outside the user's own branches
      const { branches, locations } = await elevated(client, async () => ({
        branches: (await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.branches WHERE is_active = true ORDER BY name`)).rows,
        locations: (
          await client.query<{ id: string; branch_id: string; label: string }>(
            `SELECT l.id, l.branch_id,
                    (SELECT string_agg(p.name, ' › ' ORDER BY nlevel(p.path)) FROM app.locations p WHERE l.path <@ p.path) AS label
               FROM app.locations l WHERE l.is_active = true ORDER BY label LIMIT 3000`,
          )
        ).rows,
      }));
      const lookups = (
        await client.query<{ list_type: string; code: string; label: string }>(
          `SELECT list_type, code, label FROM app.lookup_values
            WHERE list_type IN ('transfer_reason', 'disposal_reason', 'maintenance_type') AND is_active = true ORDER BY list_type, sort_order, label`,
        )
      ).rows;
      const byType = (t: string) => lookups.filter((l) => l.list_type === t).map((l) => ({ code: l.code, label: l.label }));
      return {
        companyWide: auth.scopeAll,
        branches: branches.map((b) => ({ ...b, inScope: auth.scopeAll || auth.branchIds.includes(b.id) })),
        locations: locations.map((l) => ({ id: l.id, branchId: l.branch_id, label: l.label })),
        transferReasons: byType('transfer_reason'),
        disposalReasons: byType('disposal_reason'),
        maintenanceTypes: byType('maintenance_type'),
        settings: await getOperationsSettings(client),
        transferChain: (await chainNames(client, 'transfer')).map((c) => c.roleName),
      };
    });
  });

  // ---- Operations rules (approval chains and the days used across the tabs) ----
  const manageRules = [requireAuth, requirePermission('settings.manage')];

  app.get('/api/operations/rules', { preHandler: manageRules }, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      const roles = (
        await client.query<{ id: string; name: string; permission_key: string }>(
          `SELECT r.id, r.name, p.permission_key FROM app.roles r JOIN app.role_permissions p ON p.role_id = r.id
            WHERE p.permission_key IN ('transfer.approve', 'disposal.approve') ORDER BY r.name`,
        )
      ).rows;
      const eligible = (key: string) => roles.filter((r) => r.permission_key === key).map((r) => ({ id: r.id, name: r.name }));
      return {
        settings: await getOperationsSettings(client),
        transferRoleIds: (await chainNames(client, 'transfer')).map((c) => c.roleId),
        disposalRoleIds: (await chainNames(client, 'disposal')).map((c) => c.roleId),
        transferRoles: eligible('transfer.approve'),
        disposalRoles: eligible('disposal.approve'),
      };
    });
  });

  app.put('/api/operations/rules', { preHandler: manageRules }, async (request) => {
    const auth = request.auth!;
    const d = parse(rulesSchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      const chains = { transfer: d.transferRoleIds, disposal: d.disposalRoleIds };
      const before: Record<string, unknown> = {
        operations: (await client.query<{ s: unknown }>(`SELECT settings->'operations' AS s FROM app.companies LIMIT 1`)).rows[0].s,
      };
      for (const c of CHAINS) {
        const ids = chains[c.entity];
        if (new Set(ids).size !== ids.length) throw new AuditHttpError(400, `A role appears twice in the chain for ${c.word}.`);
        const allowed = (
          await client.query<{ id: string }>(`SELECT role_id AS id FROM app.role_permissions WHERE permission_key = $1 AND role_id = ANY($2::uuid[])`, [c.permission, ids])
        ).rows.map((r) => r.id);
        if (ids.some((id) => !allowed.includes(id))) throw new AuditHttpError(400, `Every role in the chain for ${c.word} needs permission to approve ${c.word}.`);
        before[`${c.entity}_steps`] = (await client.query<{ steps: unknown }>(`SELECT steps FROM app.approval_rules WHERE entity_type = $1::app.approval_entity AND COALESCE(min_value, 0) = 0`, [c.entity])).rows[0]?.steps ?? null;
      }
      const operations = {
        default_checkout_days: d.defaultCheckoutDays,
        due_soon_days: d.dueSoonDays,
        transfer_overdue_days: d.transferOverdueDays,
        maintenance_due_soon_days: d.maintenanceDueSoonDays,
        contract_warning_days: d.contractWarningDays,
        live_refresh_seconds: d.liveRefreshSeconds,
      };
      await client.query(`UPDATE app.companies SET settings = jsonb_set(settings, '{operations}', $1::jsonb)`, [JSON.stringify(operations)]);

      const after: Record<string, unknown> = { operations };
      for (const c of CHAINS) {
        const steps = JSON.stringify(chains[c.entity].map((role_id, i) => ({ step: i + 1, role_id })));
        after[`${c.entity}_steps`] = JSON.parse(steps);
        // Requests already in progress keep the chain they started with
        const upd = await client.query(`UPDATE app.approval_rules SET steps = $2::jsonb, updated_by = $3 WHERE entity_type = $1::app.approval_entity AND COALESCE(min_value, 0) = 0`, [c.entity, steps, auth.userId]);
        if (!upd.rowCount) {
          await client.query(
            `INSERT INTO app.approval_rules (company_id, entity_type, min_value, steps, requires_two_people, created_by, updated_by) VALUES ($1, $2::app.approval_entity, 0, $3::jsonb, true, $4, $4)`,
            [auth.companyId, c.entity, steps, auth.userId],
          );
        }
      }
      await client.query(`INSERT INTO app.settings_history (company_id, section, before, after, changed_by) VALUES ($1, 'company', $2::jsonb, $3::jsonb, $4)`, [
        auth.companyId, JSON.stringify(before), JSON.stringify(after), auth.userId,
      ]);
      await logOps(client, actorOf(auth, request.ip), 'settings.operations_rules', 'Changed the Operations rules', { type: 'company', id: auth.companyId, category: 'settings' });
      return { ok: true };
    });
  });

  app.get('/api/operations/pick-assets', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const q = parse(pickQuery, request.query);
    return withTenantContext(tenant(auth), async (client) => {
      const params: unknown[] = [];
      const push = (v: unknown) => `$${params.push(v)}`;
      const where = ['a.is_active = true'];
      if (q.branchId) where.push(`a.branch_id = ${push(q.branchId)}`);
      if (q.q) {
        const p = push(likeTerm(q.q));
        where.push(`(a.asset_code ILIKE ${p} OR a.name ILIKE ${p} OR a.serial_number ILIKE ${p})`);
      }
      if (q.availableOnly === 'true') {
        where.push(`a.status NOT IN ('missing', 'disposed', 'checked_out', 'in_transit', 'under_repair')`);
        where.push(`NOT EXISTS (SELECT 1 FROM app.operation_locks l WHERE l.asset_id = a.id)`);
      }
      const rows = (
        await client.query<OperationAsset & { total: number; location_name: string }>(
          `SELECT a.id, a.asset_code, a.name, a.branch_id, a.status, l.name AS location_name,
                  (SELECT o.op_type FROM app.operation_locks o WHERE o.asset_id = a.id) AS lock,
                  count(*) OVER ()::int AS total
             FROM app.assets a JOIN app.locations l ON l.id = a.location_id
            WHERE ${where.join(' AND ')}
            ORDER BY a.asset_code LIMIT 25 OFFSET ${push((q.page - 1) * 25)}`,
          params,
        )
      ).rows;
      return {
        total: rows[0]?.total ?? 0,
        page: q.page,
        pageSize: 25,
        assets: rows.map((r) => ({ id: r.id, code: r.asset_code, name: r.name, location: r.location_name, unavailable: unavailableReason(r) })),
      };
    });
  });
}
