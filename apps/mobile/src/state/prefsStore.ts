import { create } from 'zustand';
import type { TextSizeName } from '../theme/tokens';

/** MO-03 app_prefs. Persisted to the local database in P3; defaults come from the device profile once synced. */
type Prefs = {
  textSize: TextSizeName;
  highContrast: boolean;
  /** The person's own auto-lock choice in minutes (MO-06). Never longer than the company's setting. */
  autoLockMinutes: number | null;
  /** SY-01: when on, automatic background sync & asset downloads wait for Wi-Fi. */
  wifiOnly: boolean;
  set: (patch: Partial<Pick<Prefs, 'textSize' | 'highContrast' | 'autoLockMinutes' | 'wifiOnly'>>) => void;
};

export const usePrefs = create<Prefs>((set) => ({
  textSize: 'standard',
  highContrast: false,
  autoLockMinutes: null,
  wifiOnly: false,
  set: (patch) => set(patch),
}));
