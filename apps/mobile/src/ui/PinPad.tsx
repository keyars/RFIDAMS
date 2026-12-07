import { Pressable, View } from 'react-native';
import { AppText } from './AppText';
import { useTheme } from '../theme/ThemeProvider';

type Props = { pin: string; length: number; onChange: (pin: string) => void; dark?: boolean; disabled?: boolean };

/** The dots and keypad used by S-04, S-05 and S-08. */
export function PinPad({ pin, length, onChange, dark, disabled }: Props) {
  const { c } = useTheme();
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'];
  const press = (k: string) => {
    if (disabled) return;
    if (/^\d$/.test(k)) { if (pin.length < length) onChange(pin + k); }
    else if (k === 'back') onChange(pin.slice(0, -1));
    else onChange('');
  };
  const dotOn = dark ? '#FFFFFF' : c.primary;
  const dotBorder = dark ? '#FFFFFF' : c.primary;
  return (
    <View style={{ gap: 14 }}>
      <View accessibilityLabel={`${pin.length} of ${length} digits entered`} style={{ flexDirection: 'row', justifyContent: 'center', gap: 14 }}>
        {Array.from({ length }, (_, i) => (
          <View key={i} style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: dotBorder, backgroundColor: i < pin.length ? dotOn : 'transparent' }} />
        ))}
      </View>
      {[0, 1, 2, 3].map((row) => (
        <View key={row} style={{ flexDirection: 'row', gap: 10 }}>
          {keys.slice(row * 3, row * 3 + 3).map((k) => {
            const num = /^\d$/.test(k);
            const bg = dark ? (num ? '#1E3366' : '#13285A') : num ? c.card : c.line;
            const fg = dark ? '#FFFFFF' : c.text;
            return (
              <Pressable key={k} disabled={disabled} accessibilityRole="button" accessibilityLabel={k === 'back' ? 'Delete last digit' : k === 'clear' ? 'Clear PIN' : `Digit ${k}`}
                onPress={() => press(k)} style={{ flex: 1, height: 58, borderRadius: 12, backgroundColor: bg, borderWidth: dark ? 0 : c.cardBorderWidth, borderColor: c.cardBorder, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.5 : 1 }}>
                <AppText head={num} weight={num ? 800 : 700} size={num ? 22 : 15} color={fg}>{k === 'back' ? '⌫' : k === 'clear' ? 'Clear' : k}</AppText>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}
