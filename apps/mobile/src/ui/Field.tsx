import { TextInput, View, type TextInputProps } from 'react-native';
import { AppText } from './AppText';
import { useTheme } from '../theme/ThemeProvider';
import { body } from '../theme/fonts';

export function Field({ label, big, ...rest }: TextInputProps & { label: string; big?: boolean }) {
  const { c, scale } = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <AppText size={14} weight={700}>{label}</AppText>
      <TextInput accessibilityLabel={label} placeholderTextColor={c.faint} autoCorrect={false} {...rest}
        style={{ minHeight: 56, borderRadius: 12, borderWidth: 2, borderColor: c.primary, backgroundColor: c.card, paddingHorizontal: 14, color: c.text, fontFamily: body[700], fontSize: (big ? 22 : 16) * scale, textAlign: big ? 'center' : 'left', letterSpacing: big ? 4 : 0 }} />
    </View>
  );
}
