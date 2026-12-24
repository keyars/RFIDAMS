import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import {
  clearanceItems, closeWithoutScan, extendCheckout, getAssetCustodyAndUsage, getUsageAnalytics,
  loadEmployee, logAssetUsage, remindCheckout, remindClearance, signOffClearance,
  updateAssetTrackingMode, webCheckOut, webReturnCheckout,
} from '../lib/checkouts.js';
import { elevated } from '../lib/missing-engine.js';
import { getOperationsSettings } from '../lib/operations-engine.js';
import { actorOf, idParam, likeTerm, parse, tenant, branchesInView } from '../lib/operations-http.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';

/** Web API for check-outs and employee clearance. Check-out and check-in themselves are on the handheld. */

const listQuery = z.object({
  status: z.enum(['all', 'overdue', 'due_soon', 'leaving', 'on_time']).optional().default('all'),
  branchId: z.string().uuid().optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(25),
});
export const parseCheckoutQuery = (v: unknown) => parse(listQuery, v);

const OPEN = `c.checked_in_at IS NULL AND c.status <> 'lost'`;
const OVERDUE = `c.due_at < now()`;
const DUE_SOON = (days: string) => `(c.due_at >= now() AND c.due_at < current_date + ${days}::int + 1)`;
const LEAVING = `(e.left_on IS NOT NULL)`;
const STATUS_LABEL = { overdue: 'Overdue', leaving: 'Leaving', due_soon: 'Due soon', on_time: 'Checked out' } as const;
type Derived = keyof typeof STATUS_LABEL;

export async function listCheckouts(client: PoolClient, q: z.infer<typeof listQuery>) {
  const settings = await getOperationsSettings(client);
  const params: unknown[] = [settings.dueSoonDays];
  const push = (v: unknown) => `$${params.push(v)}`;
  // First match wins, the same order as the label
  const derived = `CASE WHEN ${OVERDUE} THEN 'overdue' WHEN ${LEAVING} THEN 'leaving' WHEN ${DUE_SOON('$1')} THEN 'due_soon' ELSE 'on_time' END`;
  const where = [OPEN, 'a.is_active = true', '$1::int >= 0'];
  if (q.status !== 'all') where.push(`${derived} = ${push(q.status)}`);
  if (q.branchId) where.push(`a.branch_id = ${push(q.branchId)}`);
  if (q.q) {
    const p = push(likeTerm(q.q));
    where.push(`(a.asset_code ILIKE ${p} OR a.name ILIKE ${p} OR e.employee_code ILIKE ${p} OR e.full_name ILIKE ${p} OR c.checkout_code ILIKE ${p})`);
  }
  const rows = (
    await client.query<{
      id: string; checkout_code: string; asset_id: string; asset_code: string; name: string; employee_id: string; employee_code: string; full_name: string;
      department: string | null; checked_out_at: Date; by_name: string; signed: boolean; due_at: Date | null; derived: Derived; reminded_at: Date | null; left_on: string | null; total: number;
    }>(
      `SELECT c.id, c.checkout_code, a.id AS asset_id, a.asset_code, a.name, e.id AS employee_id, e.employee_code, e.full_name,
              COALESCE(d.name, e.job_title) AS department, c.checked_out_at, u.full_name AS by_name, c.signature_file_id IS NOT NULL AS signed,
              c.due_at, ${derived} AS derived, c.reminded_at, e.left_on::text, count(*) OVER ()::int AS total
         FROM app.checkouts c
         JOIN app.assets a ON a.id = c.asset_id
         JOIN app.employees e ON e.id = c.employee_id
         JOIN app.users u ON u.id = c.checked_out_by
         LEFT JOIN app.locations d ON d.id = e.department_location_id
        WHERE ${where.join(' AND ')}
        ORDER BY c.due_at ASC NULLS LAST, c.checkout_code
        LIMIT ${push(q.pageSize)} OFFSET ${push((q.page - 1) * q.pageSize)}`,
      params,
    )
  ).rows;
  return {
    total: rows[0]?.total ?? 0,
    rows: rows.map((r) => ({
      id: r.id, code: r.checkout_code, assetId: r.asset_id, assetCode: r.asset_code, assetName: r.name, employeeId: r.employee_id, employeeCode: r.employee_code,
      employeeName: r.full_name, department: r.department, checkedOutAt: r.checked_out_at, checkedOutBy: r.by_name, signed: r.signed, dueAt: r.due_at,
      statusLabel: STATUS_LABEL[r.derived], remindedAt: r.reminded_at, leftOn: r.left_on,
    })),
  };
}

/** Leavers (or anyone with a leaving date) who still hold something and are not signed off. */
async function clearanceNeeded(client: PoolClient, auth: AuthSessionContext, limit: number, branch?: string) {
  return (
    await elevated(client, () =>
      client.query<{ id: string; employee_code: string; full_name: string; job_title: string | null; left_on: string; held: number; this_month: boolean; total: number; month_total: number }>(
        `WITH leavers AS (
           SELECT e.id, e.employee_code, e.full_name, e.job_title, e.left_on,
                  (SELECT count(*)::int FROM app.assets a WHERE a.is_active AND a.status <> 'disposed' AND a.id IN (
                              SELECT x.id FROM app.assets x WHERE x.company_id = app.current_company_id() AND x.custodian_employee_id = e.id
                              UNION SELECT c.asset_id FROM app.checkouts c WHERE c.company_id = app.current_company_id() AND c.employee_id = e.id AND c.checked_in_at IS NULL AND c.status <> 'lost')) AS held
             FROM app.employees e
            WHERE e.left_on IS NOT NULL AND ($1::uuid[] IS NULL OR e.branch_id = ANY($1))
              AND NOT EXISTS (SELECT 1 FROM app.employee_clearances x WHERE x.employee_id = e.id AND x.status = 'cleared')
         ), open AS (
           SELECT *, date_trunc('month', left_on) = date_trunc('month', current_date::timestamp) AS this_month FROM leavers WHERE held > 0
         )
         SELECT id, employee_code, full_name, job_title, left_on::text, held, this_month,
                count(*) OVER ()::int AS total, (count(*) FILTER (WHERE this_month) OVER ())::int AS month_total
           FROM open ORDER BY left_on, employee_code LIMIT $2`,
        [branchesInView(auth, branch), limit],
      ),
    )
  ).rows;
}

async function employeeInScope(client: PoolClient, auth: AuthSessionContext, id: string) {
  const e = await loadEmployee(client, id);
  if (!auth.scopeAll && (!e.branch_id || !auth.branchIds.includes(e.branch_id))) throw new AuditHttpError(404, 'Employee not found.');
  return e;
}

export async function registerCheckoutRoutes(app: FastifyInstance) {
  const read = [requireAuth, requirePermission('operation.read')];
  const manage = [requireAuth, requirePermission('checkout.manage')];

  app.get('/api/operations/checkouts', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const q = parse(listQuery, request.query);
    return withTenantContext(tenant(auth), async (client) => {
      const settings = await getOperationsSettings(client);
      const k = (
        await client.query<{ out: number; employees: number; overdue: number; oldest: number | null; week: number; reminded: number }>(
          `SELECT count(*)::int AS out, count(DISTINCT c.employee_id)::int AS employees,
                  count(*) FILTER (WHERE ${OVERDUE})::int AS overdue,
                  max(current_date - c.due_at::date) FILTER (WHERE ${OVERDUE}) AS oldest,
                  count(*) FILTER (WHERE ${DUE_SOON('$1')})::int AS week,
                  count(*) FILTER (WHERE ${DUE_SOON('$1')} AND c.reminded_at IS NOT NULL)::int AS reminded
             FROM app.checkouts c JOIN app.assets a ON a.id = c.asset_id AND a.is_active
            WHERE ${OPEN} AND ($2::uuid[] IS NULL OR a.branch_id = ANY($2))`,
          [settings.dueSoonDays, branchesInView(auth, q.branchId)],
        )
      ).rows[0];
      const needed = await clearanceNeeded(client, auth, 5, q.branchId);
      return {
        ...(await listCheckouts(client, q)),
        page: q.page,
        pageSize: q.pageSize,
        kpis: { checkedOut: k.out, employees: k.employees, overdue: k.overdue, oldestDays: k.oldest, dueSoon: k.week, remindersSent: k.reminded, leavingThisMonth: needed[0]?.month_total ?? 0 },
        clearanceTotal: needed[0]?.total ?? 0,
        clearance: needed.map((n) => ({ employeeId: n.id, code: n.employee_code, name: n.full_name, jobTitle: n.job_title, leftOn: n.left_on, held: n.held })),
      };
    });
  });

  app.get('/api/operations/employees', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const { q } = parse(z.object({ q: z.string().trim().max(80).optional().default('') }), request.query ?? {});
    return withTenantContext(tenant(auth), async (client) => ({
      employees: (
        await client.query(
          `SELECT id, employee_code AS code, full_name AS name FROM app.employees
            WHERE is_active = true
              AND ($1 = '' OR employee_code ILIKE $2 OR full_name ILIKE $2)
              AND ($3::uuid[] IS NULL OR branch_id = ANY($3))
            ORDER BY employee_code LIMIT 30`,
          [q, q ? likeTerm(q) : '%', auth.scopeAll ? null : auth.branchIds],
        )
      ).rows,
    }));
  });

  app.get('/api/operations/clearances/:employeeId', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params, 'employeeId');
    return withTenantContext(tenant(auth), async (client) => {
      const e = await employeeInScope(client, auth, id);
      const items = await clearanceItems(client, id);
      const record = (
        await client.query<{ status: string; reminded_at: Date | null; cleared_at: Date | null; cleared_by: string | null }>(
          `SELECT c.status, c.reminded_at, c.cleared_at, u.full_name AS cleared_by FROM app.employee_clearances c
             LEFT JOIN app.users u ON u.id = c.cleared_by WHERE c.employee_id = $1 AND c.status <> 'cancelled' ORDER BY c.created_at DESC LIMIT 1`,
          [id],
        )
      ).rows[0];
      const held = items.filter((i) => i.how !== 'returned').length;
      return {
        employee: { id: e.id, code: e.employee_code, name: e.full_name, jobTitle: e.job_title, branch: e.branch_name, leftOn: e.left_on, hasLeft: e.has_left },
        items: items.map((i) => ({ assetId: i.asset_id, assetCode: i.asset_code, name: i.name, checkoutId: i.how === 'returned' ? null : i.checkout_id, how: i.how, since: i.since })),
        held,
        remindedAt: record?.reminded_at ?? null,
        clearedAt: record?.status === 'cleared' ? record.cleared_at : null,
        clearedBy: record?.status === 'cleared' ? record.cleared_by : null,
        can: { manage: auth.permissions.includes('checkout.manage'), signOff: held === 0 && auth.permissions.includes('checkout.manage') },
      };
    });
  });

  const act = <T>(url: string, schema: z.ZodType<T>, key: string, run: (client: PoolClient, auth: AuthSessionContext, id: string, body: T, ip: string) => Promise<unknown>) =>
    app.post(url, { preHandler: manage }, async (request) => {
      const auth = request.auth!;
      const id = idParam(request.params, key);
      const body = parse(schema, request.body) as T;
      return withTenantContext(tenant(auth), async (client) => (await run(client, auth, id, body, request.ip)) ?? { ok: true });
    });

  const none = z.object({});
  act('/api/operations/checkouts/:id/extend', z.object({ dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the new due date.') }), 'id', (c, auth, id, b, ip) =>
    extendCheckout(c, actorOf(auth, ip), id, b.dueDate));
  act('/api/operations/checkouts/:id/remind', none, 'id', (c, auth, id, _b, ip) => remindCheckout(c, actorOf(auth, ip), id));
  act('/api/operations/checkouts/:id/close', z.object({ note: z.string().trim().min(3, 'Say why it was returned without a scan.').max(500) }), 'id', (c, auth, id, b, ip) =>
    closeWithoutScan(c, actorOf(auth, ip), id, b.note));
  act('/api/operations/clearances/:employeeId/remind', none, 'employeeId', async (c, auth, id, _b, ip) => {
    await employeeInScope(c, auth, id);
    return remindClearance(c, actorOf(auth, ip), id);
  });
  act('/api/operations/clearances/:employeeId/sign-off', none, 'employeeId', async (c, auth, id, _b, ip) => {
    await employeeInScope(c, auth, id);
    await signOffClearance(c, actorOf(auth, ip), id);
  });

  // ---- Hybrid / Tagless Web & Non-Scanner Check-Out, Return, Quick Usage & Custody History ----
  const webCheckoutBody = z.object({
    employeeId: z.string().uuid('Choose an employee.'),
    assetIds: z.array(z.string().uuid()).min(1, 'Choose at least one asset.').max(50),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
    condition: z.enum(['excellent', 'good', 'fair', 'poor']).optional().nullable(),
    purpose: z.string().trim().max(240).optional().nullable(),
    note: z.string().trim().max(500).optional().nullable(),
    channel: z.enum(['web', 'mobile_non_scanner']).optional(),
  });
  app.post('/api/operations/checkouts', { preHandler: manage }, async (request) => {
    const auth = request.auth!;
    const body = parse(webCheckoutBody, request.body);
    return withTenantContext(tenant(auth), (c) => webCheckOut(c, actorOf(auth, request.ip), body));
  });

  act('/api/operations/checkouts/:id/return', z.object({
    condition: z.enum(['excellent', 'good', 'fair', 'poor']).optional().nullable(),
    note: z.string().trim().max(500).optional().nullable(),
  }), 'id', (c, auth, id, b, ip) => webReturnCheckout(c, actorOf(auth, ip), id, b));

  app.get('/api/operations/assets/:assetId/custody', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const assetId = idParam(request.params, 'assetId');
    return withTenantContext(tenant(auth), (c) => getAssetCustodyAndUsage(c, assetId));
  });

  app.post('/api/operations/assets/:assetId/usage', { preHandler: manage }, async (request) => {
    const auth = request.auth!;
    const assetId = idParam(request.params, 'assetId');
    const body = parse(z.object({
      employeeId: z.string().uuid().optional().nullable(),
      durationMinutes: z.coerce.number().int().min(1, 'Duration must be at least 1 minute.').max(43200),
      meterReading: z.coerce.number().min(0).optional().nullable(),
      meterUnit: z.string().trim().max(24).optional().nullable(),
      purpose: z.string().trim().max(240).optional().nullable(),
      conditionAfter: z.enum(['excellent', 'good', 'fair', 'poor']).optional().nullable(),
      notes: z.string().trim().max(500).optional().nullable(),
    }), request.body);
    return withTenantContext(tenant(auth), (c) => logAssetUsage(c, actorOf(auth, request.ip), { assetId, ...body }));
  });

  app.patch('/api/operations/assets/:assetId/tracking-mode', { preHandler: manage }, async (request) => {
    const auth = request.auth!;
    const assetId = idParam(request.params, 'assetId');
    const body = parse(z.object({ trackingMode: z.enum(['rfid', 'qr_barcode', 'tagless']) }), request.body);
    return withTenantContext(tenant(auth), (c) => updateAssetTrackingMode(c, actorOf(auth, request.ip), assetId, body.trackingMode));
  });

  app.get('/api/operations/usage-analytics', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const q = parse(z.object({ branchId: z.string().uuid().optional() }), request.query);
    return withTenantContext(tenant(auth), (c) => getUsageAnalytics(c, branchesInView(auth, q.branchId)));
  });
}
