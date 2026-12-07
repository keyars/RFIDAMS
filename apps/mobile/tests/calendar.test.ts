import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyCalendarFilters,
  buildMonthGrid,
  buildWeekDays,
  formatDayHeading,
  formatMonthTitle,
  formatWeekRange,
  groupDayTasks,
  shiftDays,
  shiftMonth,
} from '../src/calendar/model';
import { countActiveFilters, useCalendarFilters } from '../src/calendar/filterStore';
import type { TaskRow } from '../src/tasks/model';

const mk = (p: Partial<TaskRow> & { key: string; kind: TaskRow['kind'] }): TaskRow => ({
  id: p.key,
  title: p.key,
  sub: '',
  locationId: null,
  place: null,
  due: null,
  done: false,
  status: 'not_started',
  chip: null,
  progress: null,
  raw: {},
  ...p,
});

describe('M7 Calendar model & filter store', () => {
  const today = '2026-12-07';

  beforeEach(() => {
    useCalendarFilters.getState().reset();
  });

  it('builds a Monday-start 42-cell month grid with dots, overdue counts, and unscheduled tasks', () => {
    const rows: TaskRow[] = [
      mk({ key: 'a1', kind: 'audit', due: '2026-12-05', done: false }), // overdue
      mk({ key: 't1', kind: 'tagging', due: '2026-12-07', done: false }),
      mk({ key: 'a2', kind: 'audit', due: '2026-12-07', done: true }),
      mk({ key: 'f1', kind: 'find', due: null, done: false }), // unscheduled
    ];
    const grid = buildMonthGrid(2026, 12, rows, today);
    expect(grid.cells).toHaveLength(42);
    // Dec 1, 2026 is Tuesday -> Monday Nov 30 is cell[0]
    expect(grid.cells[0]?.date).toBe('2026-11-30');
    expect(grid.cells[0]?.inMonth).toBe(false);
    expect(grid.cells[1]?.date).toBe('2026-12-01');
    expect(grid.cells[1]?.inMonth).toBe(true);

    const dec5 = grid.cells.find((c) => c.date === '2026-12-05')!;
    expect(dec5.overdueCount).toBe(1);
    expect(dec5.dots).toEqual(['audit']);

    const dec7 = grid.cells.find((c) => c.date === '2026-12-07')!;
    expect(dec7.isToday).toBe(true);
    expect(dec7.count).toBe(2);
    expect(dec7.dots).toEqual(['tagging', 'audit']);

    expect(grid.unscheduled).toHaveLength(1);
    expect(grid.monthTotal).toBe(3);
    expect(grid.monthOverdue).toBe(1);
    expect(formatMonthTitle(2026, 12)).toBe('December 2026');
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
  });

  it('builds Mon-Sun week days across month/year boundaries', () => {
    const rows: TaskRow[] = [
      mk({ key: 'x1', kind: 'transfer', due: '2026-12-31' }),
      mk({ key: 'x2', kind: 'return', due: '2027-01-02' }),
    ];
    const week = buildWeekDays('2026-12-31', rows, today);
    expect(week).toHaveLength(7);
    expect(week[0]?.date).toBe('2026-12-28'); // Monday
    expect(week[6]?.date).toBe('2027-01-03'); // Sunday
    expect(week[3]?.count).toBe(1);
    expect(week[5]?.count).toBe(1);
    expect(formatWeekRange(week[0]!.date, week[6]!.date)).toBe('Dec 28 – Jan 3');
    expect(shiftDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('filters tasks by type, status, and location, and groups day sections cleanly', () => {
    const rows: TaskRow[] = [
      mk({ key: 'a1', kind: 'audit', due: '2026-12-07', locationId: 'L1', status: 'in_progress' }),
      mk({ key: 't1', kind: 'tagging', due: '2026-12-07', locationId: 'L2', status: 'not_started' }),
      mk({ key: 'r1', kind: 'return', due: '2026-12-07', locationId: 'L1', done: true, status: 'approved' }),
      mk({ key: 'a0', kind: 'audit', due: '2026-12-01', locationId: 'L1', done: false }),
      mk({ key: 'f1', kind: 'find', due: null, done: false }),
    ];

    expect(applyCalendarFilters(rows, { kinds: ['audit'], status: 'all', locationId: null }, today)).toHaveLength(2);
    expect(applyCalendarFilters(rows, { kinds: [], status: 'overdue', locationId: null }, today).map((r) => r.key)).toEqual(['a0']);
    expect(applyCalendarFilters(rows, { kinds: [], status: 'done', locationId: null }, today).map((r) => r.key)).toEqual(['r1']);
    expect(applyCalendarFilters(rows, { kinds: [], status: 'open', locationId: 'L1' }, today).map((r) => r.key)).toEqual(['a1', 'a0']);

    const g = groupDayTasks('2026-12-07', rows, today);
    expect(g.attention.map((r) => r.key)).toEqual(['a1']);
    expect(g.scheduled.map((r) => r.key)).toEqual(['t1']);
    expect(g.completed.map((r) => r.key)).toEqual(['r1']);
    expect(g.ongoing.map((r) => r.key)).toEqual(['f1']);
    expect(formatDayHeading('2026-12-07', today)).toContain('Today');
  });

  it('tracks active filter count and resets cleanly in useCalendarFilters', () => {
    const s = useCalendarFilters.getState();
    expect(countActiveFilters(s)).toBe(0);
    s.toggleKind('audit');
    s.toggleKind('tagging');
    s.setStatus('overdue');
    s.setLocationId('L1');
    expect(countActiveFilters(useCalendarFilters.getState())).toBe(3);
    useCalendarFilters.getState().toggleKind('audit');
    expect(useCalendarFilters.getState().kinds).toEqual(['tagging']);
    useCalendarFilters.getState().reset();
    expect(countActiveFilters(useCalendarFilters.getState())).toBe(0);
  });
});
