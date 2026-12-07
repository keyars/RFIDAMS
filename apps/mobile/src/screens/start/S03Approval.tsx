import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { DeviceKey } from '../../../modules/device-key';
import { KEY_ALIAS } from '../../api/protocol';
import { ApiError } from '../../api/client';
import { enrolStatus } from '../../api/handheld';
import { useDevice } from '../../device/deviceStore';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Icon } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { StartFrame } from './StartFrame';

/** S-03: waits for an admin to approve; updates by itself. */
export function S03Approval() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const d = useDevice();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const check = useCallback(async () => {
    const { server, deviceId } = useDevice.getState();
    if (!server || !deviceId) return;
    setBusy(true);
    try {
      const s = await enrolStatus({ server, deviceId });
      await useDevice.getState().update({ deviceName: s.name, branchName: s.branch, status: s.status });
      setMessage(null);
      if (s.status === 'active') nav.reset({ index: 0, routes: [{ name: 'S-04' }] });
      else if (s.status === 'disabled' || s.status === 'wiped') nav.reset({ index: 0, routes: [{ name: 'S-07', params: { state: 'disabled' } }] });
    } catch (e) { setMessage(e instanceof ApiError ? e.message : 'Could not check.'); } finally { setBusy(false); }
  }, [nav]);

  useEffect(() => { void check(); const t = setInterval(check, 5000); return () => clearInterval(t); }, [check]);

  const another = async () => {
    await DeviceKey.remove(KEY_ALIAS).catch(() => {});
    await useDevice.getState().reset();
    nav.reset({ index: 0, routes: [{ name: 'S-02' }] });
  };
  const requested = d.requestedAt ? new Date(d.requestedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
  const rows: [string, string | null][] = [['Handheld', d.deviceName], ['ID', d.serial], ['Branch', d.branchName], ['Requested', requested]];

  return (
    <StartFrame>
      <AppText size={12} weight={700} color={c.primary}>STEP 2 OF 2</AppText>
      <View style={{ alignItems: 'center', gap: 12, paddingTop: 10 }}>
        <View style={{ width: 120, height: 120, borderRadius: 60, borderWidth: 12, borderColor: c.warningTint, borderTopColor: c.warning, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="clock" size={44} color={c.warningText} />
        </View>
        <AppText head weight={800} size={26}>Waiting for approval</AppText>
        <AppText size={15} color={c.muted} style={{ textAlign: 'center' }}>Ask your admin to approve this handheld in Devices › Enrolment. This screen updates by itself.</AppText>
      </View>
      <Card style={{ gap: 10 }}>
        {rows.filter(([, v]) => v).map(([k, v]) => (
          <View key={k} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 10 }}>
            <AppText size={15} color={c.muted}>{k}</AppText><AppText size={15} weight={700} style={{ flexShrink: 1, textAlign: 'right' }}>{v}</AppText>
          </View>
        ))}
      </Card>
      {message ? <AppText size={14} weight={600} color={c.dangerText}>{message}</AppText> : null}
      <View style={{ flex: 1 }} />
      <Button label="Check again" busy={busy} onPress={check} />
      <Button label="Use a different code" kind="secondary" onPress={another} />
    </StartFrame>
  );
}
