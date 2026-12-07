import { useState } from 'react';
import { View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { ApiError } from '../../api/client';
import { signIn } from '../../api/handheld';
import { useDevice } from '../../device/deviceStore';
import { PIN_LENGTH } from '../../launch/route';
import { initialsOf } from '../../device/names';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { PinPad } from '../../ui/PinPad';
import { StartFrame } from './StartFrame';

/** S-08: locked after idle. The trigger is off (nothing here listens to it) and the reader is freed by the lock hook. */
export function S08AutoLock() {
  const nav = useNavigation<any>();
  const d = useDevice();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = new Date();
  const minutes = d.settings?.autoLockMinutes;

  const unlock = async () => {
    if (!d.server || !d.deviceId || !d.lastLoginId) return;
    setBusy(true); setError(null);
    try {
      const r = await signIn({ server: d.server, deviceId: d.deviceId }, d.lastLoginId, pin);
      await useDevice.getState().update({ token: r.token, tokenExpiresAt: Date.now() + r.expiresInSeconds * 1000, user: r.user, settings: r.settings });
      nav.reset({ index: 0, routes: [{ name: 'Main' }] });
    } catch (e) {
      setPin('');
      setError(e instanceof ApiError && e.network ? 'Cannot reach the server. Offline unlock arrives with the local database.' : e instanceof Error ? e.message : 'Could not unlock.');
    } finally { setBusy(false); }
  };

  return (
    <StartFrame dark>
      <View style={{ alignItems: 'center', gap: 4 }}>
        <AppText head weight={800} size={44} color="#FFFFFF">{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</AppText>
        <AppText size={14} color="#A9B6D3">{now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}{minutes ? ` · locked after ${minutes} minutes idle` : ''}</AppText>
      </View>
      <View style={{ backgroundColor: '#12285A', borderRadius: 14, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: '#0284C7', alignItems: 'center', justifyContent: 'center' }}><AppText weight={700} color="#FFFFFF">{initialsOf(d.user?.name ?? '')}</AppText></View>
        <View>
          <AppText size={17} weight={700} color="#FFFFFF">{d.user?.name}</AppText>
          {d.workingBranch ? <AppText size={13} color="#A9B6D3">{d.workingBranch.name}</AppText> : null}
        </View>
      </View>
      <PinPad dark pin={pin} length={PIN_LENGTH} disabled={busy} onChange={setPin} />
      {error ? <AppText size={14} weight={600} color="#FECACA" style={{ textAlign: 'center' }}>{error}</AppText> : null}
      {pin.length === PIN_LENGTH
        ? <Button label="Unlock" busy={busy} onPress={unlock} />
        : (
          <View style={{ height: 56, borderRadius: 14, backgroundColor: '#13285A', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            <Icon name="warn" size={16} color="#FACC15" />
            <AppText size={14} weight={600} color="#A9B6D3">Trigger is off while locked</AppText>
          </View>
        )}
      <AppText size={14} weight={600} color="#C9D3E6" style={{ textAlign: 'center' }} onPress={() => { void useDevice.getState().signedOut().then(() => nav.reset({ index: 0, routes: [{ name: 'S-04' }] })); }}>Not you? Switch user</AppText>
    </StartFrame>
  );
}
