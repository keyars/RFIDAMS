import type { Db } from '../data/db/types';
import { newId } from '../util/id';
import { AuditSession } from './audit';

/**
 * Opens the audit for a place: continues one that was left open there, or starts a new one.
 * A new audit waits (paused, no time counted) until the person presses Start or pulls the trigger.
 */
export async function beginAudit(db: Db, o: { locationId: string; taskId?: string | null; chosenBy?: string; power?: number | null; readMode?: string | null; branchId?: string | null; now?: number }): Promise<{ id: string; resumed: boolean } | { error: string }> {
  const now = o.now ?? Date.now();
  const open = (await db.all<{ id: string }>("SELECT id FROM scan_sessions WHERE location_id = ? AND purpose = 'audit' AND status IN ('scanning', 'paused') ORDER BY started_at DESC LIMIT 1", [o.locationId]))[0];
  if (open) { const s = await AuditSession.recover(db, open.id); if (s) return { id: s.id, resumed: true }; }
  const loc = (await db.all<{ id: string; path: string | null; name: string | null }>('SELECT id, path, name FROM locations WHERE id = ?', [o.locationId]))[0];
  if (!loc?.path) return { error: 'This place is not on this handheld. Sync, then try again.' };
  const s = await AuditSession.start(db, { id: newId(), locationId: loc.id, locationPath: loc.path, locationName: loc.name?.trim() || 'Unnamed location', taskId: o.taskId ?? null, chosenBy: o.chosenBy, power: o.power ?? null, readMode: o.readMode ?? 'continuous', branchId: o.branchId ?? null, now });
  await s.pause(now);
  return { id: s.id, resumed: false };
}
