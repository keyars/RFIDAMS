import { emitEvent } from './webhooks.js';
import type { PoolClient } from 'pg';
import { chainFor, createApprovals, decideStep, skipPending, usersForRole, type Approver } from './approvals.js';
import { AuditHttpError, nextNumber, type ActorContext } from './audit-engine.js';
import { elevated, OPEN_CASE, openCases, recordSightings, recoverCases } from './missing-engine.js';
import {
  assertNoAuditFreeze,
  history,
  logOps,
  moveAsset,
  notify,
  requireAvailable,
  requireLookup,
  roleUsers,
} from './operations-engine.js';

/**
 * Transfers between branches: request → approve → scan out → scan in → resolve.
 * An item with is_open = true holds its asset (see app.operation_locks).
 */

export const DISCREPANCY_WATCHLIST = 'Transfer discrepancies';
const LINK = (id: string) => `/operations/transfers/${id}`;

export interface TransferRow {
  id: string;
  transfer_code: string;
  from_branch_id: string;
  to_branch_id: string;
  from_location_id: string | null;
  to_location_id: string | null;
  from_name: string;
  to_name: string;
  status: string;
  selection_mode: 'register' | 'on_handheld';
  requested_by: string;
  dispatch_device_id: string | null;
  receive_device_id: string | null;
}

export async function loadTransfer(client: PoolClient, id: string, lock = false): Promise<TransferRow> {
  const t = (
    await client.query<TransferRow>(
      `SELECT t.id, t.transfer_code, t.from_branch_id, t.to_branch_id, t.from_location_id, t.to_location_id, bf.name AS from_name, bt.name AS to_name,
              t.status::text, t.selection_mode, t.requested_by, t.dispatch_device_id, t.receive_device_id
         FROM app.transfers t
         JOIN app.branches bf ON bf.id = t.from_branch_id
         JOIN app.branches bt ON bt.id = t.to_branch_id
        WHERE t.id = $1${lock ? ' FOR UPDATE OF t' : ''}`,
      [id],
    )
  ).rows[0];
  if (!t) throw new AuditHttpError(404, 'Transfer not found.');
  return t;
}

const words = (s: string) => s.replace(/_/g, ' ');
function expectStatus(t: TransferRow, allowed: string[]) {
  if (!allowed.includes(t.status)) throw new AuditHttpError(409, `${t.transfer_code} is ${words(t.status)}.`);
}

async function refreshCounts(client: PoolClient, transferId: string) {
  await client.query(
    `UPDATE app.transfers t SET
        item_count = (SELECT count(*) FROM app.transfer_items i WHERE i.transfer_id = t.id),
        discrepancy_count = (SELECT count(*) FROM app.transfer_items i WHERE i.transfer_id = t.id AND i.result IN ('missing', 'extra', 'damaged') AND i.resolution IS NULL)
      WHERE t.id = $1`,
    [transferId],
  );
}

async function releaseItems(client: PoolClient, transferId: string) {
  await client.query(`UPDATE app.transfer_items SET is_open = false WHERE transfer_id = $1 AND is_open`, [transferId]);
}

export interface CreateTransferInput {
  fromBranchId: string;
  toBranchId: string;
  toLocationId?: string | null;
  reasonCode: string;
  neededBy?: string | null;
  selectionMode: 'register' | 'on_handheld';
  assetIds: string[];
  notes?: string | null;
  carrierNote?: string | null;
  clientRef?: string | null;
  deviceId?: string | null;
}

export async function createTransfer(client: PoolClient, actor: ActorContext, input: CreateTransferInput) {
  if (input.clientRef) {
    const dup = (await client.query<{ id: string; transfer_code: string }>(`SELECT id, transfer_code FROM app.transfers WHERE client_ref = $1`, [input.clientRef])).rows[0];
    if (dup) return { id: dup.id, code: dup.transfer_code, repeated: true };
  }
  if (input.fromBranchId === input.toBranchId) throw new AuditHttpError(400, 'Choose two different branches. Use a move inside one branch.');
  await requireLookup(client, 'transfer_reason', input.reasonCode, 'Choose a transfer reason.');

  // The destination may be outside the requester's scope, so read it company-wide
  const dest = await elevated(client, async () => {
    const branches = (await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.branches WHERE id = ANY($1::uuid[]) AND is_active = true`, [[input.fromBranchId, input.toBranchId]])).rows;
    if (branches.length !== 2) throw new AuditHttpError(400, 'Unknown branch.');
    if (input.toLocationId) {
      const loc = await client.query(`SELECT 1 FROM app.locations WHERE id = $1 AND branch_id = $2 AND is_active = true`, [input.toLocationId, input.toBranchId]);
      if (!loc.rowCount) throw new AuditHttpError(400, 'The destination location is not in the receiving branch.');
    }
    return { from: branches.find((b) => b.id === input.fromBranchId)!.name, to: branches.find((b) => b.id === input.toBranchId)!.name };
  });

  let assets: Array<{ id: string; status: string }> = [];
  if (input.selectionMode === 'register') {
    if (input.assetIds.length === 0) throw new AuditHttpError(400, 'Pick at least one asset.');
    const rows = await requireAvailable(client, input.assetIds);
    const wrong = rows.filter((r) => r.branch_id !== input.fromBranchId);
    if (wrong.length > 0) throw new AuditHttpError(409, `${wrong.slice(0, 5).map((r) => r.asset_code).join(', ')} not in ${dest.from}.`);
    assets = rows;
  }

  const code = await nextNumber(client, 'transfer', 'TR-');
  const id = (
    await client.query<{ id: string }>(
      `INSERT INTO app.transfers (company_id, transfer_code, from_branch_id, to_branch_id, to_location_id, reason_code, needed_by, selection_mode, status,
                                  requested_by, item_count, notes, carrier_note, client_ref, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'requested', $9, $10, $11, $12, $13, $9, $9) RETURNING id`,
      [actor.companyId, code, input.fromBranchId, input.toBranchId, input.toLocationId ?? null, input.reasonCode, input.neededBy ?? null, input.selectionMode,
        actor.userId, assets.length, input.notes ?? null, input.carrierNote ?? null, input.clientRef ?? null],
    )
  ).rows[0].id;
  if (assets.length > 0) {
    await client.query(
      `INSERT INTO app.transfer_items (company_id, transfer_id, asset_id, is_open, previous_status, created_by)
       SELECT $1, $2, x.id, true, x.status, $3 FROM unnest($4::uuid[], $5::text[]) AS x(id, status)`,
      [actor.companyId, id, actor.userId, assets.map((a) => a.id), assets.map((a) => a.status)],
    );
  }
  const chain = await chainFor(client, 'transfer', 0);
  await createApprovals(client, actor, 'transfer', id, chain);

  let approvers = (await usersForRole(client, chain[0].roleId, input.fromBranchId)).filter((u) => u !== actor.userId);
  if (approvers.length === 0) approvers = (await roleUsers(client, 'Company Admin', null)).filter((u) => u !== actor.userId);
  await notify(client, actor.companyId, 'transfer_requested', approvers, `${code} needs your approval`, `${dest.from} → ${dest.to}`, { link: LINK(id), transferId: id });
  await logOps(client, actor, 'transfer.requested', `Requested transfer ${code} (${dest.from} → ${dest.to} · ${input.selectionMode === 'register' ? `${assets.length} assets` : 'assets chosen at scan out'})`, {
    type: 'transfer', id, branchId: input.fromBranchId, deviceId: input.deviceId,
  });
  return { id, code, repeated: false };
}

export async function decideTransfer(client: PoolClient, actor: ActorContext, id: string, who: Approver, decision: 'approved' | 'rejected', comment: string | null) {
  const t = await loadTransfer(client, id, true);
  expectStatus(t, ['requested']);
  if (decision === 'rejected' && !comment) throw new AuditHttpError(400, 'Give a comment when rejecting.');
  const res = await decideStep(client, 'transfer', id, t.from_branch_id, who, decision, comment);
  if (decision === 'rejected') {
    await client.query(`UPDATE app.transfers SET status = 'cancelled', closed_reason = $2, updated_by = $3 WHERE id = $1`, [id, comment, actor.userId]);
    await releaseItems(client, id);
  } else if (res.final) {
    await client.query(`UPDATE app.transfers SET status = 'approved', approved_by = $2, approved_at = now(), updated_by = $2 WHERE id = $1`, [id, actor.userId]);
  } else {
    const next = (await client.query<{ approver_role_id: string }>(`SELECT approver_role_id FROM app.approvals WHERE entity_type = 'transfer' AND entity_id = $1 AND decision = 'pending' ORDER BY step LIMIT 1`, [id])).rows[0];
    if (next) {
      const users = (await usersForRole(client, next.approver_role_id, t.from_branch_id)).filter((u) => u !== t.requested_by);
      await notify(client, actor.companyId, 'transfer_requested', users, `${t.transfer_code} needs your approval`, 'The previous step was approved.', { link: LINK(id), transferId: id });
    }
  }
  if (res.final) await notify(client, actor.companyId, 'transfer_requested', [t.requested_by], `${t.transfer_code} was ${decision}`, comment ?? `${t.from_name} → ${t.to_name}`, { link: LINK(id), transferId: id });
  await logOps(client, actor, `transfer.${decision}`, `${decision === 'approved' ? 'Approved' : 'Rejected'} transfer ${t.transfer_code}${comment ? `: ${comment}` : ''}`, { type: 'transfer', id, branchId: t.from_branch_id });
  return { status: decision === 'rejected' ? 'cancelled' : res.final ? 'approved' : 'requested' };
}

export async function cancelTransfer(client: PoolClient, actor: ActorContext, id: string, reason: string | null) {
  const t = await loadTransfer(client, id, true);
  expectStatus(t, ['requested', 'approved']);
  await client.query(`UPDATE app.transfers SET status = 'cancelled', closed_reason = $2, updated_by = $3 WHERE id = $1`, [id, reason ?? 'Cancelled', actor.userId]);
  await releaseItems(client, id);
  await skipPending(client, 'transfer', id);
  await logOps(client, actor, 'transfer.cancelled', `Cancelled transfer ${t.transfer_code}`, { type: 'transfer', id, branchId: t.from_branch_id });
}

/** Assets behind handheld reads, matched across all branches. Unknown EPCs are returned separately. */
export async function resolveEpcs(client: PoolClient, epcs: string[]) {
  const rows = (
    await elevated(client, () =>
      client.query<{ epc: string; id: string; asset_code: string; name: string; branch_id: string; location_id: string; status: string }>(
        `SELECT t.epc, a.id, a.asset_code, a.name, a.branch_id, a.location_id, a.status
           FROM app.asset_tags t JOIN app.assets a ON a.id = t.asset_id
          WHERE t.state = 'active' AND t.epc = ANY($1::text[]) AND a.is_active = true`,
        [epcs],
      ),
    )
  ).rows;
  const known = new Set(rows.map((r) => r.epc));
  return { assets: rows, unknown: epcs.filter((e) => !known.has(e)) };
}

/** Tags and/or asset ids (for assets that carry only a barcode). Unknown ids count as unknown too. */
export async function resolveTargets(client: PoolClient, epcs: string[] = [], assetIds: string[] = []) {
  const byTag = await resolveEpcs(client, epcs);
  const ids = assetIds.filter((id) => !byTag.assets.some((a) => a.id === id));
  const rows = ids.length === 0 ? [] : (
    await elevated(client, () =>
      client.query<{ epc: string; id: string; asset_code: string; name: string; branch_id: string; location_id: string; status: string }>(
        `SELECT NULL::text AS epc, a.id, a.asset_code, a.name, a.branch_id, a.location_id, a.status FROM app.assets a WHERE a.id = ANY($1::uuid[]) AND a.is_active = true`,
        [ids],
      ),
    )
  ).rows;
  const unknownIds = ids.filter((id) => !rows.some((r) => r.id === id));
  return { assets: [...byTag.assets, ...rows], unknown: [...byTag.unknown, ...unknownIds] };
}

export interface ScanInput {
  device: { id: string; branch_id: string };
  epcs: string[];
  assetIds?: string[];
  workingBranchId?: string;
  at: Date;
}

export async function dispatchTransfer(client: PoolClient, actor: ActorContext, id: string, input: ScanInput & { carrierNote?: string | null }) {
  const t = await loadTransfer(client, id, true);
  if (['in_transit', 'received', 'partially_received'].includes(t.status) && t.dispatch_device_id === input.device.id) {
    return { status: t.status, repeated: true, sent: 0, notSent: [] as string[], unknown: [] as string[] };
  }
  expectStatus(t, ['approved']);
  const branchId = input.workingBranchId ?? input.device.branch_id;
  if (branchId !== t.from_branch_id) throw new AuditHttpError(403, `Scan this transfer out at ${t.from_name}.`);
  const { assets, unknown } = await resolveTargets(client, input.epcs, input.assetIds ?? []);

  return elevated(client, async () => {
    const lines = (
      await client.query<{ asset_id: string; asset_code: string }>(
        `SELECT i.asset_id, a.asset_code FROM app.transfer_items i JOIN app.assets a ON a.id = i.asset_id WHERE i.transfer_id = $1 AND i.is_open`,
        [id],
      )
    ).rows;
    const listed = new Set(lines.map((l) => l.asset_id));
    let sending: string[];
    if (t.selection_mode === 'register') {
      const extra = assets.filter((a) => !listed.has(a.id));
      if (extra.length > 0) throw new AuditHttpError(409, `Not on ${t.transfer_code}: ${extra.slice(0, 5).map((a) => a.asset_code).join(', ')}. Remove them and scan again.`);
      sending = assets.map((a) => a.id);
    } else {
      const free = await requireAvailable(client, assets.map((a) => a.id));
      const wrong = free.filter((a) => a.branch_id !== t.from_branch_id);
      if (wrong.length > 0) throw new AuditHttpError(409, `${wrong.slice(0, 5).map((a) => a.asset_code).join(', ')} not registered in ${t.from_name}.`);
      sending = free.map((a) => a.id);
    }
    if (sending.length === 0) throw new AuditHttpError(400, 'No asset on this transfer was scanned.');
    const missingNow = assets.filter((a) => sending.includes(a.id) && (a.status === 'missing' || a.status === 'disposed'));
    if (missingNow.length > 0) throw new AuditHttpError(409, `${missingNow.map((a) => a.asset_code).join(', ')} is ${missingNow[0].status}. Remove it from the load.`);
    await assertNoAuditFreeze(client, assets.filter((a) => sending.includes(a.id)).map((a) => a.location_id));

    if (t.selection_mode === 'on_handheld') {
      await client.query(
        `INSERT INTO app.transfer_items (company_id, transfer_id, asset_id, is_open, previous_status, created_by)
         SELECT $1, $2, a.id, true, a.status, $3 FROM app.assets a WHERE a.id = ANY($4::uuid[])`,
        [actor.companyId, id, actor.userId, sending],
      );
    }
    await client.query(
      `UPDATE app.transfer_items i SET dispatched = true, dispatched_at = $3, previous_status = a.status
         FROM app.assets a WHERE a.id = i.asset_id AND i.transfer_id = $1 AND i.asset_id = ANY($2::uuid[])`,
      [id, sending, input.at],
    );
    // Listed but not loaded: shown as not sent, and free for other work again
    const notSent = lines.filter((l) => !sending.includes(l.asset_id));
    await client.query(`UPDATE app.transfer_items SET is_open = false WHERE transfer_id = $1 AND NOT dispatched`, [id]);
    await client.query(`UPDATE app.assets SET status = 'in_transit', last_seen_at = $2, last_seen_device_id = $3 WHERE id = ANY($1::uuid[])`, [sending, input.at, input.device.id]);
    await client.query(
      `UPDATE app.transfers SET status = 'in_transit', dispatched_by = $2, dispatched_at = $3, dispatch_device_id = $4, carrier_note = COALESCE($5, carrier_note), updated_by = $2 WHERE id = $1`,
      [id, actor.userId, input.at, input.device.id, input.carrierNote ?? null],
    );
    await refreshCounts(client, id);
    await history(client, actor, sending, 'transfer_dispatched', { transfer: t.transfer_code, to: t.to_name }, { deviceId: input.device.id, at: input.at });
    await notify(client, actor.companyId, 'transfer_dispatched', await roleUsers(client, 'Branch Manager', t.to_branch_id), `${t.transfer_code} is on the way`, `${sending.length} asset(s) from ${t.from_name}.`, { link: LINK(id), transferId: id });
    await logOps(client, actor, 'transfer.dispatched', `Scanned out ${t.transfer_code}: ${sending.length} asset(s)${notSent.length ? `, ${notSent.length} not sent` : ''}`, { type: 'transfer', id, branchId: t.from_branch_id, deviceId: input.device.id });
    return { status: 'in_transit', repeated: false, sent: sending.length, notSent: notSent.map((n) => n.asset_code), unknown };
  });
}

async function watchDiscrepancies(client: PoolClient, actor: ActorContext, add: string[], remove: string[]) {
  const list = (await client.query<{ id: string }>(`SELECT id FROM app.watchlists WHERE name = $1 AND mode = 'assets' LIMIT 1 FOR UPDATE`, [DISCREPANCY_WATCHLIST])).rows[0];
  if (!list) {
    if (add.length === 0) return;
    await client.query(
      `INSERT INTO app.watchlists (company_id, name, mode, asset_ids, push_branch_ids, alert_user_ids, alert_channels, alert_branch_manager, created_by, updated_by)
       VALUES ($1, $2, 'assets', $3::uuid[], '{}', '{}', ARRAY['in_app']::app.notification_channel[], true, $4, $4)`,
      [actor.companyId, DISCREPANCY_WATCHLIST, add, actor.userId],
    );
    return;
  }
  await client.query(
    `UPDATE app.watchlists
        SET asset_ids = ARRAY(SELECT DISTINCT x FROM unnest(asset_ids || $2::uuid[]) x WHERE NOT (x = ANY($3::uuid[]))),
            is_active = CASE WHEN cardinality($2::uuid[]) > 0 THEN true ELSE is_active END, updated_by = $4
      WHERE id = $1`,
    [list.id, add, remove, actor.userId],
  );
}

export async function receiveTransfer(client: PoolClient, actor: ActorContext, id: string, input: ScanInput & { toLocationId: string; damagedEpcs?: string[]; damagedAssetIds?: string[] }) {
  const t = await loadTransfer(client, id, true);
  if (t.status === 'received' && t.receive_device_id === input.device.id) {
    return { status: t.status, repeated: true, received: 0, missing: [] as string[], extra: [] as string[], unknown: [] as string[] };
  }
  expectStatus(t, ['in_transit', 'partially_received']);
  const branchId = input.workingBranchId ?? input.device.branch_id;
  if (branchId !== t.to_branch_id) throw new AuditHttpError(403, `Scan this transfer in at ${t.to_name}.`);
  const { assets, unknown } = await resolveTargets(client, input.epcs, input.assetIds ?? []);
  const damaged = new Set(input.damagedEpcs ?? []);
  const damagedIds = new Set(input.damagedAssetIds ?? []);

  return elevated(client, async () => {
    const loc = await client.query(`SELECT 1 FROM app.locations WHERE id = $1 AND branch_id = $2 AND is_active = true`, [input.toLocationId, t.to_branch_id]);
    if (!loc.rowCount) throw new AuditHttpError(400, `Choose a location in ${t.to_name}.`);
    await assertNoAuditFreeze(client, [input.toLocationId]);

    const lines = (
      await client.query<{ asset_id: string; asset_code: string; previous_status: string | null }>(
        `SELECT i.asset_id, a.asset_code, i.previous_status FROM app.transfer_items i JOIN app.assets a ON a.id = i.asset_id
          WHERE i.transfer_id = $1 AND i.dispatched AND i.is_open FOR UPDATE OF i`,
        [id],
      )
    ).rows;
    const scanned = new Map(assets.map((a) => [a.id, a]));
    const arrived = lines.filter((l) => scanned.has(l.asset_id));
    const missing = lines.filter((l) => !scanned.has(l.asset_id));
    const listedIds = new Set((await client.query<{ asset_id: string }>(`SELECT asset_id FROM app.transfer_items WHERE transfer_id = $1`, [id])).rows.map((r) => r.asset_id));
    const extra = assets.filter((a) => !listedIds.has(a.id));
    if (arrived.length === 0 && extra.length === 0) {
      if (t.status === 'partially_received' && t.receive_device_id === input.device.id && assets.length > 0 && assets.every((a) => listedIds.has(a.id))) {
        return { status: t.status, repeated: true, received: 0, missing: [] as string[], extra: [] as string[], unknown: [] as string[] };
      }
      throw new AuditHttpError(400, `No asset from ${t.transfer_code} was scanned.`);
    }

    for (const l of arrived) {
      const hit = scanned.get(l.asset_id)!;
      const isDamaged = (hit.epc ? damaged.has(hit.epc) : false) || damagedIds.has(l.asset_id);
      await client.query(
        `UPDATE app.transfer_items SET received = true, received_at = $3, result = $4::app.transfer_item_result, is_open = false WHERE transfer_id = $1 AND asset_id = $2`,
        [id, l.asset_id, input.at, isDamaged ? 'damaged' : 'received'],
      );
      await client.query(
        `UPDATE app.assets SET status = CASE WHEN status = 'in_transit' THEN COALESCE($2, 'in_use') ELSE status END,
                               condition = CASE WHEN $3 THEN 'damaged' ELSE condition END, last_seen_at = $4, last_seen_device_id = $5, last_seen_location_id = $6
          WHERE id = $1`,
        [l.asset_id, l.previous_status, isDamaged, input.at, input.device.id, input.toLocationId],
      );
      await moveAsset(client, actor, { assetId: l.asset_id, toLocationId: input.toLocationId, source: 'transfer_receive', refId: id, deviceId: input.device.id, at: input.at });
    }
    if (missing.length > 0) {
      await client.query(`UPDATE app.transfer_items SET result = 'missing' WHERE transfer_id = $1 AND asset_id = ANY($2::uuid[])`, [id, missing.map((m) => m.asset_id)]);
      await watchDiscrepancies(client, actor, missing.map((m) => m.asset_id), []);
    }
    // Extra items are recorded for review; their registration is not changed
    if (extra.length > 0) {
      await client.query(
        `INSERT INTO app.transfer_items (company_id, transfer_id, asset_id, received, received_at, result, is_open, created_by)
         SELECT $1, $2, x, true, $3, 'extra', false, $4 FROM unnest($5::uuid[]) x`,
        [actor.companyId, id, input.at, actor.userId, extra.map((a) => a.id)],
      );
    }

    // A transfer receipt is one of the ways a missing asset is found again
    const cases = (await client.query<{ id: string }>(`SELECT id FROM app.missing_cases WHERE asset_id = ANY($1::uuid[]) AND status IN ${OPEN_CASE} AND missing_since <= $2`, [assets.map((a) => a.id), input.at])).rows;
    await recoverCases(client, actor, cases.map((c) => ({ caseId: c.id, method: 'transfer_receive' as const, locationId: input.toLocationId, at: input.at })), { deviceId: input.device.id });

    const status = missing.length > 0 ? 'partially_received' : 'received';
    await client.query(
      `UPDATE app.transfers SET status = $2::app.transfer_status, received_by = $3, received_at = $4, receive_device_id = $5, to_location_id = $6, updated_by = $3 WHERE id = $1`,
      [id, status, actor.userId, input.at, input.device.id, input.toLocationId],
    );
    await refreshCounts(client, id);
    await history(client, actor, arrived.map((a) => a.asset_id), 'transfer_received', { transfer: t.transfer_code, at: t.to_name }, { deviceId: input.device.id, at: input.at });
    if (input.epcs.length > 0) {
      await recordSightings(client, actor, { device: input.device, locationId: input.toLocationId, source: 'move', reads: input.epcs.map((epc) => ({ epc, seenAt: input.at.toISOString() })), recover: true });
    }

    const recipients = [t.requested_by, ...(await roleUsers(client, 'Branch Manager', t.from_branch_id))];
    await notify(client, actor.companyId, 'transfer_received', recipients, `${t.transfer_code} ${status === 'received' ? 'received' : 'partly received'}`,
      `${arrived.length} of ${lines.length} scanned in at ${t.to_name}.`, { link: LINK(id), transferId: id });
    await emitEvent(client, actor.companyId, 'transfer.received', { id, code: t.transfer_code, status, received: arrived.length, expected: lines.length });
    await logOps(client, actor, 'transfer.received', `Scanned in ${t.transfer_code}: ${arrived.length} of ${lines.length}${extra.length ? `, ${extra.length} extra` : ''}`, { type: 'transfer', id, branchId: t.to_branch_id, deviceId: input.device.id });
    return { status, repeated: false, received: arrived.length, missing: missing.map((m) => m.asset_code), extra: extra.map((a) => a.asset_code), unknown };
  });
}

export type Resolution = 'found_at_destination' | 'returned_to_sender' | 'declared_missing';

export async function resolveDiscrepancy(client: PoolClient, actor: ActorContext, id: string, input: { itemIds: string[]; resolution: Resolution; note: string }) {
  const t = await loadTransfer(client, id, true);
  expectStatus(t, ['partially_received', 'received']);
  return elevated(client, async () => {
    const items = (
      await client.query<{ id: string; asset_id: string; asset_code: string; result: string; previous_status: string | null }>(
        `SELECT i.id, i.asset_id, a.asset_code, i.result::text, i.previous_status FROM app.transfer_items i JOIN app.assets a ON a.id = i.asset_id
          WHERE i.transfer_id = $1 AND i.id = ANY($2::uuid[]) AND i.result IN ('missing', 'extra', 'damaged') AND i.resolution IS NULL FOR UPDATE OF i`,
        [id, input.itemIds],
      )
    ).rows;
    if (items.length !== new Set(input.itemIds).size) throw new AuditHttpError(409, 'Some of these items are already resolved. Refresh the transfer.');
    const lost = items.filter((i) => i.result === 'missing');
    if (input.resolution !== 'found_at_destination' && lost.length !== items.length) {
      throw new AuditHttpError(400, 'Extra and damaged items can only be marked as found at the destination.');
    }

    for (const i of lost) {
      await client.query(`UPDATE app.assets SET status = COALESCE($2, 'in_use') WHERE id = $1 AND status = 'in_transit'`, [i.asset_id, i.previous_status]);
      if (input.resolution === 'found_at_destination') {
        if (!t.to_location_id) throw new AuditHttpError(409, 'This transfer has no receiving location.');
        await moveAsset(client, actor, { assetId: i.asset_id, toLocationId: t.to_location_id, source: 'transfer_receive', refId: id });
      }
    }
    await client.query(
      `UPDATE app.transfer_items SET resolution = $2, resolution_note = $3, resolved_by = $4, resolved_at = now(), is_open = false,
              received = received OR $2 = 'found_at_destination', received_at = CASE WHEN $2 = 'found_at_destination' THEN COALESCE(received_at, now()) ELSE received_at END
        WHERE id = ANY($1::uuid[])`,
      [items.map((i) => i.id), input.resolution, input.note, actor.userId],
    );
    if (input.resolution === 'declared_missing') {
      await openCases(client, actor, lost.map((i) => i.asset_id), { sessionId: null, at: new Date(), createdBy: actor.userId });
      await history(client, actor, lost.map((i) => i.asset_id), 'audited_missing', { source: 'transfer', transfer: t.transfer_code, note: input.note });
    } else {
      await watchDiscrepancies(client, actor, [], lost.map((i) => i.asset_id));
    }
    // Fully received only when every shortfall turned up at the destination
    await client.query(
      `UPDATE app.transfers t SET status = CASE WHEN EXISTS (
            SELECT 1 FROM app.transfer_items i WHERE i.transfer_id = t.id AND i.result = 'missing' AND i.resolution IS DISTINCT FROM 'found_at_destination')
          THEN 'partially_received'::app.transfer_status ELSE 'received'::app.transfer_status END, updated_by = $2
        WHERE t.id = $1`,
      [id, actor.userId],
    );
    await refreshCounts(client, id);
    await logOps(client, actor, 'transfer.discrepancy_resolved', `${t.transfer_code}: ${items.map((i) => i.asset_code).slice(0, 5).join(', ')} ${words(input.resolution)} (${input.note})`, { type: 'transfer', id, branchId: t.to_branch_id });
    return { resolved: items.length };
  });
}
