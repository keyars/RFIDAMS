import { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { heartbeat, type UpdateOffer } from '../../api/handheld';
import { downloadAndInstallRelease } from '../../api/otaUpdater';
import { useDevice } from '../../device/deviceStore';
import { deviceFacts } from '../../device/identity';
import { useOutbox } from '../../outbox/outbox';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useShell } from '../../state/shellStore';
import { formatBytes } from '../../sync/center';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { SectionLabel } from '../../ui/SectionLabel';
import { AdeebLogoLockup, CoreNinePartnerBadge } from '../../components/AdeebBrand';

export function MO04About() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const device = useDevice();
  const online = useShell((s) => s.online);
  const pendingUploads = useOutbox((s) => s.waiting + s.failed);

  const [facts, setFacts] = useState<{ serialNumber: string; model: string; appVersion: string; appVersionCode: number; osVersion: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [downloadPct, setDownloadPct] = useState<number | null>(null);

  useEffect(() => {
    void deviceFacts().then(setFacts).catch(() => {});
  }, []);

  const onCheckUpdates = useCallback(async () => {
    if (!online) { Alert.alert('You are offline', 'Connect to the server to check for app updates.'); return; }
    if (!device.server || !device.deviceId) return;
    setChecking(true);
    try {
      const f = facts ?? (await deviceFacts());
      const hb = await heartbeat(
        { server: device.server, deviceId: device.deviceId },
        {
          pendingUploads,
          appVersion: f.appVersion,
          appVersionCode: f.appVersionCode,
          osVersion: f.osVersion,
          network: 'wifi',
          settingsVersion: device.settings?.version ?? 1,
        },
      );
      const upd = hb.update as UpdateOffer | null | undefined;
      await device.update({
        lastContactAt: Date.now(),
        versionInfo: {
          minVersionName: hb.minVersionName ?? null,
          offerId: upd?.releaseId ?? null,
          offerName: upd?.versionName ?? null,
          offerBytes: upd?.sizeBytes ?? null,
          offerSha256: upd?.sha256 ?? null,
        },
      });
      if (upd?.versionName) {
        Alert.alert('Update available', `Version ${upd.versionName} (${upd.sizeBytes ? formatBytes(upd.sizeBytes) : 'ready'}) is available. Tap "Download & install" below to update.`);
      } else {
        Alert.alert('Up to date', `RFIDAMS Handheld ${f.appVersion} is up to date.`);
      }
    } catch (e) {
      Alert.alert('Could not check updates', e instanceof Error ? e.message : 'Try again.');
    } finally {
      setChecking(false);
    }
  }, [online, device, facts, pendingUploads]);

  const offer = device.versionInfo?.offerName;
  const offerId = device.versionInfo?.offerId;

  const onInstallUpdate = useCallback(async () => {
    if (!online) { Alert.alert('You are offline', 'Connect to Wi-Fi to download the update.'); return; }
    if (!device.server || !device.deviceId) return;
    let releaseId = offerId;
    let sha256 = device.versionInfo?.offerSha256 ?? null;
    setInstalling(true);
    setDownloadPct(0);
    try {
      if (!releaseId) {
        const f = facts ?? (await deviceFacts());
        const hb = await heartbeat(
          { server: device.server, deviceId: device.deviceId },
          { pendingUploads, appVersion: f.appVersion, appVersionCode: f.appVersionCode, osVersion: f.osVersion, network: 'wifi', settingsVersion: device.settings?.version ?? 1 },
        );
        const upd = hb.update as UpdateOffer | null | undefined;
        releaseId = upd?.releaseId ?? null;
        sha256 = upd?.sha256 ?? null;
      }
      if (!releaseId) {
        Alert.alert('No update ready', 'Tap "Check for updates" to refresh.');
        return;
      }
      await downloadAndInstallRelease(
        { server: device.server, deviceId: device.deviceId },
        { releaseId, sha256 },
        (p) => { if (p.progress >= 0) setDownloadPct(p.progress); },
      );
    } catch (e) {
      Alert.alert('Update could not start', e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setInstalling(false);
      setDownloadPct(null);
    }
  }, [online, device, offerId, facts, pendingUploads]);

  return (
    <ScreenFrame routeId="MO-04" frame="inner" title="About" sub={device.deviceName ?? 'RFIDAMS Handheld'}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}>
        {/* Adeeb Group Brand Header */}
        <Card style={{ paddingVertical: 16, alignItems: 'center' }}>
          <AdeebLogoLockup variant="light" centered />
        </Card>

        {/* App Version & Update Card */}
        <Card style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <View>
              <AppText size={18} weight={800} head>RFIDAMS Handheld</AppText>
              <AppText size={13} color={c.muted}>
                Version {facts?.appVersion ?? '—'} (build {facts?.appVersionCode ?? '—'})
              </AppText>
            </View>
            <Chip label={offer ? `Update ${offer}` : 'Up to date'} tone={offer ? 'primary' : 'success'} />
          </View>
          {offer ? (
            <>
              <AppText size={13} color={c.primary}>
                Release {offer}{device.versionInfo?.offerBytes ? ` (${formatBytes(device.versionInfo.offerBytes)})` : ''} is ready to install.
              </AppText>
              <Button
                label={installing ? (downloadPct !== null ? `Downloading… ${downloadPct}%` : 'Preparing installer…') : `Download & install ${offer}`}
                kind="primary"
                onPress={() => { void onInstallUpdate(); }}
                busy={installing}
                disabled={!online || installing || checking}
                tall={false}
              />
            </>
          ) : null}
          <Button
            label={checking ? 'Checking…' : 'Check for updates'}
            kind="secondary"
            onPress={() => { void onCheckUpdates(); }}
            busy={checking}
            disabled={!online || checking || installing}
            tall={false}
          />
        </Card>

        {/* Device & Server Identity */}
        <View style={{ gap: 8 }}>
          <SectionLabel>This handheld</SectionLabel>
          <Card style={{ padding: 12, gap: 8 }}>
            {[
              { k: 'Handheld name', v: device.deviceName ?? '—' },
              { k: 'Model', v: facts?.model ?? '—' },
              { k: 'Serial number', v: device.serial ?? facts?.serialNumber ?? '—' },
              { k: 'OS', v: facts?.osVersion ?? '—' },
              { k: 'Device ID', v: device.deviceId ? `${device.deviceId.slice(0, 8)}…` : '—' },
              { k: 'Server', v: device.server ?? '—' },
              { k: 'Last server contact', v: device.lastContactAt ? new Date(device.lastContactAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Never' },
            ].map((row, idx, arr) => (
              <View
                key={row.k}
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  paddingBottom: idx === arr.length - 1 ? 0 : 8,
                  borderBottomWidth: idx === arr.length - 1 ? 0 : 1,
                  borderBottomColor: c.line,
                }}
              >
                <AppText size={13} color={c.muted}>{row.k}</AppText>
                <AppText size={13} weight={700} style={{ flexShrink: 1, textAlign: 'right' }} numberOfLines={1}>{row.v}</AppText>
              </View>
            ))}
          </Card>
        </View>

        <Button label="Hardware diagnostics (Troubleshoot)" kind="secondary" onPress={() => nav.navigate('SD-05')} tall={false} />

        {/* Technology Partner & Copyright */}
        <Card style={{ alignItems: 'center', gap: 10, paddingVertical: 16 }}>
          <CoreNinePartnerBadge variant="light" />
          <AppText size={12} color={c.muted} style={{ textAlign: 'center' }}>
            © {new Date().getFullYear()} Adeeb Group (Member of Sultan Bin Rashed Group)
          </AppText>
        </Card>
      </ScrollView>
    </ScreenFrame>
  );
}
