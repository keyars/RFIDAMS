/** Numbers as the company writes them. The currency code comes from company settings, never from this file. */
export const int = (n: number) => Math.round(n).toLocaleString('en-US');

export function pct(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
}

/** 61,400 → "61.4K" for a card; the full amount (with the currency) for a detail line. */
export function money(value: number | null | undefined, currency: string | null | undefined, compact = true): string | null {
  if (value === null || value === undefined || !currency) return null;
  if (!compact || Math.abs(value) < 10_000) return `${currency} ${int(value)}`;
  const units = [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const;
  for (const [size, tag] of units) if (Math.abs(value) >= size) return `${currency} ${(value / size).toFixed(1).replace(/\.0$/, '')}${tag}`;
  return `${currency} ${int(value)}`;
}
