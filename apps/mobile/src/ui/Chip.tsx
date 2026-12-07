import { Pressable, View } from 'react-native';
import { AppText } from './AppText';
import { tokens } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';

type Props = { label: string; tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'primary'; dot?: boolean; selected?: boolean; onPress?: () => void };

export function Chip({ label, tone = 'neutral', dot, selected, onPress }: Props) {
  const { c } = useTheme();
  const map = {
    neutral: [c.line, c.textSecondary, c.faint], success: [c.successTint, c.successText, c.success], warning: [c.warningTint, c.warningText, c.warning],
    danger: [c.dangerTint, c.dangerText, c.danger], primary: [c.primaryTint, c.primary, c.primary],
  } as const;
  const [bg0, fg0, dotColor] = map[tone];
  const bg = c.chipBg ?? (selected ? c.primary : bg0);
  const fg = c.chipText ?? (selected ? '#FFFFFF' : fg0);
  const body = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: tokens.radius.chip, backgroundColor: bg }}>
      {dot ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dotColor }} /> : null}
      <AppText size={13} weight={700} color={fg}>{label}</AppText>
    </View>
  );
  return onPress ? <Pressable accessibilityRole="button" onPress={onPress} hitSlop={8}>{body}</Pressable> : body;
}
