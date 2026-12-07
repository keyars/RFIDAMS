import { describe, expect, it } from 'vitest';
import { addDays, ago, daysBetween, formatDate, periodDates, relativeDate } from '../src/dashboard/dates';
import { int, money, pct } from '../src/dashboard/format';
import type { CardId, CardModel } from '../src/dashboard/model';
import { buildAudits, buildCards, buildLists, buildProgress, niceMax, scaleBars, taskFromAudit, taskFromTagging, taskFromTransfer, type Settings, type Snap, type TaskItem } from '../src/dashboard/model';
import { defaultLayout, mergeLayout } from '../src/dashboard/data';

const S: Settings = { currency: 'AED', dateFormat: 'DD MMM YYYY', timeZone: 'Asia/Dubai', today: '2026-12-03', canSeeMoney: true };
const byId = (c: CardModel[]) => Object.fromEntries(c.map((x) => [x.id, x])) as Record<CardId, CardModel>;
const NOW = Date.parse('2026-12-03T08:00:00Z');

describe('periods follow the server date', () => {
  it('today is one day, the week starts on Monday, the month on the 1st', () => {
    expect(periodDates('2026-12-03', 'today')).toEqual({ from: '2026-12-03', to: '2026-12-03' });
    expect(periodDates('2026-12-03', 'week')).toEqual({ from: '2026-11-30', to: '2026-12-06' }); // Thu 3 Dec → Mon 30 Nov
    expect(periodDates('2026-12-06', 'week')).toEqual({ from: '2026-11-30', to: '2026-12-06' }); // Sunday stays in the same week
    expect(periodDates('2026-12-07', 'week').from).toBe('2026-12-07');
    expect(periodDates('2026-02-10', 'month')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(periodDates('2028-02-10', 'month').to).toBe('2028-02-29');
  });
  it('does date maths across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(daysBetween('2026-11-30', '2026-12-03')).toBe(3);
  });
});

describe('company formats', () => {
  it('writes dates the way the company chose', () => {
    expect(formatDate('2026-12-01', 'DD MMM YYYY')).toBe('1 Dec 2026');
    expect(formatDate('2026-12-01', 'DD/MM/YYYY')).toBe('01/12/2026');
    expect(formatDate('2026-12-01', 'MM/DD/YYYY')).toBe('12/01/2026');
    expect(formatDate('2026-12-01', 'YYYY-MM-DD', false)).toBe('12-01');
    expect(relativeDate('2026-12-02', '2026-12-03', 'DD MMM YYYY')).toBe('Yesterday');
    expect(relativeDate('2026-11-20', '2026-12-03', 'DD MMM YYYY')).toBe('20 Nov');
  });
  it('writes money with the company currency and only when there is an amount', () => {
    expect(money(61_400, 'AED')).toBe('AED 61.4K');
    expect(money(61_400, 'USD', false)).toBe('USD 61,400');
    expect(money(1_150, 'AED')).toBe('AED 1,150');
    expect(money(null, 'AED')).toBeNull();
    expect(money(5, null)).toBeNull();
    expect(int(21480)).toBe('21,480');
    expect(pct(99.4)).toBe('99.4%');
    expect(pct(86)).toBe('86%');
    expect(pct(null)).toBe('—');
  });
  it('says how long ago', () => {
    expect(ago(NOW - 20_000, NOW)).toBe('just now');
    expect(ago(NOW - 120_000, NOW)).toBe('2 min ago');
    expect(ago(NOW - 3 * 3600_000, NOW)).toBe('3 h ago');
    expect(ago(NOW - 86_400_000, NOW)).toBe('1 day ago');
  });
});

const tasks: TaskItem[] = [
  taskFromAudit({ id: 'a1', location_name: 'Floor 3 · IT Store', due_date: '2026-12-03', status: 'in_progress', expected_count: 1000, progress_pct: 74, plan_name: 'Daily cycle count', started_at: '2026-12-03T04:42:00Z' }),
  taskFromAudit({ id: 'a2', location_name: 'Floor 2 · Finance', due_date: '2026-12-03', status: 'to_review', expected_count: 1191, progress_pct: 100, found_pct: 99.7, started_at: '2026-12-03T05:00:00Z' }),
  taskFromAudit({ id: 'a3', location_name: 'Yard Section 4', due_date: '2026-11-30', status: 'not_started', expected_count: 214, progress_pct: 0 }),
  taskFromAudit({ id: 'a4', location_name: 'Rack Zone B', due_date: '2026-12-01', status: 're_audit', expected_count: 1860, progress_pct: 18, review_comment: 'recount aisle 4', started_at: '2026-12-01T06:00:00Z' }),
  taskFromTagging({ id: 't1', job_code: 'PB-2044', target_count: 400, done_count: 20, skipped_count: 0, due_date: '2026-12-03', status: 'open', location_name: 'Floor 3 laptops' }),
  taskFromTransfer({ id: 'x1', transfer_code: 'TR-124', item_count: 120, from_branch_name: 'Sharjah DC', needed_by: '2026-12-03', status: 'dispatched' }),
];
const snap: Snap = {
  period: 'today', from: '', to: '', timeZone: 'Asia/Dubai', today: '2026-12-03', audited: { sessions: 2, locations: 3, found: 1930 }, accuracy: { found: 1930, expected: 1942, pct: 99.4 },
  missing: { total: 37, new: 3, value: 61400 }, misplaced: { count: 12, topLocation: { id: 'l', name: 'IT Store', count: 9 } }, unknown: { count: 4 },
  coverage: { total: 61, onTime: 52, overdue: 4, dueThisWeek: 9, pct: 85.2, targetPct: null }, foundVsMissing: [], categoryCoverage: [], currency: 'AED',
};
const facts = { tasks, assetCount: 4272, assetLocations: 3, outbox: 2, lastSyncedAt: NOW - 120_000 };

describe('cards', () => {
  const cards = byId(buildCards(snap, facts, S, 'today', NOW));
  it('counts the person’s tasks of the period, split done and to go', () => {
    expect(cards.tasks).toMatchObject({ value: '4', sub: '1 done · 3 to go' }); // a1, a2, t1, x1 are due today
  });
  it('finds the oldest overdue task', () => {
    expect(cards.overdue).toMatchObject({ value: '2', sub: 'Yard Section 4 · 3 days', tone: 'danger' });
  });
  it('takes branch-wide numbers from the snapshot and writes the sub-lines from its facts', () => {
    expect(cards.missing).toMatchObject({ value: '37', sub: 'AED 61.4K · 3 new' });
    expect(cards.misplaced.sub).toBe('9 in IT Store');
    expect(cards.coverage).toMatchObject({ value: '85.2%', sub: '52 of 61 on time' });
    expect(cards.accuracy.value).toBe('99.4%');
  });
  it('counts the handheld’s own data', () => {
    expect(cards.offline).toMatchObject({ value: '4,272', sub: 'in 3 locations' });
    expect(cards.waiting).toMatchObject({ value: '2', sub: 'Synced 2 min ago', tone: 'warning' });
    expect(cards.toAssign).toMatchObject({ value: '380', sub: 'Floor 3 laptops' });
  });
  it('hides money without the permission and shows dashes before the first download', () => {
    const noMoney = byId(buildCards(snap, facts, { ...S, canSeeMoney: false }, 'today', NOW));
    expect(noMoney.missing.sub).toBe('3 new');
    const none = byId(buildCards(null, facts, S, 'today', NOW));
    expect(none.missing).toMatchObject({ value: '—', sub: 'Not downloaded yet' });
  });
  it('uses the week and month the server uses', () => {
    const week = byId(buildCards(snap, facts, S, 'week', NOW));
    expect(Number(week.tasks.value)).toBeGreaterThanOrEqual(4);
  });
});

describe('lists, audits and progress', () => {
  it('shows recent audits with a plain status and the rejection note', () => {
    const a = buildAudits(tasks, S);
    expect(a.find((x) => x.status === 'Redo')?.meta).toContain('rejected: recount aisle 4');
    expect(a.find((x) => x.status === 'Waiting approval')?.meta).toContain('99.7% found');
    expect(a.every((x) => x.status !== undefined)).toBe(true);
  });
  it('draws progress from each open audit’s own expected count', () => {
    const p = buildProgress(tasks);
    expect(p.find((x) => x.name.startsWith('Floor 3'))).toMatchObject({ label: '740 / 1,000 · 74%', pct: 74, tone: 'partial' });
    expect(p.find((x) => x.name === 'Yard Section 4')).toMatchObject({ pct: 0, tone: 'idle' });
  });
  it('builds each list tab from rows', () => {
    const l = buildLists(tasks, [{ id: 'r', asset_code: 'AST-1', asset_name: 'Drill', recovered_at: '2026-12-03T05:00:00Z' }], [{ id: 'h', asset_code: 'AST-2', asset_name: 'Wrench', seen_location_name: 'Rack Zone B', seen_at: new Date(NOW - 360_000).toISOString() }], S, NOW);
    expect(l.due.length).toBe(3);
    expect(l.overdue[0]).toMatchObject({ title: 'Yard Section 4', right: '3 days late', tone: 'late' });
    expect(l.recovered[0]!.right).toBe('Today');
    expect(l.watch[0]!.meta).toBe('Seen in Rack Zone B · 6 min ago');
    expect(l.redo[0]!.title).toBe('Rack Zone B');
  });
});

describe('charts and layout', () => {
  it('scales bars to the data, never to a fixed maximum', () => {
    expect(scaleBars([50, 100], 10)).toEqual([5, 10]);
    expect(scaleBars([0, 0], 10)).toEqual([0, 0]);
    expect(niceMax(2310)).toBe(2500);
    expect(niceMax(0)).toBe(1);
  });
  it('keeps a saved layout, adds sections that did not exist when it was saved, and starts with all shown', () => {
    expect(defaultLayout().every((w) => w.visible)).toBe(true);
    const saved = [{ key: 'quick_actions' as const, visible: true, order: 0 }, { key: 'data_cards' as const, visible: false, order: 1 }];
    const m = mergeLayout(saved);
    expect(m[0]!.key).toBe('quick_actions');
    expect(m.find((w) => w.key === 'data_cards')!.visible).toBe(false);
    expect(m.length).toBe(9);
    expect(m.map((w) => w.order)).toEqual([...m.keys()]);
  });
});
