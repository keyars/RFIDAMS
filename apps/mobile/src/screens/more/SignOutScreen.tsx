import { useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useDevice } from '../../device/deviceStore';
import { effectiveAutoLockMinutes } from '../../launch/autoLock';
import { openDb } from '../../data/db/open';
import { blockingAudit, deleteUnfinishedAudit } from '../../scan/sessions';
import { countUnsentTagOps } from '../../tagging/store';
import { performSignOut } from '../../launch/signOut';
import { saveAppPrefs } from '../../state/prefsPersist';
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

  const doSignOut = async (pauseOpenAuditId?: string) => {
    setBusy(true);
    try {
      if (pauseOpenAuditId) {
        const db = await openDb();
        await db.run("UPDATE scan_sessions SET status = 'on_hold' WHERE id = ? AND status IN ('scanning', 'paused')", [pauseOpenAuditId]).catch(() => {});
      }
      await performSignOut();
      nav.reset({ index: 0, routes: [{ name: 'S-01' }] });
    } finally {
      setBusy(false);
    }
  };

  const forceSignOut = (reason: string, pauseOpenAuditId?: string) =>
    Alert.alert(
      'Force sign out?',
      `${reason}\n\nAny unsent work stays saved on this handheld, but may need to be resumed or synced later.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Force sign out', style: 'destructive', onPress: () => { void doSignOut(pauseOpenAuditId); } },
      ],
    );

  const lock = () => nav.reset({ index: 0, routes: [{ name: 'S-08' }] });
  const out = async () => {
    const db = await openDb();
    const open = await blockingAudit(db).catch(() => null);
    if (open) {
      Alert.alert(
        'An audit is not finished',
        `${open.locationName}: ${open.reason}. Open it to finish, delete it, or force sign out.`,
        [
          { text: 'Open it', onPress: () => nav.navigate(open.status === 'scanning' || open.status === 'paused' ? 'SC-03' : 'SC-10', { sessionId: open.id }) },
          {
            text: 'Delete audit',
            style: 'destructive',
            onPress: () => {
              Alert.alert(
                'Delete unfinished audit?',
                `Permanently delete the unfinished audit for ${open.locationName}? All unsent scans for this session will be removed.`,
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Delete & sign out',
                    style: 'destructive',
                    onPress: () => {
                      void (async () => {
                        await deleteUnfinishedAudit(await openDb(), open.id);
                        await doSignOut();
                      })();
                    },
                  },
                ],
              );
            },
          },
          { text: 'Force sign out', style: 'destructive', onPress: () => forceSignOut(`${open.locationName} will be put on hold.`, open.id) },
        ],
      );
      return;
    }
    const unsentTags = await countUnsentTagOps(db).catch(() => 0);
    if (unsentTags > 0) {
      Alert.alert(
        'Tagging updates waiting to sync',
        `${unsentTags} tagging ${unsentTags === 1 ? 'update is' : 'updates are'} waiting to upload. Sync before signing out, or force sign out anyway.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open Sync Center', onPress: () => nav.navigate('SY-01') },
          { text: 'Force sign out', style: 'destructive', onPress: () => forceSignOut(`${unsentTags} tagging updates have not uploaded yet.`) },
        ],
      );
      return;
    }
    confirmOut();
  };
  const confirmOut = () =>
    Alert.alert('Sign out?', 'The next person signs in with their own account.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => { void doSignOut(); } },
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
              <Chip key={m} label={`${m} min`} tone="primary" selected={effectiveAutoLockMinutes(company, own) === m} onPress={() => { void openDb().then((db) => saveAppPrefs(db, { autoLockMinutes: m })).catch(() => usePrefs.getState().set({ autoLockMinutes: m })); }} />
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
              <AppText size={15} weight={700} color={c.warningText}>Uploads waiting</AppText>
              <AppText size={14} color={c.warningText}>{waiting.toLocaleString()} {waiting === 1 ? 'item is' : 'items are'} waiting to upload. Sync before signing out, or force sign out below.</AppText>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><Button label="Sync now" tall={false} onPress={() => nav.navigate('SY-01')} /></View>
                <View style={{ flex: 1 }}><Button label="Open Sync Center" kind="secondary" tall={false} onPress={() => nav.navigate('SY-01')} /></View>
              </View>
            </View>
          ) : null}
          <Button label="Sign out" kind={waiting > 0 ? 'primary' : 'danger'} disabled={waiting > 0} busy={busy} onPress={out} />
          {waiting > 0 ? (
            <Button
              label="Force sign out anyway"
              kind="dangerSoft"
              tall={false}
              disabled={busy}
              onPress={() => forceSignOut(`${waiting.toLocaleString()} queued ${waiting === 1 ? 'upload has' : 'uploads have'} not finished syncing.`)}
            />
          ) : null}
        </Card>
      </ScrollView>
    </ScreenFrame>
  );
}
