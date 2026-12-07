import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { AppText } from './AppText';
import { Icon, type IconName } from './Icon';
import { useTheme } from '../theme/ThemeProvider';

type Props = { icon: IconName; tint: string; color: string; title: string; sub?: string; right?: ReactNode; onPress: () => void; last?: boolean };

export function ListRow({ icon, tint, color, title, sub, right, onPress, last }: Props) {
  const { c } = useTheme();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line, opacity: pressed ? 0.65 : 1 })}>
      <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: tint, alignItems: 'center', justifyContent: 'center' }}><Icon name={icon} size={20} color={color} /></View>
      <View style={{ flex: 1 }}>
        <AppText size={16} weight={700}>{title}</AppText>
        {sub ? <AppText size={13} color={c.muted}>{sub}</AppText> : null}
      </View>
      {right}
      <AppText size={20} color={c.faint}>›</AppText>
    </Pressable>
  );
}
