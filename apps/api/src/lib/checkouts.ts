import type { PoolClient } from 'pg';
import { addDays, AuditHttpError, nextNumber, todayIso, type ActorContext } from './audit-engine.js';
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
  if (!input.signature) throw new AuditHttpError(400, 'The employee must sign for the assets.');

  const found = await resolveTargets(client, input.epcs, input.assetIds);
  if (found.unknown.length > 0) throw new AuditHttpError(409, `${found.unknown.length} item(s) are not in the register.`);
  const assets = await requireAvailable(client, found.assets.map((a) => a.id));
  const elsewhere = assets.filter((a) => a.branch_id !== input.device.branch_id);
  if (elsewhere.length > 0) throw new AuditHttpError(409, `${elsewhere.slice(0, 5).map((a) => a.asset_code).join(', ')} registered in another branch.`);

  const signature = await saveFile(client, actor, { data: input.signature, name: `signature-${employee.employee_code}.png`, deviceId: input.device.id });
  const codes: string[] = [];
  for (const a of assets) {
    const code = await nextNumber(client, 'checkout', 'CHK-');
    codes.push(code);
    await client.query(
      `INSERT INTO app.checkouts (company_id, checkout_code, asset_id, employee_id, checked_out_at, checked_out_by, checked_out_device_id, due_at,
                                  signature_file_id, previous_status, previous_custodian_id, client_ref, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, ($8::date + time '23:59:59'), $9, $10, $11, $12, $13, $6)`,
      [actor.companyId, code, a.id, employee.id, input.at, actor.userId, input.device.id, dueDate, signature.id, a.status, a.custodian_employee_id, input.clientRef, input.note ?? null],
    );
  }
  const ids = assets.map((a) => a.id);
  await client.query(`UPDATE app.assets SET status = 'checked_out', custodian_employee_id = $2, updated_by = $3 WHERE id = ANY($1::uuid[])`, [ids, employee.id, actor.userId]);
  await history(client, actor, ids, 'checked_out', { employee: employee.employee_code, due: dueDate }, { deviceId: input.device.id, at: input.at });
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
  await client.query(
    `UPDATE app.checkouts SET status = 'returned', checked_in_at = GREATEST($2, checked_out_at), checked_in_by = $3, checkin_condition = $4,
            close_method = $5, close_note = $6, updated_by = $3 WHERE id = $1`,
    [c.id, input.at, actor.userId, input.condition ?? null, input.method, input.note ?? null],
  );
  // A leaver does not get the asset back as custodian
  const custodian = c.previous_custodian_id === c.employee_id && c.left_on ? null : c.previous_custodian_id;
  await client.query(
    `UPDATE app.assets SET status = CASE WHEN status = 'checked_out' THEN COALESCE($2, 'in_use') ELSE status END,
            custodian_employee_id = $3, condition = COALESCE($4, condition), updated_by = $5 WHERE id = $1`,
    [c.asset_id, c.previous_status, custodian, input.condition ?? null, actor.userId],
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
