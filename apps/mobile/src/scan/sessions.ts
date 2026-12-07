import type { Db } from '../data/db/types';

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
