import { View } from 'react-native';
import { AppText } from './AppText';
import { useTheme } from '../theme/ThemeProvider';

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  const { c } = useTheme();
  return (
    <View style={{ padding: 24, alignItems: 'center', gap: 6 }}>
      <AppText size={16} weight={700} head>{title}</AppText>
      {hint ? <AppText size={14} color={c.muted} style={{ textAlign: 'center' }}>{hint}</AppText> : null}
    </View>
  );
}
