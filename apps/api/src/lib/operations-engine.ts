import type { PoolClient } from 'pg';
import { usersForRole } from './approvals.js';
import { AuditHttpError, findMoveFreeze, type ActorContext } from './audit-engine.js';
import { elevated, notify } from './missing-engine.js';

/**
 * Shared pieces of Operations: which statuses belong to a flow, what may be selected,
 * moving an asset, history, activity log and settings. All run inside withTenantContext.
 * "One open operation per asset" is enforced by app.operation_locks (database triggers).
 */

export type OperationType = 'transfer' | 'checkout' | 'service' | 'disposal';

const OPERATION_TEXT: Record<OperationType, string> = {
  transfer: 'on a transfer',
  checkout: 'checked out',
  service: 'out for maintenance',
  disposal: 'on a disposal request',
};

/** Statuses set and cleared only by their own flow, never by editing the asset. */
export const MANAGED_STATUSES: Record<string, string> = {
  missing: 'Missing is set by audits and cleared from the Missing page or a handheld read.',
  checked_out: 'Checked out is set by checking the asset out and in on a handheld.',
  in_transit: 'In transit is set by scanning a transfer out and in.',
  under_repair: 'Under maintenance is set from Operations › Maintenance.',
  disposed: 'Disposed is set by an approved disposal or write-off.',
};

/** Reason a status change by hand is refused, or null when it is allowed. */
export function managedStatusError(from: string | null, to: string): string | null {
  if (from === to) return null;
  const hit = MANAGED_STATUSES[to] ?? (from ? MANAGED_STATUSES[from] : undefined);
  return hit ? `${hit} It cannot be changed by hand.` : null;
}

const listCodes = (codes: string[]) => (codes.length > 5 ? `${codes.slice(0, 5).join(', ')} and ${codes.length - 5} more` : codes.join(', '));

/** Refuses when any of the assets is held by one of these operations. */
export async function assertNotLocked(client: PoolClient, assetIds: string[], types: OperationType[], action: string) {
  if (assetIds.length === 0) return;
  const rows = (
    await elevated(client, () =>
      client.query<{ asset_code: string; op_type: OperationType }>(
        `SELECT a.asset_code, l.op_type FROM app.operation_locks l JOIN app.assets a ON a.id = l.asset_id
          WHERE l.asset_id = ANY($1::uuid[]) AND l.op_type = ANY($2::text[]) ORDER BY a.asset_code`,
        [assetIds, types],
      ),
    )
  ).rows;
  if (rows.length === 0) return;
  const first = rows[0].op_type;
  throw new AuditHttpError(409, `Cannot ${action}: ${listCodes(rows.filter((r) => r.op_type === first).map((r) => r.asset_code))} ${rows.length > 1 ? 'are' : 'is'} ${OPERATION_TEXT[first]}.`);
}

export interface OperationAsset {
  id: string;
  asset_code: string;
  name: string;
  branch_id: string;
  branch_name: string;
  location_id: string;
  status: string;
  custodian_employee_id: string | null;
  book_value: string | null;
  lock: OperationType | null;
}

export async function loadAssets(client: PoolClient, assetIds: string[], lockRows = false): Promise<OperationAsset[]> {
  return (
    await client.query<OperationAsset>(
      `SELECT a.id, a.asset_code, a.name, a.branch_id, b.name AS branch_name, a.location_id, a.status, a.custodian_employee_id, a.book_value::text,
              (SELECT l.op_type FROM app.operation_locks l WHERE l.asset_id = a.id) AS lock
         FROM app.assets a JOIN app.branches b ON b.id = a.branch_id
        WHERE a.id = ANY($1::uuid[]) AND a.is_active = true
        ORDER BY a.asset_code${lockRows ? ' FOR UPDATE OF a' : ''}`,
      [Array.from(new Set(assetIds))],
    )
  ).rows;
}

/** The reason an asset cannot start a new operation, or null. */
export function unavailableReason(a: OperationAsset): string | null {
  if (a.status === 'missing') return 'is missing';
  if (a.status === 'disposed') return 'is disposed';
  if (a.lock) return `is ${OPERATION_TEXT[a.lock]}`;
  if (MANAGED_STATUSES[a.status]) return `is ${a.status.replace(/_/g, ' ')}`;
  return null;
}

/** Loads (and row-locks) assets that must all be free to start an operation. */
export async function requireAvailable(client: PoolClient, assetIds: string[]): Promise<OperationAsset[]> {
  const ids = Array.from(new Set(assetIds));
  const rows = await loadAssets(client, ids, true);
  if (rows.length !== ids.length) throw new AuditHttpError(409, 'Some of the selected assets no longer exist or are outside your branches. Refresh and select again.');
  const bad = rows.map((r) => ({ r, why: unavailableReason(r) })).filter((x) => x.why);
  if (bad.length > 0) {
    throw new AuditHttpError(409, `${bad.slice(0, 5).map((x) => `${x.r.asset_code} ${x.why}`).join('; ')}${bad.length > 5 ? ` and ${bad.length - 5} more` : ''}.`);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// History, movements, log, notifications
// ---------------------------------------------------------------------------
export async function history(
  client: PoolClient,
  actor: ActorContext,
  assetIds: string[],
  eventType: string,
  payload: Record<string, unknown>,
  opts: { deviceId?: string | null; at?: Date } = {},
) {
  if (assetIds.length === 0) return;
  await client.query(
    `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id, occurred_at)
     SELECT $1, x, $2::app.asset_event_type, $3::jsonb, $4, $5, $6 FROM unnest($7::uuid[]) x`,
    [actor.companyId, eventType, JSON.stringify(payload), actor.userId, opts.deviceId ?? null, opts.at ?? new Date(), assetIds],
  );
}

export async function logOps(
  client: PoolClient,
  actor: ActorContext,
  action: string,
  summary: string,
  entity: { type: string; id: string | null; branchId?: string | null; deviceId?: string | null; category?: string },
) {
  await client.query(
    `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, ip, category, module, action, entity_type, entity_id, branch_id, summary)
     VALUES ($1, $2, $3, $4::inet, $5, 'operations', $6, $7, $8, $9, $10)`,
    [actor.companyId, actor.userId || null, entity.deviceId ?? null, actor.ip ?? null, entity.category ?? (entity.deviceId ? 'device' : 'data'), action, entity.type, entity.id, entity.branchId ?? null, summary],
  );
}

export async function roleUsers(client: PoolClient, roleName: string, branchId: string | null): Promise<string[]> {
  const role = (await client.query<{ id: string }>(`SELECT id FROM app.roles WHERE name = $1 LIMIT 1`, [roleName])).rows[0];
  return role ? usersForRole(client, role.id, branchId) : [];
}

export { notify };

/** A move into or out of a location under audit waits until the audit is submitted. */
export async function assertNoAuditFreeze(client: PoolClient, locationIds: Array<string | null>) {
  const ids = locationIds.filter((x): x is string => Boolean(x));
  if (ids.length === 0) return;
  const paths = (await elevated(client, () => client.query<{ path: string }>(`SELECT path::text FROM app.locations WHERE id = ANY($1::uuid[])`, [ids]))).rows;
  const frozen = await findMoveFreeze(client, paths.map((p) => p.path));
  if (frozen) throw new AuditHttpError(409, frozen);
}

/** Changes where an asset is registered, with its movement row and history. No-op when it is already there. */
export async function moveAsset(
  client: PoolClient,
  actor: ActorContext,
  input: { assetId: string; toLocationId: string; source: 'mobile_move' | 'transfer_receive' | 'checkin' | 'data_correction'; refId?: string | null; deviceId?: string | null; reasonCode?: string | null; at?: Date },
): Promise<boolean> {
  return elevated(client, async () => {
    const cur = (await client.query<{ location_id: string }>(`SELECT location_id FROM app.assets WHERE id = $1 FOR UPDATE`, [input.assetId])).rows[0];
    if (!cur || cur.location_id === input.toLocationId) return false;
    const to = (await client.query<{ branch_id: string; name: string }>(`SELECT branch_id, name FROM app.locations WHERE id = $1 AND is_active = true`, [input.toLocationId])).rows[0];
    if (!to) throw new AuditHttpError(404, 'Destination location not found.');
    await client.query(`UPDATE app.assets SET location_id = $2, branch_id = $3, updated_by = $4 WHERE id = $1`, [input.assetId, input.toLocationId, to.branch_id, actor.userId]);
    await client.query(
      `INSERT INTO app.movements (company_id, asset_id, from_location_id, to_location_id, reason_code, source, ref_id, actor_user_id, device_id, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6::app.movement_source, $7, $8, $9, $10)`,
      [actor.companyId, input.assetId, cur.location_id, input.toLocationId, input.reasonCode ?? null, input.source, input.refId ?? null, actor.userId, input.deviceId ?? null, input.at ?? new Date()],
    );
    await history(client, actor, [input.assetId], 'moved', { to: to.name, source: input.source }, { deviceId: input.deviceId, at: input.at });
    return true;
  });
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
export interface OperationsSettings {
  defaultCheckoutDays: number;
  dueSoonDays: number;
  transferOverdueDays: number;
  maintenanceDueSoonDays: number;
  contractWarningDays: number;
  liveRefreshSeconds: number;
}

export async function getOperationsSettings(client: PoolClient): Promise<OperationsSettings> {
  const s = (await client.query<{ o: Record<string, unknown> | null }>(`SELECT settings->'operations' AS o FROM app.companies LIMIT 1`)).rows[0]?.o ?? {};
  const num = (v: unknown, d: number) => (typeof v === 'number' && v >= 0 ? v : d);
  return {
    defaultCheckoutDays: num(s.default_checkout_days, 14),
    dueSoonDays: num(s.due_soon_days, 7),
    transferOverdueDays: num(s.transfer_overdue_days, 7),
    maintenanceDueSoonDays: num(s.maintenance_due_soon_days, 7),
    contractWarningDays: num(s.contract_warning_days, 90),
    liveRefreshSeconds: Math.max(5, num(s.live_refresh_seconds, 30)),
  };
}

export async function requireLookup(client: PoolClient, listType: string, code: string, message: string) {
  const r = await client.query(`SELECT 1 FROM app.lookup_values WHERE list_type = $1 AND code = $2 AND is_active = true`, [listType, code]);
  if (!r.rowCount) throw new AuditHttpError(400, message);
}
