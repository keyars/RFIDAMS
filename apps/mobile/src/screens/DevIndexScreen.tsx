import { Pressable, ScrollView, Switch, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { AppText } from '../ui/AppText';
import { BackHeader } from '../shell/BackHeader';
import { routes } from '../navigation/routes';
import { useShell } from '../state/shellStore';
import { usePrefs } from '../state/prefsStore';
import { openExample, EXAMPLE_SESSION } from '../scan/example';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** Development only (never compiled into release builds): opens any route and forces shell states. */
export function DevIndexScreen() {
  const nav = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const shell = useShell();
  const prefs = usePrefs();
  const row = (label: string, value: boolean, onChange: (v: boolean) => void) => (
    <View key={label} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 }}>
      <AppText size={14}>{label}</AppText><Switch value={value} onValueChange={onChange} />
    </View>
  );
  return (
    <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: '#F5F7FB' }}>
      <BackHeader title="Developer index" sub="Development builds only" onBack={() => nav.goBack()} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
        <AppText weight={700}>Force shell states</AppText>
        {row('Offline', !shell.online, (v) => shell.patch({ online: !v }))}
        {row('Sync failed', !!shell.syncFailed, (v) => shell.patch({ syncFailed: v ? { lastTry: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) } : null }))}
        {row('Offline limit warning', !!shell.offlineLimit, (v) => shell.patch({ offlineLimit: v ? { hoursLeft: 6, syncBefore: '16:40' } : null }))}
        {row('Update ready', !!shell.update, (v) => shell.patch({ update: v ? { versionName: '2.5.0' } : null }))}
        {row('Waiting items', shell.waitingCount > 0, (v) => shell.patch({ waitingCount: v ? 1248 : 0 }))}
        {row('3 unread, 3 new tasks', shell.unreadCount > 0, (v) => shell.patch({ unreadCount: v ? 3 : 0, newTaskCount: v ? 3 : 0 }))}
        {row('Branch and user shown', !!shell.branchName, (v) => shell.patch({ branchName: v ? 'Test branch' : null, userInitials: v ? 'TU' : null }))}
        {row('High contrast', prefs.highContrast, (v) => prefs.set({ highContrast: v }))}
        {row('Extra large text', prefs.textSize === 'extra_large', (v) => prefs.set({ textSize: v ? 'extra_large' : 'standard' }))}
        <AppText weight={700} style={{ marginTop: 12 }}>Preview a blocked state (S-07)</AppText>
        {([
          ['A · PIN locked', { state: 'pinLocked', who: 'Ravi Menon', attempts: 5, retryAfterSeconds: 872 }],
          ['A · Locked by admin', { state: 'pinLocked', who: 'Ravi Menon', adminLocked: true }],
          ['B · Disabled', { state: 'disabled' }],
          ['C · Offline limit', { state: 'offlineLimit' }],
          ['D · Update required', { state: 'update' }],
          ['E · Wipe (picture only, erases nothing)', { state: 'wipe', preview: true }],
        ] as const).map(([label, params]) => (
          <Pressable key={label} onPress={() => nav.navigate('S-07', params)} style={{ minHeight: 44, justifyContent: 'center' }}><AppText size={14}>{label}</AppText></Pressable>
        ))}
        <AppText weight={700} style={{ marginTop: 12 }}>Example audit (in memory, nothing is saved or sent)</AppText>
        {([['SC-03 · scanning, with items to decide', 'scanning', 'SC-03'], ['SC-10 · finished audit report', 'finished', 'SC-10']] as const).map(([label, stage, to]) => (
          <Pressable key={label} onPress={() => { void openExample(stage).then(() => nav.navigate(to, { sessionId: EXAMPLE_SESSION })); }} style={{ minHeight: 44, justifyContent: 'center' }}><AppText size={14}>{label}</AppText></Pressable>
        ))}
        <AppText weight={700} style={{ marginTop: 12 }}>Scan v2 dev harnesses</AppText>
        <Pressable onPress={() => nav.navigate('SV-DEV-READER')} style={{ minHeight: 44, justifyContent: 'center' }}>
          <AppText size={14}>SV-DEV-READER · Reader &amp; imager §6 harness</AppText>
        </Pressable>
        <Pressable onPress={() => nav.navigate('SV-DEV-COMPONENTS')} style={{ minHeight: 44, justifyContent: 'center' }}>
          <AppText size={14}>SV-DEV-COMPONENTS · Shared S3 components gallery</AppText>
        </Pressable>
        <Pressable onPress={() => nav.navigate('SV-01')} style={{ minHeight: 44, justifyContent: 'center' }}>
          <AppText size={14}>SV-01 · Scan v2 Hub</AppText>
        </Pressable>
        <Pressable onPress={() => nav.navigate('SV-02', { mode: 'audit' })} style={{ minHeight: 44, justifyContent: 'center' }}>
          <AppText size={14}>SV-02 · Choose location (Audit)</AppText>
        </Pressable>
        <Pressable onPress={() => nav.navigate('SV-02', { mode: 'assign' })} style={{ minHeight: 44, justifyContent: 'center' }}>
          <AppText size={14}>SV-02 · Choose location (Assign)</AppText>
        </Pressable>
        <Pressable onPress={() => nav.navigate('SV-05')} style={{ minHeight: 44, justifyContent: 'center' }}>
          <AppText size={14}>SV-05 · Verify an asset</AppText>
        </Pressable>
        <AppText weight={700} style={{ marginTop: 12 }}>Open a route</AppText>
        {routes.map((r) => (
          <Pressable key={r.id} onPress={() => nav.navigate(r.frame === 'tab' ? 'Main' : r.id, r.frame === 'tab' ? { screen: r.id } : undefined)} style={{ minHeight: 44, justifyContent: 'center' }}>
            <AppText size={14}>{r.id} · {r.title}</AppText>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}
