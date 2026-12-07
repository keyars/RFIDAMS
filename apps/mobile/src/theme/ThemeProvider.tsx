import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { usePrefs } from '../state/prefsStore';
import { buildPalette, fontScale, type Palette } from './tokens';

type Theme = { c: Palette; scale: number };
const Ctx = createContext<Theme>({ c: buildPalette(false), scale: 1 });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const textSize = usePrefs((s) => s.textSize);
  const highContrast = usePrefs((s) => s.highContrast);
  const value = useMemo(() => ({ c: buildPalette(highContrast), scale: fontScale(textSize) }), [textSize, highContrast]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useTheme = () => useContext(Ctx);
