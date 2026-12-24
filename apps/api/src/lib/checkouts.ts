import type { PoolClient } from 'pg';
import { addDays, AuditHttpError, nextNumber, todayIso, type ActorContext } from './audit-engine.js';
import { emailConfigured, sendMail } from './mailer.js';
import { saveFile } from './files.js';
import { elevated, recordSightings } from './missing-engine.js';
import { getOperationsSettings, history, logOps, moveAsset, notify, assertNoAuditFreeze, requireAvailable, roleUsers } from './operations-engine.js';
import { resolveTargets } from './transfers.js';

/**
 * Check-outs to employees and leaver clearance. A check-out is open while checked_in_at is empty;
 * "overdue" and "due soon" are worked out from due_at and never stored.
 */

export interface Employee {
  id: string;
  employee_code: string;
  full_name: string;
  job_title: string | null;
  branch_id: string | null;
  branch_name: string | null;
  user_id: string | null;
  left_on: string | null;
  has_left: boolean;
  is_active: boolean;
}

const EMPLOYEE_SELECT = `SELECT e.id, e.employee_code, e.full_name, e.job_title, e.branch_id, b.name AS branch_name, e.user_id, e.left_on::text,
       COALESCE(e.left_on < current_date, false) AS has_left, e.is_active
  FROM app.employees e LEFT JOIN app.branches b ON b.id = e.branch_id`;

export async function loadEmployee(client: PoolClient, id: string): Promise<Employee> {
  const e = (await client.query<Employee>(`${EMPLOYEE_SELECT} WHERE e.id = $1`, [id])).rows[0];
  if (!e) throw new AuditHttpError(404, 'Employee not found.');
  return e;
}

/** Badge value or employee code, as read by the handheld. */
export async function findEmployee(client: PoolClient, badge: string): Promise<Employee> {
  const e = (await client.query<Employee>(`${EMPLOYEE_SELECT} WHERE e.badge_value = $1 OR upper(e.employee_code) = upper($1) ORDER BY (e.badge_value = $1) DESC LIMIT 1`, [badge])).rows[0];
  if (!e) throw new AuditHttpError(404, 'No employee matches that badge.');
  return e;
}

export interface CheckOutInput {
  device: { id: string; branch_id: string };
  badge: string;
  epcs: string[];
  assetIds?: string[];
  dueDate?: string | null;
  signature?: Buffer | null;
  note?: string | null;
  clientRef: string;
  at: Date;
}

export async function checkOut(client: PoolClient, actor: ActorContext, input: CheckOutInput) {
  const dup = (await client.query<{ checkout_code: string }>(`SELECT checkout_code FROM app.checkouts WHERE client_ref = $1 ORDER BY checkout_code`, [input.clientRef])).rows;
  if (dup.length > 0) return { repeated: true, codes: dup.map((d) => d.checkout_code), dueDate: null as string | null };

  const employee = await findEmployee(client, input.badge);
  if (!employee.is_active || employee.has_left) throw new AuditHttpError(409, `${employee.employee_code} has left or is inactive.`);
  const today = await todayIso(client);
  const settings = await getOperationsSettings(client);
  const dueDate = input.dueDate ?? addDays(today, settings.defaultCheckoutDays);
  if (dueDate < today) throw new AuditHttpError(400, 'The due date cannot be in the past.');

  const found = await resolveTargets(client, input.epcs, input.assetIds);
  if (found.unknown.length > 0) throw new AuditHttpError(409, `${found.unknown.length} item(s) are not in the register.`);
  const assets = await requireAvailable(client, found.assets.map((a) => a.id));
  const elsewhere = assets.filter((a) => a.branch_id !== input.device.branch_id);
  if (elsewhere.length > 0) throw new AuditHttpError(409, `${elsewhere.slice(0, 5).map((a) => a.asset_code).join(', ')} registered in another branch.`);

  const signature = input.signature && input.signature.length > 0
    ? await saveFile(client, actor, { data: input.signature, name: `signature-${employee.employee_code}.png`, deviceId: input.device.id })
    : null;
  const codes: string[] = [];
  for (const a of assets) {
    const code = await nextNumber(client, 'checkout', 'CHK-');
    codes.push(code);
    await client.query(
      `INSERT INTO app.checkouts (company_id, checkout_code, asset_id, employee_id, checked_out_at, checked_out_by, checked_out_device_id, due_at,
                                  signature_file_id, previous_status, previous_custodian_id, client_ref, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, ($8::date + time '23:59:59'), $9, $10, $11, $12, $13, $6)`,
      [actor.companyId, code, a.id, employee.id, input.at, actor.userId, input.device.id, dueDate, signature?.id ?? null, a.status, a.custodian_employee_id, input.clientRef, input.note ?? null],
    );
  }
  const ids = assets.map((a) => a.id);
  await client.query(
    `UPDATE app.assets SET status = 'checked_out', custodian_employee_id = $2, usage_count = usage_count + 1, last_used_at = $4, updated_by = $3 WHERE id = ANY($1::uuid[])`,
    [ids, employee.id, actor.userId, input.at],
  );
  await history(client, actor, ids, 'checked_out', {
    checkoutCode: codes[0], employee: employee.employee_code, employeeName: employee.full_name, due: dueDate, signed: Boolean(signature), note: input.note ?? undefined,
  }, { deviceId: input.device.id, at: input.at });
  await recordSightings(client, actor, { device: input.device, locationId: null, source: 'move', reads: input.epcs.map((epc) => ({ epc, seenAt: input.at.toISOString() })), recover: false });
  await logOps(client, actor, 'checkout.created', `Checked out ${assets.length} asset(s) to ${employee.employee_code} until ${dueDate}`, {
    type: 'employee', id: employee.id, branchId: input.device.branch_id, deviceId: input.device.id,
  });
  return { repeated: false, codes, dueDate };
}

interface OpenCheckout {
  id: string;
  checkout_code: string;
  asset_id: string;
  asset_code: string;
  employee_id: string;
  employee_code: string;
  left_on: string | null;
  branch_id: string;
  location_id: string;
  status: string;
  previous_status: string | null;
  previous_custodian_id: string | null;
}

async function openCheckouts(client: PoolClient, where: 'asset' | 'id', ids: string[]): Promise<OpenCheckout[]> {
  return (
    await client.query<OpenCheckout>(
      `SELECT c.id, c.checkout_code, c.asset_id, a.asset_code, c.employee_id, e.employee_code, e.left_on::text, a.branch_id, a.location_id, a.status,
              c.previous_status, c.previous_custodian_id
         FROM app.checkouts c JOIN app.assets a ON a.id = c.asset_id JOIN app.employees e ON e.id = c.employee_id
        WHERE ${where === 'asset' ? 'c.asset_id' : 'c.id'} = ANY($1::uuid[]) AND c.checked_in_at IS NULL AND c.status <> 'lost'
        FOR UPDATE OF c`,
      [ids],
    )
  ).rows;
}

/** Ends a check-out and gives the asset back its earlier status and custodian. */
async function closeCheckout(
  client: PoolClient,
  actor: ActorContext,
  c: OpenCheckout,
  input: { method: 'scan' | 'without_scan'; condition?: string | null; note?: string | null; deviceId?: string | null; at: Date },
) {
  const closed = (
    await client.query<{ mins: number }>(
      `UPDATE app.checkouts SET status = 'returned', checked_in_at = GREATEST($2, checked_out_at), checked_in_by = $3, checkin_condition = $4,
              close_method = $5, close_note = $6, updated_by = $3
        WHERE id = $1
        RETURNING GREATEST(0, ROUND(EXTRACT(EPOCH FROM (GREATEST($2, checked_out_at) - checked_out_at)) / 60.0))::int AS mins`,
      [c.id, input.at, actor.userId, input.condition ?? null, input.method, input.note ?? null],
    )
  ).rows[0];
  // A leaver does not get the asset back as custodian
  const custodian = c.previous_custodian_id === c.employee_id && c.left_on ? null : c.previous_custodian_id;
  await client.query(
    `UPDATE app.assets SET status = CASE WHEN status = 'checked_out' THEN COALESCE($2, 'in_use') ELSE status END,
            custodian_employee_id = $3, condition = COALESCE($4, condition),
            total_usage_minutes = total_usage_minutes + $6, updated_by = $5 WHERE id = $1`,
    [c.asset_id, c.previous_status, custodian, input.condition ?? null, actor.userId, closed?.mins ?? 0],
  );
  await history(client, actor, [c.asset_id], 'checked_in', { employee: c.employee_code, method: input.method, condition: input.condition ?? undefined, note: input.note ?? undefined }, { deviceId: input.deviceId, at: input.at });
}

export interface CheckInInput {
  device: { id: string; branch_id: string };
  epcs: string[];
  assetIds?: string[];
  damagedEpcs?: string[];
  damagedAssetIds?: string[];
  toLocationId?: string | null;
  at: Date;
}

export async function checkIn(client: PoolClient, actor: ActorContext, input: CheckInInput) {
  const found = await resolveTargets(client, input.epcs, input.assetIds);
  // First notice the reads: a missing asset handed back is recovered before it is returned
  await recordSightings(client, actor, { device: input.device, locationId: input.toLocationId ?? null, source: 'move', reads: input.epcs.map((epc) => ({ epc, seenAt: input.at.toISOString() })), recover: true });
  const damaged = new Set([...(input.damagedEpcs ?? []).flatMap((e) => found.assets.filter((a) => a.epc === e).map((a) => a.id)), ...(input.damagedAssetIds ?? [])]);
  const open = await openCheckouts(client, 'asset', found.assets.map((a) => a.id));
  if (input.toLocationId) {
    const loc = (await elevated(client, () => client.query<{ branch_id: string }>(`SELECT branch_id FROM app.locations WHERE id = $1 AND is_active = true`, [input.toLocationId]))).rows[0];
    if (!loc) throw new AuditHttpError(400, 'Location not found.');
    const wrong = open.filter((c) => c.branch_id !== loc.branch_id);
    if (wrong.length > 0) throw new AuditHttpError(409, `${wrong.map((c) => c.asset_code).join(', ')} belongs to another branch. Use a transfer to move it.`);
    await assertNoAuditFreeze(client, [input.toLocationId, ...open.map((c) => c.location_id)]);
  }
  const flagged: string[] = [];
  for (const c of open) {
    if (c.branch_id !== input.device.branch_id) throw new AuditHttpError(409, `Return ${c.asset_code} to a handheld in its own branch.`);
    const isDamaged = damaged.has(c.asset_id);
    await closeCheckout(client, actor, c, { method: 'scan', condition: isDamaged ? 'damaged' : null, deviceId: input.device.id, at: input.at });
    if (input.toLocationId) await moveAsset(client, actor, { assetId: c.asset_id, toLocationId: input.toLocationId, source: 'checkin', refId: c.id, deviceId: input.device.id, at: input.at });
    if (isDamaged) flagged.push(c.asset_code);
  }
  if (flagged.length > 0) {
    await notify(client, actor.companyId, 'checkout_damaged', await roleUsers(client, 'Branch Manager', input.device.branch_id), `${flagged.length} asset(s) returned damaged`,
      `${flagged.slice(0, 5).join(', ')} need maintenance.`, { link: '/operations/maintenance' });
  }
  if (open.length > 0) {
    await logOps(client, actor, 'checkout.returned', `Checked in ${open.length} asset(s)${flagged.length ? `, ${flagged.length} damaged` : ''}`, {
      type: 'checkout', id: open[0].id, branchId: input.device.branch_id, deviceId: input.device.id,
    });
  }
  const returned = new Set(open.map((c) => c.asset_id));
  return {
    returned: open.map((c) => c.asset_code),
    damaged: flagged,
    notCheckedOut: found.assets.filter((a) => !returned.has(a.id)).map((a) => a.asset_code),
    unknown: found.unknown,
  };
}

async function oneOpen(client: PoolClient, id: string): Promise<OpenCheckout> {
  const c = (await openCheckouts(client, 'id', [id]))[0];
  if (!c) throw new AuditHttpError(409, 'This check-out is already closed or outside your branches. Refresh the list.');
  return c;
}

export async function closeWithoutScan(client: PoolClient, actor: ActorContext, id: string, note: string) {
  const c = await oneOpen(client, id);
  await closeCheckout(client, actor, c, { method: 'without_scan', note, at: new Date() });
  await logOps(client, actor, 'checkout.closed_without_scan', `Returned ${c.asset_code} from ${c.employee_code} without a scan: ${note}`, { type: 'checkout', id, branchId: c.branch_id });
}

export async function extendCheckout(client: PoolClient, actor: ActorContext, id: string, dueDate: string) {
  const c = await oneOpen(client, id);
  if (dueDate < (await todayIso(client))) throw new AuditHttpError(400, 'The due date cannot be in the past.');
  await client.query(`UPDATE app.checkouts SET due_at = ($2::date + time '23:59:59'), reminded_at = NULL, updated_by = $3 WHERE id = $1`, [id, dueDate, actor.userId]);
  await logOps(client, actor, 'checkout.extended', `Moved the due date of ${c.asset_code} to ${dueDate}`, { type: 'checkout', id, branchId: c.branch_id });
}

/** Employees are told through their user account; without one the branch managers are asked to tell them. */
async function reminderRecipients(client: PoolClient, employee: Employee): Promise<string[]> {
  const managers = employee.branch_id ? await roleUsers(client, 'Branch Manager', employee.branch_id) : await roleUsers(client, 'Company Admin', null);
  return Array.from(new Set([...(employee.user_id ? [employee.user_id] : []), ...managers]));
}

export async function remindCheckout(client: PoolClient, actor: ActorContext, id: string): Promise<{ recipients: number }> {
  const c = await oneOpen(client, id);
  const recipients = await reminderRecipients(client, await loadEmployee(client, c.employee_id));
  await notify(client, actor.companyId, 'checkout_overdue', recipients, `Return ${c.asset_code}`, `Held by ${c.employee_code}.`, { link: '/operations/check-outs', checkoutId: id });
  await client.query(`UPDATE app.checkouts SET reminded_at = now() WHERE id = $1`, [id]);
  await logOps(client, actor, 'checkout.reminded', `Reminded about ${c.asset_code} (${c.employee_code})`, { type: 'checkout', id, branchId: c.branch_id });
  return { recipients: recipients.length };
}

// ---------------------------------------------------------------------------
// Clearance
// ---------------------------------------------------------------------------
export interface ClearanceItem {
  asset_id: string;
  asset_code: string;
  name: string;
  checkout_id: string | null;
  how: 'checked_out' | 'custodian' | 'missing' | 'returned';
  since: Date | null;
}

/**
 * Everything a leaver still answers for, across all branches: open check-outs, assets in their
 * custody (including missing ones), and what they returned in the last 90 days.
 */
export async function clearanceItems(client: PoolClient, employeeId: string): Promise<ClearanceItem[]> {
  return (
    await elevated(client, () =>
      client.query<ClearanceItem>(
        `WITH open_co AS (
           SELECT c.id, c.asset_id, c.checked_out_at FROM app.checkouts c WHERE c.employee_id = $1 AND c.checked_in_at IS NULL AND c.status <> 'lost'
         ), held AS (
           SELECT a.id AS asset_id, a.asset_code, a.name, o.id AS checkout_id,
                  CASE WHEN a.status = 'missing' THEN 'missing' WHEN o.id IS NOT NULL THEN 'checked_out' ELSE 'custodian' END AS how,
                  CASE WHEN a.status = 'missing' THEN a.missing_since ELSE o.checked_out_at END AS since
             FROM app.assets a LEFT JOIN open_co o ON o.asset_id = a.id
            WHERE a.is_active AND a.status <> 'disposed' AND a.id IN (
                              SELECT x.id FROM app.assets x WHERE x.company_id = app.current_company_id() AND x.custodian_employee_id = $1
                              UNION SELECT c.asset_id FROM app.checkouts c WHERE c.company_id = app.current_company_id() AND c.employee_id = $1 AND c.checked_in_at IS NULL AND c.status <> 'lost')
         ), returned AS (
           SELECT DISTINCT ON (a.id) a.id AS asset_id, a.asset_code, a.name, c.id AS checkout_id, 'returned' AS how, c.checked_out_at AS since
             FROM app.checkouts c JOIN app.assets a ON a.id = c.asset_id
            WHERE c.employee_id = $1 AND c.checked_in_at > now() - interval '90 days' AND c.status = 'returned'
              AND NOT EXISTS (SELECT 1 FROM held h WHERE h.asset_id = a.id)
            ORDER BY a.id, c.checked_in_at DESC
         )
         SELECT * FROM (SELECT * FROM held UNION ALL SELECT * FROM returned) x ORDER BY (how = 'returned'), asset_code LIMIT 500`,
        [employeeId],
      ),
    )
  ).rows;
}

async function openClearance(client: PoolClient, actor: ActorContext, employee: Employee, items: ClearanceItem[]): Promise<string> {
  const out = items.filter((i) => i.checkout_id && i.how !== 'returned').length;
  const custody = items.filter((i) => !i.checkout_id).length;
  const existing = (await client.query<{ id: string }>(`SELECT id FROM app.employee_clearances WHERE employee_id = $1 AND status = 'open' FOR UPDATE`, [employee.id])).rows[0];
  if (existing) {
    await client.query(`UPDATE app.employee_clearances SET open_checkout_count = $2, custodian_asset_count = $3, leaving_on = $4, updated_by = $5 WHERE id = $1`,
      [existing.id, out, custody, employee.left_on, actor.userId]);
    return existing.id;
  }
  return (
    await client.query<{ id: string }>(
      `INSERT INTO app.employee_clearances (company_id, employee_id, requested_by, leaving_on, open_checkout_count, custodian_asset_count, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $3) RETURNING id`,
      [actor.companyId, employee.id, actor.userId, employee.left_on, out, custody],
    )
  ).rows[0].id;
}

export async function remindClearance(client: PoolClient, actor: ActorContext, employeeId: string) {
  const employee = await loadEmployee(client, employeeId);
  const items = await clearanceItems(client, employeeId);
  const held = items.filter((i) => i.how !== 'returned');
  if (held.length === 0) throw new AuditHttpError(409, 'Nothing is held. The clearance can be signed off.');
  const id = await openClearance(client, actor, employee, items);
  const recipients = await reminderRecipients(client, employee);
  await notify(client, actor.companyId, 'clearance_reminder', recipients, `${employee.employee_code} has ${held.length} asset(s) to return`,
    employee.left_on ? `Last day ${employee.left_on}.` : 'Clearance requested.', { link: '/operations/check-outs', employeeId });
  await client.query(`UPDATE app.employee_clearances SET reminded_at = now() WHERE id = $1`, [id]);
  await logOps(client, actor, 'clearance.reminded', `Reminded ${employee.employee_code} and their manager (${held.length} asset(s) held)`, { type: 'employee', id: employeeId, branchId: employee.branch_id });
  return { recipients: recipients.length };
}

export async function signOffClearance(client: PoolClient, actor: ActorContext, employeeId: string) {
  const employee = await loadEmployee(client, employeeId);
  await client.query(`SELECT 1 FROM app.employees WHERE id = $1 FOR UPDATE`, [employeeId]);
  const items = await clearanceItems(client, employeeId);
  const held = items.filter((i) => i.how !== 'returned');
  if (held.length > 0) throw new AuditHttpError(409, `${held.length} asset(s) are still held. Each must be returned, reassigned or written off.`);
  const id = await openClearance(client, actor, employee, items);
  await client.query(`UPDATE app.employee_clearances SET status = 'cleared', cleared_at = now(), cleared_by = $2, updated_by = $2 WHERE id = $1`, [id, actor.userId]);
  await logOps(client, actor, 'clearance.signed_off', `Signed off clearance for ${employee.employee_code}`, { type: 'employee', id: employeeId, branchId: employee.branch_id });
}

// ---------------------------------------------------------------------------
// Hybrid / Tagless Web & Non-Scanner Mobile Check-Out, Quick Usage & Custody History
// ---------------------------------------------------------------------------

export interface WebCheckOutInput {
  employeeId: string;
  assetIds: string[];
  dueDate?: string | null;
  condition?: string | null;
  purpose?: string | null;
  note?: string | null;
  channel?: 'web' | 'mobile_non_scanner';
}

export async function webCheckOut(client: PoolClient, actor: ActorContext, input: WebCheckOutInput) {
  const employee = await loadEmployee(client, input.employeeId);
  if (!employee.is_active || employee.has_left) throw new AuditHttpError(409, `${employee.employee_code} has left or is inactive.`);
  const today = await todayIso(client);
  const settings = await getOperationsSettings(client);
  const dueDate = input.dueDate ?? addDays(today, settings.defaultCheckoutDays);
  if (dueDate < today) throw new AuditHttpError(400, 'The due date cannot be in the past.');

  const assets = await requireAvailable(client, input.assetIds);
  const now = new Date();
  const channel = input.channel ?? 'web';
  const codes: string[] = [];
  for (const a of assets) {
    const code = await nextNumber(client, 'checkout', 'CHK-');
    codes.push(code);
    await client.query(
      `INSERT INTO app.checkouts (
         company_id, checkout_code, asset_id, employee_id, checked_out_at, checked_out_by, checked_out_device_id,
         due_at, signature_file_id, previous_status, previous_custodian_id, checkout_condition, purpose_note,
         checkout_channel, notes, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6, NULL, ($7::date + time '23:59:59'), NULL, $8, $9, $10, $11, $12, $13, $6)`,
      [
        actor.companyId, code, a.id, employee.id, now, actor.userId, dueDate,
        a.status, a.custodian_employee_id, input.condition ?? null,
        input.purpose ?? null, channel, input.note ?? null,
      ],
    );
  }
  const ids = assets.map((a) => a.id);
  await client.query(
    `UPDATE app.assets
        SET status = 'checked_out',
            custodian_employee_id = $2,
            condition = COALESCE($4, condition),
            usage_count = usage_count + 1,
            last_used_at = $5,
            updated_by = $3
      WHERE id = ANY($1::uuid[])`,
    [ids, employee.id, actor.userId, input.condition ?? null, now],
  );
  await history(client, actor, ids, 'checked_out', {
    employee: employee.employee_code, employeeName: employee.full_name, due: dueDate,
    channel, purpose: input.purpose ?? undefined, condition: input.condition ?? undefined,
  }, { at: now });
  await logOps(client, actor, 'checkout.web_created', `Issued ${assets.length} asset(s) to ${employee.full_name} (${employee.employee_code}) via ${channel} until ${dueDate}`, {
    type: 'employee', id: employee.id, branchId: assets[0]?.branch_id ?? employee.branch_id,
  });
  const triggered = await maybeTriggerUsageMaintenance(client, actor, ids);
  let emailSent = false;
  if (emailConfigured()) {
    const empEmail = (await client.query<{ email: string | null }>(`SELECT email FROM app.employees WHERE id = $1`, [employee.id])).rows[0]?.email;
    if (empEmail) {
      try {
        const list = assets.map((a) => `• ${a.asset_code}`).join('\n');
        const text = [
          `Hello ${employee.full_name},`,
          '',
          `The following asset(s) have been issued to your custody:`,
          list,
          '',
          `Due Date: ${dueDate}`,
          input.purpose ? `Purpose: ${input.purpose}` : null,
          input.condition ? `Condition at Handover: ${input.condition}` : null,
          '',
          `— ASSET LITE · Asset Management System`,
        ].filter((l) => l !== null).join('\n');
        await sendMail(empEmail, `ASSET LITE: Asset Handover Receipt (${codes[0] ?? 'Check-Out'})`, text);
        emailSent = true;
      } catch {
        // Best-effort SMTP receipt
      }
    }
  }
  return { codes, dueDate, count: assets.length, maintenanceTriggered: triggered, emailSent };
}

/**
 * Checks whether any asset has reached its usage-triggered preventive maintenance interval
 * (`usage_count - last_serviced_usage_count >= service_every_n_uses`) and opens a preventive
 * maintenance visit if one is not already open.
 */
export async function maybeTriggerUsageMaintenance(client: PoolClient, actor: ActorContext, assetIds: string[]) {
  if (assetIds.length === 0) return [];
  const due = (
    await client.query<{ id: string; asset_code: string; branch_id: string; status: string; usage_count: number; service_every_n_uses: number; last_serviced_usage_count: number }>(
      `SELECT a.id, a.asset_code, a.branch_id, a.status, a.usage_count, a.service_every_n_uses, a.last_serviced_usage_count
         FROM app.assets a
        WHERE a.id = ANY($1::uuid[])
          AND a.is_active = true
          AND a.service_every_n_uses IS NOT NULL
          AND (a.usage_count - a.last_serviced_usage_count) >= a.service_every_n_uses
          AND NOT EXISTS (SELECT 1 FROM app.maintenance_logs m WHERE m.asset_id = a.id AND m.state = 'open')`,
      [assetIds],
    )
  ).rows;
  const today = await todayIso(client);
  const triggered: Array<{ assetId: string; assetCode: string; maintenanceId: string }> = [];
  for (const a of due) {
    const usesSince = a.usage_count - a.last_serviced_usage_count;
    const note = `Auto-triggered preventive service: ${usesSince} uses since last service (rule: every ${a.service_every_n_uses} uses).`;
    const m = (
      await client.query<{ id: string }>(
        `INSERT INTO app.maintenance_logs (company_id, asset_id, schedule_id, kind, vendor_id, state, sent_on, previous_status, what_was_done, created_by, updated_by)
         VALUES ($1, $2, NULL, 'preventive'::app.maintenance_kind, NULL, 'open', $3, $4, $5, $6, $6) RETURNING id`,
        [actor.companyId, a.id, today, a.status, note, actor.userId],
      )
    ).rows[0];
    await client.query(`UPDATE app.assets SET last_serviced_usage_count = usage_count, updated_by = $2 WHERE id = $1`, [a.id, actor.userId]);
    await history(client, actor, [a.id], 'maintenance', { action: 'usage_triggered', usesSince, interval: a.service_every_n_uses });
    await logOps(client, actor, 'maintenance.usage_triggered', `Auto-created preventive maintenance for ${a.asset_code} (${usesSince}/${a.service_every_n_uses} uses)`, {
      type: 'asset', id: a.id, branchId: a.branch_id,
    });
    triggered.push({ assetId: a.id, assetCode: a.asset_code, maintenanceId: m.id });
  }
  return triggered;
}

export async function webReturnCheckout(
  client: PoolClient,
  actor: ActorContext,
  checkoutId: string,
  input: { condition?: string | null; note?: string | null },
) {
  const c = await oneOpen(client, checkoutId);
  await closeCheckout(client, actor, c, {
    method: 'without_scan',
    condition: input.condition ?? null,
    note: input.note ?? 'Returned via Web / Non-Scanner',
    at: new Date(),
  });
  await logOps(client, actor, 'checkout.web_returned', `Returned ${c.asset_code} from ${c.employee_code}${input.condition ? ` (${input.condition})` : ''}`, {
    type: 'checkout', id: checkoutId, branchId: c.branch_id,
  });
  return { ok: true, assetCode: c.asset_code };
}

export interface LogUsageInput {
  assetId: string;
  employeeId?: string | null;
  durationMinutes: number;
  meterReading?: number | null;
  meterUnit?: string | null;
  purpose?: string | null;
  conditionAfter?: string | null;
  notes?: string | null;
}

export async function logAssetUsage(client: PoolClient, actor: ActorContext, input: LogUsageInput) {
  const asset = (
    await client.query<{ id: string; asset_code: string; branch_id: string; is_active: boolean; status: string }>(
      `SELECT id, asset_code, branch_id, is_active, status FROM app.assets WHERE id = $1`,
      [input.assetId],
    )
  ).rows[0];
  if (!asset || !asset.is_active) throw new AuditHttpError(404, 'Asset not found.');
  if (asset.status === 'disposed') throw new AuditHttpError(409, 'Disposed assets cannot log usage.');

  let empCode: string | null = null;
  let empName: string | null = null;
  if (input.employeeId) {
    const emp = await loadEmployee(client, input.employeeId);
    empCode = emp.employee_code;
    empName = emp.full_name;
  }

  const now = new Date();
  const startedAt = new Date(now.getTime() - input.durationMinutes * 60_000);
  const row = (
    await client.query<{ id: string }>(
      `INSERT INTO app.asset_usage_logs (
         company_id, asset_id, employee_id, logged_by, started_at, ended_at, duration_minutes,
         meter_reading, meter_unit, purpose, condition_after, notes
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id`,
      [
        actor.companyId, asset.id, input.employeeId ?? null, actor.userId, startedAt, now,
        input.durationMinutes, input.meterReading ?? null, input.meterUnit ?? null,
        input.purpose ?? null, input.conditionAfter ?? null, input.notes ?? null,
      ],
    )
  ).rows[0];

  await client.query(
    `UPDATE app.assets
        SET usage_count = usage_count + 1,
            total_usage_minutes = total_usage_minutes + $2,
            last_used_at = $3,
            condition = COALESCE($4, condition),
            updated_by = $5
      WHERE id = $1`,
    [asset.id, input.durationMinutes, now, input.conditionAfter ?? null, actor.userId],
  );
  await history(client, actor, [asset.id], 'updated', {
    action: 'usage_logged', employee: empCode ?? undefined, employeeName: empName ?? undefined,
    durationMinutes: input.durationMinutes, meterReading: input.meterReading ?? undefined,
    meterUnit: input.meterUnit ?? undefined, purpose: input.purpose ?? undefined,
  }, { at: now });
  await logOps(client, actor, 'asset.usage_logged', `Logged usage of ${asset.asset_code} (${input.durationMinutes} min${empName ? ` by ${empName}` : ''})`, {
    type: 'asset', id: asset.id, branchId: asset.branch_id,
  });
  const triggered = await maybeTriggerUsageMaintenance(client, actor, [asset.id]);
  return { id: row.id, ok: true, maintenanceTriggered: triggered };
}

export async function updateAssetTrackingMode(
  client: PoolClient,
  actor: ActorContext,
  assetId: string,
  mode: 'rfid' | 'qr_barcode' | 'tagless',
) {
  const row = (
    await client.query<{ id: string; asset_code: string; branch_id: string; tracking_mode: string }>(
      `UPDATE app.assets SET tracking_mode = $2, updated_by = $3 WHERE id = $1 AND is_active = true
       RETURNING id, asset_code, branch_id, tracking_mode`,
      [assetId, mode, actor.userId],
    )
  ).rows[0];
  if (!row) throw new AuditHttpError(404, 'Asset not found.');
  await logOps(client, actor, 'asset.tracking_mode_changed', `Set ${row.asset_code} tracking mode to ${mode}`, {
    type: 'asset', id: row.id, branchId: row.branch_id,
  });
  return { id: row.id, trackingMode: row.tracking_mode };
}

export async function getAssetCustodyAndUsage(client: PoolClient, assetId: string) {
  const asset = (
    await client.query<{
      id: string; asset_code: string; name: string; status: string; tracking_mode: string;
      usage_count: number; total_usage_minutes: number; last_used_at: Date | null;
      service_every_n_uses: number | null; last_serviced_usage_count: number;
      custodian_name: string | null; custodian_code: string | null;
    }>(
      `SELECT a.id, a.asset_code, a.name, a.status, a.tracking_mode, a.usage_count, a.total_usage_minutes, a.last_used_at,
              a.service_every_n_uses, a.last_serviced_usage_count,
              e.full_name AS custodian_name, e.employee_code AS custodian_code
         FROM app.assets a
         LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
        WHERE a.id = $1`,
      [assetId],
    )
  ).rows[0];
  if (!asset) throw new AuditHttpError(404, 'Asset not found.');

  const checkouts = (
    await client.query<{
      id: string; checkout_code: string; employee_id: string; employee_code: string; employee_name: string;
      issued_by: string; checked_out_at: Date; checked_in_at: Date | null; due_at: Date | null;
      status: string; checkout_condition: string | null; checkin_condition: string | null;
      purpose_note: string | null; notes: string | null; checkout_channel: string;
    }>(
      `SELECT c.id, c.checkout_code, e.id AS employee_id, e.employee_code, e.full_name AS employee_name,
              u.full_name AS issued_by, c.checked_out_at, c.checked_in_at, c.due_at, c.status::text,
              c.checkout_condition, c.checkin_condition, c.purpose_note, c.notes, c.checkout_channel
         FROM app.checkouts c
         JOIN app.employees e ON e.id = c.employee_id
         JOIN app.users u ON u.id = c.checked_out_by
        WHERE c.asset_id = $1
        ORDER BY c.checked_out_at DESC
        LIMIT 100`,
      [assetId],
    )
  ).rows;

  const usageLogs = (
    await client.query<{
      id: string; employee_code: string | null; employee_name: string | null; logged_by: string;
      started_at: Date; ended_at: Date | null; duration_minutes: number;
      meter_reading: string | null; meter_unit: string | null; purpose: string | null;
      condition_after: string | null; notes: string | null;
    }>(
      `SELECT l.id, e.employee_code, e.full_name AS employee_name, u.full_name AS logged_by,
              l.started_at, l.ended_at, l.duration_minutes, l.meter_reading::text, l.meter_unit,
              l.purpose, l.condition_after, l.notes
         FROM app.asset_usage_logs l
         LEFT JOIN app.employees e ON e.id = l.employee_id
         JOIN app.users u ON u.id = l.logged_by
        WHERE l.asset_id = $1
        ORDER BY l.started_at DESC
        LIMIT 100`,
      [assetId],
    )
  ).rows;

  const uniqueSet = new Set<string>();
  checkouts.forEach((c) => uniqueSet.add(c.employee_code));
  usageLogs.forEach((l) => { if (l.employee_code) uniqueSet.add(l.employee_code); });

  const openCheckout = checkouts.find((c) => !c.checked_in_at && c.status !== 'lost') ?? null;
  const idleDays = asset.last_used_at
    ? Math.max(0, Math.floor((Date.now() - new Date(asset.last_used_at).getTime()) / 86_400_000))
    : null;

  const events = [
    ...checkouts.map((c) => ({
      id: c.id,
      kind: 'checkout' as const,
      code: c.checkout_code,
      recipientName: c.employee_name,
      recipientCode: c.employee_code,
      actorName: c.issued_by,
      startedAt: c.checked_out_at,
      endedAt: c.checked_in_at,
      dueAt: c.due_at,
      durationMinutes: Math.max(0, Math.round(((c.checked_in_at ? new Date(c.checked_in_at).getTime() : Date.now()) - new Date(c.checked_out_at).getTime()) / 60_000)),
      status: c.status,
      conditionOut: c.checkout_condition,
      conditionIn: c.checkin_condition,
      purpose: c.purpose_note ?? c.notes,
      channel: c.checkout_channel,
      meterReading: null as string | null,
      meterUnit: null as string | null,
    })),
    ...usageLogs.map((l) => ({
      id: l.id,
      kind: 'usage_log' as const,
      code: 'USE',
      recipientName: l.employee_name ?? l.logged_by,
      recipientCode: l.employee_code ?? 'SHARED',
      actorName: l.logged_by,
      startedAt: l.started_at,
      endedAt: l.ended_at,
      dueAt: null as Date | null,
      durationMinutes: l.duration_minutes,
      status: 'logged',
      conditionOut: null as string | null,
      conditionIn: l.condition_after,
      purpose: l.purpose ?? l.notes,
      channel: 'quick_use',
      meterReading: l.meter_reading,
      meterUnit: l.meter_unit,
    })),
  ].sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());

  return {
    summary: {
      assetId: asset.id,
      assetCode: asset.asset_code,
      assetName: asset.name,
      status: asset.status,
      trackingMode: asset.tracking_mode,
      usageCount: asset.usage_count,
      totalUsageMinutes: asset.total_usage_minutes,
      uniqueUsers: uniqueSet.size,
      lastUsedAt: asset.last_used_at,
      idleDays,
      serviceEveryNUses: asset.service_every_n_uses,
      lastServicedUsageCount: asset.last_serviced_usage_count,
      currentCustodian: asset.custodian_name ? { name: asset.custodian_name, code: asset.custodian_code } : null,
      openCheckoutId: openCheckout?.id ?? null,
    },
    events,
  };
}

export async function getUsageAnalytics(client: PoolClient, branchIds: string[] | null) {
  const modeCounts = (
    await client.query<{ tracking_mode: string; cnt: number }>(
      `SELECT tracking_mode, count(*)::int AS cnt
         FROM app.assets
        WHERE is_active = true AND status <> 'disposed' AND ($1::uuid[] IS NULL OR branch_id = ANY($1))
        GROUP BY tracking_mode`,
      [branchIds],
    )
  ).rows;

  const topUsed = (
    await client.query<{ id: string; asset_code: string; name: string; tracking_mode: string; usage_count: number; total_usage_minutes: number; last_used_at: Date | null }>(
      `SELECT id, asset_code, name, tracking_mode, usage_count, total_usage_minutes, last_used_at
         FROM app.assets
        WHERE is_active = true AND status <> 'disposed' AND usage_count > 0 AND ($1::uuid[] IS NULL OR branch_id = ANY($1))
        ORDER BY usage_count DESC, total_usage_minutes DESC
        LIMIT 10`,
      [branchIds],
    )
  ).rows;

  const idleAssets = (
    await client.query<{ id: string; asset_code: string; name: string; tracking_mode: string; usage_count: number; last_used_at: Date | null }>(
      `SELECT id, asset_code, name, tracking_mode, usage_count, last_used_at
         FROM app.assets
        WHERE is_active = true AND status NOT IN ('disposed', 'checked_out')
          AND (last_used_at IS NULL OR last_used_at < now() - interval '30 days')
          AND ($1::uuid[] IS NULL OR branch_id = ANY($1))
        ORDER BY last_used_at ASC NULLS FIRST, asset_code
        LIMIT 10`,
      [branchIds],
    )
  ).rows;

  const byMode = { rfid: 0, qr_barcode: 0, tagless: 0 };
  for (const m of modeCounts) {
    if (m.tracking_mode in byMode) byMode[m.tracking_mode as keyof typeof byMode] = m.cnt;
  }

  return {
    byMode,
    topUsed: topUsed.map((r) => ({
      assetId: r.id, assetCode: r.asset_code, name: r.name, trackingMode: r.tracking_mode,
      usageCount: r.usage_count, totalUsageMinutes: r.total_usage_minutes, lastUsedAt: r.last_used_at,
    })),
    idleAssets: idleAssets.map((r) => ({
      assetId: r.id, assetCode: r.asset_code, name: r.name, trackingMode: r.tracking_mode,
      usageCount: r.usage_count, lastUsedAt: r.last_used_at,
    })),
  };
}
