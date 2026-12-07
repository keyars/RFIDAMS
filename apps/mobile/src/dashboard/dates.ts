/**
 * Dates as the SERVER sees them. "Today" comes from the server's branch date (settings.today), not the phone's.
 * Weeks start on Monday and months on the 1st, the same rule the server uses for its numbers.
 */
export type Period = 'today' | 'week' | 'month';

const ymd = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y!, m! - 1, d!)); };

export const addDays = (s: string, n: number) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
export const daysBetween = (a: string, b: string) => Math.round((parse(b).getTime() - parse(a).getTime()) / 86_400_000);

/** First and last date (inclusive) of the period that contains `today`. */
export function periodDates(today: string, period: Period): { from: string; to: string } {
  if (period === 'today') return { from: today, to: today };
  const d = parse(today);
  if (period === 'week') {
    const back = (d.getUTCDay() + 6) % 7; // Monday = 0
    const from = addDays(today, -back);
    return { from, to: addDays(from, 6) };
  }
  const from = ymd(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)));
  const to = ymd(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
  return { from, to };
}

/** The date, in `timeZone`, of a moment in time. */
export function dateInZone(ts: string | number | Date, timeZone: string): string {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
  return p; // en-CA is YYYY-MM-DD
}

export function timeInZone(ts: string | number | Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Formats a YYYY-MM-DD with one of the company's date formats (DD MMM YYYY, DD/MM/YYYY, MM/DD/YYYY, YYYY-MM-DD). */
export function formatDate(date: string, format: string, withYear = true): string {
  const [y, m, d] = date.split('-');
  const dd = String(Number(d)), mm = m!, mon = MONTHS[Number(m) - 1] ?? mm;
  switch (format) {
    case 'DD/MM/YYYY': return withYear ? `${d}/${mm}/${y}` : `${d}/${mm}`;
    case 'MM/DD/YYYY': return withYear ? `${mm}/${d}/${y}` : `${mm}/${d}`;
    case 'YYYY-MM-DD': return withYear ? date : `${mm}-${d}`;
    default: return withYear ? `${dd} ${mon} ${y}` : `${dd} ${mon}`;
  }
}

/** "Today", "Yesterday", "Tomorrow", or the date in the company's format. */
export function relativeDate(date: string, today: string, format: string): string {
  const n = daysBetween(today, date);
  if (n === 0) return 'Today';
  if (n === -1) return 'Yesterday';
  if (n === 1) return 'Tomorrow';
  return formatDate(date, format, date.slice(0, 4) !== today.slice(0, 4));
}

/** "just now", "2 min ago", "3 h ago", "4 days ago". */
export function ago(thenMs: number, nowMs: number): string {
  const s = Math.max(0, Math.round((nowMs - thenMs) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86_400);
  return `${d} ${d === 1 ? 'day' : 'days'} ago`;
}

export const dayWord = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;
