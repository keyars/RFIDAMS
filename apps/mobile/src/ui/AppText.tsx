import { Text, type TextProps, type TextStyle } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { body, heading } from '../theme/fonts';

type Props = TextProps & {
  size?: number; weight?: 400 | 500 | 600 | 700 | 800; head?: boolean; color?: string; style?: TextStyle | TextStyle[];
};

/** All text goes through here so the App-settings text size and high contrast apply everywhere. */
export function AppText({ size = 15, weight = 400, head, color, style, ...rest }: Props) {
  const { c, scale } = useTheme();
  const family = head ? heading[(weight < 600 ? 600 : weight) as 600 | 700 | 800] : body[(weight > 700 ? 700 : weight) as 400 | 500 | 600 | 700];
  return <Text {...rest} style={[{ fontFamily: family, fontSize: size * scale, color: color ?? c.text }, style as TextStyle]} />;
}
