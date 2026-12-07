import { Pressable, View } from 'react-native';
import { AppText } from './AppText';
import { useTheme } from '../theme/ThemeProvider';

export function RadioOption({ label, selected, onPress, sub }: { label: string; selected: boolean; onPress: () => void; sub?: string }) {
  const { c } = useTheme();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ selected }} onPress={onPress}
      style={{ minHeight: 48, borderRadius: 12, borderWidth: 2, borderColor: selected ? c.primary : c.inputBorder, backgroundColor: selected ? c.primaryTint : c.card, paddingHorizontal: 14, paddingVertical: 8, justifyContent: 'center' }}>
      <View>
        <AppText size={15} weight={700} color={selected ? c.primary : c.text}>{label}</AppText>
        {sub ? <AppText size={13} color={c.muted}>{sub}</AppText> : null}
      </View>
    </Pressable>
  );
}
