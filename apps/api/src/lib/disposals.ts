import { emitEvent } from './webhooks.js';
import type { PoolClient } from 'pg';
import { chainFor, createApprovals, decideStep, skipPending, usersForRole, type Approver } from './approvals.js';
import { AuditHttpError, nextNumber, type ActorContext } from './audit-engine.js';
import { elevated, retireAssets } from './missing-engine.js';
import { history, logOps, notify, requireAvailable, requireLookup, roleUsers } from './operations-engine.js';

/**
 * Disposals: request → each approval step → approved (waiting to be collected) → disposed.
 * One request per branch. A request that is pending or approved holds its assets
 * (app.operation_locks). Write-offs share the table but belong to Missing.
 */

export const DISPOSAL_METHODS = ['donate', 'scrap', 'sale', 'return_to_vendor'] as const;
export type DisposalMethod = (typeof DISPOSAL_METHODS)[number];
export const METHOD_LABEL: Record<string, string> = { donate: 'Donate', scrap: 'Scrap / e-waste', sale: 'Sale', return_to_vendor: 'Return to vendor', other: 'Other' };
const LINK = '/operations/disposals';

export interface DisposalRow {
  id: string;
  disposal_code: string;
  asset_ids: string[];
  method: string;
  status: string;
  branch_id: string;
  branch_name: string;
  requested_by: string;
}

export async function loadDisposal(client: PoolClient, id: string, lock = false): Promise<DisposalRow> {
  const d = (
    await client.query<DisposalRow>(
      `SELECT d.id, d.disposal_code, d.asset_ids, d.method::text, d.status::text, d.branch_id, b.name AS branch_name, d.requested_by
         FROM app.disposals d JOIN app.branches b ON b.id = d.branch_id
        WHERE d.id = $1 AND d.method <> 'write_off'${lock ? ' FOR UPDATE OF d' : ''}`,
      [id],
    )
  ).rows[0];
  if (!d) throw new AuditHttpError(404, 'Disposal request not found.');
  return d;
}

function expectStatus(d: DisposalRow, allowed: string[]) {
  if (allowed.includes(d.status)) return;
  const word: Record<string, string> = { pending_approval: 'still waiting for approval', approved: 'already approved', completed: 'already disposed', rejected: 'rejected', cancelled: 'cancelled' };
  throw new AuditHttpError(409, `${d.disposal_code} is ${word[d.status] ?? d.status}.`);
}

/** An audit can report an asset missing while its request is open. It must be found before it can leave. */
async function assertNoneMissing(client: PoolClient, d: DisposalRow) {
  const gone = (
    await elevated(client, () => client.query<{ asset_code: string }>(`SELECT asset_code FROM app.assets WHERE id = ANY($1::uuid[]) AND status = 'missing' ORDER BY asset_code LIMIT 5`, [d.asset_ids]))
  ).rows;
  if (gone.length > 0) {
    throw new AuditHttpError(409, `${gone.map((g) => g.asset_code).join(', ')} reported missing. Find it first, or cancel ${d.disposal_code} and handle it in Missing.`);
  }
}

export interface CreateDisposalInput {
  assetIds: string[];
  method: DisposalMethod;
  reasonCode: string;
  note: string | null;
  saleValue?: number | null;
  fileIds?: string[];
}

export async function createDisposal(client: PoolClient, actor: ActorContext, input: CreateDisposalInput, allowedBranches: string[] | null) {
  await requireLookup(client, 'disposal_reason', input.reasonCode, 'Choose a disposal reason.');
  if (input.assetIds.length === 0) throw new AuditHttpError(400, 'Pick at least one asset.');
  const assets = await requireAvailable(client, input.assetIds);
  const branchIds = Array.from(new Set(assets.map((a) => a.branch_id)));
  if (branchIds.length > 1) throw new AuditHttpError(400, 'Make one request per branch.');
  const branchId = branchIds[0];
  if (allowedBranches && !allowedBranches.includes(branchId)) throw new AuditHttpError(403, 'You can only request disposal in your own branches.');
  const fileIds = Array.from(new Set(input.fileIds ?? []));
  if (fileIds.length > 0) {
    // Only files this person uploaded, so a request cannot be used to read someone else's file
    const found = await client.query(`SELECT 1 FROM app.files WHERE id = ANY($1::uuid[]) AND uploaded_by = $2`, [fileIds, actor.userId]);
    if (found.rowCount !== fileIds.length) throw new AuditHttpError(400, 'An attached file was not found. Upload it again.');
  }

  const bookValue = Math.round(assets.reduce((sum, a) => sum + Number(a.book_value ?? 0), 0) * 100) / 100;
  const currency = (await client.query<{ c: string }>(`SELECT base_currency AS c FROM app.companies LIMIT 1`)).rows[0].c;
  const chain = await chainFor(client, 'disposal', bookValue);
  const code = await nextNumber(client, 'disposal', 'DS-');
  const id = (
    await client.query<{ id: string }>(
      `INSERT INTO app.disposals (company_id, disposal_code, asset_ids, method, reason_code, evidence_note, evidence_file_ids, book_value_total, sale_value, currency,
                                  status, requested_by, branch_id, created_by, updated_by)
       VALUES ($1, $2, $3::uuid[], $4::app.disposal_method, $5, $6, $7::uuid[], $8, $9, $10, 'pending_approval', $11, $12, $11, $11) RETURNING id`,
      [actor.companyId, code, assets.map((a) => a.id), input.method, input.reasonCode, input.note, fileIds, bookValue,
        input.method === 'sale' ? input.saleValue ?? null : null, currency, actor.userId, branchId],
    )
  ).rows[0].id;
  await createApprovals(client, actor, 'disposal', id, chain);
  await history(client, actor, assets.map((a) => a.id), 'disposal_requested', { request: code, method: input.method });

  let approvers = (await usersForRole(client, chain[0].roleId, branchId)).filter((u) => u !== actor.userId);
  if (approvers.length === 0) approvers = (await roleUsers(client, 'Company Admin', null)).filter((u) => u !== actor.userId);
  await notify(client, actor.companyId, 'disposal_requested', approvers, `${code} needs your approval`, `${assets.length} asset(s) in ${assets[0].branch_name}.`, { link: LINK, disposalId: id });
  await logOps(client, actor, 'disposal.requested', `Requested disposal ${code}: ${assets.length} asset(s), ${METHOD_LABEL[input.method]}`, { type: 'disposal', id, branchId });
  return { id, code };
}

export async function decideDisposal(client: PoolClient, actor: ActorContext, id: string, who: Approver, decision: 'approved' | 'rejected', comment: string | null) {
  const d = await loadDisposal(client, id, true);
  expectStatus(d, ['pending_approval']);
  if (decision === 'rejected' && !comment) throw new AuditHttpError(400, 'Give a comment when rejecting.');
  if (decision === 'approved') await assertNoneMissing(client, d);
  const res = await decideStep(client, 'disposal', id, d.branch_id, who, decision, comment);

  if (decision === 'rejected') {
    await client.query(`UPDATE app.disposals SET status = 'rejected', closed_reason = $2, updated_by = $3 WHERE id = $1`, [id, comment, actor.userId]);
  } else if (res.final) {
    await client.query(`UPDATE app.disposals SET status = 'approved', approved_at = now(), updated_by = $2 WHERE id = $1`, [id, actor.userId]);
  } else {
    const next = (await client.query<{ approver_role_id: string }>(`SELECT approver_role_id FROM app.approvals WHERE entity_type = 'disposal' AND entity_id = $1 AND decision = 'pending' ORDER BY step LIMIT 1`, [id])).rows[0];
    if (next) {
      await notify(client, actor.companyId, 'disposal_requested', (await usersForRole(client, next.approver_role_id, d.branch_id)).filter((u) => u !== d.requested_by), `${d.disposal_code} needs your approval`, 'The previous step was approved.', { link: LINK, disposalId: id });
    }
  }
  if (res.final) {
    await notify(client, actor.companyId, 'disposal_requested', [d.requested_by], `${d.disposal_code} was ${decision}`, comment ?? d.branch_name, { link: LINK, disposalId: id });
  }
  await logOps(client, actor, `disposal.${decision}`, `${decision === 'approved' ? 'Approved' : 'Rejected'} step ${res.step} of ${d.disposal_code}${comment ? `: ${comment}` : ''}`, { type: 'disposal', id, branchId: d.branch_id });
  return { status: decision === 'rejected' ? 'rejected' : res.final ? 'approved' : 'pending_approval' };
}

export async function cancelDisposal(client: PoolClient, actor: ActorContext, id: string, reason: string | null) {
  const d = await loadDisposal(client, id, true);
  expectStatus(d, ['pending_approval', 'approved']);
  if (d.status === 'approved' && !reason) throw new AuditHttpError(400, 'Give a reason for cancelling an approved request.');
  await client.query(`UPDATE app.disposals SET status = 'cancelled', closed_reason = $2, updated_by = $3 WHERE id = $1`, [id, reason ?? 'Cancelled', actor.userId]);
  await skipPending(client, 'disposal', id);
  await logOps(client, actor, 'disposal.cancelled', `Cancelled disposal ${d.disposal_code}`, { type: 'disposal', id, branchId: d.branch_id });
}

export async function scheduleCollection(client: PoolClient, actor: ActorContext, id: string, collectionDate: string) {
  const d = await loadDisposal(client, id, true);
  expectStatus(d, ['approved']);
  await client.query(`UPDATE app.disposals SET collection_date = $2, updated_by = $3 WHERE id = $1`, [id, collectionDate, actor.userId]);
  await logOps(client, actor, 'disposal.collection_planned', `Planned collection of ${d.disposal_code} on ${collectionDate}`, { type: 'disposal', id, branchId: d.branch_id });
}

export async function completeDisposal(client: PoolClient, actor: ActorContext, id: string, input: { collectedOn: string; collectedBy: string; saleValue?: number | null }) {
  const d = await loadDisposal(client, id, true);
  expectStatus(d, ['approved']);
  await assertNoneMissing(client, d);
  const check = (
    await client.query<{ future: boolean; early: boolean; sale_value: string | null }>(
      `SELECT $2::date > current_date AS future, $2::date < created_at::date AS early, sale_value::text FROM app.disposals WHERE id = $1`,
      [id, input.collectedOn],
    )
  ).rows[0];
  if (check.future) throw new AuditHttpError(400, 'The collection date cannot be in the future.');
  if (check.early) throw new AuditHttpError(400, 'The collection date is before the request.');
  const saleValue = d.method === 'sale' ? input.saleValue ?? (check.sale_value === null ? null : Number(check.sale_value)) : null;
  if (d.method === 'sale' && saleValue === null) throw new AuditHttpError(400, 'Enter the sale value.');

  // The status changes first, so retiring the assets does not treat this request as still open
  await client.query(
    `UPDATE app.disposals SET status = 'completed', completed_at = now(), collection_date = $2, collected_by = $3, sale_value = $4, updated_by = $5 WHERE id = $1`,
    [id, input.collectedOn, input.collectedBy, saleValue, actor.userId],
  );
  await elevated(client, async () => {
    await retireAssets(client, actor.userId, d.asset_ids, 'disposed', d.disposal_code);
    await client.query(
      `UPDATE app.asset_tags SET state = 'voided', ended_at = now(), end_reason = $2, updated_by = $3 WHERE asset_id = ANY($1::uuid[]) AND state = 'active'`,
      [d.asset_ids, `Disposed (${d.disposal_code})`, actor.userId],
    );
    await client.query(
      `UPDATE app.assets SET status = 'disposed', disposed_at = now(), custodian_employee_id = NULL, current_epc = NULL,
              tag_state = CASE WHEN tag_state = 'not_tagged' THEN tag_state ELSE 'voided'::app.tag_state END, updated_by = $2
        WHERE id = ANY($1::uuid[])`,
      [d.asset_ids, actor.userId],
    );
    await history(client, actor, d.asset_ids, 'disposed', { request: d.disposal_code, method: d.method, collectedBy: input.collectedBy });
  });
  for (const assetId of d.asset_ids) await emitEvent(client, actor.companyId, 'asset.disposed', { id: assetId, disposal: d.disposal_code });
  await logOps(client, actor, 'disposal.completed', `Marked ${d.disposal_code} disposed: ${d.asset_ids.length} asset(s)`, { type: 'disposal', id, branchId: d.branch_id });
}
