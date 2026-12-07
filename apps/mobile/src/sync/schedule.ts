import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useDevice } from '../device/deviceStore';
import { useSync } from './syncStore';
import { loadSavedSync, syncBranch } from './engine';
import { flushOutbox, refreshCounts } from '../outbox/outbox';
import { openDb } from '../data/db/open';

/**
 * Keeps the branch fresh: when the person is signed in with a branch, load what is saved, sync once, then repeat
 * every `syncIntervalMinutes` (a server setting) and whenever the app comes back to the front.
 * It never blocks a screen and ignores failures: the sync dot and Sync centre show them.
 */
export function useSyncSchedule() {
  const branch = useDevice((s) => s.workingBranch?.id ?? null);
  const signedIn = useDevice((s) => s.token !== null);
  const minutes = useSync((s) => s.settings?.rules.syncIntervalMinutes ?? null);

  useEffect(() => {
    if (!branch || !signedIn) return;
    let alive = true;
    const go = () => { if (alive) void flushOutbox().then(() => syncBranch(branch)).catch(() => {}); };
    void openDb().then(refreshCounts).catch(() => {});
    void loadSavedSync().then(go).catch(go);
    const sub = AppState.addEventListener('change', (s) => {
      const last = useSync.getState().lastSyncedAt;
      if (s === 'active' && (!last || Date.now() - last > 60_000)) go();
    });
    return () => { alive = false; sub.remove(); };
  }, [branch, signedIn]);

  useEffect(() => {
    if (!branch || !signedIn || !minutes) return;
    const t = setInterval(() => { if (AppState.currentState === 'active') void flushOutbox().then(() => syncBranch(branch)).catch(() => {}); }, minutes * 60_000);
    return () => clearInterval(t);
  }, [branch, signedIn, minutes]);
}
