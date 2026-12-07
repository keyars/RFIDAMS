import { addDays, dateInZone } from '../dashboard/dates';

/** What the rules need to know about an asset (all from the local database). */
export type AssetLite = { id: string; asset_code: string; name: string; status: string | null; location_id: string | null; current_epc: string | null; custodian_employee_id: string | null; missing_since?: string | null };

export type Verdict = { ok: true } | { ok: false; why: string; skip?: boolean };

/** Can this asset go to that place? "skip" means it is quietly left out (already there) rather than refused. */
export function moveVerdict(a: AssetLite, toLocationId: string | null): Verdict {
  if (a.status === 'disposed') return { ok: false, why: `${a.asset_code} is disposed and cannot be moved.` };
  if (toLocationId && a.location_id === toLocationId) return { ok: false, why: `${a.asset_code} is already there.`, skip: true };
  return { ok: true };
}

/** Can this asset be handed to a person? (The server checks again; this stops the obvious cases at once.) */
export function checkOutVerdict(a: AssetLite, openCheckoutAssetIds: Set<string>): Verdict {
  if (a.status === 'disposed') return { ok: false, why: `${a.asset_code} is disposed.` };
  if (a.status === 'checked_out' || openCheckoutAssetIds.has(a.id)) return { ok: false, why: `${a.asset_code} is already checked out.` };
  if (a.missing_since) return { ok: false, why: `${a.asset_code} is marked missing. Find it first.` };
  return { ok: true };
}

export type DueChip = { id: string; label: string; days: number | null };

/** The due-back choices. The last one is the company default, whatever the company set (never a fixed number in the app). */
export function dueChips(defaultDays: number): DueChip[] {
  const base: DueChip[] = [{ id: 'today', label: 'Today', days: 0 }, { id: '3d', label: '3 days', days: 3 }, { id: '1w', label: '1 week', days: 7 }, { id: '1m', label: '1 month', days: 30 }];
  const same = base.find((c) => c.days === defaultDays);
  return same ? base : [...base, { id: 'default', label: `Usual · ${defaultDays} days`, days: defaultDays }];
}
/** The chip that starts selected: the company's own default. */
export const defaultDueChip = (chips: DueChip[], defaultDays: number) => chips.find((c) => c.days === defaultDays) ?? chips[0]!;
export const dueDateFor = (chip: DueChip, today: string): string => addDays(today, chip.days ?? 0);

/** A check-out is overdue when its due day is before today in the company's own calendar. */
export function isOverdue(dueAt: string | null, today: string, timeZone: string): boolean {
  if (!dueAt) return false;
  return dateInZone(dueAt, timeZone) < today;
}
export function dueWords(dueAt: string | null, today: string, timeZone: string): string {
  if (!dueAt) return 'no due date';
  const d = dateInZone(dueAt, timeZone);
  if (d === today) return 'due today';
  const diff = Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  return diff < 0 ? `overdue ${-diff} day${diff === -1 ? '' : 's'}` : `due in ${diff} day${diff === 1 ? '' : 's'}`;
}

export type MoveReasonChip = { code: string; label: string };
/** "Returning home" only makes sense when the place is the asset's own home; the app never invents the home, so the caller says. */
export const reasonsFor = (all: MoveReasonChip[]) => all;

// ---- Signal finder -----------------------------------------------------------------------------------------
/** Reader signal strength to a 0..100 meter: -80 dBm is nothing, about -35 dBm is on top of the tag (the design's own scale). */
export function signalPercent(dbm: number | null): number {
  if (dbm === null || !Number.isFinite(dbm)) return 0;
  return Math.max(0, Math.min(100, Math.round((dbm + 80) / 0.45)));
}
export const percentToDbm = (p: number) => Math.round(-80 + p * 0.45);
/** Smooths the jumps between reads (0 = keep the old value, 1 = take the new one). */
export const smooth = (prev: number, next: number, k = 0.4) => Math.round(prev + (next - prev) * k);
export type Level = 'close' | 'closer' | 'far' | 'none';
export const levelOf = (p: number): Level => (p >= 80 ? 'close' : p >= 45 ? 'closer' : p > 0 ? 'far' : 'none');
export const LEVEL_WORD: Record<Level, string> = { close: 'Very close — check here', closer: 'Getting closer', far: 'Far', none: 'No signal' };
export const LEVEL_COLOR: Record<Level, string> = { close: '#16A34A', closer: '#CA8A04', far: '#DC2626', none: '#8E9BB8' };
/** Gap between beeps; null when silent. */
export function beepGapMs(p: number, soundOn: boolean): number | null {
  if (!soundOn || p <= 0) return null;
  return p >= 80 ? 180 : p >= 45 ? 450 : 1000;
}
export const beepWord = (p: number, soundOn: boolean) => (!soundOn ? 'sound off' : p >= 80 ? 'fast' : p >= 45 ? 'medium' : 'slow');
/** No read for this long means the tag is out of range. */
export const SIGNAL_LOST_MS = 2000;
