import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { openDb } from '../data/db/open';
import type { Db } from '../data/db/types';
import { serverNow, useSync } from '../sync/syncStore';
import { makeClock, type Clock } from './clock';

/** The company's today, time zone and "now", from the server settings (never the phone's calendar). */
export function useClock(): Clock | null {
  const s = useSync((x) => x.settings);
  const last = useSync((x) => x.lastSyncedAt);
  return useMemo(() => (s ? makeClock(s.today, s.company.timeZone, serverNow()) : null), [s, last]);
}

/**
 * Reads the local database for a screen. Runs again when the inputs change or when a download finishes a step,
 * keeps the last answer on screen while it reloads, and turns a failure into `error` instead of a crash.
 */
export function useLocal<T>(load: (db: Db) => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);
  const tick = useSync((x) => `${x.lastSyncedAt ?? 0}:${x.assetsRunning ? 1 : 0}:${Math.floor(x.assetsRows / 2000)}`);
  const run = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const reload = useCallback(async () => {
    const mine = ++run.current;
    try {
      const out = await load(await openDb());
      if (alive.current && mine === run.current) { setData(out); setError(null); }
    } catch (e) {
      if (alive.current && mine === run.current) setError(e instanceof Error ? e.message : 'Could not read the saved data.');
    } finally {
      if (alive.current && mine === run.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { void reload(); }, [reload, tick]);
  return { data, error, loading, reload };
}
