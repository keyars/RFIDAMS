import type { PoolClient } from 'pg';
import { usersForRole } from './approvals.js';
import { notify } from './notify.js';

/** People who hold a permission and cover a branch (all branches when branchId is null). */
export async function holdersOf(client: PoolClient, permission: string, branchId: string | null): Promise<string[]> {
  const roles = (await client.query<{ role_id: string }>(`SELECT role_id FROM app.role_permissions WHERE permission_key = $1`, [permission])).rows;
  const out = new Set<string>();
  for (const r of roles) for (const u of await usersForRole(client, r.role_id, branchId)) out.add(u);
  return [...out];
}

/** A counted audit is waiting for someone else to approve it. */
export async function noticeAuditSubmitted(client: PoolClient, companyId: string, sessionId: string) {
  const s = (
    await client.query<{ session_code: string; started_by: string; branch_id: string; location: string }>(
      `SELECT s.session_code, s.started_by, l.branch_id, l.name AS location FROM app.scan_sessions s JOIN app.locations l ON l.id = s.location_id WHERE s.id = $1`,
      [sessionId],
    )
  ).rows[0];
  if (!s) return;
  await notify(client, companyId, 'audit_submitted', await holdersOf(client, 'audit.approve', s.branch_id), 'Audit waiting for approval', `${s.session_code} · ${s.location}`, { link: `/audits/sessions/${sessionId}`, branchId: s.branch_id, sessionId }, { dedupeKey: `audit_submitted:${sessionId}`, exceptUserId: s.started_by });
}

/** The counter is told their audit was sent back, with the reason. */
export async function noticeAuditRejected(client: PoolClient, companyId: string, sessionId: string, reviewerId: string, comment: string) {
  const s = (
    await client.query<{ session_code: string; started_by: string; branch_id: string; location: string }>(
      `SELECT s.session_code, s.started_by, l.branch_id, l.name AS location FROM app.scan_sessions s JOIN app.locations l ON l.id = s.location_id WHERE s.id = $1`,
      [sessionId],
    )
  ).rows[0];
  if (!s) return;
  await notify(client, companyId, 'audit_rejected', [s.started_by], 'Audit sent back for a recount', `${s.session_code} · ${s.location}: ${comment.slice(0, 200)}`, { link: `/audits/sessions/${sessionId}`, branchId: s.branch_id, sessionId }, { dedupeKey: `audit_rejected:${sessionId}:${Date.now()}`, exceptUserId: reviewerId });
}

/** Tasks past their due date, once per task per day. Run by the daily job. */
export async function noticeOverdueAudits(client: PoolClient, companyId: string): Promise<number> {
  const rows = (
    await client.query<{ id: string; assigned_user_id: string | null; due_date: string; location: string; branch_id: string }>(
      `SELECT t.id, t.assigned_user_id, t.due_date::text, l.name AS location, l.branch_id
         FROM app.audit_tasks t JOIN app.locations l ON l.id = t.location_id
        WHERE t.status IN ('not_started', 'in_progress', 'on_hold') AND t.due_date < current_date`,
    )
  ).rows;
  let n = 0;
  for (const t of rows) {
    const people = new Set<string>(t.assigned_user_id ? [t.assigned_user_id] : []);
    for (const u of await holdersOf(client, 'audit.approve', t.branch_id)) people.add(u);
    n += await notify(client, companyId, 'audit_overdue', [...people], 'Audit overdue', `${t.location} was due ${t.due_date}.`, { link: '/audits/today', branchId: t.branch_id, taskId: t.id }, { dedupeKey: `audit_overdue:${t.id}:${new Date().toISOString().slice(0, 10)}` });
  }
  return n;
}
