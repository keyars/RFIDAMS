import { AuditHttpError } from '../lib/audit-engine.js';
import type { Option, Period } from './types.js';

/** Periods are whole days in the company time zone, held as yyyy-mm-dd text. */

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (y: number, m: number) => `${MONTHS[m]} ${y}`;

export function financialYear(today: string, startMonth: number) {
  const [y, m] = today.split('-').map(Number);
  const startYear = m >= startMonth ? y : y - 1;
  return { from: iso(utc(startYear, startMonth - 1, 1)), to: iso(utc(startYear + 1, startMonth - 1, 0)), startYear, startMonth };
}

const PRESETS: Option[] = [
  { value: 'this_month', label: 'This month' },
  { value: 'month_to_date', label: 'Month to date' },
  { value: 'last_month', label: 'Previous month' },
  { value: 'last_month_to_date', label: 'Last 30 days' },
  { value: 'yesterday', label: 'Previous day' },
  { value: 'last_week', label: 'Previous week' },
  { value: 'this_quarter', label: 'This quarter' },
  { value: 'last_quarter', label: 'Previous quarter' },
  { value: 'last_quarter_to_date', label: 'Last 90 days' },
  { value: 'this_year', label: 'This financial year' },
  { value: 'last_year', label: 'Previous financial year' },
  { value: 'last_12_months', label: 'Last 12 months' },
  { value: 'all', label: 'All time' },
];

export function periodOptions(today: string): Option[] {
  const [y, m] = today.split('-').map(Number);
  const months: Option[] = [];
  for (let i = 0; i < 12; i++) {
    const d = utc(y, m - 1 - i, 1);
    months.push({ value: iso(d).slice(0, 7), label: monthName(d.getUTCFullYear(), d.getUTCMonth()) });
  }
  return [...PRESETS, ...months];
}

export function resolvePeriod(key: string, today: string, fy: ReturnType<typeof financialYear>, custom: { from: string; to: string }): Period {
  const [y, m, d] = today.split('-').map(Number);
  const month = m - 1;
  const quarter = Math.floor(month / 3) * 3;
  const range = (from: Date, to: Date, label: string): Period => ({ key, from: iso(from), to: iso(to), label });
  const month_ = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(key);
  if (month_) {
    const [yy, mm] = [Number(month_[1]), Number(month_[2]) - 1];
    return range(utc(yy, mm, 1), utc(yy, mm + 1, 0), monthName(yy, mm));
  }
  if (key === 'custom') {
    const valid = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && iso(new Date(v)) === v;
    if (!valid(custom.from) || !valid(custom.to) || custom.from > custom.to) throw new AuditHttpError(400, 'Choose a start date that is not after the end date.');
    return { key, from: custom.from, to: custom.to, label: `${custom.from} to ${custom.to}` };
  }
  const label = PRESETS.find((o) => o.value === key)?.label;
  if (!label) throw new AuditHttpError(400, 'Check the period filter.');
  const now = utc(y, month, d);
  const back = (days: number) => utc(y, month, d - days);
  switch (key) {
    case 'this_month':
      return range(utc(y, month, 1), utc(y, month + 1, 0), monthName(y, month));
    case 'month_to_date':
      return range(utc(y, month, 1), now, label);
    case 'last_month':
      return range(utc(y, month - 1, 1), utc(y, month, 0), monthName(utc(y, month - 1, 1).getUTCFullYear(), utc(y, month - 1, 1).getUTCMonth()));
    case 'last_month_to_date':
      return range(back(29), now, label);
    case 'yesterday':
      return range(back(1), back(1), label);
    case 'last_week': {
      // Monday to Sunday
      const monday = d - ((now.getUTCDay() + 6) % 7);
      return range(utc(y, month, monday - 7), utc(y, month, monday - 1), label);
    }
    case 'this_quarter':
      return range(utc(y, quarter, 1), utc(y, quarter + 3, 0), label);
    case 'last_quarter':
      return range(utc(y, quarter - 3, 1), utc(y, quarter, 0), label);
    case 'last_quarter_to_date':
      return range(back(89), now, label);
    case 'this_year':
      return { key, from: fy.from, to: fy.to, label };
    case 'last_year':
      return range(utc(fy.startYear - 1, fy.startMonth - 1, 1), utc(fy.startYear, fy.startMonth - 1, 0), label);
    case 'last_12_months':
      return range(utc(y, month - 11, 1), now, label);
    default:
      return { key: 'all', from: null, to: today, label: 'All time' };
  }
}
