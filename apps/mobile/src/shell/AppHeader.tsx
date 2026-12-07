import { Pressable, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { AppText } from '../ui/AppText';
import { useTheme } from '../theme/ThemeProvider';
import { tokens } from '../theme/tokens';
import { useShell } from '../state/shellStore';
import { useOutbox } from '../outbox/outbox';

type Props = { title: string; onSync: () => void; onBell: () => void; onAvatar: () => void; onBranch?: () => void };

/** G-01: title and branch, sync, bell with unread count, avatar. */
export function AppHeader({ title, onSync, onBell, onAvatar, onBranch }: Props) {
  const { c } = useTheme();
  const { branchName, waitingCount, syncFailed, online, unreadCount, userInitials } = useShell();
  const { failed, conflicts } = useOutbox();
  const hasSyncAlert = !!syncFailed || failed > 0 || conflicts > 0;
  const sync = hasSyncAlert
    ? { label: conflicts > 0 ? `${conflicts} conflict${conflicts === 1 ? '' : 's'}` : 'Sync needs attention', dot: c.danger }
    : waitingCount > 0
      ? { label: `${waitingCount.toLocaleString()} waiting`, dot: c.warning }
      : online
        ? { label: 'Synced', dot: c.success }
        : { label: 'Offline', dot: c.faint };
  const btn = { width: 44, height: 44, borderRadius: 12, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', borderWidth: c.cardBorderWidth === 1 ? 0 : c.cardBorderWidth, borderColor: c.cardBorder } as const;
  const stroke = c.text;
  return (
    <View style={{ minHeight: 64, paddingLeft: 16, paddingRight: 12, backgroundColor: c.card, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText head weight={800} size={20} numberOfLines={1}>{title}</AppText>
        {branchName ? (
          <Pressable onPress={onBranch} accessibilityRole="button" accessibilityLabel={`Branch ${branchName}`} style={{ alignSelf: 'flex-start' }}>
            <AppText size={13} weight={600} color={c.muted}>{branchName} ▾</AppText>
          </Pressable>
        ) : null}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={`Sync: ${sync.label}`} onPress={onSync} style={btn}>
        <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <Path d="M21 12a9 9 0 0 1-15.5 6.2M3 12a9 9 0 0 1 15.5-6.2M21 4v5h-5M3 20v-5h5" />
        </Svg>
        <View style={{ position: 'absolute', top: 6, right: 6, width: 9, height: 9, borderRadius: 5, backgroundColor: sync.dot, borderWidth: 1.5, borderColor: c.bg }} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={unreadCount ? `Notifications, ${unreadCount} new` : 'Notifications'} onPress={onBell} style={btn}>
        <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <Path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0" />
        </Svg>
        {unreadCount > 0 ? (
          <View style={{ position: 'absolute', top: -2, right: -2, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, backgroundColor: c.danger, alignItems: 'center', justifyContent: 'center' }}>
            <AppText size={11} weight={700} color="#FFFFFF">{unreadCount > 99 ? '99+' : unreadCount}</AppText>
          </View>
        ) : null}
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Profile" onPress={onAvatar} style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: tokens.type_color.profile[0], alignItems: 'center', justifyContent: 'center' }}>
        <AppText size={14} weight={700} color="#FFFFFF">{userInitials ?? ''}</AppText>
      </Pressable>
    </View>
  );
}
