import { addDays, dateInZone, periodDates } from '../dashboard/dates';

/** Milliseconds the zone is ahead of UTC at that moment. */
function offsetMs(ts: number, timeZone: string): number {
  const p = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ts));
  const g = (t: string) => Number(p.find((x) => x.type === t)?.value);
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - Math.floor(ts / 1000) * 1000;
}

/** The first moment (UTC, as ISO text) of a calendar date in the company's time zone. */
export function startOfDayIso(date: string, timeZone: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y!, m! - 1, d!);
  return new Date(guess - offsetMs(guess - offsetMs(guess, timeZone), timeZone)).toISOString();
}

/** Everything the list filters need to turn "today", "this week", "30 days" into stored-time comparisons. */
export type Clock = { today: string; timeZone: string; nowIso: string; startToday: string; startWeek: string; startMonth: string; ago7: string; ago30: string };

export function makeClock(today: string, timeZone: string, nowMs: number): Clock {
  const { from: week } = periodDates(today, 'week');
  const { from: month } = periodDates(today, 'month');
  return {
    today, timeZone, nowIso: new Date(nowMs).toISOString(),
    startToday: startOfDayIso(today, timeZone), startWeek: startOfDayIso(week, timeZone), startMonth: startOfDayIso(month, timeZone),
    ago7: new Date(nowMs - 7 * 86_400_000).toISOString(), ago30: new Date(nowMs - 30 * 86_400_000).toISOString(),
  };
}
export { addDays, dateInZone };
