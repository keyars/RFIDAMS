import { useEffect } from 'react';
import { AppState } from 'react-native';
import { openDb } from '../data/db/open';
import { useDevice } from '../device/deviceStore';
import { initialsOf } from '../device/names';
import { useOutbox } from '../outbox/outbox';
import { useShell } from '../state/shellStore';
import { useSync } from '../sync/syncStore';
import { computeOfflineLimit } from './banners';

export { computeOfflineLimit };

/**
 * Keeps the global shell (`useShell`) live from real sources:
 * - Working branch name & user initials from `useDevice`
 * - Waiting upload count from `useOutbox`
 * - Update-ready banner from `useDevice.versionInfo`
 * - Unread notifications count from SQLite `notifications`
 * - Offline window countdown from `lastSyncedAt` / `lastContactAt` vs server policy
 */
export function useShellLive() {
  const branchName = useDevice((s) => s.workingBranch?.name ?? s.branchName ?? null);
  const userName = useDevice((s) => s.user?.name ?? null);
  const lastContactAt = useDevice((s) => s.lastContactAt);
  const offerName = useDevice((s) => s.versionInfo?.offerName ?? null);
  const devLimitHours = useDevice((s) => s.settings?.offlineLimitHours ?? null);

  const waiting = useOutbox((s) => s.waiting + s.failed);
  const lastSyncedAt = useSync((s) => s.lastSyncedAt);
  const syncLimitHours = useSync((s) => s.settings?.rules.offlineLimitHours ?? null);

  // Sync identity, waiting count, and update offer immediately
  useEffect(() => {
    useShell.getState().patch({
      branchName,
      userInitials: userName ? initialsOf(userName) : null,
      waitingCount: waiting,
      update: offerName ? { versionName: offerName } : null,
    });
  }, [branchName, userName, waiting, offerName]);

  // Refresh unread notifications count from SQLite after sync or foreground resume
  useEffect(() => {
    let alive = true;
    const readUnread = async () => {
      try {
        const db = await openDb();
        const n = Number((await db.all<{ n: number }>('SELECT count(*) AS n FROM notifications WHERE read_at IS NULL'))[0]?.n ?? 0);
        if (alive) useShell.getState().patch({ unreadCount: n });
      } catch { /* table may not be ready yet */ }
    };
    void readUnread();
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') void readUnread(); });
    return () => { alive = false; sub.remove(); };
  }, [lastSyncedAt]);

  // Recompute offline-limit warning every minute
  useEffect(() => {
    const contact = lastSyncedAt ?? lastContactAt;
    const limitHours = syncLimitHours ?? devLimitHours;
    const tick = () => useShell.getState().patch({ offlineLimit: computeOfflineLimit(contact, limitHours) });
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, [lastSyncedAt, lastContactAt, syncLimitHours, devLimitHours]);
}
