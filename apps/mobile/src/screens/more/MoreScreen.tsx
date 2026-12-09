import { Pressable, ScrollView, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useDevice } from '../../device/deviceStore';
import { initialsOf } from '../../device/names';
import { reader } from '../../reader';
import { useReaderStatus } from '../../reader/useReaderStatus';
import { useShell } from '../../state/shellStore';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { ListRow } from '../../ui/ListRow';
import { SectionLabel } from '../../ui/SectionLabel';
import { useTheme } from '../../theme/ThemeProvider';
import { tokens } from '../../theme/tokens';

/** MO-01: the More tab. */
export function MoreScreen() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const d = useDevice();
  const shell = useShell();
  const status = useReaderStatus();
  const t = Object.fromEntries(Object.entries(tokens.type_color).map(([k, v]) => [k, v as unknown as [string, string, string]])) as Record<keyof typeof tokens.type_color, [string, string, string]>;
  const go = (id: string) => nav.navigate(id);
  const scanner = reader.integrated ? [status.modelLabel, status.connected ? 'connected' : 'not connected'].filter(Boolean).join(' · ') : 'No scanner integrated';
  return (
    <ScreenFrame routeId="MO-01" frame="tab" title="More">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
        <Pressable accessibilityRole="button" onPress={() => go('MO-02')}>
          <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: t.profile[0], alignItems: 'center', justifyContent: 'center' }}><AppText head weight={800} size={20} color="#FFFFFF">{initialsOf(d.user?.name ?? '')}</AppText></View>
            <View style={{ flex: 1 }}>
              <AppText head weight={800} size={18}>{d.user?.name}</AppText>
              <AppText size={13} color={c.muted}>{[d.user?.role, d.workingBranch?.name].filter(Boolean).join(' · ')}</AppText>
            </View>
            <AppText size={20} color={c.faint}>›</AppText>
          </Card>
        </Pressable>
        <SectionLabel>Work</SectionLabel>
        <Card style={{ padding: 0 }}>
          <ListRow icon="calendar" tint="#E6F4F5" color={c.primary} title="Calendar" sub="All tasks by date" onPress={() => go('CA-01')} />
          <ListRow icon="chart" tint="#EFF2F6" color={t.maintenance[0]} title="Reports" sub="View only" onPress={() => go('R-01')} />
          <ListRow icon="sync" tint={t.sync[1]} color={t.sync[0]} title="Sync" right={shell.waitingCount > 0 ? <Chip tone="primary" label={`${shell.waitingCount.toLocaleString()} waiting`} /> : null} onPress={() => go('SY-01')} />
          <ListRow icon="bell" tint="#FDEEEE" color={c.danger} title="Notifications" right={shell.unreadCount > 0 ? <Chip tone="danger" label={`${shell.unreadCount} new`} /> : null} onPress={() => go('N-01')} last />
        </Card>
        <SectionLabel>This handheld</SectionLabel>
        <Card style={{ padding: 0 }}>
          <ListRow icon="scan" tint="#FEF6E0" color={c.warningText} title="Scanner" sub={scanner} onPress={() => go('SD-04')} />
          <ListRow icon="gear" tint="#EFF2F6" color={c.textSecondary} title="App settings" sub="Text size, sounds, high contrast" onPress={() => go('MO-03')} last />
        </Card>
        <SectionLabel>Support</SectionLabel>
        <Card style={{ padding: 0 }}>
          <ListRow icon="help" tint="#E8F6F4" color={t.move[0]} title="Help" onPress={() => go('MO-05')} />
          <ListRow icon="info" tint="#EFF2F6" color={c.textSecondary} title="About" sub={d.deviceName ?? undefined} onPress={() => go('MO-04')} last />
        </Card>
        <Card style={{ padding: 0 }}>
          <ListRow icon="signout" tint="#FDEEEE" color={c.danger} title="Lock or sign out" onPress={() => go('MO-06')} last />
        </Card>
      </ScrollView>
    </ScreenFrame>
  );
}
