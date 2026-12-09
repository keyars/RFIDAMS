import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import Constants from 'expo-constants';
import { useNavigation } from '@react-navigation/native';
import { DeviceKey } from '../../../modules/device-key';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { StartFrame } from './StartFrame';
import { AdeebLogoLockup, CoreNinePartnerBadge } from '../../components/AdeebBrand';
import { useDevice } from '../../device/deviceStore';
import { reader } from '../../reader';
import { initialsOf } from '../../device/names';
import { useShell } from '../../state/shellStore';
import { currentFacts, destination, refreshStatus, type Go } from '../../launch/actions';

type Check = { name: string; detail: string; state: 'wait' | 'ok' | 'warn' | 'fail' };

/** S-01: the device check, then on to the right screen. */
export function S01Splash() {
  const nav = useNavigation<any>();
  const [checks, setChecks] = useState<Check[]>([
    { name: 'Device is safe', detail: 'Checking…', state: 'wait' },
    { name: 'Scanner found', detail: 'Checking…', state: 'wait' },
    { name: 'Secure storage ready', detail: 'Checking…', state: 'wait' },
    { name: 'Checking for updates', detail: 'Skipped when offline', state: 'wait' },
  ]);
  const next = useRef<Go | null>(null);
  const [done, setDone] = useState(false);
  const set = (i: number, c: Partial<Check>) => setChecks((all) => all.map((x, j) => (j === i ? { ...x, ...c } : x)));

  useEffect(() => {
    let alive = true;
    (async () => {
      const integrity = await DeviceKey.integrity().catch(() => null);
      const unsafe = !__DEV__ && (!integrity || integrity.rooted || integrity.debuggable);
      if (!alive) return;
      set(0, unsafe ? { state: 'fail', detail: 'This device did not pass the safety check' } : { state: 'ok', detail: integrity ? `${integrity.osVersion}${__DEV__ ? ' · development build' : ' · not rooted'}` : 'Development build' });
      set(1, reader.integrated ? { state: 'ok', detail: 'Chainway reader found' } : { state: 'warn', detail: 'No scanner integrated · scanning is off' });
      await useDevice.getState().load();
      set(2, { state: 'ok', detail: 'Encrypted key store ready' });
      { const dv = useDevice.getState(); useShell.getState().patch({ branchName: dv.workingBranch?.name ?? null, userInitials: dv.user ? initialsOf(dv.user.name) : null }); }
      const status = unsafe ? { online: true } : await refreshStatus();
      set(3, 'blocked' in status && status.blocked === 'update' ? { state: 'fail', detail: 'An update is required' } : { state: status.online ? 'ok' : 'warn', detail: status.online ? 'Up to date' : 'Offline · skipped' });
      const facts = await currentFacts(unsafe);
      next.current = destination(facts, 'blocked' in status ? status.blocked : undefined);
      if (status && 'blocked' in status && status.blocked) next.current = { name: 'S-07', params: { state: status.blocked } };
      if (alive) setDone(true);
    })();
    return () => { alive = false; };
  }, []);

  const go = () => { if (next.current) nav.reset({ index: 0, routes: [{ name: next.current.name, params: next.current.params }] }); };
  const allPass = done && checks.every((c) => c.state === 'ok' || c.state === 'warn');
  useEffect(() => { if (allPass) { const t = setTimeout(go, 900); return () => clearTimeout(t); } }, [allPass]);

  return (
    <StartFrame dark>
      <AdeebLogoLockup variant="dark" centered style={{ paddingTop: 8 }} />
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, paddingTop: 16 }}>
        <View style={{ width: 88, height: 88, borderRadius: 24, backgroundColor: '#006A71', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="reader" size={40} color="#FFFFFF" />
        </View>
        <AppText head weight={800} size={26} color="#FFFFFF" style={{ textAlign: 'center' }}>RFID Asset{'\n'}Management</AppText>
        <AppText size={14} color="#A7D3D6">Handheld app · version {Constants.expoConfig?.version}</AppText>
      </View>
      <View style={{ backgroundColor: '#004247', borderRadius: 16, padding: 16, gap: 12 }}>
        {checks.map((c) => (
          <View key={c.name} style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: c.state === 'ok' ? '#16A34A' : c.state === 'warn' ? '#CA8A04' : c.state === 'fail' ? '#DC2626' : '#006A71' }}>
              <Icon name={c.state === 'ok' ? 'check' : c.state === 'fail' || c.state === 'warn' ? 'warn' : 'clock'} size={18} color="#FFFFFF" />
            </View>
            <View style={{ flex: 1 }}>
              <AppText size={16} weight={700} color="#FFFFFF">{c.name}</AppText>
              <AppText size={13} color="#A7D3D6">{c.detail}</AppText>
            </View>
          </View>
        ))}
      </View>
      <Button label="Continue" kind="secondary" onPress={go} disabled={!done} />
      <AppText size={13} color="#A7D3D6" style={{ textAlign: 'center' }}>Moves on by itself when all checks pass</AppText>
      <CoreNinePartnerBadge variant="dark" style={{ marginTop: 6 }} />
    </StartFrame>
  );
}
