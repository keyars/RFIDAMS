import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '../ui/AppText';
import { Icon } from '../ui/Icon';
import { useTheme } from '../theme/ThemeProvider';
import { tabs } from '../navigation/routes';
import { useShell } from '../state/shellStore';

type Props = { activeId: string; scannerReady: boolean; onPick: (id: string) => void };

/** G-02: Dashboard · Inventory · Scan (raised) · Tasks · More. */
export function BottomNav({ activeId, scannerReady, onPick }: Props) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const newTasks = useShell((s) => s.newTaskCount);
  return (
    <View accessibilityRole="tablist" style={{ minHeight: 76 + insets.bottom, paddingBottom: insets.bottom, backgroundColor: c.card, borderTopWidth: 1, borderTopColor: c.cardBorder, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }}>
      {tabs.map((t) => {
        const on = activeId === t.id;
        const scan = t.id === 'SC-01';
        const bg = scan ? (scannerReady ? c.primary : '#B5BFD0') : on ? c.primaryTint : 'transparent';
        const stroke = scan ? '#FFFFFF' : on ? c.primary : c.muted;
        const fg = scan ? (scannerReady ? c.primary : '#6B7A95') : on ? c.primary : c.muted;
        return (
          <Pressable key={t.id} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={t.label} onPress={() => onPick(t.id)}
            style={{ flex: 1, height: 66, alignItems: 'center', justifyContent: 'center', gap: 3 }}>
            <View style={{ width: scan ? 52 : 34, height: scan ? 52 : 34, marginTop: scan ? -22 : 0, borderRadius: 16, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name={t.icon} size={22} color={stroke} />
              {t.id === 'T-01' && newTasks > 0 ? (
                <View style={{ position: 'absolute', top: -4, right: -6, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, backgroundColor: c.danger, alignItems: 'center', justifyContent: 'center' }}>
                  <AppText size={11} weight={700} color="#FFFFFF">{newTasks}</AppText>
                </View>
              ) : null}
            </View>
            <AppText size={12} weight={700} color={fg}>{t.label}</AppText>
          </Pressable>
        );
      })}
    </View>
  );
}
