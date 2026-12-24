import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { ApiError, handheldCall } from '../api/client';
import { openDb } from '../data/db/open';
import { useDevice } from '../device/deviceStore';
import { useShell } from '../state/shellStore';
import { saveSnapshot } from '../sync/engine';
import { readSnapshot } from './data';

/**
 * A server answer kept for offline: shows the saved copy at once, asks the server for a fresh one
 * on mount, on screen focus, and whenever internet reconnects, then saves it locally.
 */
export function useCached<T>(key: string, path: string, enabled = true) {
  const branch = useDevice((s) => s.workingBranch?.id ?? null);
  const online = useShell((s) => s.online);
  const [data, setData] = useState<T | null>(null);
  const [asOf, setAsOf] = useState<number | null>(null);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const refresh = useCallback(async () => {
    if (!branch || !enabled) return;
    const db = await openDb();
    const saved = await readSnapshot<T>(db, key, branch);
    if (saved && alive.current) { setData(saved.json); setAsOf(saved.fetchedAt); }
    const d = useDevice.getState();
    if (!online || !d.server || !d.deviceId || !d.token) { if (alive.current) { setLive(false); setLoading(false); } return; }
    try {
      const sep = path.includes('?') ? '&' : '?';
      const json = await handheldCall<T>('GET', `${path}${sep}branch=${branch}`, { server: d.server, deviceId: d.deviceId, token: d.token });
      await saveSnapshot(db, key, branch, json);
      if (alive.current) { setData(json); setAsOf(Date.now()); setLive(true); setError(null); }
    } catch (e) {
      if (alive.current) { setLive(false); if (!saved) setError(e instanceof ApiError && e.network ? 'You are offline and nothing was saved for this yet.' : e instanceof Error ? e.message : 'Could not load.'); }
    } finally { if (alive.current) setLoading(false); }
  }, [branch, key, path, enabled, online]);

  useEffect(() => { void refresh(); }, [refresh]);
  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));
  return { data, asOf, live, error, loading, refresh };
}
