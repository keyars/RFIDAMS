import { AppText } from './AppText';
import { useTheme } from '../theme/ThemeProvider';

export function SectionLabel({ children }: { children: string }) {
  const { c } = useTheme();
  return <AppText size={11} weight={700} color={c.muted} style={{ letterSpacing: 0.6, textTransform: 'uppercase' }}>{children}</AppText>;
}
