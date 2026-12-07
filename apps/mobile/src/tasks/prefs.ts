import type { Db } from '../data/db/types';
import { getMeta, setMeta } from '../sync/pull';
import type { Tab } from './model';

/** List or Calendar, and the last tab, remembered per person on this handheld (question 7). */
export type TaskPrefs = { mode: 'list' | 'calendar'; tab: Tab; grouped: boolean };
export const DEFAULT_PREFS: TaskPrefs = { mode: 'list', tab: 'today', grouped: false };
const key = (person: string | null) => `tasks.prefs.${person ?? 'anyone'}`;

export async function readTaskPrefs(db: Db, person: string | null): Promise<TaskPrefs> {
  try {
    const v = JSON.parse((await getMeta(db, key(person))) ?? '{}');
    return {
      mode: v.mode === 'calendar' ? 'calendar' : 'list',
      tab: ['today', 'upcoming', 'overdue', 'done'].includes(v.tab) ? v.tab : 'today',
      grouped: v.grouped === true,
    };
  } catch { return DEFAULT_PREFS; }
}
export async function saveTaskPrefs(db: Db, person: string | null, p: TaskPrefs) { await setMeta(db, key(person), JSON.stringify(p)); }
