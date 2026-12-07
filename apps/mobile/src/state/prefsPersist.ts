import type { Db } from '../data/db/types';
import { getMeta, setMeta } from '../sync/pull';
import type { TextSizeName } from '../theme/tokens';
import { usePrefs } from './prefsStore';

export type PersistedAppPrefs = {
  textSize: TextSizeName;
  highContrast: boolean;
  autoLockMinutes: number | null;
};

const VALID_SIZES: ReadonlySet<string> = new Set(['small', 'standard', 'large', 'extra_large']);
const META_KEY = 'app_prefs_v1';

export async function loadAppPrefs(db: Db): Promise<PersistedAppPrefs> {
  const raw = await getMeta(db, META_KEY);
  let next: PersistedAppPrefs = { textSize: 'standard', highContrast: false, autoLockMinutes: null };
  if (raw) {
    try {
      const p = JSON.parse(raw) as Partial<PersistedAppPrefs>;
      next = {
        textSize: typeof p.textSize === 'string' && VALID_SIZES.has(p.textSize) ? (p.textSize as TextSizeName) : 'standard',
        highContrast: typeof p.highContrast === 'boolean' ? p.highContrast : false,
        autoLockMinutes: typeof p.autoLockMinutes === 'number' && p.autoLockMinutes > 0 ? p.autoLockMinutes : null,
      };
    } catch { /* keep defaults */ }
  }
  usePrefs.getState().set(next);
  return next;
}

export async function saveAppPrefs(db: Db, partial: Partial<PersistedAppPrefs>): Promise<PersistedAppPrefs> {
  const cur = usePrefs.getState();
  const next: PersistedAppPrefs = {
    textSize: partial.textSize ?? cur.textSize,
    highContrast: partial.highContrast ?? cur.highContrast,
    autoLockMinutes: partial.autoLockMinutes !== undefined ? partial.autoLockMinutes : cur.autoLockMinutes,
  };
  await setMeta(db, META_KEY, JSON.stringify(next));
  usePrefs.getState().set(next);
  return next;
}
