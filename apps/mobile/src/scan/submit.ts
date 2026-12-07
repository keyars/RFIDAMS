import type { Db } from '../data/db/types';
import { enqueue, flushOutbox } from '../outbox/outbox';
import type { AuditSession } from './audit';

/** "Confirm and submit": the audit is locked on the phone and queued for upload. Returns an error text when it is not ready. */
export async function submitAudit(db: Db, s: AuditSession, ticked: boolean, extra: { power?: number | null; readMode?: string | null; chosenBy?: string } = {}): Promise<string | null> {
  if (s.status !== 'on_hold') return 'Finish the audit first.';
  if (!ticked) return 'Tick the box to confirm the report.';
  const pending = s.counts().pending;
  if (pending > 0) return `${pending} item${pending === 1 ? '' : 's'} still need a decision.`;
  const row = (await db.all<{ power: number | null; read_mode: string | null; chosen_by: string | null }>('SELECT power, read_mode, chosen_by FROM scan_sessions WHERE id = ?', [s.id]))[0];
  await db.transaction(async (tx) => {
    await tx.run("UPDATE scan_sessions SET status = 'queued', confirmed = 1 WHERE id = ?", [s.id]);
    await enqueue(tx, { id: s.id, kind: 'scan_session', entityId: s.id, payload: { sessionId: s.id, progress: {}, power: extra.power ?? row?.power ?? null, readMode: extra.readMode ?? row?.read_mode ?? null, chosenBy: extra.chosenBy ?? row?.chosen_by ?? 'list' } });
  });
  s.status = 'queued';
  void flushOutbox();
  return null;
}
