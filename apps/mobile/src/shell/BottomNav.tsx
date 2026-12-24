import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '../ui/AppText';
import { Icon } from '../ui/Icon';
import { useTheme } from '../theme/ThemeProvider';
import { tabs } from '../navigation/routes';
import { useOutbox } from '../outbox/outbox';
import { useShell } from '../state/shellStore';
import { useDevice } from '../device/deviceStore';
import { reader } from '../reader';

type Props = { activeId: string; scannerReady: boolean; onPick: (id: string) => void; onQrScan?: () => void };

/** G-02: Dashboard · Inventory · Scan/QR (raised) · Tasks (only if audit perms) · More. */
export function BottomNav({ activeId, scannerReady, onPick, onQrScan }: Props) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const newTasks = useShell((s) => s.newTaskCount);
  const unread = useShell((s) => s.unreadCount);
  const outboxAlert = useOutbox((s) => s.failed > 0 || s.conflicts > 0);
  const moreAlert = outboxAlert || unread > 0;
  const perms = useDevice((s) => s.user?.permissions ?? []);
  const canAudit = perms.includes('audit.execute_handheld') || perms.includes('audit.read');

  return (
    <View accessibilityRole="tablist" style={{ minHeight: 76 + insets.bottom, paddingBottom: insets.bottom, backgroundColor: c.card, borderTopWidth: 1, borderTopColor: c.cardBorder, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }}>
      {tabs.map((t) => {
        const on = activeId === t.id;
        const scan = t.id === 'SC-01';
        const isCameraQr = scan && !reader.integrated;
        const disabledTab = t.id === 'T-01' && !canAudit;
        const label = isCameraQr ? 'QR Scan' : t.label;
        const scanActive = isCameraQr || scannerReady;
        const bg = disabledTab ? 'transparent' : scan ? (scanActive ? c.primary : '#B5BFD0') : on ? c.primaryTint : 'transparent';
        const stroke = disabledTab ? '#CBD5E1' : scan ? '#FFFFFF' : on ? c.primary : c.muted;
        const fg = disabledTab ? '#94A3B8' : scan ? (scanActive ? c.primary : '#6B7A95') : on ? c.primary : c.muted;
        return (
          <Pressable
            key={t.id}
            accessibilityRole="tab"
            accessibilityState={{ selected: on, disabled: disabledTab }}
            accessibilityLabel={label}
            disabled={disabledTab}
            onPress={() => (isCameraQr && onQrScan ? onQrScan() : onPick(t.id))}
            style={({ pressed }) => ({
              flex: 1,
              height: 66,
              alignItems: 'center',
              justifyContent: 'center',
              gap: 3,
              opacity: disabledTab ? 0.4 : pressed ? 0.72 : 1,
              transform: [{ scale: !disabledTab && pressed ? 0.92 : 1 }],
            })}
          >
            <View style={{ width: scan ? 52 : 34, height: scan ? 52 : 34, marginTop: scan ? -22 : 0, borderRadius: 16, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name={t.icon} size={22} color={stroke} />
              {!disabledTab && t.id === 'T-01' && newTasks > 0 ? (
                <View style={{ position: 'absolute', top: -4, right: -6, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, backgroundColor: c.danger, alignItems: 'center', justifyContent: 'center' }}>
                  <AppText size={11} weight={700} color="#FFFFFF">{newTasks}</AppText>
                </View>
              ) : null}
              {t.id === 'MO-01' && moreAlert ? (
                <View style={{ position: 'absolute', top: 0, right: 0, width: 10, height: 10, borderRadius: 5, backgroundColor: c.danger, borderWidth: 1.5, borderColor: c.card }} />
              ) : null}
            </View>
            <AppText size={12} weight={700} color={fg}>{label}</AppText>
          </Pressable>
        );
      })}
    </View>
  );
}
