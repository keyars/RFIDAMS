import { useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { ApiError } from '../../api/client';
import { signIn } from '../../api/handheld';
import { useDevice } from '../../device/deviceStore';
import { reader, requireScanner } from '../../reader';
import { PIN_LENGTH } from '../../launch/route';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { CameraQrScannerModal } from '../../ui/CameraQrScannerModal';
import { Field } from '../../ui/Field';
import { PinPad } from '../../ui/PinPad';
import { useTheme } from '../../theme/ThemeProvider';
import { useShell } from '../../state/shellStore';
import { StartFrame } from './StartFrame';
import { AdeebLogoLockup, CoreNinePartnerBadge } from '../../components/AdeebBrand';
import { initialsOf } from '../../device/names';
import { devDefaults } from '../../device/devDefaults';

/** S-04: pick yourself (or type your sign-in name), then the PIN. */
export function S04SignIn() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const d = useDevice();
  const online = useShell((s) => s.online);
  const [loginId, setLoginId] = useState<string | null>(d.lastLoginId ?? d.recentUsers[0]?.loginId ?? null);
  const [typing, setTyping] = useState(d.recentUsers.length === 0);
  const dev = devDefaults();
  const [typed, setTyped] = useState(dev.login ?? '');
  const [pin, setPin] = useState(dev.pin ?? '');
  const [busy, setBusy] = useState(false);
  const [badgeCamOpen, setBadgeCamOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const who = typing ? typed.trim() : loginId;
  const person = d.recentUsers.find((u) => u.loginId === who);

  const submit = async (code: string) => {
    if (!who) { setError('Type your sign-in name first.'); return; }
    if (!d.server || !d.deviceId) { setError('This handheld is not set up. Start again from the beginning.'); return; }
    setBusy(true); setError(null);
    try {
      const r = await signIn({ server: d.server, deviceId: d.deviceId }, who, code);
      const recent = [{ loginId: who, name: r.user.name }, ...d.recentUsers.filter((u) => u.loginId !== who)].slice(0, 5);
      await useDevice.getState().update({ token: r.token, tokenExpiresAt: Date.now() + r.expiresInSeconds * 1000, user: r.user, pinMustChange: r.pinMustChange, settings: r.settings, recentUsers: recent, lastLoginId: who });
      useShell.getState().patch({ userInitials: initialsOf(r.user.name) });
      nav.reset({ index: 0, routes: [{ name: r.pinMustChange ? 'S-05' : 'S-06', params: r.pinMustChange ? { current: code } : undefined }] });
    } catch (e) {
      setPin('');
      if (e instanceof ApiError && (e.status === 429 || e.status === 423)) nav.reset({ index: 0, routes: [{ name: 'S-07', params: { state: 'pinLocked', message: e.message, who: person?.name ?? who, retryAfterSeconds: typeof e.extra.retryAfterSeconds === 'number' ? e.extra.retryAfterSeconds : undefined, attempts: typeof e.extra.attempts === 'number' ? e.extra.attempts : undefined, adminLocked: e.status === 423 } }] });
      else if (e instanceof ApiError && e.status === 426) nav.reset({ index: 0, routes: [{ name: 'S-07', params: { state: 'update', message: e.message } }] });
      else setError(e instanceof Error ? e.message : 'Sign-in failed.');
    } finally { setBusy(false); }
  };

  return (
    <StartFrame>
      <AdeebLogoLockup variant="light" style={{ marginBottom: 2 }} />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <AppText size={13} weight={600} color={c.muted}>{[d.deviceName, d.branchName].filter(Boolean).join(' · ')}</AppText>
        {!online ? <AppText size={13} weight={700} color={c.muted}>Offline</AppText> : null}
      </View>
      <AppText head weight={800} size={24}>Who’s signing in?</AppText>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {d.recentUsers.map((u) => {
          const on = !typing && loginId === u.loginId;
          return (
            <Pressable key={u.loginId} accessibilityRole="button" onPress={() => { setTyping(false); setLoginId(u.loginId); setPin(''); setError(null); }}
              style={{ minWidth: 76, minHeight: 76, borderRadius: 14, borderWidth: 2, borderColor: on ? c.primary : c.cardBorder, backgroundColor: on ? c.primaryTint : c.card, alignItems: 'center', justifyContent: 'center', gap: 4, padding: 6 }}>
              <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: '#0284C7', alignItems: 'center', justifyContent: 'center' }}><AppText size={13} weight={700} color="#FFFFFF">{initialsOf(u.name)}</AppText></View>
              <AppText size={13} weight={700} numberOfLines={1}>{u.name.split(' ')[0]}</AppText>
            </Pressable>
          );
        })}
        <Pressable accessibilityRole="button" onPress={() => { setTyping(true); setPin(''); }} style={{ minWidth: 76, minHeight: 76, borderRadius: 14, borderWidth: 2, borderStyle: 'dashed', borderColor: typing ? c.primary : c.warning, alignItems: 'center', justifyContent: 'center', padding: 6 }}>
          <AppText size={13} weight={700} color={c.warningText} style={{ textAlign: 'center' }}>Someone{'\n'}else</AppText>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => { if (!reader.integrated) setBadgeCamOpen(true); else requireScanner(); }} style={{ minWidth: 76, minHeight: 76, borderRadius: 14, borderWidth: 2, borderStyle: 'dashed', borderColor: c.warning, backgroundColor: c.warningTint, alignItems: 'center', justifyContent: 'center', padding: 6 }}>
          <AppText size={13} weight={700} color={c.warningText} style={{ textAlign: 'center' }}>Scan{'\n'}badge</AppText>
        </Pressable>
      </View>
      {typing ? <Field label="Your sign-in name" value={typed} onChangeText={setTyped} autoCapitalize="none" /> : null}
      <AppText size={15} weight={700} style={{ textAlign: 'center' }}>{who ? `PIN for ${person?.name.split(' ')[0] ?? who}` : 'Choose who is signing in'}</AppText>
      <PinPad pin={pin} length={PIN_LENGTH} disabled={!who || busy} onChange={(p) => { setPin(p); setError(null); }} />
      {error ? <AppText size={14} weight={600} color={c.dangerText} style={{ textAlign: 'center' }}>{error}</AppText> : null}
      <Button label={pin.length === PIN_LENGTH ? 'Sign in' : `Enter all ${PIN_LENGTH} digits`} busy={busy} disabled={pin.length !== PIN_LENGTH || !who} onPress={() => submit(pin)} />
      <Pressable accessibilityRole="button" onPress={() => Alert.alert('First time here?', 'Sign in with the PIN your admin gave you. You will then be asked to create your own PIN.')}>
        <AppText size={15} weight={700} color={c.primary} style={{ textAlign: 'center' }}>First time here? Set your PIN</AppText>
      </Pressable>
      <CoreNinePartnerBadge variant="light" style={{ marginTop: 10 }} />
      <CameraQrScannerModal
        visible={badgeCamOpen}
        title="Scan Employee Badge"
        subtitle="Point your camera at your staff badge QR or barcode"
        onClose={() => setBadgeCamOpen(false)}
        onScan={(val) => {
          setBadgeCamOpen(false);
          setTyping(true);
          setTyped(val.trim());
          setPin('');
          setError(null);
        }}
      />
    </StartFrame>
  );
}
