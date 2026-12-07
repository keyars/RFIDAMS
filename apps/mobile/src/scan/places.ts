import type { Db } from '../data/db/types';
import { dayWord, daysBetween, formatDate } from '../dashboard/dates';
import { findNode, type TreeNode } from '../inventory/tree';

/** The places a person can start scanning in, as SC-01 and SC-02 list them (task places first, then recent). */
export type TaskRow = { id: string; locationId: string; status: string; dueDate: string | null; expected: number | null };
export type Place = { id: string; name: string; sub: string; assets: number; onPhone: boolean; taskId: string | null; late: boolean; lastAudited: string | null };

export async function readOpenTasks(db: Db): Promise<TaskRow[]> {
  const rows = await db.all<{ id: string; location_id: string | null; due_date: string | null; status: string | null; data: string }>('SELECT id, location_id, due_date, status, data FROM audit_tasks');
  const out: TaskRow[] = [];
  for (const r of rows) {
    if (!r.location_id || !['not_started', 'in_progress', 'on_hold', 're_audit'].includes(r.status ?? '')) continue;
    let expected: number | null = null;
    try { const e = (JSON.parse(r.data) as { expected_count?: number }).expected_count; expected = typeof e === 'number' ? e : null; } catch { /* use the place's own count */ }
    out.push({ id: r.id, locationId: r.location_id, status: r.status!, dueDate: r.due_date, expected });
  }
  return out.sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'));
}

/** Places audited or assigned on this handheld before, newest first. */
export async function readRecentPlaces(db: Db, limit = 5): Promise<string[]> {
  return (await db.all<{ location_id: string }>('SELECT location_id FROM scan_sessions WHERE status <> ? GROUP BY location_id ORDER BY max(started_at) DESC LIMIT ?', ['abandoned', limit])).map((r) => r.location_id);
}

export function dueText(due: string | null, today: string): { text: string; late: boolean } {
  if (!due) return { text: 'no due date', late: false };
  const d = daysBetween(due, today);
  if (d > 0) return { text: `overdue ${dayWord(d)}`, late: true };
  if (d === 0) return { text: 'due today', late: false };
  return { text: `due in ${dayWord(-d)}`, late: false };
}

export function toPlace(tree: TreeNode[], id: string, o: { today: string; fmt: string; task?: TaskRow | null }): Place | null {
  const n = findNode(tree, id);
  if (!n) return null;
  const parent = n.parentId ? findNode(tree, n.parentId) : null;
  const due = o.task ? dueText(o.task.dueDate, o.today) : null;
  const audited = n.lastAuditedAt ? `audited ${formatDate(n.lastAuditedAt.slice(0, 10), o.fmt)}` : null;
  const sub = [parent?.name ?? n.type?.replace(/_/g, ' ') ?? null, due ? due.text : audited].filter(Boolean).join(' · ');
  return { id: n.id, name: n.name, sub, assets: o.task?.expected ?? n.assets, onPhone: n.downloaded || n.keptByTask, taskId: o.task?.id ?? null, late: !!due?.late, lastAudited: n.lastAuditedAt };
}

/** My task places (one per place, the earliest due), then recent places that are not already listed. */
export function buildPlaces(tree: TreeNode[], tasks: TaskRow[], recentIds: string[], o: { today: string; fmt: string }): { tasks: Place[]; recent: Place[] } {
  const seen = new Set<string>();
  const mine: Place[] = [];
  for (const t of tasks) {
    if (seen.has(t.locationId)) continue;
    const p = toPlace(tree, t.locationId, { ...o, task: t });
    if (p) { seen.add(t.locationId); mine.push(p); }
  }
  const recent: Place[] = [];
  for (const id of recentIds) {
    if (seen.has(id)) continue;
    const p = toPlace(tree, id, o);
    if (p) { seen.add(id); recent.push(p); }
  }
  return { tasks: mine, recent };
}

/** Plain search over place names, codes and their parents, ignoring case and accents. */
export function filterPlaces(tree: TreeNode[], q: string, limit = 50): TreeNode[] {
  const key = q.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  if (!key) return [];
  const out: TreeNode[] = [];
  const walk = (list: TreeNode[], trail: string) => {
    for (const n of list) {
      const hay = `${trail} ${n.name} ${n.code ?? ''}`.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
      if (hay.includes(key)) out.push(n);
      if (out.length >= limit) return;
      walk(n.children, `${trail} ${n.name}`);
      if (out.length >= limit) return;
    }
  };
  walk(tree, '');
  return out.slice(0, limit);
}
