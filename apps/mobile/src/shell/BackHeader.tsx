import { Pressable, View } from 'react-native';
import { AppText } from '../ui/AppText';
import { Icon } from '../ui/Icon';
import { useTheme } from '../theme/ThemeProvider';

export function BackHeader({ title, sub, onBack, onHome }: { title: string; sub?: string; onBack: () => void; onHome?: () => void }) {
  const { c } = useTheme();
  return (
    <View style={{ minHeight: 64, paddingHorizontal: 8, backgroundColor: c.card, borderBottomWidth: 1, borderBottomColor: c.cardBorder, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" accessibilityHint={onHome ? 'Long press to return to Dashboard' : undefined} onPress={onBack} onLongPress={onHome} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="back" size={24} color={c.text} />
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText head weight={800} size={18} numberOfLines={1}>{title}</AppText>
        {sub ? <AppText size={13} color={c.muted} numberOfLines={1}>{sub}</AppText> : null}
      </View>
      {onHome ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go to Dashboard"
          onPress={onHome}
          style={({ pressed }) => ({
            width: 40,
            height: 40,
            marginRight: 6,
            borderRadius: 12,
            backgroundColor: c.primaryTint,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.72 : 1,
          })}
        >
          <Icon name="dashboard" size={20} color={c.primary} />
        </Pressable>
      ) : null}
    </View>
  );
}
