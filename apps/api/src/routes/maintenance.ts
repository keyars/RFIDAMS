import { memoQuery } from '../lib/memo.js';
import multipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { MAX_FILE_BYTES, readStoredFile, saveFile } from '../lib/files.js';
import {
  cancelVisit, createSchedule, daysToMonths, everyLabel, KIND_LABEL, KINDS, recordService, saveContract, sendForService, updateSchedule, type Kind,
} from '../lib/maintenance.js';
import { elevated } from '../lib/missing-engine.js';
import { getOperationsSettings, loadAssets, unavailableReason } from '../lib/operations-engine.js';
import { actorOf, idParam, likeTerm, parse, tenant, branchesInView } from '../lib/operations-http.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';

/** Web API for maintenance: due list, schedules, service visits and records, contracts and files. */

const listQuery = z.object({
  status: z.enum(['all', 'overdue', 'due_soon', 'planned', 'done', 'away']).optional().default('all'),
  branchId: z.string().uuid().optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(25),
});
export const parseMaintenanceQuery = (v: unknown) => parse(listQuery, v);

const STATUS_LABEL = { overdue: 'Overdue', due_soon: 'Due soon', planned: 'Planned', done: 'Done', away: 'Under maintenance' } as const;
type Derived = keyof typeof STATUS_LABEL;

interface DueRow {
  asset_id: string;
  asset_code: string;
  name: string;
  schedule_id: string | null;
  visit_id: string | null;
  kind: Kind;
  every_days: number | null;
  due: string | null;
  last_done: string | null;
  vendor: string | null;
  certificate_required: boolean | null;
  derived: Derived;
}

const shape = (r: DueRow) => ({
  assetId: r.asset_id, assetCode: r.asset_code, assetName: r.name, scheduleId: r.schedule_id, visitId: r.visit_id, kind: r.kind,
  schedule: r.every_days ? `${KIND_LABEL[r.kind]} · ${everyLabel(r.every_days)}` : `${KIND_LABEL[r.kind]} · one-off`,
  everyMonths: r.every_days ? daysToMonths(r.every_days) : null,
  due: r.derived === 'done' ? r.last_done : r.due,
  nextDue: r.due, doneBy: r.vendor ?? 'Internal team', certificateRequired: r.certificate_required ?? false, statusLabel: STATUS_LABEL[r.derived],
});

export async function listMaintenance(client: PoolClient, q: z.infer<typeof listQuery>) {
  const settings = await getOperationsSettings(client);
  const params: unknown[] = [];
  const push = (v: unknown) => `$${params.push(v)}`;
  const where = ['a.is_active = true'];
  if (q.branchId) where.push(`a.branch_id = ${push(q.branchId)}`);
  if (q.q) {
    const p = push(likeTerm(q.q));
    where.push(`(a.asset_code ILIKE ${p} OR a.name ILIKE ${p})`);
  }
  const limit = () => `LIMIT ${push(q.pageSize)} OFFSET ${push((q.page - 1) * q.pageSize)}`;

  if (q.status === 'away') {
    // Visits include one-off repairs that have no schedule
    const from = `FROM app.maintenance_logs m JOIN app.assets a ON a.id = m.asset_id WHERE m.state = 'open' AND ${where.join(' AND ')}`;
    const total = (await client.query<{ n: number }>(`SELECT count(*)::int AS n ${from}`, params)).rows[0].n;
    const rows = (
      await client.query<DueRow>(
        `SELECT a.id AS asset_id, a.asset_code, a.name, m.schedule_id, m.id AS visit_id, m.kind::text, s.every_days, m.sent_on::text AS due,
                NULL AS last_done, v.name AS vendor, s.certificate_required, 'away' AS derived
           FROM app.maintenance_logs m JOIN app.assets a ON a.id = m.asset_id
           LEFT JOIN app.maintenance_schedules s ON s.id = m.schedule_id
           LEFT JOIN app.vendors v ON v.id = m.vendor_id
          WHERE m.state = 'open' AND ${where.join(' AND ')}
          ORDER BY m.sent_on NULLS LAST, a.asset_code ${limit()}`,
        params,
      )
    ).rows;
    return { total, rows: rows.map(shape) };
  }

  const soon = `current_date + ${Number(settings.maintenanceDueSoonDays)}`;
  const recentlyDone = `(d.last_done_date >= current_date - 7)`;
  if (q.status === 'overdue') where.push(`d.next_due_date < current_date`);
  if (q.status === 'due_soon') where.push(`d.next_due_date >= current_date AND d.next_due_date <= ${soon}`);
  if (q.status === 'planned') where.push(`d.next_due_date > ${soon} AND NOT COALESCE(${recentlyDone}, false)`);
  if (q.status === 'done') where.push(`${recentlyDone} AND d.next_due_date > ${soon}`);
  const from = `FROM app.maintenance_due d
      JOIN app.maintenance_schedules s ON s.id = d.schedule_id AND s.is_active
      JOIN app.assets a ON a.id = d.asset_id
     WHERE ${where.join(' AND ')}`;
  // Due rows exist only for live assets on active schedules, so a company-wide unfiltered count needs no joins
  const plain = q.status === 'all' && !q.q && !q.branchId && (await client.query<{ all: boolean }>(`SELECT current_setting('app.scope_all', true) = 'true' AS all`)).rows[0].all;
  const planned = plain ? (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.maintenance_due`)).rows[0].n : null;
  // A filtered list counts and pages in one pass
  const filterParams = [...params];
  const rows = (
    await client.query<DueRow & { total: number }>(
      `SELECT x.*, v.name AS vendor, o.id AS visit_id,
              CASE WHEN o.id IS NOT NULL THEN 'away' ELSE x.derived END AS derived
         FROM (SELECT a.id AS asset_id, a.asset_code, a.name, s.id AS schedule_id, s.kind::text, s.every_days, d.next_due_date::text AS due,
                      d.last_done_date::text AS last_done, s.vendor_id, s.certificate_required, ${plain ? '0' : 'count(*) OVER ()::int'} AS total,
                      CASE WHEN d.next_due_date < current_date THEN 'overdue' WHEN d.next_due_date <= ${soon} THEN 'due_soon'
                           WHEN ${recentlyDone} THEN 'done' ELSE 'planned' END AS derived
                 ${from}
                ORDER BY d.next_due_date, d.id ${limit()}) x
         LEFT JOIN app.vendors v ON v.id = x.vendor_id
         LEFT JOIN app.maintenance_logs o ON o.asset_id = x.asset_id AND o.state = 'open'
        ORDER BY x.due, x.asset_code`,
      params,
    )
  ).rows;
  // A page past the end has no rows to carry the count
  const total = planned ?? rows[0]?.total ?? (q.page > 1 ? (await client.query<{ n: number }>(`SELECT count(*)::int AS n ${from}`, filterParams)).rows[0].n : 0);
  return { total, rows: rows.map(shape) };
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date.');
const kind = z.enum(KINDS);
const money = z.number().min(0, 'Money cannot be negative.').max(1e12);
const scheduleSchema = z.object({
  targetType: z.enum(['category', 'sub_category', 'asset']),
  targetId: z.string().uuid('Choose what the schedule applies to.'),
  kind,
  everyMonths: z.number().int().min(1).max(120),
  vendorId: z.string().uuid().nullable().optional(),
  certificateRequired: z.boolean().default(false),
  remindDaysBefore: z.number().int().min(0).max(365).nullable().optional(),
  firstDueOn: date.nullable().optional(),
});
const schedulePatch = z.object({
  everyMonths: z.number().int().min(1).max(120).optional(),
  vendorId: z.string().uuid().nullable().optional(),
  certificateRequired: z.boolean().optional(),
  remindDaysBefore: z.number().int().min(0).max(365).nullable().optional(),
  isActive: z.boolean().optional(),
});
const sendSchema = z.object({ assetId: z.string().uuid(), scheduleId: z.string().uuid().nullable().optional(), kind, vendorId: z.string().uuid().nullable().optional(), sentOn: date.nullable().optional(), note: z.string().trim().max(500).nullable().optional() });
const cancelSchema = z.object({ assetId: z.string().uuid(), reason: z.string().trim().min(3, 'Say why it is cancelled.').max(500) });
const recordSchema = z.object({
  assetId: z.string().uuid(),
  scheduleId: z.string().uuid().nullable().optional(),
  kind,
  performedOn: date,
  vendorId: z.string().uuid().nullable().optional(),
  cost: money.nullable().optional(),
  whatWasDone: z.string().trim().min(3, 'Say what was done.').max(2000),
  conditionAfter: z.string().max(60).nullable().optional(),
  reportFileId: z.string().uuid().nullable().optional(),
  certificateFileId: z.string().uuid().nullable().optional(),
});
const contractSchema = z.object({
  vendorId: z.string().uuid('Choose the vendor.'),
  name: z.string().trim().min(2, 'Name the contract.').max(200),
  startsOn: date.nullable().optional(),
  endsOn: date,
  value: money.nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
});

/** The asset must be inside the user's branches before anything is done to it. */
async function assetInScope(client: PoolClient, assetId: string) {
  const [a] = await loadAssets(client, [assetId]);
  if (!a) throw new AuditHttpError(404, 'Asset not found.');
  return a;
}
/** Category schedules and contracts cover every branch. */
function requireCompanyWide(auth: AuthSessionContext, what: string) {
  if (!auth.scopeAll) throw new AuditHttpError(403, `${what} covers all branches. Ask a company-wide administrator.`);
}
async function scheduleInScope(client: PoolClient, auth: AuthSessionContext, id: string) {
  const s = (await client.query<{ target_type: string; target_id: string }>(`SELECT target_type::text, target_id FROM app.maintenance_schedules WHERE id = $1`, [id])).rows[0];
  if (!s) throw new AuditHttpError(404, 'Schedule not found.');
  if (s.target_type === 'asset') await assetInScope(client, s.target_id);
  else requireCompanyWide(auth, 'This schedule');
}

export async function registerMaintenanceRoutes(app: FastifyInstance) {
  await app.register(multipart, { limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 4 } });
  const read = [requireAuth, requirePermission('operation.read')];
  const manage = [requireAuth, requirePermission('maintenance.manage')];

  app.get('/api/operations/maintenance', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const q = parse(listQuery, request.query);
    const money_ = auth.permissions.includes('asset.view_financial');
    return withTenantContext(tenant(auth), async (client) => {
      const settings = await getOperationsSettings(client);
      const view = branchesInView(auth, q.branchId);
      const k = (
        await memoQuery<{ week: number; under_contract: number; overdue: number; oldest: number | null }>(client, 
          `SELECT count(*) FILTER (WHERE d.next_due_date BETWEEN current_date AND current_date + $1::int)::int AS week,
                  count(*) FILTER (WHERE d.next_due_date BETWEEN current_date AND current_date + $1::int AND EXISTS (
                      SELECT 1 FROM app.service_contracts c WHERE c.vendor_id = s.vendor_id AND c.is_active AND c.ends_on >= current_date))::int AS under_contract,
                  count(*) FILTER (WHERE d.next_due_date < current_date)::int AS overdue,
                  max(current_date - d.next_due_date) FILTER (WHERE d.next_due_date < current_date) AS oldest
             FROM app.maintenance_due d
             JOIN app.maintenance_schedules s ON s.id = d.schedule_id AND s.is_active
             JOIN app.assets a ON a.id = d.asset_id AND a.is_active
            WHERE d.next_due_date <= current_date + $1::int AND ($2::uuid[] IS NULL OR a.branch_id = ANY($2))`,
          [settings.maintenanceDueSoonDays, view],
        )
      ).rows[0];
      const away = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.maintenance_logs m JOIN app.assets a ON a.id = m.asset_id AND a.is_active WHERE m.state = 'open' AND ($1::uuid[] IS NULL OR a.branch_id = ANY($1))`, [view])).rows[0].n;
      const cost = money_
        ? (
            await client.query<{ v: number; c: string }>(
              `SELECT COALESCE(sum(m.cost), 0)::float AS v, (SELECT base_currency FROM app.companies LIMIT 1) AS c
                 FROM app.maintenance_logs m JOIN app.assets a ON a.id = m.asset_id
                WHERE m.state = 'done' AND m.performed_on >= date_trunc('year', current_date) AND ($1::uuid[] IS NULL OR a.branch_id = ANY($1))`,
              [view],
            )
          ).rows[0]
        : null;
      const contracts = (
        await client.query<{ id: string; vendor_id: string; vendor: string; name: string; starts_on: string | null; ends_on: string; value: number | null; currency: string | null; note: string | null; soon: boolean }>(
          `SELECT c.id, c.vendor_id, v.name AS vendor, c.name, c.starts_on::text, c.ends_on::text, c.value::float AS value, c.currency, c.note,
                  c.ends_on <= current_date + $1::int AS soon
             FROM app.service_contracts c JOIN app.vendors v ON v.id = c.vendor_id
            WHERE c.is_active ORDER BY c.ends_on LIMIT 20`,
          [settings.contractWarningDays],
        )
      ).rows;
      return {
        ...(await listMaintenance(client, q)),
        page: q.page,
        pageSize: q.pageSize,
        kpis: { dueSoon: k.week, underContract: k.under_contract, overdue: k.overdue, oldestDays: k.oldest, away, cost: cost?.v ?? null, currency: cost?.c ?? null },
        contracts: contracts.map((c) => ({
          id: c.id, vendorId: c.vendor_id, vendor: c.vendor, name: c.name, startsOn: c.starts_on, endsOn: c.ends_on, note: c.note,
          value: money_ ? c.value : null, currency: money_ ? c.currency : null, expiringSoon: c.soon,
        })),
      };
    });
  });

  app.get('/api/operations/maintenance/options', { preHandler: manage }, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      const vendors = (
        await client.query<{ id: string; name: string; contract: boolean }>(
          `SELECT v.id, v.name, EXISTS (SELECT 1 FROM app.service_contracts c WHERE c.vendor_id = v.id AND c.is_active AND c.ends_on >= current_date) AS contract
             FROM app.vendors v WHERE v.is_active = true ORDER BY v.is_service_provider DESC, v.name LIMIT 500`,
        )
      ).rows;
      const targets = auth.scopeAll
        ? (
            await client.query<{ type: string; id: string; name: string; assets: number }>(
              `WITH n AS (SELECT category_id, sub_category_id, count(*)::int AS n FROM app.assets WHERE is_active AND status <> 'disposed' GROUP BY 1, 2)
               SELECT 'category' AS type, c.id, c.name, COALESCE((SELECT sum(n)::int FROM n WHERE n.category_id = c.id), 0) AS assets FROM app.categories c WHERE c.is_active
               UNION ALL
               SELECT 'sub_category', s.id, s.name, COALESCE((SELECT sum(n)::int FROM n WHERE n.sub_category_id = s.id), 0) FROM app.sub_categories s WHERE s.is_active
               ORDER BY 1, 3`,
            )
          ).rows
        : [];
      const conditions = (await client.query(`SELECT code, label FROM app.lookup_values WHERE list_type = 'condition' AND is_active ORDER BY sort_order`)).rows;
      return { vendors, targets, conditions, kinds: KINDS.map((k) => ({ code: k, label: KIND_LABEL[k] })) };
    });
  });

  /** One asset's schedules, open visit and past services. */
  app.get('/api/operations/maintenance/assets/:assetId', { preHandler: read }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params, 'assetId');
    const money_ = auth.permissions.includes('asset.view_financial');
    return withTenantContext(tenant(auth), async (client) => {
      const a = await assetInScope(client, id);
      const schedules = (
        await client.query<{ id: string; kind: Kind; every_days: number; vendor_id: string | null; vendor: string | null; certificate_required: boolean; remind_days_before: number | null; next_due: string; target_type: string }>(
          `SELECT s.id, s.kind::text, s.every_days, s.vendor_id, v.name AS vendor, s.certificate_required, s.remind_days_before, d.next_due_date::text AS next_due, s.target_type::text
             FROM app.maintenance_due d JOIN app.maintenance_schedules s ON s.id = d.schedule_id AND s.is_active
             LEFT JOIN app.vendors v ON v.id = s.vendor_id WHERE d.asset_id = $1 ORDER BY d.next_due_date`,
          [id],
        )
      ).rows;
      const logs = (
        await client.query<{
          id: string; state: string; kind: Kind; performed_on: string | null; sent_on: string | null; vendor: string | null; cost: number | null; currency: string | null;
          what: string | null; report: string | null; certificate: string | null; schedule_id: string | null; vendor_id: string | null;
        }>(
          `SELECT m.id, m.state, m.kind::text, m.performed_on::text, m.sent_on::text, v.name AS vendor, m.cost::float AS cost, m.currency, m.what_was_done AS what,
                  rf.original_name AS report, cf.original_name AS certificate, m.schedule_id, m.vendor_id
             FROM app.maintenance_logs m
             LEFT JOIN app.vendors v ON v.id = m.vendor_id
             LEFT JOIN app.files rf ON rf.id = m.report_file_id
             LEFT JOIN app.files cf ON cf.id = m.certificate_file_id
            WHERE m.asset_id = $1 AND m.state <> 'cancelled'
            ORDER BY (m.state = 'open') DESC, m.performed_on DESC NULLS LAST, m.created_at DESC LIMIT 50`,
          [id],
        )
      ).rows;
      const visit = logs.find((l) => l.state === 'open');
      return {
        asset: { id: a.id, code: a.asset_code, name: a.name, status: a.status, unavailable: unavailableReason(a) },
        schedules: schedules.map((s) => ({
          id: s.id, kind: s.kind, label: `${KIND_LABEL[s.kind]} · ${everyLabel(s.every_days)}`, everyMonths: daysToMonths(s.every_days), vendorId: s.vendor_id, vendor: s.vendor,
          certificateRequired: s.certificate_required, remindDaysBefore: s.remind_days_before, nextDue: s.next_due, targetType: s.target_type,
          editable: auth.permissions.includes('maintenance.manage') && (auth.scopeAll || s.target_type === 'asset'),
        })),
        visit: visit ? { id: visit.id, kind: visit.kind, sentOn: visit.sent_on, vendorId: visit.vendor_id, vendor: visit.vendor, scheduleId: visit.schedule_id } : null,
        history: logs.filter((l) => l.state === 'done').map((l) => ({
          id: l.id, kind: KIND_LABEL[l.kind], performedOn: l.performed_on, vendor: l.vendor, what: l.what, report: l.report, certificate: l.certificate,
          cost: money_ ? l.cost : null, currency: money_ ? l.currency : null,
        })),
        canManage: auth.permissions.includes('maintenance.manage'),
      };
    });
  });

  app.post('/api/operations/maintenance/schedules', { preHandler: manage }, async (request, reply) => {
    const auth = request.auth!;
    const body = parse(scheduleSchema, request.body);
    const out = await withTenantContext(tenant(auth), async (client) => {
      if (body.targetType === 'asset') await assetInScope(client, body.targetId);
      else requireCompanyWide(auth, 'A category schedule');
      return createSchedule(client, actorOf(auth, request.ip), { ...body, certificateRequired: body.certificateRequired ?? false });
    });
    return reply.status(201).send(out);
  });

  app.put('/api/operations/maintenance/schedules/:id', { preHandler: manage }, async (request) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const body = parse(schedulePatch, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      await scheduleInScope(client, auth, id);
      await updateSchedule(client, actorOf(auth, request.ip), id, body);
      return { ok: true };
    });
  });

  app.post('/api/operations/maintenance/send', { preHandler: manage }, async (request, reply) => {
    const auth = request.auth!;
    const body = parse(sendSchema, request.body);
    const out = await withTenantContext(tenant(auth), (client) => sendForService(client, actorOf(auth, request.ip), body));
    return reply.status(201).send(out);
  });

  app.post('/api/operations/maintenance/cancel-visit', { preHandler: manage }, async (request) => {
    const auth = request.auth!;
    const body = parse(cancelSchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      await cancelVisit(client, actorOf(auth, request.ip), body.assetId, body.reason);
      return { ok: true };
    });
  });

  app.post('/api/operations/maintenance/records', { preHandler: manage }, async (request, reply) => {
    const auth = request.auth!;
    const body = parse(recordSchema, request.body);
    const out = await withTenantContext(tenant(auth), (client) => recordService(client, actorOf(auth, request.ip), body));
    return reply.status(201).send(out);
  });

  const contract = async (auth: AuthSessionContext, ip: string, id: string | null, body: unknown) => {
    const input = parse(contractSchema, body);
    requireCompanyWide(auth, 'A service contract');
    return withTenantContext(tenant(auth), (client) => saveContract(client, actorOf(auth, ip), id, input));
  };
  app.post('/api/operations/maintenance/contracts', { preHandler: manage }, async (request, reply) => reply.status(201).send(await contract(request.auth!, request.ip, null, request.body)));
  app.put('/api/operations/maintenance/contracts/:id', { preHandler: manage }, async (request) => contract(request.auth!, request.ip, idParam(request.params), request.body));

  app.post('/api/files', { preHandler: requireAuth }, async (request, reply) => {
    const auth = request.auth!;
    // Uploads attach to a service record, a disposal request or an audit task
    if (!['maintenance.manage', 'disposal.request', 'audit.plan'].some((p) => auth.permissions.includes(p))) {
      return reply.status(403).send({ error: 'Missing permission: maintenance.manage' });
    }
    const part = request.isMultipart() ? await request.file() : undefined;
    if (!part) throw new AuditHttpError(400, 'Choose a file to upload.');
    const data = await part.toBuffer().catch(() => {
      throw new AuditHttpError(413, 'Files can be at most 10 MB.');
    });
    const out = await withTenantContext(tenant(auth), (client) => saveFile(client, actorOf(auth, request.ip), { data, name: part.filename }));
    return reply.status(201).send(out);
  });

  /** Reports and certificates are read through the service record, so branch scope applies. */
  app.get('/api/operations/maintenance/records/:id/:which', { preHandler: read }, async (request, reply) => {
    const auth = request.auth!;
    const id = idParam(request.params);
    const which = parse(z.enum(['report', 'certificate']), (request.params as { which: string }).which);
    const file = await withTenantContext(tenant(auth), async (client) => {
      const r = (
        await client.query<{ file: string | null }>(
          `SELECT ${which === 'report' ? 'm.report_file_id' : 'm.certificate_file_id'} AS file FROM app.maintenance_logs m JOIN app.assets a ON a.id = m.asset_id WHERE m.id = $1`,
          [id],
        )
      ).rows[0];
      if (!r?.file) throw new AuditHttpError(404, 'File not found.');
      return elevated(client, () => readStoredFile(client, r.file!));
    });
    return reply
      .header('content-type', file.mime)
      .header('content-disposition', `attachment; filename="${file.name.replace(/"/g, '')}"`)
      .header('x-content-type-options', 'nosniff')
      .send(file.data);
  });
}
