import { create } from 'zustand';
import type { Db } from '../data/db/types';
import { getMeta, setMeta } from '../sync/pull';

export type TriggerMode = 'hold' | 'toggle';

export type ScannerPrefs = {
  powerDbm: number;
  triggerMode: TriggerMode;
  beepEnabled: boolean;
};

export const POWER_MIN = 5;
export const POWER_MAX = 30;
export const DEFAULT_POWER_DBM = 20;

export const POWER_PRESETS: Array<{ key: 'near' | 'room' | 'warehouse'; label: string; hint: string; dbm: number }> = [
  { key: 'near', label: 'Near', hint: 'Desk / single item (~0.5 m)', dbm: 12 },
  { key: 'room', label: 'Room', hint: 'Office / cabinet (~2–3 m)', dbm: 20 },
  { key: 'warehouse', label: 'Warehouse', hint: 'Open floor / racks (max)', dbm: 28 },
];

export function clampPowerDbm(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_POWER_DBM;
  return Math.max(POWER_MIN, Math.min(POWER_MAX, Math.round(v)));
}

type Store = ScannerPrefs & {
  loaded: boolean;
  patch: (p: Partial<ScannerPrefs> & { loaded?: boolean }) => void;
};

export const useScannerPrefs = create<Store>((set) => ({
  powerDbm: DEFAULT_POWER_DBM,
  triggerMode: 'hold',
  beepEnabled: true,
  loaded: false,
  patch: (p) => set(p),
}));

const META_KEY = 'scanner_prefs_v1';

export async function loadScannerPrefs(db: Db, fallbackPowerDbm?: number | null): Promise<ScannerPrefs> {
  const raw = await getMeta(db, META_KEY);
  let next: ScannerPrefs = {
    powerDbm: clampPowerDbm(fallbackPowerDbm ?? DEFAULT_POWER_DBM),
    triggerMode: 'hold',
    beepEnabled: true,
  };
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<ScannerPrefs>;
      next = {
        powerDbm: parsed.powerDbm !== undefined ? clampPowerDbm(parsed.powerDbm) : next.powerDbm,
        triggerMode: parsed.triggerMode === 'toggle' ? 'toggle' : 'hold',
        beepEnabled: typeof parsed.beepEnabled === 'boolean' ? parsed.beepEnabled : true,
      };
    } catch { /* keep defaults */ }
  }
  useScannerPrefs.getState().patch({ ...next, loaded: true });
  return next;
}

export async function saveScannerPrefs(db: Db, partial: Partial<ScannerPrefs>): Promise<ScannerPrefs> {
  const cur = useScannerPrefs.getState();
  const next: ScannerPrefs = {
    powerDbm: partial.powerDbm !== undefined ? clampPowerDbm(partial.powerDbm) : cur.powerDbm,
    triggerMode: partial.triggerMode ?? cur.triggerMode,
    beepEnabled: partial.beepEnabled ?? cur.beepEnabled,
  };
  await setMeta(db, META_KEY, JSON.stringify(next));
  useScannerPrefs.getState().patch({ ...next, loaded: true });
  return next;
}

export async function resetScannerPrefs(db: Db, companyPowerDbm?: number | null): Promise<ScannerPrefs> {
  const next: ScannerPrefs = {
    powerDbm: clampPowerDbm(companyPowerDbm ?? DEFAULT_POWER_DBM),
    triggerMode: 'hold',
    beepEnabled: true,
  };
  await setMeta(db, META_KEY, JSON.stringify(next));
  useScannerPrefs.getState().patch({ ...next, loaded: true });
  return next;
}
