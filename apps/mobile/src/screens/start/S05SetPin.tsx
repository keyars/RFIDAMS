import { useState } from 'react';
import { View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ApiError } from '../../api/client';
import { changePin } from '../../api/handheld';
import { useDevice } from '../../device/deviceStore';
import { PIN_LENGTH, pinRules } from '../../launch/route';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Icon } from '../../ui/Icon';
import { PinPad } from '../../ui/PinPad';
import { useTheme } from '../../theme/ThemeProvider';
import { StartFrame } from './StartFrame';

/** S-05: create your own PIN after an admin set or reset it. */
export function S05SetPin() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const current: string | undefined = (useRoute().params as any)?.current;
  const d = useDevice();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const r = pinRules(pin);

  const save = async () => {
    if (!d.server || !d.deviceId || !d.token || !current) { setError('Sign in again to change your PIN.'); return; }
    setBusy(true); setError(null);
    try {
      await changePin({ server: d.server, deviceId: d.deviceId }, d.token, current, pin);
      await useDevice.getState().update({ pinMustChange: false });
      nav.reset({ index: 0, routes: [{ name: 'S-06' }] });
    } catch (e) { setError(e instanceof ApiError || e instanceof Error ? e.message : 'The PIN could not be saved.'); } finally { setBusy(false); }
  };

  const rule = (ok: boolean, text: string) => (
    <View key={text} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: ok ? c.success : c.faint, alignItems: 'center', justifyContent: 'center' }}>{ok ? <Icon name="check" size={13} color="#FFFFFF" /> : null}</View>
      <AppText size={14}>{text}</AppText>
    </View>
  );
  return (
    <StartFrame>
      <AppText head weight={800} size={26}>Create your PIN</AppText>
      <AppText size={14} color={c.muted}>{d.user?.name} · you’ll use this PIN on any approved handheld</AppText>
      <PinPad pin={pin} length={PIN_LENGTH} disabled={busy} onChange={(p) => { setPin(p); setError(null); }} />
      <Card style={{ gap: 8 }}>
        {rule(r.length, `Exactly ${PIN_LENGTH} digits`)}
        {rule(r.notSame, 'Not all the same digit (111111)')}
        {rule(r.notRun, 'Not a run (123456 or 654321)')}
      </Card>
      {error ? <AppText size={14} weight={600} color={c.dangerText}>{error}</AppText> : null}
      <View style={{ flex: 1 }} />
      <Button label={r.ok ? 'Save PIN' : `Enter ${PIN_LENGTH} digits that follow the rules`} busy={busy} disabled={!r.ok} onPress={save} />
    </StartFrame>
  );
}
