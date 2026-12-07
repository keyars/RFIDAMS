import { handheldCall } from '../api/client';
import type { Db } from '../data/db/types';
import { useDevice } from '../device/deviceStore';
import { refreshCounts } from '../outbox/outbox';

/** An audit kept on this handheld that is not finished with: shown under "My audits" and blocking sign-out. */
export type KeptAudit = { id: string; locationName: string; status: 'scanning' | 'paused' | 'on_hold' | 'queued' | 'failed'; startedAt: number; pending: number; reason: string };

export async function keptAudits(db: Db): Promise<KeptAudit[]> {
  const rows = await db.all<{ id: string; location_name: string; status: string; started_at: number; failed: number | null }>(
    `SELECT s.id, s.location_name, s.status, s.started_at, (SELECT count(*) FROM outbox o WHERE o.entity_id = s.id AND o.status = 'failed') AS failed
       FROM scan_sessions s WHERE s.purpose = 'audit' AND s.status IN ('scanning', 'paused', 'on_hold', 'queued') ORDER BY s.started_at DESC`,
  );
  const out: KeptAudit[] = [];
  for (const r of rows) {
    const failed = (r.failed ?? 0) > 0;
    const status = failed ? 'failed' : (r.status as KeptAudit['status']);
    const reason = status === 'failed' ? 'Could not be sent. Open it to see why.' : status === 'queued' ? 'Waiting to send' : status === 'on_hold' ? 'On hold. Confirm the report to submit' : status === 'paused' ? 'Paused' : 'Scanning';
    out.push({ id: r.id, locationName: r.location_name, status, startedAt: r.started_at, pending: 0, reason });
  }
  return out;
}

/** True while an audit exists that the person must finish or send before signing out or switching branch. */
export async function blockingAudit(db: Db): Promise<KeptAudit | null> {
  return (await keptAudits(db))[0] ?? null;
}

/**
 * Deletes an unfinished local audit session (and any queued outbox upload for it).
 * If a server session was already created, best-effort abandons it on the server too.
 */
export async function deleteUnfinishedAudit(db: Db, sessionId: string): Promise<void> {
  const row = (await db.all<{ server_id: string | null }>(
    'SELECT server_id FROM scan_sessions WHERE id = ?',
    [sessionId],
  ))[0];
  const d = useDevice.getState();
  if (row?.server_id && d.server && d.deviceId && d.token) {
    const q = d.workingBranch?.id ? `?branch=${encodeURIComponent(d.workingBranch.id)}` : '';
    await handheldCall('POST', `audit-sessions/${row.server_id}/abandon${q}`, {
      server: d.server,
      deviceId: d.deviceId,
      token: d.token,
      body: {},
    }).catch(() => {});
  }
  await db.transaction(async (tx) => {
    await tx.run("DELETE FROM outbox WHERE kind = 'scan_session' AND entity_id = ?", [sessionId]);
    await tx.run('DELETE FROM scan_reads WHERE session_id = ?', [sessionId]);
    await tx.run('DELETE FROM scan_sessions WHERE id = ?', [sessionId]);
  });
  await refreshCounts(db);
}
