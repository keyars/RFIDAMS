import { create } from 'zustand';
import type { Db } from '../data/db/types';
import { taskFromAudit, taskFromTagging, taskFromTransfer, type Facts, type RecoveredRow, type Snap, type TaskItem, type WatchHit } from './model';

const rows = async (db: Db, sql: string, params: Array<string | number> = []) => (await db.all<{ data: string }>(sql, params)).map((r) => JSON.parse(r.data) as Record<string, any>);

/** Everything D-01 counts on the handheld itself, read from the local database. */
export async function loadLocal(db: Db): Promise<{ facts: Facts; recovered: RecoveredRow[]; hits: WatchHit[] }> {
  const tasks: TaskItem[] = [
    ...(await rows(db, 'SELECT data FROM audit_tasks')).map(taskFromAudit),
    ...(await rows(db, 'SELECT data FROM tagging_jobs')).map(taskFromTagging),
    ...(await rows(db, 'SELECT data FROM transfers')).map(taskFromTransfer),
  ];
  const a = (await db.all<{ n: number; l: number }>('SELECT count(*) AS n, count(DISTINCT location_id) AS l FROM assets'))[0] ?? { n: 0, l: 0 };
  const outbox = (await db.all<{ n: number }>('SELECT count(*) AS n FROM outbox'))[0]?.n ?? 0;
  const last = (await db.all<{ t: number | null }>('SELECT max(last_pulled_at) AS t FROM sync_cursors'))[0]?.t ?? null;
  const recovered = (await rows(db, "SELECT data FROM missing_cases WHERE status = 'recovered' ORDER BY recovered_at DESC LIMIT 20")) as unknown as RecoveredRow[];
  const hits = (await rows(db, 'SELECT data FROM watchlist_hits ORDER BY seen_at DESC LIMIT 20')) as unknown as WatchHit[];
  return { facts: { tasks, assetCount: a.n, assetLocations: a.l, outbox, lastSyncedAt: last }, recovered, hits };
}

export async function readSnapshot<T = Snap>(db: Db, key: string, branchId: string): Promise<{ json: T; fetchedAt: number } | null> {
  const r = (await db.all<{ json: string; fetched_at: number }>('SELECT json, fetched_at FROM dashboard_snapshots WHERE key = ? AND branch_id = ?', [key, branchId]))[0];
  return r ? { json: JSON.parse(r.json) as T, fetchedAt: r.fetched_at } : null;
}

export type Widget = { key: WidgetKey; visible: boolean; order: number };
export const WIDGETS = [
  { key: 'active_task', label: 'Active task' },
  { key: 'data_cards', label: 'Data cards' },
  { key: 'my_audits', label: 'My audits' },
  { key: 'audit_progress', label: 'Audit progress by location' },
  { key: 'found_vs_missing', label: 'Found vs missing' },
  { key: 'category_coverage', label: 'Coverage by category' },
  { key: 'scans_per_hour', label: 'Scans per hour' },
  { key: 'lists', label: 'Lists' },
  { key: 'quick_actions', label: 'Quick actions' },
] as const;
export type WidgetKey = (typeof WIDGETS)[number]['key'];

export const defaultLayout = (): Widget[] => WIDGETS.map((w, i) => ({ key: w.key, visible: true, order: i }));

/** Saved layout merged with the full list, so a new section added later appears (at the end) instead of vanishing. */
export function mergeLayout(saved: Widget[] | null): Widget[] {
  const base = defaultLayout();
  if (!saved) return base;
  const known = new Map(saved.map((w) => [w.key, w]));
  const merged = base.map((w, i) => ({ ...w, ...(known.get(w.key) ?? { order: saved.length + i }) }));
  return merged.sort((a, b) => a.order - b.order).map((w, i) => ({ ...w, order: i }));
}

export async function readLayout(db: Db): Promise<Widget[]> {
  const r = (await db.all<{ widgets: string }>('SELECT widgets FROM dashboard_layout WHERE id = 1'))[0];
  return mergeLayout(r ? (JSON.parse(r.widgets) as Widget[]) : null);
}
/** Bumped after every save, so the Dashboard re-reads the layout even though it stays mounted under the Customize screen. */
export const useLayoutVersion = create<{ v: number }>(() => ({ v: 0 }));

export async function saveLayout(db: Db, widgets: Widget[], synced: boolean) {
  await db.run('INSERT OR REPLACE INTO dashboard_layout (id, widgets, saved_at, synced) VALUES (1, ?, ?, ?)', [JSON.stringify(widgets), Date.now(), synced ? 1 : 0]);
  useLayoutVersion.setState((x) => ({ v: x.v + 1 }));
}
