import type { PoolClient } from 'pg';
import { AuditHttpError, type ActorContext } from './audit-engine.js';

/**
 * Approval chains read from app.approval_rules. Written for write-offs; Operations disposals can reuse it.
 * Rules: nobody approves their own request, one person never decides two steps, and a Company Admin
 * may stand in only when no eligible person of the step's role covers the branch.
 */

export type ApprovalEntity = 'write_off' | 'disposal' | 'transfer';

export interface ChainStep {
  step: number;
  roleId: string;
  roleName: string;
}

export async function chainFor(client: PoolClient, entity: ApprovalEntity, value: number): Promise<ChainStep[]> {
  const rule = (
    await client.query<{ steps: Array<{ step: number; role_id: string }> }>(
      `SELECT steps FROM app.approval_rules
        WHERE entity_type = $1::app.approval_entity AND COALESCE(min_value, 0) <= $2
        ORDER BY COALESCE(min_value, 0) DESC LIMIT 1`,
      [entity, value],
    )
  ).rows[0];
  if (!rule || rule.steps.length === 0) throw new AuditHttpError(409, 'No approval chain is set up. Ask an administrator to set the rules.');
  const names = new Map(
    (await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.roles WHERE id = ANY($1::uuid[])`, [rule.steps.map((s) => s.role_id)])).rows.map((r) => [r.id, r.name]),
  );
  return [...rule.steps]
    .sort((a, b) => a.step - b.step)
    .map((s) => ({ step: s.step, roleId: s.role_id, roleName: names.get(s.role_id) ?? 'Approver' }));
}

export async function createApprovals(client: PoolClient, actor: ActorContext, entity: ApprovalEntity, entityId: string, chain: ChainStep[]) {
  for (const s of chain) {
    await client.query(
      `INSERT INTO app.approvals (company_id, entity_type, entity_id, step, approver_role_id, requested_by, created_by, updated_by)
       VALUES ($1, $2::app.approval_entity, $3, $4, $5, $6, $6, $6)`,
      [actor.companyId, entity, entityId, s.step, s.roleId, actor.userId],
    );
  }
}

/** Active web users of a role that cover the branch. */
export async function usersForRole(client: PoolClient, roleId: string, branchId: string | null): Promise<string[]> {
  return (
    await client.query<{ id: string }>(
      `SELECT u.id FROM app.users u JOIN app.roles r ON r.id = u.role_id
        WHERE u.role_id = $1 AND u.status = 'active' AND u.signs_in_on::text <> 'handheld'
          AND ($2::uuid IS NULL OR r.data_scope::text = 'all_branches'
               OR EXISTS (SELECT 1 FROM app.user_scopes s WHERE s.user_id = u.id AND (s.scope_all OR s.branch_id = $2)))`,
      [roleId, branchId],
    )
  ).rows.map((r) => r.id);
}

export interface Approver {
  userId: string;
  roleId: string;
  roleName: string;
}

interface PendingStep {
  id: string;
  step: number;
  approver_role_id: string;
  requested_by: string;
}

/** Returns null when this person may decide the next pending step, otherwise the reason they may not. */
export async function whyCannotDecide(client: PoolClient, entity: ApprovalEntity, entityId: string, branchId: string | null, who: Approver): Promise<{ reason: string | null; step: PendingStep | null }> {
  const rows = (
    await client.query<PendingStep & { decision: string; approver_user_id: string | null }>(
      `SELECT id, step, approver_role_id, requested_by, decision::text, approver_user_id
         FROM app.approvals WHERE entity_type = $1::app.approval_entity AND entity_id = $2 ORDER BY step`,
      [entity, entityId],
    )
  ).rows;
  const step = rows.find((r) => r.decision === 'pending') ?? null;
  if (!step) return { reason: 'This request has no step waiting for a decision.', step };
  if (step.requested_by === who.userId) return { reason: 'You made this request. Someone else must approve it.', step };
  if (rows.some((r) => r.approver_user_id === who.userId && r.decision !== 'pending')) {
    return { reason: 'You already decided an earlier step. Another person must decide this one.', step };
  }
  if (who.roleId === step.approver_role_id) return { reason: null, step };
  if (who.roleName === 'Company Admin') {
    const eligible = (await usersForRole(client, step.approver_role_id, branchId)).filter((u) => u !== step.requested_by);
    if (eligible.length === 0) return { reason: null, step };
  }
  const roleName = (await client.query<{ name: string }>(`SELECT name FROM app.roles WHERE id = $1`, [step.approver_role_id])).rows[0]?.name ?? 'another role';
  return { reason: `This step is waiting for ${roleName}.`, step };
}

export async function decideStep(
  client: PoolClient,
  entity: ApprovalEntity,
  entityId: string,
  branchId: string | null,
  who: Approver,
  decision: 'approved' | 'rejected',
  comment: string | null,
): Promise<{ final: boolean; step: number }> {
  const { reason, step } = await whyCannotDecide(client, entity, entityId, branchId, who);
  if (reason || !step) throw new AuditHttpError(403, reason ?? 'Nothing to decide.');
  await client.query(
    `UPDATE app.approvals SET decision = $2::app.approval_decision, approver_user_id = $3, comment = $4, decided_at = now(), updated_by = $3 WHERE id = $1`,
    [step.id, decision, who.userId, comment],
  );
  if (decision === 'rejected') {
    await skipPending(client, entity, entityId);
    return { final: true, step: step.step };
  }
  const left = await client.query(`SELECT 1 FROM app.approvals WHERE entity_type = $1::app.approval_entity AND entity_id = $2 AND decision = 'pending'`, [entity, entityId]);
  return { final: left.rowCount === 0, step: step.step };
}

export async function skipPending(client: PoolClient, entity: ApprovalEntity, entityId: string) {
  await client.query(
    `UPDATE app.approvals SET decision = 'skipped' WHERE entity_type = $1::app.approval_entity AND entity_id = $2 AND decision = 'pending'`,
    [entity, entityId],
  );
}
