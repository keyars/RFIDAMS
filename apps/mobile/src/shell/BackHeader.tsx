import { Pressable, View } from 'react-native';
import { AppText } from '../ui/AppText';
import { Icon } from '../ui/Icon';
import { useTheme } from '../theme/ThemeProvider';

export function BackHeader({ title, sub, onBack }: { title: string; sub?: string; onBack: () => void }) {
  const { c } = useTheme();
  return (
    <View style={{ minHeight: 64, paddingHorizontal: 8, backgroundColor: c.card, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="back" size={24} color={c.text} />
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText head weight={800} size={18} numberOfLines={1}>{title}</AppText>
        {sub ? <AppText size={13} color={c.muted} numberOfLines={1}>{sub}</AppText> : null}
      </View>
    </View>
  );
}
