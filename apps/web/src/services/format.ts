/**
 * Formatting helpers matching docs/design/04-interaction-patterns.md
 */

export function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

export function formatPercent(value: number, decimals = 0): string {
  return `${value.toFixed(decimals)}%`;
}

export function formatMoney(amount: number, currency = 'AED'): string {
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
  return `${currency} ${formatted}`;
}

export function formatMoneyShort(amount: number, currency = 'AED'): string {
  if (Math.abs(amount) >= 1_000_000) {
    return `${currency} ${(amount / 1_000_000).toFixed(1)}M`;
  }
  if (Math.abs(amount) >= 1_000) {
    return `${currency} ${(amount / 1_000).toFixed(1)}K`;
  }
  return formatMoney(amount, currency);
}

export function formatLocationPath(levels: string[]): string {
  return levels.filter(Boolean).join(' › ');
}

export function joinMeta(...parts: Array<string | undefined | null | false>): string {
  return parts.filter(Boolean).join(' · ');
}
