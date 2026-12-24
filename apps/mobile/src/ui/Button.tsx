import { ActivityIndicator, Pressable } from 'react-native';
import { AppText } from './AppText';
import { useTheme } from '../theme/ThemeProvider';

type Props = { label: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger' | 'dangerSoft' | 'tealSoft'; disabled?: boolean; busy?: boolean; tall?: boolean; color?: string };

export function Button({ label, onPress, kind = 'primary', disabled, busy, tall = true, color }: Props) {
  const { c } = useTheme();
  const off = disabled || busy;
  const soft = kind === 'dangerSoft' ? [c.dangerTint, c.dangerText] : kind === 'tealSoft' ? ['#E3F4F1', '#0F766E'] : null;
  const bg = soft ? (off ? '#ECEFF5' : soft[0]!) : kind === 'primary' ? (off ? '#D5DCE8' : color ?? c.primary) : kind === 'danger' ? c.danger : c.card;
  const fg = soft ? (off ? c.muted : soft[1]!) : kind === 'primary' ? (off ? c.muted : '#FFFFFF') : kind === 'danger' ? '#FFFFFF' : c.text;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!off }} disabled={off} onPress={onPress}
      style={({ pressed }) => ({
        minHeight: tall ? 56 : 48,
        borderRadius: 14,
        backgroundColor: bg,
        borderWidth: kind === 'secondary' ? 2 : 0,
        borderColor: c.inputBorder,
        alignItems: 'center',
        justifyContent: 'center',
        flexDirection: 'row',
        gap: 8,
        opacity: pressed && !off ? 0.8 : 1,
        transform: [{ scale: pressed && !off ? 0.97 : 1 }],
      })}>
      {busy ? <ActivityIndicator color={fg} /> : null}
      <AppText size={17} weight={700} color={fg}>{label}</AppText>
    </Pressable>
  );
}
