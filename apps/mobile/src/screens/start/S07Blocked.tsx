import { useEffect, useState } from 'react';
import { Linking, Platform, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import Constants from 'expo-constants';
import { useDevice } from '../../device/deviceStore';
import { performWipe, refreshStatus, currentFacts, destination, type BlockedState } from '../../launch/actions';
import { clock, hoursLabel } from '../../launch/offline';
import { useShell } from '../../state/shellStore';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Icon, type IconName } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { StartFrame } from './StartFrame';

type Look = { title: string; icon: IconName; color: string; tint: string };
type Params = { preview?: boolean; state?: BlockedState; message?: string; who?: string; retryAfterSeconds?: number; attempts?: number; adminLocked?: boolean };

const WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const megabytes = (b: number | null) => (b ? ` · ${Math.max(1, Math.round(b / 1_048_576))} MB` : '');

/** S-07: blocked states A to E from the design, plus F for a device that failed the safety check. */
export function S07Blocked() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const params = (useRoute().params ?? {}) as Params;
  const state = params.state ?? 'disabled';
  const d = useDevice();
  const waiting = useShell((s) => s.waitingCount);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [wipe, setWipe] = useState({ done: 0, total: 4, label: '' });
  const [left, setLeft] = useState<number | null>(params.retryAfterSeconds ?? null);

  const looks: Record<BlockedState, Look> = {
    pinLocked: { title: 'PIN locked', icon: 'lock', color: '#DC2626', tint: '#FDEEEE' },
    disabled: { title: 'This handheld is disabled', icon: 'ban', color: '#DC2626', tint: '#FDEEEE' },
    offlineLimit: { title: 'Connect to sync', icon: 'cloud', color: '#CA8A04', tint: '#FEF6E0' },
    update: { title: 'Update required', icon: 'download', color: '#4338CA', tint: '#EEEDFB' },
    wipe: { title: 'Removing app data', icon: 'trash', color: '#DC2626', tint: '#FDEEEE' },
    unsafe: { title: 'This device is not safe to use', icon: 'warn', color: '#DC2626', tint: '#FDEEEE' },
  };
  const l = looks[state];

  useEffect(() => {
    if (state !== 'pinLocked' || left === null) return;
    const t = setInterval(() => setLeft((v) => (v === null ? v : Math.max(0, v - 1))), 1000);
    return () => clearInterval(t);
  }, [state, left === null]);

  useEffect(() => {
    if (state !== 'wipe') return;
    if (params.preview) { setWipe({ done: 2, total: 4, label: 'Secure key' }); return; }
    let alive = true;
    setBusy(true);
    void performWipe((done, total, label) => alive && setWipe({ done, total, label })).then(() => nav.reset({ index: 0, routes: [{ name: 'S-02' }] }));
    return () => { alive = false; };
  }, [state, nav]);

  const v = d.versionInfo;
  const limit = d.settings?.offlineLimitHours;
  const who = params.who ?? 'this person';
  const attempts = params.attempts ?? 0;
  const text = ((): { body: string; label: string; fact: string; factColor: string; sub: string; bar: number | null } => {
    switch (state) {
      case 'pinLocked':
        return params.adminLocked
          ? { body: `${who}’s account is locked by an administrator. Sign-in is paused on this handheld.`, label: 'Locked by', fact: 'Your administrator', factColor: '#A61B1B', sub: 'Ask your admin to unlock you in Users & Roles.', bar: null }
          : { body: `${WORDS[attempts] ?? attempts} wrong PINs for ${who}. Sign-in is paused on this handheld.`, label: 'Try again in', fact: left === null ? 'Later' : left > 0 ? clock(left) : 'You can try again now', factColor: '#A61B1B', sub: 'Or ask your admin to reset your PIN in Users & Roles.', bar: null };
      case 'disabled':
        return { body: 'Nobody can sign in until an admin enables it again.', label: 'Disabled by your admin', fact: d.disabledReason || 'No reason was given', factColor: '#0B1B3F',
          sub: waiting > 0 ? `${waiting} scans waiting to sync are kept safely and upload when it is enabled.` : 'Nothing is waiting to sync.', bar: null };
      case 'offlineLimit':
        return { body: `You have worked offline for ${limit ? hoursLabel(limit) : 'too long'}. Sync before scanning again.`, label: 'Waiting to upload', fact: waiting > 0 ? `${waiting} scans` : 'Nothing waiting', factColor: '#8A4B00',
          sub: 'Everything is stored encrypted on this handheld until it syncs.', bar: null };
      case 'update':
        return { body: v?.minVersionName ? `Version ${Constants.expoConfig?.version} is no longer allowed. Install ${v.minVersionName} or later to continue.` : params.message ?? 'This version is no longer allowed. Install the current version to continue.',
          label: v?.offerName ? `Version ${v.offerName}${megabytes(v.offerBytes)}` : 'Required version', fact: v?.minVersionName ? `${v.minVersionName} or later` : 'The newest release', factColor: '#0B1B3F',
          sub: 'Your unsynced work is kept through the update.', bar: null };
      case 'wipe':
        return { body: 'Your admin removed this handheld. App data is being erased.', label: 'Erasing', fact: `${wipe.label || 'Starting'} · ${Math.round((wipe.done / wipe.total) * 100)}%`, factColor: '#A61B1B', sub: 'Please hand this handheld back to your admin.', bar: wipe.done / wipe.total };
      default:
        return { body: 'The safety check failed, so the app will not run here.', label: 'Safety check', fact: 'Failed', factColor: '#A61B1B', sub: 'Ask your admin for help.', bar: null };
    }
  })();

  const again = async () => {
    setBusy(true); setNote(null);
    const s = await refreshStatus();
    const facts = await currentFacts(false);
    const go = destination(facts, s.blocked);
    if (go.name === 'S-07') setNote(s.online ? 'Still blocked.' : 'Cannot reach the server.');
    else nav.reset({ index: 0, routes: [{ name: go.name, params: go.params }] });
    setBusy(false);
  };
  const wifi = () => { if (Platform.OS === 'android') void Linking.sendIntent('android.settings.WIFI_SETTINGS').catch(() => Linking.openSettings()); else void Linking.openSettings(); };

  return (
    <StartFrame>
      <View style={{ alignItems: 'center', gap: 12, paddingTop: 24 }}>
        <View style={{ width: 88, height: 88, borderRadius: 44, backgroundColor: l.tint, alignItems: 'center', justifyContent: 'center' }}><Icon name={l.icon} size={42} color={l.color} /></View>
        <AppText head weight={800} size={23} style={{ textAlign: 'center' }}>{l.title}</AppText>
        <AppText size={15} color={c.muted} style={{ textAlign: 'center', lineHeight: 22 }}>{text.body}</AppText>
      </View>
      <View style={{ padding: 14, borderRadius: 14, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E3E8F0', gap: 6 }}>
        <AppText size={12} weight={700} color="#6B7A95" style={{ textTransform: 'uppercase', letterSpacing: 0.5 }}>{text.label}</AppText>
        <AppText size={15} weight={700} color={text.factColor}>{text.fact}</AppText>
        <AppText size={13} color={c.muted} style={{ lineHeight: 18 }}>{text.sub}</AppText>
        {text.bar !== null ? <View style={{ height: 8, borderRadius: 4, backgroundColor: '#EEF1F6', marginTop: 4 }}><View style={{ width: `${Math.round(text.bar * 100)}%`, height: 8, borderRadius: 4, backgroundColor: l.color }} /></View> : null}
      </View>
      {note ? <AppText size={14} weight={600} color={c.dangerText} style={{ textAlign: 'center' }}>{note}</AppText> : null}
      <View style={{ flex: 1 }} />
      <View style={{ gap: 10 }}>
        {state === 'pinLocked' ? <Button label="Switch user" onPress={() => nav.reset({ index: 0, routes: [{ name: 'S-04' }] })} /> : null}
        {state === 'disabled' ? <Button label="Check again" busy={busy} onPress={again} /> : null}
        {state === 'offlineLimit' ? <Button label="Sync now" busy={busy} onPress={again} /> : null}
        {state === 'offlineLimit' ? <Button label="Open Wi-Fi settings" kind="secondary" tall={false} onPress={wifi} /> : null}
        {state === 'update' ? <Button label="Check again" color={l.color} busy={busy} onPress={again} /> : null}
      </View>
    </StartFrame>
  );
}
