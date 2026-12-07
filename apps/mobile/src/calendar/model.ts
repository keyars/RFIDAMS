import type { TaskKind, TaskRow } from '../tasks/model';

export type CalendarStatusFilter = 'all' | 'open' | 'overdue' | 'done';

export type CalendarFilter = {
  kinds: TaskKind[];
  status: CalendarStatusFilter;
  locationId: string | null;
};

export type MonthCell = {
  date: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  dots: TaskKind[];
  count: number;
  overdueCount: number;
};

export type WeekDay = {
  date: string;
  shortLabel: string;
  dayNum: number;
  isToday: boolean;
  count: number;
  overdueCount: number;
  dots: TaskKind[];
  tasks: TaskRow[];
};

export type DayGroups = {
  attention: TaskRow[];
  scheduled: TaskRow[];
  completed: TaskRow[];
  ongoing: TaskRow[];
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function parseIsoDate(iso: string): { year: number; month: number; day: number } {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return {
    year: Number.isFinite(y) ? y! : 2026,
    month: Number.isFinite(m) ? m! : 1,
    day: Number.isFinite(d) ? d! : 1,
  };
}

export function toIsoDate(year: number, month: number, day: number): string {
  const dt = new Date(Date.UTC(year, month - 1, day));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function shiftDays(iso: string, delta: number): string {
  const { year, month, day } = parseIsoDate(iso);
  return toIsoDate(year, month, day + delta);
}

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const dt = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1 };
}

export function formatMonthTitle(year: number, month: number): string {
  return `${MONTHS[(month - 1 + 12) % 12]} ${year}`;
}

export function formatWeekRange(startIso: string, endIso: string): string {
  const a = parseIsoDate(startIso);
  const b = parseIsoDate(endIso);
  const aMonth = MONTHS_SHORT[a.month - 1];
  const bMonth = MONTHS_SHORT[b.month - 1];
  if (a.month === b.month) return `${aMonth} ${a.day} – ${b.day}`;
  return `${aMonth} ${a.day} – ${bMonth} ${b.day}`;
}

export function formatDayHeading(iso: string, today: string): string {
  const { year, month, day } = parseIsoDate(iso);
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const base = `${DAYS_LONG[dow]}, ${MONTHS_SHORT[month - 1]} ${day}`;
  if (iso === today) return `${base} · Today`;
  if (iso === shiftDays(today, 1)) return `${base} · Tomorrow`;
  if (iso === shiftDays(today, -1)) return `${base} · Yesterday`;
  return base;
}

export function isOverdue(row: TaskRow, today: string): boolean {
  return !row.done && !!row.due && row.due.slice(0, 10) < today;
}

export function applyCalendarFilters(rows: TaskRow[], filter: CalendarFilter, today: string): TaskRow[] {
  return rows.filter((r) => {
    if (filter.kinds.length > 0 && !filter.kinds.includes(r.kind)) return false;
    if (filter.locationId && r.locationId !== filter.locationId) return false;
    if (filter.status === 'open' && r.done) return false;
    if (filter.status === 'done' && !r.done) return false;
    if (filter.status === 'overdue' && !isOverdue(r, today)) return false;
    return true;
  });
}

function uniqueDots(tasks: TaskRow[]): TaskKind[] {
  const seen = new Set<TaskKind>();
  const out: TaskKind[] = [];
  for (const t of tasks) {
    if (!seen.has(t.kind)) {
      seen.add(t.kind);
      out.push(t.kind);
      if (out.length >= 4) break;
    }
  }
  return out;
}

/** Builds a Monday-start 42-cell (6-week) month grid plus unscheduled tasks. */
export function buildMonthGrid(
  year: number,
  month: number,
  rows: TaskRow[],
  today: string,
): { cells: MonthCell[]; byDate: Map<string, TaskRow[]>; unscheduled: TaskRow[]; monthTotal: number; monthOverdue: number } {
  const byDate = new Map<string, TaskRow[]>();
  const unscheduled: TaskRow[] = [];
  for (const r of rows) {
    if (!r.due) {
      unscheduled.push(r);
      continue;
    }
    const key = r.due.slice(0, 10);
    const list = byDate.get(key);
    if (list) list.push(r);
    else byDate.set(key, [r]);
  }

  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=Sun..6=Sat
  const mondayOffset = (firstDow + 6) % 7; // 0=Mon..6=Sun
  const startDay = 1 - mondayOffset;

  const cells: MonthCell[] = [];
  let monthTotal = 0;
  let monthOverdue = 0;

  for (let i = 0; i < 42; i++) {
    const iso = toIsoDate(year, month, startDay + i);
    const p = parseIsoDate(iso);
    const inMonth = p.year === year && p.month === month;
    const tasks = byDate.get(iso) ?? [];
    const overdueCount = tasks.filter((t) => isOverdue(t, today)).length;
    if (inMonth) {
      monthTotal += tasks.length;
      monthOverdue += overdueCount;
    }
    cells.push({
      date: iso,
      day: p.day,
      inMonth,
      isToday: iso === today,
      dots: uniqueDots(tasks),
      count: tasks.length,
      overdueCount,
    });
  }

  return { cells, byDate, unscheduled, monthTotal, monthOverdue };
}

/** Returns the 7 days (Monday through Sunday) containing `anchorDate`. */
export function buildWeekDays(anchorDate: string, rows: TaskRow[], today: string): WeekDay[] {
  const { year, month, day } = parseIsoDate(anchorDate);
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const mondayOffset = (dow + 6) % 7;
  const mondayIso = toIsoDate(year, month, day - mondayOffset);

  const byDate = new Map<string, TaskRow[]>();
  for (const r of rows) {
    if (!r.due) continue;
    const key = r.due.slice(0, 10);
    const list = byDate.get(key);
    if (list) list.push(r);
    else byDate.set(key, [r]);
  }

  const out: WeekDay[] = [];
  for (let i = 0; i < 7; i++) {
    const iso = shiftDays(mondayIso, i);
    const p = parseIsoDate(iso);
    const tasks = byDate.get(iso) ?? [];
    out.push({
      date: iso,
      shortLabel: DAYS_SHORT[i]!,
      dayNum: p.day,
      isToday: iso === today,
      count: tasks.length,
      overdueCount: tasks.filter((t) => isOverdue(t, today)).length,
      dots: uniqueDots(tasks),
      tasks,
    });
  }
  return out;
}

/** Groups a single day's tasks into prioritized sections for CA-03. */
export function groupDayTasks(date: string, rows: TaskRow[], today: string): DayGroups {
  const attention: TaskRow[] = [];
  const scheduled: TaskRow[] = [];
  const completed: TaskRow[] = [];
  const ongoing: TaskRow[] = [];

  for (const r of rows) {
    if (!r.due) {
      if (date === today && !r.done) ongoing.push(r);
      continue;
    }
    if (r.due.slice(0, 10) !== date) continue;
    if (r.done) {
      completed.push(r);
    } else if (isOverdue(r, today) || r.status === 'in_progress' || r.status === 're_audit' || r.status === 'failed') {
      attention.push(r);
    } else {
      scheduled.push(r);
    }
  }
  return { attention, scheduled, completed, ongoing };
}

export const WEEKDAY_HEADERS = DAYS_SHORT;
