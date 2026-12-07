import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme/ThemeProvider';

export function StartFrame({ children, dark }: { children: ReactNode; dark?: boolean }) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const bg = dark ? '#0B1B3F' : c.bg;
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: bg }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={Platform.OS === 'android' ? 24 : 0}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        style={{ flex: 1, backgroundColor: bg }}
        contentContainerStyle={{ flexGrow: 1, padding: 20, paddingTop: 20 + insets.top, paddingBottom: 140 + insets.bottom, gap: 14 }}
      >
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
