import { addDays, dateInZone, formatDate } from '../dashboard/dates';
import { int } from '../dashboard/format';

/** Everything on the Tasks tab, whatever it came from. Pure: the same inputs always give the same rows (tested). */
export type TaskKind = 'audit' | 'tagging' | 'transfer' | 'return' | 'find';
export type Tab = 'today' | 'upcoming' | 'overdue' | 'done';
export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'primary';
export type TaskRow = {
  key: string; kind: TaskKind; id: string; title: string; sub: string;
  locationId: string | null; place: string | null;
  due: string | null; done: boolean; status: string;
  chip: { label: string; tone: Tone } | null; progress: number | null;
  raw: Record<string, any>;
};

export const KIND_ORDER: TaskKind[] = ['audit', 'tagging', 'return', 'transfer', 'find'];
export const KIND_LABEL: Record<TaskKind, string> = { audit: 'Audit', tagging: 'Tagging', transfer: 'Transfer', return: 'Return', find: 'Find' };
/** One colour per type (design T-01): icon tint, calendar dot. */
export const KIND_COLOR: Record<TaskKind, { fg: string; bg: string }> = {
  audit: { fg: '#16A34A', bg: '#E7F6EC' }, tagging: { fg: '#7C3AED', bg: '#F1EAFE' }, return: { fg: '#CA8A04', bg: '#FCF6E6' },
  transfer: { fg: '#EA580C', bg: '#FDEEE4' }, find: { fg: '#DC2626', bg: '#FDEEEE' },
};

/** What this handheld knows about an audit that the server may not yet (newer wins until it is uploaded). */
export type LocalAudit = { sessionId: string; taskId: string | null; status: string; found: number; expected: number; savedAt: number | null; failed: boolean };

export type Inputs = {
  today: string; timeZone: string; branchId: string | null;
  audits: Array<Record<string, any>>; tagging: Array<Record<string, any>>; transfers: Array<Record<string, any>>; checkouts: Array<Record<string, any>>;
  missing: { total: number; places: Array<{ locationId: string; name: string; count: number; oldest: string | null; fromWatchlist: boolean }> } | null;
  local: LocalAudit[];
  /** Names of the places above a location path, outermost first. */
  trail: (path: string | null | undefined) => string[];
};

const AUDIT_DONE = new Set(['to_review', 'approved', 'cancelled']);
const shortTrail = (names: string[]) => names.slice(-3, -1).join(' · ');

export function auditChip(status: string, local: LocalAudit | undefined): { chip: TaskRow['chip']; progress: number | null; status: string } {
  if (local) {
    if (local.failed) return { chip: { label: 'Could not send', tone: 'danger' }, progress: null, status: 'failed' };
    if (local.status === 'on_hold') return { chip: { label: 'On hold', tone: 'warning' }, progress: null, status: 'on_hold' };
    if (local.status === 'queued') return { chip: { label: 'Sending…', tone: 'primary' }, progress: null, status: 'queued' };
    if (local.status === 'scanning' || local.status === 'paused') return { chip: null, progress: local.expected ? Math.min(100, (local.found / local.expected) * 100) : 0, status: 'in_progress' };
  }
  switch (status) {
    case 'not_started': return { chip: { label: 'Not started', tone: 'neutral' }, progress: null, status };
    case 'on_hold': return { chip: { label: 'On hold', tone: 'warning' }, progress: null, status };
    case 'to_review': return { chip: { label: 'Waiting for review', tone: 'primary' }, progress: null, status };
    case 'approved': return { chip: { label: 'Approved', tone: 'success' }, progress: null, status };
    case 're_audit': return { chip: { label: 'Re-audit', tone: 'danger' }, progress: null, status };
    default: return { chip: null, progress: null, status };
  }
}

export function buildTasks(i: Inputs): TaskRow[] {
  const rows: TaskRow[] = [];
  const localBy = new Map(i.local.filter((l) => l.taskId).map((l) => [l.taskId!, l]));

  for (const a of i.audits) {
    if (a.status === 'cancelled') continue;
    const local = localBy.get(a.id);
    // Once uploaded and the server has moved on, the server's word counts again
    const useLocal = local && !(local.status === 'uploaded');
    const c = auditChip(a.status, useLocal ? local : undefined);
    const names = i.trail(a.location_path);
    const serverProgress = a.status === 'in_progress' ? Number(a.progress_pct ?? 0) : null;
    rows.push({
      key: `audit:${a.id}`, kind: 'audit', id: a.id, title: `Audit · ${a.location_name ?? 'Place'}`,
      sub: [a.plan_name ?? (a.re_audit_of_task_id ? 'Re-audit' : 'Spot check'), `${int(Number(a.expected_count ?? 0))} assets`, shortTrail(names)].filter(Boolean).join(' · '),
      locationId: a.location_id ?? null, place: a.location_name ?? null, due: a.due_date ?? null,
      done: !useLocal && AUDIT_DONE.has(a.status), status: c.status, chip: c.chip, progress: c.progress ?? serverProgress, raw: useLocal ? { ...a, local } : a,
    });
  }

  for (const j of i.tagging) {
    if (j.status === 'cancelled') continue;
    const target = Number(j.target_count ?? 0), done = Number(j.done_count ?? 0), skipped = Number(j.skipped_count ?? 0);
    const left = Math.max(0, target - done - skipped);
    const finished = j.status === 'completed';
    rows.push({
      key: `tagging:${j.id}`, kind: 'tagging', id: j.id, title: `Tag ${int(left)} asset${left === 1 ? '' : 's'}${j.location_name ? ` · ${j.location_name}` : ''}`,
      sub: [j.job_code, `${int(done)} of ${int(target)} done`].filter(Boolean).join(' · '),
      locationId: j.location_id ?? null, place: j.location_name ?? null, due: j.due_date ?? null, done: finished, status: j.status,
      chip: finished ? { label: 'Done', tone: 'success' } : j.status === 'open' ? { label: 'Not started', tone: 'neutral' } : null,
      progress: !finished && j.status !== 'open' && target ? Math.min(100, ((done + skipped) / target) * 100) : null, raw: j,
    });
  }

  for (const t of i.transfers) {
    if (t.status === 'cancelled') continue;
    const outgoing = t.from_branch_id === i.branchId;
    const label: Record<string, [string, Tone]> = { approved: ['Approved', 'success'], dispatched: ['In transit', 'primary'], in_transit: ['In transit', 'primary'], partially_received: ['Partly received', 'warning'], received: ['Received', 'success'] };
    const [l, tone] = label[t.status] ?? [String(t.status).replace(/_/g, ' '), 'neutral' as Tone];
    const done = outgoing ? t.status !== 'approved' : ['received', 'partially_received'].includes(t.status);
    rows.push({
      key: `transfer:${t.id}`, kind: 'transfer', id: t.id, title: `${outgoing ? 'Scan out' : 'Scan in'} · ${t.transfer_code}`,
      sub: `${outgoing ? `To ${t.to_branch_name}` : `From ${t.from_branch_name}`} · ${int(Number(t.item_count ?? 0))} assets`,
      locationId: (outgoing ? t.from_location_id : t.to_location_id) ?? null, place: null, due: t.needed_by ?? null, done, status: t.status,
      chip: { label: l, tone }, progress: null, raw: { ...t, outgoing },
    });
  }

  for (const c of i.checkouts) {
    const due = c.due_at ? dateInZone(c.due_at, i.timeZone) : null;
    const diff = due ? Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${i.today}T00:00:00Z`)) / 86_400_000) : null;
    const chip: TaskRow['chip'] = diff === null ? null : diff < 0 ? { label: `Overdue ${-diff} day${diff === -1 ? '' : 's'}`, tone: 'danger' } : diff === 0 ? { label: 'Due today', tone: 'warning' } : { label: `Due in ${diff} day${diff === 1 ? '' : 's'}`, tone: 'neutral' };
    rows.push({
      key: `return:${c.id}`, kind: 'return', id: c.id, title: `Return due · ${c.asset_name ?? c.asset_code ?? 'Asset'}`,
      sub: [c.employee_name, c.asset_code].filter(Boolean).join(' · '), locationId: c.location_id ?? null, place: null, due, done: false, status: c.status ?? 'checked_out', chip, progress: null, raw: c,
    });
  }

  if (i.missing && i.missing.total > 0) {
    const fromWl = i.missing.places.some((p) => p.fromWatchlist);
    const top = i.missing.places.slice(0, 2).map((p) => p.name);
    rows.push({
      key: 'find:branch', kind: 'find', id: 'branch', title: `Find ${int(i.missing.total)} missing`,
      sub: [fromWl ? 'From audits and watchlists' : 'From audits', top.join(', ')].filter(Boolean).join(' · '),
      locationId: i.missing.places.length === 1 ? i.missing.places[0]!.locationId : null, place: i.missing.places.length === 1 ? i.missing.places[0]!.name : null,
      due: i.today, done: false, status: 'open', chip: null, progress: null, raw: i.missing,
    });
  }
  return rows;
}

export function tabOf(t: TaskRow, today: string): Tab {
  if (t.done) return 'done';
  if (!t.due) return 'upcoming';
  if (t.due < today) return 'overdue';
  return t.due === today ? 'today' : 'upcoming';
}

const kindRank = (k: TaskKind) => KIND_ORDER.indexOf(k);
export function sortRows(rows: TaskRow[], tab: Tab): TaskRow[] {
  return [...rows].sort((a, b) => {
    const da = a.due ?? '9999-99-99', db = b.due ?? '9999-99-99';
    if (da !== db) return tab === 'done' ? (da < db ? 1 : -1) : da < db ? -1 : 1;
    if (a.kind !== b.kind) return kindRank(a.kind) - kindRank(b.kind);
    return a.title.localeCompare(b.title);
  });
}

export type Filter = 'all' | TaskKind;
export function view(rows: TaskRow[], today: string, tab: Tab, filter: Filter) {
  const typed = filter === 'all' ? rows : rows.filter((r) => r.kind === filter);
  const counts: Record<Tab, number> = { today: 0, upcoming: 0, overdue: 0, done: 0 };
  for (const r of typed) counts[tabOf(r, today)] += 1;
  const kinds = KIND_ORDER.filter((k) => rows.some((r) => r.kind === k));
  return { counts, kinds, rows: sortRows(typed.filter((r) => tabOf(r, today) === tab), tab) };
}

export function groupByPlace(rows: TaskRow[]): Array<{ title: string; rows: TaskRow[] }> {
  const m = new Map<string, TaskRow[]>();
  for (const r of rows) { const k = r.place ?? 'No single place'; m.set(k, [...(m.get(k) ?? []), r]); }
  return [...m.entries()].map(([title, rs]) => ({ title, rows: rs })).sort((a, b) => (a.title === 'No single place' ? 1 : b.title === 'No single place' ? -1 : (a.rows[0]!.due ?? '9') < (b.rows[0]!.due ?? '9') ? -1 : (a.rows[0]!.due ?? '9') > (b.rows[0]!.due ?? '9') ? 1 : a.title.localeCompare(b.title)));
}

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const weekday = (ymd: string) => WD[new Date(`${ymd}T00:00:00Z`).getUTCDay()]!;
/** Right-hand due text on a row: Today, Tomorrow, Overdue 3 days, or "Mon 14 Dec". */
export function dueLabel(t: TaskRow, today: string, dateFormat: string): { text: string; late: boolean } {
  if (!t.due) return { text: 'No date', late: false };
  if (t.done) return { text: formatDate(t.due, dateFormat, false), late: false };
  if (t.due === today) return { text: 'Today', late: false };
  if (t.due === addDays(today, 1)) return { text: 'Tomorrow', late: false };
  if (t.due < today) {
    const n = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${t.due}T00:00:00Z`)) / 86_400_000);
    return { text: `Overdue ${n} day${n === 1 ? '' : 's'}`, late: true };
  }
  return { text: `${weekday(t.due)} ${formatDate(t.due, dateFormat, false)}`, late: false };
}

// ---- Calendar (month view inside T-01; Monday first, as designed) ----------------------------------------------
export type DayCell = { date: string; day: number; inMonth: boolean; today: boolean; dots: TaskKind[]; more: number; late: boolean; count: number };
export function monthGrid(year: number, month: number, rows: TaskRow[], today: string): DayCell[][] {
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  const dow = new Date(`${first}T00:00:00Z`).getUTCDay();
  const start = addDays(first, -((dow + 6) % 7));
  const byDay = new Map<string, TaskRow[]>();
  for (const r of rows) if (r.due) byDay.set(r.due, [...(byDay.get(r.due) ?? []), r]);
  const weeks: DayCell[][] = [];
  let d = start;
  for (let w = 0; w < 6; w++) {
    const week: DayCell[] = [];
    for (let k = 0; k < 7; k++) {
      const rs = byDay.get(d) ?? [];
      const kinds = KIND_ORDER.filter((x) => rs.some((r) => r.kind === x));
      week.push({ date: d, day: Number(d.slice(8)), inMonth: d.slice(0, 7) === first.slice(0, 7), today: d === today, dots: kinds.slice(0, 3), more: Math.max(0, kinds.length - 3), late: rs.some((r) => !r.done && d < today), count: rs.length });
      d = addDays(d, 1);
    }
    weeks.push(week);
    // Stop after the week that holds the month's last day (5 or 6 rows, never a blank row)
    if (d.slice(0, 7) !== first.slice(0, 7) && d > first) break;
  }
  return weeks;
}
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const shiftMonth = (y: number, m: number, by: number) => { const n = y * 12 + (m - 1) + by; return { year: Math.floor(n / 12), month: (n % 12) + 1 }; };
