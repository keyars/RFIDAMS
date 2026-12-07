import { useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useDevice } from '../../device/deviceStore';
import { effectiveAutoLockMinutes } from '../../launch/autoLock';
import { openDb } from '../../data/db/open';
import { blockingAudit } from '../../scan/sessions';
import { countUnsentTagOps } from '../../tagging/store';
import { performSignOut } from '../../launch/signOut';
import { usePrefs } from '../../state/prefsStore';
import { useShell } from '../../state/shellStore';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { Icon } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';

const CHOICES = [1, 2, 5, 10];

/** MO-06: lock now, pick the auto-lock time, or sign out. Sign-out waits for uploads (rule R6). */
export function SignOutScreen() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const d = useDevice();
  const waiting = useShell((s) => s.waitingCount);
  const own = usePrefs((s) => s.autoLockMinutes);
  const company = d.settings?.autoLockMinutes;
  const [busy, setBusy] = useState(false);
  const longest = company ?? Infinity;

  const lock = () => nav.reset({ index: 0, routes: [{ name: 'S-08' }] });
  const out = async () => {
    const db = await openDb();
    const open = await blockingAudit(db).catch(() => null);
    if (open) {
      Alert.alert('An audit is not finished', `${open.locationName}: ${open.reason}. Finish or send it before you sign out, so nothing is lost.`, [
        { text: 'Not now', style: 'cancel' },
        { text: 'Open it', onPress: () => nav.navigate(open.status === 'scanning' || open.status === 'paused' ? 'SC-03' : 'SC-10', { sessionId: open.id }) },
      ]);
      return;
    }
    const unsentTags = await countUnsentTagOps(db).catch(() => 0);
    if (unsentTags > 0) {
      Alert.alert('Tagging updates waiting to sync', `${unsentTags} tagging ${unsentTags === 1 ? 'update is' : 'updates are'} waiting to upload. Sync before signing out so nothing is lost.`, [
        { text: 'Not now', style: 'cancel' },
        { text: 'Open Sync Center', onPress: () => nav.navigate('SY-01') },
      ]);
      return;
    }
    confirmOut();
  };
  const confirmOut = () =>
    Alert.alert('Sign out?', 'The next person signs in with their own account.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: async () => { setBusy(true); await performSignOut(); nav.reset({ index: 0, routes: [{ name: 'S-01' }] }); } },
    ]);

  return (
    <ScreenFrame routeId="MO-06" frame="inner" title="Lock or sign out" sub={[d.user?.name, d.deviceName].filter(Boolean).join(' · ')}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
        <Card style={{ gap: 12 }}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: c.primaryTint, alignItems: 'center', justifyContent: 'center' }}><Icon name="lock" size={20} color={c.primary} /></View>
            <View style={{ flex: 1 }}><AppText head weight={800} size={18}>Lock now</AppText><AppText size={13} color={c.muted}>You stay signed in. Your PIN opens it again.</AppText></View>
          </View>
          <Button label="Lock the handheld" onPress={lock} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <AppText size={14} weight={600}>Lock by itself after</AppText>
            {CHOICES.filter((m) => m <= longest).map((m) => (
              <Chip key={m} label={`${m} min`} tone="primary" selected={effectiveAutoLockMinutes(company, own) === m} onPress={() => usePrefs.getState().set({ autoLockMinutes: m })} />
            ))}
          </View>
          {company ? <AppText size={12} color={c.muted}>Your company sets {company} min at most.</AppText> : null}
        </Card>
        <Card style={{ gap: 12 }}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: c.dangerTint, alignItems: 'center', justifyContent: 'center' }}><Icon name="signout" size={20} color={c.danger} /></View>
            <View style={{ flex: 1 }}><AppText head weight={800} size={18}>Sign out</AppText><AppText size={13} color={c.muted}>The next person signs in with their own account.</AppText></View>
          </View>
          {waiting > 0 ? (
            <View style={{ backgroundColor: c.warningTint, borderRadius: 12, padding: 12, gap: 6, borderWidth: 1, borderColor: '#F5DDA0' }}>
              <AppText size={15} weight={700} color={c.warningText}>You can’t sign out yet</AppText>
              <AppText size={14} color={c.warningText}>{waiting.toLocaleString()} {waiting === 1 ? 'item is' : 'items are'} waiting to upload. They must upload first, or they are lost.</AppText>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><Button label="Sync now" tall={false} onPress={() => nav.navigate('SY-01')} /></View>
                <View style={{ flex: 1 }}><Button label="Open Sync Center" kind="secondary" tall={false} onPress={() => nav.navigate('SY-01')} /></View>
              </View>
            </View>
          ) : null}
          <Button label="Sign out" kind={waiting > 0 ? 'primary' : 'danger'} disabled={waiting > 0} busy={busy} onPress={out} />
        </Card>
      </ScrollView>
    </ScreenFrame>
  );
}
