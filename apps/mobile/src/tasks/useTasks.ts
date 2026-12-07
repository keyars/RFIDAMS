import { useCallback } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { useLocal } from '../inventory/hooks';
import { useSync } from '../sync/syncStore';
import { readTasks } from './load';
import type { TaskRow } from './model';

/** Every task of the working branch, read from the handheld. Reloads after each sync and when the screen comes back. */
export function useTasks() {
  const s = useSync((x) => x.settings);
  const today = s?.today ?? null;
  const tz = s?.company.timeZone ?? 'UTC';
  const branchId = s?.branch?.id ?? null;
  const q = useLocal<TaskRow[]>(async (db) => (today ? readTasks(db, { today, timeZone: tz, branchId }) : []), [today, tz, branchId]);
  useFocusEffect(useCallback(() => { void q.reload(); }, [q.reload])); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...q, today, timeZone: tz, dateFormat: s?.company.dateFormat ?? 'DD MMM YYYY', ready: !!s };
}
