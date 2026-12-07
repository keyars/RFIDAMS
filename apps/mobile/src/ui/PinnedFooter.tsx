import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';

export function PinnedFooter({ children }: { children: ReactNode }) {
  const { c } = useTheme();
  return <View style={{ padding: 12, gap: 8, backgroundColor: c.card, borderTopWidth: 1, borderTopColor: c.cardBorder }}>{children}</View>;
}
