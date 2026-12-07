import { addDays, daysBetween, dayWord, formatDate, periodDates, relativeDate, ago, type Period } from './dates';
import { int, money, pct } from './format';

/**
 * Turns saved data into what D-01 shows. Pure: every number is either counted from the rows given or read from the
 * server's snapshot; every word comes from the row, the company's settings or the fixed screen labels.
 */

export type Settings = { currency: string; dateFormat: string; timeZone: string; today: string; canSeeMoney: boolean };

export type TaskKind = 'audit' | 'tagging' | 'transfer';
export type TaskItem = {
  kind: TaskKind; id: string; title: string; sub: string; dueDate: string | null; status: string;
  /** Finished from this person's side (nothing left to do). */
  done: boolean;
  expected?: number; progressPct?: number; foundPct?: number | null; foundCount?: number | null; misplacedCount?: number | null; unknownCount?: number | null; note?: string | null; startedAt?: string | null; locationId?: string | null;
};

const AUDIT_DONE = new Set(['to_review', 'approved', 'cancelled']);
const TAG_DONE = new Set(['completed', 'cancelled']);
const TRANSFER_DONE = new Set(['received', 'partially_received', 'cancelled']);

export function taskFromAudit(r: Record<string, any>): TaskItem {
  return {
    kind: 'audit', id: r.id, title: r.location_name ?? 'Audit', sub: r.plan_name ?? 'Audit', dueDate: r.due_date ?? null, status: r.status, done: AUDIT_DONE.has(r.status),
    expected: r.expected_count ?? 0, progressPct: Number(r.progress_pct ?? 0), foundPct: r.found_pct === null || r.found_pct === undefined ? null : Number(r.found_pct),
    foundCount: r.found_count ?? null, misplacedCount: r.misplaced_count ?? null, unknownCount: r.unknown_count ?? null, note: r.review_comment ?? null, startedAt: r.started_at ?? null, locationId: r.location_id ?? null,
  };
}
export function taskFromTagging(r: Record<string, any>): TaskItem {
  const left = Math.max(0, (r.target_count ?? 0) - (r.done_count ?? 0) - (r.skipped_count ?? 0));
  return { kind: 'tagging', id: r.id, title: r.location_name ? `Tag ${left} ${r.location_name}` : `Tag ${left} assets`, sub: r.job_code ?? 'Tagging job', dueDate: r.due_date ?? null, status: r.status, done: TAG_DONE.has(r.status), expected: left, locationId: r.location_id ?? null };
}
export function taskFromTransfer(r: Record<string, any>): TaskItem {
  return { kind: 'transfer', id: r.id, title: `Receive ${r.transfer_code}`, sub: `${r.item_count} assets from ${r.from_branch_name}`, dueDate: r.needed_by ?? null, status: r.status, done: TRANSFER_DONE.has(r.status) };
}

export type Snap = {
  period: Period; from: string; to: string; timeZone: string; today: string;
  audited: { sessions: number; locations: number; found: number };
  accuracy: { found: number; expected: number; pct: number | null };
  missing: { total: number; new: number; value: number | null };
  misplaced: { count: number; topLocation: { id: string; name: string; count: number } | null };
  unknown: { count: number };
  coverage: { total: number; onTime: number; overdue: number; dueThisWeek: number; pct: number | null; targetPct: number | null };
  foundVsMissing: Array<{ day: string; found: number; missing: number }>;
  categoryCoverage: Array<{ id: string; name: string; colour: string | null; total: number; audited: number; pct: number }>;
  currency: string | null;
};

export type Facts = { tasks: TaskItem[]; assetCount: number; assetLocations: number; outbox: number; lastSyncedAt: number | null };

export type CardId = 'tasks' | 'overdue' | 'offline' | 'audited' | 'coverage' | 'accuracy' | 'missing' | 'misplaced' | 'unknown' | 'toAssign' | 'waiting';
export type CardModel = { id: CardId; label: string; value: string; sub: string; tone: 'normal' | 'danger' | 'success' | 'warning' | 'violet' };

const inPeriod = (t: TaskItem, from: string, to: string) => t.dueDate !== null && t.dueDate >= from && t.dueDate <= to;
export const overdueTasks = (tasks: TaskItem[], today: string) => tasks.filter((t) => !t.done && t.dueDate !== null && t.dueDate < today).sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : 1));

export function buildCards(snap: Snap | null, f: Facts, s: Settings, period: Period, now: number): CardModel[] {
  const { from, to } = periodDates(s.today, period);
  const mine = f.tasks.filter((t) => inPeriod(t, from, to));
  const done = mine.filter((t) => t.done).length;
  const late = overdueTasks(f.tasks, s.today);
  const oldest = late[0];
  const toAssign = f.tasks.filter((t) => t.kind === 'tagging' && !t.done);
  const left = toAssign.reduce((n, t) => n + (t.expected ?? 0), 0);
  const biggest = [...toAssign].sort((a, b) => (b.expected ?? 0) - (a.expected ?? 0))[0];
  const need = (v: string, sub: string) => ({ value: snap ? v : '—', sub: snap ? sub : 'Not downloaded yet' });
  const missingMoney = snap && s.canSeeMoney ? money(snap.missing.value, snap.currency ?? s.currency) : null;

  return [
    { id: 'tasks', label: 'My tasks', value: int(mine.length), sub: `${done} done · ${mine.length - done} to go`, tone: 'normal' },
    { id: 'overdue', label: 'Overdue', value: int(late.length), sub: oldest ? `${oldest.title} · ${dayWord(daysBetween(oldest.dueDate!, s.today))}` : 'Nothing overdue', tone: late.length ? 'danger' : 'normal' },
    { id: 'offline', label: 'Total assets', value: int(f.assetCount), sub: `in ${int(f.assetLocations)} ${f.assetLocations === 1 ? 'location' : 'locations'}`, tone: 'normal' },
    { id: 'audited', label: 'Audited', ...need(snap ? int(snap.audited.found) : '', snap ? `${snap.audited.locations} ${snap.audited.locations === 1 ? 'location' : 'locations'}` : ''), tone: 'success' },
    { id: 'coverage', label: 'Coverage · 30 d', ...need(snap ? pct(snap.coverage.pct) : '', snap ? `${snap.coverage.onTime} of ${snap.coverage.total} on time${snap.coverage.targetPct !== null ? ` · target ${pct(snap.coverage.targetPct)}` : ''}` : ''), tone: 'normal' },
    { id: 'accuracy', label: 'Found accuracy', ...need(snap ? pct(snap.accuracy.pct) : '', 'Found ÷ expected'), tone: 'success' },
    { id: 'missing', label: 'Missing', ...need(snap ? int(snap.missing.total) : '', snap ? [missingMoney, `${snap.missing.new} new`].filter(Boolean).join(' · ') : ''), tone: snap && snap.missing.total ? 'danger' : 'normal' },
    { id: 'misplaced', label: 'Misplaced', ...need(snap ? int(snap.misplaced.count) : '', snap ? (snap.misplaced.topLocation ? `${snap.misplaced.topLocation.count} in ${snap.misplaced.topLocation.name}` : 'None this period') : ''), tone: snap && snap.misplaced.count ? 'warning' : 'normal' },
    { id: 'unknown', label: 'Unknown tags', ...need(snap ? int(snap.unknown.count) : '', 'Not in the register'), tone: 'violet' },
    { id: 'toAssign', label: 'Tags to assign', value: int(left), sub: biggest ? `${biggest.title.replace(/^Tag \d+ /, '')}` : 'Nothing to tag', tone: 'violet' },
    { id: 'waiting', label: 'Waiting to sync', value: int(f.outbox), sub: f.lastSyncedAt ? `Synced ${ago(f.lastSyncedAt, now)}` : 'Not synced yet', tone: f.outbox ? 'warning' : 'normal' },
  ];
}

export type AuditRow = { id: string; name: string; meta: string; status: 'In progress' | 'Waiting approval' | 'Approved' | 'Redo' };
const STATUS_WORD: Record<string, AuditRow['status']> = { in_progress: 'In progress', on_hold: 'In progress', not_started: 'In progress', to_review: 'Waiting approval', approved: 'Approved', re_audit: 'Redo' };

/** The person's recent audits, newest first (the design shows four). */
export function buildAudits(tasks: TaskItem[], s: Settings, max = 4): AuditRow[] {
  return tasks
    .filter((t) => t.kind === 'audit' && STATUS_WORD[t.status] && (t.status !== 'not_started'))
    .sort((a, b) => ((b.startedAt ?? b.dueDate ?? '') > (a.startedAt ?? a.dueDate ?? '') ? 1 : -1))
    .slice(0, max)
    .map((t) => {
      const status = STATUS_WORD[t.status]!;
      const when = relativeDate((t.startedAt ?? t.dueDate ?? s.today).slice(0, 10), s.today, s.dateFormat);
      const meta = status === 'In progress' ? `${when} · ${Math.round(((t.progressPct ?? 0) / 100) * (t.expected ?? 0))} of ${int(t.expected ?? 0)} found`
        : status === 'Redo' ? `${when} · rejected${t.note ? `: ${t.note}` : ''}`
        : `${when}${t.foundPct !== null && t.foundPct !== undefined ? ` · ${pct(t.foundPct)} found` : ''}`;
      return { id: t.id, name: t.title, meta, status };
    });
}

export type Bar = { id: string; name: string; label: string; pct: number; tone: 'done' | 'idle' | 'partial' };
/** Audit progress by location: each open or running audit with how far it is. */
export function buildProgress(tasks: TaskItem[], max = 6): Bar[] {
  return tasks
    .filter((t) => t.kind === 'audit' && !t.done && (t.expected ?? 0) > 0)
    .slice(0, max)
    .map((t) => {
      const p = Math.max(0, Math.min(100, Math.round(t.progressPct ?? 0)));
      const found = Math.round((p / 100) * (t.expected ?? 0));
      return { id: t.id, name: t.title, label: `${int(found)} / ${int(t.expected ?? 0)} · ${p}%`, pct: p, tone: p >= 100 ? 'done' : p === 0 ? 'idle' : 'partial' };
    });
}

export type ListTab = 'due' | 'overdue' | 'recovered' | 'watch' | 'redo';
export type ListRow = { id: string; title: string; meta: string; right: string; tone: 'ok' | 'late' | 'plain' | 'link' };

export type RecoveredRow = { id: string; asset_code: string; asset_name: string; recovered_at: string | null };
export type WatchHit = { id: string; asset_code: string; asset_name: string; seen_location_name: string | null; seen_at: string };

export function buildLists(tasks: TaskItem[], recovered: RecoveredRow[], hits: WatchHit[], s: Settings, now: number): Record<ListTab, ListRow[]> {
  const due = tasks.filter((t) => !t.done && t.dueDate === s.today);
  const late = overdueTasks(tasks, s.today);
  const redo = tasks.filter((t) => t.kind === 'audit' && t.status === 're_audit');
  const row = (t: TaskItem, right: string, tone: ListRow['tone']): ListRow => ({ id: t.id, title: t.title, meta: t.sub, right, tone });
  return {
    due: due.map((t) => row(t, t.status === 'in_progress' ? 'In progress' : 'Due today', t.status === 'in_progress' ? 'ok' : 'plain')),
    overdue: late.map((t) => row(t, `${dayWord(daysBetween(t.dueDate!, s.today))} late`, 'late')),
    recovered: recovered.map((r) => ({ id: r.id, title: `${r.asset_code} ${r.asset_name}`, meta: 'Found', right: r.recovered_at ? relativeDate(r.recovered_at.slice(0, 10), s.today, s.dateFormat) : '', tone: 'ok' as const })),
    watch: hits.map((h) => ({ id: h.id, title: `${h.asset_code} ${h.asset_name}`, meta: `Seen${h.seen_location_name ? ` in ${h.seen_location_name}` : ''} · ${ago(Date.parse(h.seen_at), now)}`, right: 'Open finder', tone: 'link' as const })),
    redo: redo.map((t) => row(t, 'Start redo', 'link')),
  };
}

/** Bar heights for the 14-day chart: scaled to the data's own maximum, never to a fixed number. */
export function scaleBars(values: number[], height: number): number[] {
  const max = Math.max(...values, 1);
  return values.map((v) => (v / max) * height);
}
export const niceMax = (v: number) => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); const n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p; };
export { formatDate, addDays };
