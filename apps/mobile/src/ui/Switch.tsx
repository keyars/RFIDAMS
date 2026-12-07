import { Switch as RNSwitch } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';

export function Switch({ value, onValueChange, label }: { value: boolean; onValueChange: (v: boolean) => void; label: string }) {
  const { c } = useTheme();
  return <RNSwitch accessibilityLabel={label} value={value} onValueChange={onValueChange} trackColor={{ true: c.primary, false: c.inputBorder }} />;
}
