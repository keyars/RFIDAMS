import type { ReactNode } from 'react';
import { ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme/ThemeProvider';

export function StartFrame({ children, dark }: { children: ReactNode; dark?: boolean }) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets style={{ flex: 1, backgroundColor: dark ? '#0B1B3F' : c.bg }}
      contentContainerStyle={{ flexGrow: 1, padding: 20, paddingTop: 20 + insets.top, paddingBottom: 20 + insets.bottom, gap: 14 }}>
      {children}
    </ScrollView>
  );
}
