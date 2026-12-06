import type { PoolClient } from 'pg';
import { addDays, AuditHttpError, todayIso, type ActorContext } from './audit-engine.js';
import { elevated } from './missing-engine.js';
import { history, loadAssets, logOps, notify, requireAvailable, requireLookup, roleUsers } from './operations-engine.js';

/**
 * Maintenance: schedules, per-asset due dates, service visits and records, contracts and
 * the daily reminders. A maintenance_logs row in state 'open' is an asset away for service.
 */

export const KINDS = ['inspection', 'preventive', 'calibration', 'corrective', 'amc_visit'] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_LABEL: Record<Kind, string> = { inspection: 'Inspection', preventive: 'Preventive', calibration: 'Calibration', corrective: 'Repair', amc_visit: 'AMC visit' };

export const monthsToDays = (months: number) => Math.round(months * 30.44);
export const daysToMonths = (days: number) => Math.round(days / 30.44);
export const everyLabel = (days: number) => {
  const m = daysToMonths(days);
  return m >= 1 && Math.abs(monthsToDays(m) - days) <= 4 ? `every ${m} month${m === 1 ? '' : 's'}` : `every ${days} days`;
};

async function checkVendor(client: PoolClient, vendorId: string | null | undefined) {
  if (!vendorId) return;
  const r = await client.query(`SELECT 1 FROM app.vendors WHERE id = $1 AND is_active = true`, [vendorId]);
  if (!r.rowCount) throw new AuditHttpError(400, 'Unknown vendor.');
}

export interface ScheduleInput {
  targetType: 'category' | 'sub_category' | 'asset';
  targetId: string;
  kind: Kind;
  everyMonths: number;
  vendorId?: string | null;
  certificateRequired: boolean;
  remindDaysBefore?: number | null;
  firstDueOn?: string | null;
}

export async function createSchedule(client: PoolClient, actor: ActorContext, input: ScheduleInput) {
  await checkVendor(client, input.vendorId);
  const today = await todayIso(client);
  if (input.firstDueOn && input.firstDueOn < today) throw new AuditHttpError(400, 'The first due date cannot be in the past.');
  let name: string;
  let branchId: string | null = null;
  if (input.targetType === 'asset') {
    const a = (await loadAssets(client, [input.targetId]))[0];
    if (!a) throw new AuditHttpError(404, 'Asset not found.');
    if (a.status === 'disposed') throw new AuditHttpError(409, `${a.asset_code} is disposed.`);
    name = a.asset_code;
    branchId = a.branch_id;
  } else {
    const table = input.targetType === 'category' ? 'app.categories' : 'app.sub_categories';
    const r = (await client.query<{ name: string }>(`SELECT name FROM ${table} WHERE id = $1`, [input.targetId])).rows[0];
    if (!r) throw new AuditHttpError(404, 'Category not found.');
    name = r.name;
  }
  // Serialise on the target so two people cannot create the same schedule twice
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`schedule:${input.targetId}:${input.kind}`]);
  const dup = await client.query(`SELECT 1 FROM app.maintenance_schedules WHERE target_id = $1 AND kind = $2::app.maintenance_kind AND is_active`, [input.targetId, input.kind]);
  if (dup.rowCount) throw new AuditHttpError(409, `${name} already has a ${KIND_LABEL[input.kind].toLowerCase()} schedule.`);

  const days = monthsToDays(input.everyMonths);
  // A category starts spreading from today; one asset is due on the chosen date, or in two weeks
  const first = input.firstDueOn ?? (input.targetType === 'asset' ? addDays(today, 14) : today);
  const id = (
    await client.query<{ id: string }>(
      `INSERT INTO app.maintenance_schedules (company_id, target_type, target_id, kind, every_days, vendor_id, certificate_required, remind_days_before, next_due_date, created_by, updated_by)
       VALUES ($1, $2::app.maintenance_target, $3, $4::app.maintenance_kind, $5, $6, $7, $8, $9, $10, $10) RETURNING id`,
      [actor.companyId, input.targetType, input.targetId, input.kind, days, input.vendorId ?? null, input.certificateRequired, input.remindDaysBefore ?? null, first, actor.userId],
    )
  ).rows[0].id;
  const assets = await elevated(client, async () => (await client.query<{ n: number }>(`SELECT app.sync_maintenance_due($1) AS n`, [id])).rows[0].n);
  await logOps(client, actor, 'maintenance.schedule_created', `Scheduled ${KIND_LABEL[input.kind].toLowerCase()} ${everyLabel(days)} for ${name} (${assets} asset(s))`, { type: 'maintenance_schedule', id, branchId });
  return { id, assets };
}

export interface ScheduleRow {
  id: string;
  target_type: 'category' | 'sub_category' | 'asset';
  target_id: string;
  kind: Kind;
  every_days: number;
  vendor_id: string | null;
  certificate_required: boolean;
  remind_days_before: number | null;
  is_active: boolean;
}

export async function loadSchedule(client: PoolClient, id: string, lock = false): Promise<ScheduleRow> {
  const s = (
    await client.query<ScheduleRow>(
      `SELECT id, target_type::text, target_id, kind::text, every_days, vendor_id, certificate_required, remind_days_before, is_active
         FROM app.maintenance_schedules WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    )
  ).rows[0];
  if (!s) throw new AuditHttpError(404, 'Schedule not found.');
  return s;
}

export async function updateSchedule(
  client: PoolClient,
  actor: ActorContext,
  id: string,
  patch: { everyMonths?: number; vendorId?: string | null; certificateRequired?: boolean; remindDaysBefore?: number | null; isActive?: boolean },
) {
  const s = await loadSchedule(client, id, true);
  if (!s.is_active) throw new AuditHttpError(409, 'This schedule is stopped.');
  if (patch.vendorId) await checkVendor(client, patch.vendorId);
  await client.query(
    `UPDATE app.maintenance_schedules SET every_days = $2, vendor_id = $3, certificate_required = $4, remind_days_before = $5, is_active = $6, updated_by = $7 WHERE id = $1`,
    [
      id,
      patch.everyMonths ? monthsToDays(patch.everyMonths) : s.every_days,
      patch.vendorId === undefined ? s.vendor_id : patch.vendorId,
      patch.certificateRequired ?? s.certificate_required,
      patch.remindDaysBefore === undefined ? s.remind_days_before : patch.remindDaysBefore,
      patch.isActive ?? true,
      actor.userId,
    ],
  );
  if (patch.isActive === false) await client.query(`DELETE FROM app.maintenance_due WHERE schedule_id = $1`, [id]);
  await logOps(client, actor, patch.isActive === false ? 'maintenance.schedule_stopped' : 'maintenance.schedule_updated', `${patch.isActive === false ? 'Stopped' : 'Changed'} a maintenance schedule`, { type: 'maintenance_schedule', id });
}

interface OpenVisit {
  id: string;
  asset_id: string;
  schedule_id: string | null;
  kind: Kind;
  vendor_id: string | null;
  previous_status: string | null;
}

const openVisit = async (client: PoolClient, assetId: string) =>
  (
    await client.query<OpenVisit>(
      `SELECT id, asset_id, schedule_id, kind::text, vendor_id, previous_status FROM app.maintenance_logs WHERE asset_id = $1 AND state = 'open' FOR UPDATE`,
      [assetId],
    )
  ).rows[0];

async function restoreStatus(client: PoolClient, actor: ActorContext, v: OpenVisit) {
  await client.query(
    `UPDATE app.assets SET status = CASE WHEN status = 'under_repair' THEN COALESCE($2, 'in_use') ELSE status END, updated_by = $3 WHERE id = $1`,
    [v.asset_id, v.previous_status, actor.userId],
  );
}

export async function sendForService(client: PoolClient, actor: ActorContext, input: { assetId: string; scheduleId?: string | null; kind: Kind; vendorId?: string | null; sentOn?: string | null; note?: string | null }) {
  const today = await todayIso(client);
  const sentOn = input.sentOn ?? today;
  if (sentOn > today) throw new AuditHttpError(400, 'The date sent cannot be in the future.');
  await checkVendor(client, input.vendorId);
  const [asset] = await requireAvailable(client, [input.assetId]);
  const id = (
    await client.query<{ id: string }>(
      `INSERT INTO app.maintenance_logs (company_id, asset_id, schedule_id, kind, vendor_id, state, sent_on, previous_status, what_was_done, created_by, updated_by)
       VALUES ($1, $2, $3, $4::app.maintenance_kind, $5, 'open', $6, $7, $8, $9, $9) RETURNING id`,
      [actor.companyId, asset.id, input.scheduleId ?? null, input.kind, input.vendorId ?? null, sentOn, asset.status, input.note ?? null, actor.userId],
    )
  ).rows[0].id;
  await client.query(`UPDATE app.assets SET status = 'under_repair', updated_by = $2 WHERE id = $1`, [asset.id, actor.userId]);
  await history(client, actor, [asset.id], 'maintenance', { action: 'sent', kind: input.kind, note: input.note ?? undefined });
  await logOps(client, actor, 'maintenance.sent', `Sent ${asset.asset_code} for ${KIND_LABEL[input.kind].toLowerCase()}`, { type: 'asset', id: asset.id, branchId: asset.branch_id });
  return { id };
}

export async function cancelVisit(client: PoolClient, actor: ActorContext, assetId: string, reason: string) {
  const [asset] = await loadAssets(client, [assetId], true);
  if (!asset) throw new AuditHttpError(404, 'Asset not found.');
  const v = await openVisit(client, assetId);
  if (!v) throw new AuditHttpError(409, `${asset.asset_code} is not out for maintenance.`);
  await client.query(`UPDATE app.maintenance_logs SET state = 'cancelled', what_was_done = concat_ws(' · ', what_was_done, $2::text), updated_by = $3 WHERE id = $1`, [v.id, reason, actor.userId]);
  await restoreStatus(client, actor, v);
  await history(client, actor, [assetId], 'maintenance', { action: 'cancelled', note: reason });
  await logOps(client, actor, 'maintenance.cancelled', `Cancelled the service visit of ${asset.asset_code}: ${reason}`, { type: 'asset', id: assetId, branchId: asset.branch_id });
}

export interface RecordInput {
  assetId: string;
  scheduleId?: string | null;
  kind: Kind;
  performedOn: string;
  vendorId?: string | null;
  cost?: number | null;
  whatWasDone: string;
  conditionAfter?: string | null;
  reportFileId?: string | null;
  certificateFileId?: string | null;
}

export async function recordService(client: PoolClient, actor: ActorContext, input: RecordInput) {
  const today = await todayIso(client);
  if (input.performedOn > today) throw new AuditHttpError(400, 'The service date cannot be in the future.');
  await checkVendor(client, input.vendorId);
  const [asset] = await loadAssets(client, [input.assetId], true);
  if (!asset) throw new AuditHttpError(404, 'Asset not found.');
  if (asset.status === 'missing' || asset.status === 'disposed') throw new AuditHttpError(409, `${asset.asset_code} is ${asset.status}.`);
  const visit = await openVisit(client, asset.id);
  const scheduleId = input.scheduleId ?? visit?.schedule_id ?? null;
  let schedule: ScheduleRow | null = null;
  if (scheduleId) {
    schedule = await loadSchedule(client, scheduleId);
    const linked = await client.query(`SELECT 1 FROM app.maintenance_due WHERE schedule_id = $1 AND asset_id = $2`, [scheduleId, asset.id]);
    if (!linked.rowCount) throw new AuditHttpError(400, `${asset.asset_code} is not on that schedule.`);
  }
  if (schedule?.certificate_required && !input.certificateFileId) throw new AuditHttpError(400, 'This schedule requires a certificate. Upload the file first.');
  for (const fileId of [input.reportFileId, input.certificateFileId].filter(Boolean)) {
    const f = await client.query(`SELECT 1 FROM app.files WHERE id = $1 AND uploaded_by = $2`, [fileId, actor.userId]);
    if (!f.rowCount) throw new AuditHttpError(400, 'Upload the file again.');
  }
  if (input.conditionAfter) await requireLookup(client, 'condition', input.conditionAfter, 'Unknown condition.');
  const currency = (await client.query<{ c: string }>(`SELECT base_currency AS c FROM app.companies LIMIT 1`)).rows[0].c;

  const values = [input.kind, input.performedOn, input.vendorId ?? visit?.vendor_id ?? null, input.cost ?? null, input.cost === null || input.cost === undefined ? null : currency,
    input.whatWasDone, visit?.previous_status ?? asset.status, input.reportFileId ?? null, input.certificateFileId ?? null, scheduleId, actor.userId];
  let logId = visit?.id;
  if (visit) {
    await client.query(
      `UPDATE app.maintenance_logs SET state = 'done', kind = $2::app.maintenance_kind, performed_on = $3, vendor_id = $4, cost = $5, currency = $6,
              what_was_done = $7, asset_status_after = $8, report_file_id = $9, certificate_file_id = $10, schedule_id = $11, updated_by = $12 WHERE id = $1`,
      [visit.id, ...values],
    );
    await restoreStatus(client, actor, visit);
  } else {
    logId = (
      await client.query<{ id: string }>(
        `INSERT INTO app.maintenance_logs (company_id, asset_id, state, kind, performed_on, vendor_id, cost, currency, what_was_done, asset_status_after,
                                           report_file_id, certificate_file_id, schedule_id, created_by, updated_by)
         VALUES ($1, $2, 'done', $3::app.maintenance_kind, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13) RETURNING id`,
        [actor.companyId, asset.id, ...values],
      )
    ).rows[0].id;
  }
  if (input.conditionAfter) await client.query(`UPDATE app.assets SET condition = $2, updated_by = $3 WHERE id = $1`, [asset.id, input.conditionAfter, actor.userId]);

  let nextDue: string | null = null;
  if (schedule) {
    nextDue = addDays(input.performedOn, schedule.every_days);
    // An older service entered late does not pull the due date back
    await client.query(
      `UPDATE app.maintenance_due SET next_due_date = $3, last_done_date = $4, reminded_for = NULL, updated_by = $5
        WHERE schedule_id = $1 AND asset_id = $2 AND (last_done_date IS NULL OR last_done_date <= $4::date)`,
      [schedule.id, asset.id, nextDue, input.performedOn, actor.userId],
    );
  }
  await history(client, actor, [asset.id], 'maintenance', { action: 'done', kind: input.kind, on: input.performedOn, note: input.whatWasDone, nextDue: nextDue ?? undefined });
  await logOps(client, actor, 'maintenance.recorded', `Recorded ${KIND_LABEL[input.kind].toLowerCase()} for ${asset.asset_code}`, { type: 'asset', id: asset.id, branchId: asset.branch_id });
  return { id: logId!, nextDue };
}

export interface ContractInput {
  vendorId: string;
  name: string;
  startsOn?: string | null;
  endsOn: string;
  value?: number | null;
  note?: string | null;
  isActive?: boolean;
}

export async function saveContract(client: PoolClient, actor: ActorContext, id: string | null, input: ContractInput) {
  await checkVendor(client, input.vendorId);
  if (input.startsOn && input.startsOn > input.endsOn) throw new AuditHttpError(400, 'The end date is before the start date.');
  const currency = (await client.query<{ c: string }>(`SELECT base_currency AS c FROM app.companies LIMIT 1`)).rows[0].c;
  const values = [input.vendorId, input.name, input.startsOn ?? null, input.endsOn, input.value ?? null, input.value === null || input.value === undefined ? null : currency, input.note ?? null, input.isActive ?? true, actor.userId];
  let contractId = id;
  if (id) {
    const r = await client.query(
      `UPDATE app.service_contracts SET vendor_id = $2, name = $3, starts_on = $4, ends_on = $5, value = $6, currency = $7, note = $8, is_active = $9, updated_by = $10 WHERE id = $1`,
      [id, ...values],
    );
    if (!r.rowCount) throw new AuditHttpError(404, 'Contract not found.');
  } else {
    contractId = (
      await client.query<{ id: string }>(
        `INSERT INTO app.service_contracts (company_id, vendor_id, name, starts_on, ends_on, value, currency, note, is_active, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) RETURNING id`,
        [actor.companyId, ...values],
      )
    ).rows[0].id;
  }
  await logOps(client, actor, id ? 'maintenance.contract_updated' : 'maintenance.contract_created', `${id ? 'Changed' : 'Added'} service contract ${input.name}`, { type: 'service_contract', id: contractId });
  return { id: contractId! };
}

// ---------------------------------------------------------------------------
// Daily reminders
// ---------------------------------------------------------------------------

/**
 * One in-app notification per person for what has come into its reminder window.
 * Marks each record, so running it again the same day sends nothing new.
 */
export async function sendDueReminders(client: PoolClient, companyId: string, dueSoonDays: number): Promise<{ maintenance: number; checkouts: number }> {
  const maintenance = (
    await client.query<{ branch_id: string; user_id: string | null; n: number; first: string }>(
      `WITH due AS (
         UPDATE app.maintenance_due d SET reminded_for = d.next_due_date
           FROM app.maintenance_schedules s, app.assets a
          WHERE s.id = d.schedule_id AND s.is_active AND s.remind_days_before IS NOT NULL AND a.id = d.asset_id AND a.is_active
            AND d.next_due_date <= current_date + s.remind_days_before AND d.reminded_for IS DISTINCT FROM d.next_due_date
         RETURNING d.next_due_date, a.branch_id, a.location_id
       )
       SELECT due.branch_id, e.user_id, count(*)::int AS n, min(due.next_due_date)::text AS first
         FROM due JOIN app.locations l ON l.id = due.location_id LEFT JOIN app.employees e ON e.id = l.custodian_employee_id
        GROUP BY 1, 2`,
    )
  ).rows;
  for (const r of maintenance) {
    const to = r.user_id ? [r.user_id] : await roleUsers(client, 'Branch Manager', r.branch_id);
    await notify(client, companyId, 'maintenance_due', to, `${r.n} asset(s) due for maintenance`, `Earliest due ${r.first}.`, { link: '/operations/maintenance', branchId: r.branch_id }, { dedupeKey: `maintenance_due:${r.branch_id}:${r.user_id ?? 'managers'}:${r.first}` });
  }

  const checkouts = (
    await client.query<{ branch_id: string; user_id: string | null; employee_code: string; n: number }>(
      `WITH due AS (
         UPDATE app.checkouts c SET reminded_at = now()
           FROM app.assets a
          WHERE a.id = c.asset_id AND c.checked_in_at IS NULL AND c.status <> 'lost' AND c.reminded_at IS NULL
            AND c.due_at < current_date + $1::int + 1
         RETURNING c.employee_id, a.branch_id
       )
       SELECT due.branch_id, e.user_id, e.employee_code, count(*)::int AS n FROM due JOIN app.employees e ON e.id = due.employee_id GROUP BY 1, 2, 3`,
      [dueSoonDays],
    )
  ).rows;
  const managers = new Map<string, number>();
  for (const r of checkouts) {
    if (r.user_id) await notify(client, companyId, 'checkout_overdue', [r.user_id], `${r.n} checked-out asset(s) due back`, `Held by ${r.employee_code}.`, { link: '/operations/check-outs', branchId: r.branch_id }, { dedupeKey: `checkout_due:${r.user_id}:${new Date().toISOString().slice(0, 10)}` });
    managers.set(r.branch_id, (managers.get(r.branch_id) ?? 0) + r.n);
  }
  for (const [branchId, n] of managers) {
    await notify(client, companyId, 'checkout_overdue', await roleUsers(client, 'Branch Manager', branchId), `${n} check-out(s) due or overdue`, 'See Operations › Check-outs.', { link: '/operations/check-outs', branchId }, { dedupeKey: `checkout_due:${branchId}:${new Date().toISOString().slice(0, 10)}` });
  }
  return {
    maintenance: maintenance.reduce((s, r) => s + r.n, 0),
    checkouts: checkouts.reduce((s, r) => s + r.n, 0),
  };
}
