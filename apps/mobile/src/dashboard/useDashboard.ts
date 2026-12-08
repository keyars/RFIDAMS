import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, handheldCall } from '../api/client';
import { openDb } from '../data/db/open';
import { useDevice } from '../device/deviceStore';
import { refreshTaskBadge, saveSnapshot } from '../sync/engine';
import { pullReplaceStream } from '../sync/pull';
import { pullMyAudits } from '../tasks/myAudits';
import { serverNow, useSync } from '../sync/syncStore';
import { dateInZone, type Period } from './dates';
import { loadLocal, readLayout, useLayoutVersion, readSnapshot, type Widget } from './data';
import { buildAudits, buildCards, buildLists, buildProgress, type Facts, type RecoveredRow, type Settings, type Snap, type WatchHit } from './model';

export type DashboardData = {
  loading: boolean;
  settings: Settings | null;
  facts: Facts | null;
  recovered: RecoveredRow[];
  hits: WatchHit[];
  snap: Snap | null;
  /** When the server numbers were taken (phone time), so offline screens can say "as of". */
  snapAt: number | null;
  layout: Widget[];
  refreshing: boolean;
  refresh: () => Promise<void>;
};

/** Reads D-01 from the local database, and asks the server for fresh numbers when it can. */
export function useDashboard(period: Period): DashboardData {
  const branch = useDevice((s) => s.workingBranch?.id ?? null);
  const sync = useSync((s) => s.settings);
  const lastSyncedAt = useSync((s) => s.lastSyncedAt);
  const [state, setState] = useState<Omit<DashboardData, 'settings' | 'refresh' | 'refreshing'>>({ loading: true, facts: null, recovered: [], hits: [], snap: null, snapAt: null, layout: [] });
  const [refreshing, setRefreshing] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const settings = useMemo<Settings | null>(() => (sync ? { currency: sync.company.currency, dateFormat: sync.company.dateFormat, timeZone: sync.company.timeZone, today: dateInZone(serverNow(), sync.company.timeZone), canSeeMoney: sync.canSeeMoney } : null), [sync, lastSyncedAt]);

  const load = useCallback(async () => {
    if (!branch) return;
    const db = await openDb();
    const [local, snap, layout] = await Promise.all([loadLocal(db), readSnapshot(db, `summary:${period}`, branch), readLayout(db)]);
    if (alive.current) setState({ loading: false, facts: local.facts, recovered: local.recovered, hits: local.hits, snap: snap?.json ?? null, snapAt: snap?.fetchedAt ?? null, layout });
  }, [branch, period]);

  /** Fresh numbers for this period, kept for offline. Silent when offline: the saved ones stay on screen. */
  const live = useCallback(async () => {
    const d = useDevice.getState();
    if (!branch || !d.server || !d.deviceId || !d.token) return;
    try {
      const json = await handheldCall<Snap>('GET', `dashboard/summary?branch=${branch}&period=${period}`, { server: d.server, deviceId: d.deviceId, token: d.token });
      await saveSnapshot(await openDb(), `summary:${period}`, branch, json);
      await load();
    } catch (e) { if (!(e instanceof ApiError)) throw e; }
  }, [branch, period, load]);

  useEffect(() => { void load().then(live); }, [load, live, lastSyncedAt]);

  // A saved layout from Customize shows straight away.
  const layoutVersion = useLayoutVersion((x) => x.v);
  useEffect(() => {
    if (!layoutVersion) return;
    void openDb().then(readLayout).then((layout) => { if (alive.current) setState((st) => ({ ...st, layout })); });
  }, [layoutVersion]);

  // Fast Dashboard pull-to-refresh (<0.5s): fetch ONLY active summary + tasks + my-audits in parallel
  const refresh = useCallback(async () => {
    const d = useDevice.getState();
    if (!branch || !d.server || !d.deviceId || !d.token) return;
    setRefreshing(true);
    try {
      const db = await openDb();
      const fetch = (path: string, query: Record<string, string | number | undefined> = {}) => {
        const q = Object.entries({ branch, ...query })
          .filter(([, v]) => v !== undefined && v !== '')
          .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
          .join('&');
        return handheldCall<any>('GET', `${path}${q ? `?${q}` : ''}`, { server: d.server!, deviceId: d.deviceId, token: d.token });
      };
      await Promise.all([
        fetch('dashboard/summary', { period })
          .then((json) => saveSnapshot(db, `summary:${period}`, branch, json))
          .catch(() => {}),
        pullReplaceStream(db, fetch, 'sync/tasks', branch, ['auditTasks', 'taggingJobs', 'transfers', 'checkouts'])
          .then((out) => (out.extra.missingSummary ? saveSnapshot(db, 'missing-summary', branch, out.extra.missingSummary) : undefined))
          .then(() => refreshTaskBadge(db))
          .catch(() => {}),
        pullMyAudits(db, fetch).catch(() => {}),
      ]);
      await load();
    } finally {
      if (alive.current) setRefreshing(false);
    }
  }, [branch, period, load]);

  return { ...state, settings, refreshing, refresh };
}

export { buildAudits, buildCards, buildLists, buildProgress };
