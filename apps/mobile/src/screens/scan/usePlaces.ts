import { useEffect, useMemo } from 'react';
import { useSync } from '../../sync/syncStore';
import { useCached } from '../../dashboard/useCached';
import { useLocal } from '../../inventory/hooks';
import { buildTree, readLocations, type ServerStat } from '../../inventory/tree';
import { buildPlaces, readOpenTasks, readRecentPlaces, toPlace } from '../../scan/places';

/** The places for SC-01 and SC-02, from the saved copy, with the server's counts when there is a connection. */
export function usePlaces() {
  const s = useSync((x) => x.settings);
  const lastSyncedAt = useSync((x) => x.lastSyncedAt);
  const locs = useLocal(readLocations, [lastSyncedAt]);
  const tasks = useLocal(readOpenTasks, [lastSyncedAt]);
  const recent = useLocal((db) => readRecentPlaces(db, 6), [lastSyncedAt]);
  const stats = useCached<{ rows: ServerStat[] }>('inventory:locations', 'inventory/locations');
  useEffect(() => { if (lastSyncedAt) void stats.refresh(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [lastSyncedAt]);
  const today = s?.today ?? '';
  const fmt = s?.company.dateFormat ?? 'DD MMM YYYY';
  const tree = useMemo(() => (locs.data ? buildTree(locs.data, stats.data?.rows ?? null, today) : []), [locs.data, stats.data, today]);
  const lists = useMemo(() => buildPlaces(tree, tasks.data ?? [], recent.data ?? [], { today, fmt }), [tree, tasks.data, recent.data, today, fmt]);
  const place = (id: string) => toPlace(tree, id, { today, fmt, task: (tasks.data ?? []).find((t) => t.locationId === id) ?? null });
  return { tree, ...lists, place, loading: locs.loading || tasks.loading, error: locs.error ?? tasks.error, reload: async () => { await Promise.all([locs.reload(), tasks.reload(), recent.reload()]); void stats.refresh(); }, today, fmt };
}
