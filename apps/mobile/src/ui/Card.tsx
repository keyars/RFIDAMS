import { View, type ViewProps } from 'react-native';
import { tokens } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';

export function Card({ style, ...rest }: ViewProps) {
  const { c } = useTheme();
  return <View {...rest} style={[{ backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, borderRadius: tokens.radius.card, padding: 14 }, style]} />;
}
