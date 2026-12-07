import { useCallback, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { reader } from '../../reader';
import { useScannerPrefs } from '../../reader/settings';
import type { ReaderDiagnostics } from '../../reader/types';
import { useReaderStatus } from '../../reader/useReaderStatus';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { SectionLabel } from '../../ui/SectionLabel';

type ActionNote = { ok: boolean; text: string } | null;

export function SD05Troubleshoot() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const status = useReaderStatus();
  const { powerDbm } = useScannerPrefs();

  const [diag, setDiag] = useState<ReaderDiagnostics | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<ActionNote>(null);

  const refreshDiag = useCallback(async () => {
    if (!reader.integrated || !reader.getDiagnostics) return;
    try { setDiag(await reader.getDiagnostics()); } catch { /* ignore */ }
  }, []);

  useFocusEffect(useCallback(() => { void refreshDiag(); }, [refreshDiag]));

  const runAction = useCallback(async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    setNote(null);
    try {
      const msg = await fn();
      setNote({ ok: true, text: msg });
      await refreshDiag();
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : 'Action failed.' });
    } finally {
      setBusy(null);
    }
  }, [refreshDiag]);

  const issueBanner = !reader.integrated
    ? { title: 'No scanner hardware detected', body: 'This device does not expose the Chainway RfidHalModule. Scanning requires a Chainway C72/C66 handheld.', tone: 'neutral' as const }
    : status.overheated
      ? { title: 'Reader is too hot', body: 'Pause scanning for 2–3 minutes and lower RF power to 20 dBm or less. Scanning resumes automatically once cool.', tone: 'warning' as const }
      : !status.connected
        ? { title: 'UHF reader disconnected', body: 'Tap "Reconnect UHF reader" below. If it still fails, close any other RFID demo app and restart the handheld.', tone: 'danger' as const }
        : status.batteryPct !== null && status.batteryPct < 15
          ? { title: 'Battery critically low', body: 'Charge the handheld above 15% for reliable UHF RFID range.', tone: 'danger' as const }
          : { title: 'Scanner looks healthy', body: 'UHF hardware is connected. Use the recovery actions below if tags or QR codes are not responding.', tone: 'success' as const };

  return (
    <ScreenFrame routeId="SD-05" frame="inner" title="Troubleshoot scanner" sub="Recovery & live diagnostics">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}>
        {/* Status diagnosis */}
        <Card style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <AppText size={17} weight={800} head>{issueBanner.title}</AppText>
            <Chip
              label={issueBanner.tone === 'success' ? 'Healthy' : issueBanner.tone === 'danger' ? 'Action needed' : 'Info'}
              tone={issueBanner.tone}
            />
          </View>
          <AppText size={14} color={c.muted}>{issueBanner.body}</AppText>
        </Card>

        {note ? (
          <Card style={{ backgroundColor: note.ok ? c.successTint : c.dangerTint }}>
            <AppText size={14} weight={700} color={note.ok ? c.successText : c.dangerText}>{note.text}</AppText>
          </Card>
        ) : null}

        {/* Guided Recovery Actions */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Recovery actions</SectionLabel>
          <Card style={{ gap: 10 }}>
            <Button
              label="1. Reconnect UHF reader"
              onPress={() => {
                void runAction('reconnect', async () => {
                  await reader.reconnect();
                  await reader.setPower(powerDbm).catch(() => {});
                  return `Reconnected UHF reader and applied ${powerDbm} dBm.`;
                });
              }}
              busy={busy === 'reconnect'}
              disabled={!reader.integrated || busy !== null}
              tall={false}
            />
            <Button
              label="2. Reset mode to UHF RFID"
              kind="secondary"
              onPress={() => {
                void runAction('resetMode', async () => {
                  await reader.resetToRfid?.();
                  return 'Stopped active scan and restored reader mode to UHF RFID.';
                });
              }}
              busy={busy === 'resetMode'}
              disabled={!reader.integrated || busy !== null}
              tall={false}
            />
            <Button
              label="3. Clear hardware tag cache"
              kind="secondary"
              onPress={() => {
                void runAction('clearCache', async () => {
                  await reader.clearCache?.();
                  return 'Cleared native hardware EPC cache.';
                });
              }}
              busy={busy === 'clearCache'}
              disabled={!reader.integrated || busy !== null}
              tall={false}
            />
            <Button
              label="4. Test 2D Barcode / QR imager"
              kind="secondary"
              onPress={() => {
                void runAction('qrTest', async () => {
                  const ok = await reader.claim('troubleshoot-qr');
                  if (!ok) throw new Error('Scanner is currently owned by another screen.');
                  try {
                    const val = await reader.scanBarcode?.(5000);
                    if (!val) throw new Error('No barcode/QR decoded within 5s. Ensure Chainway Scanner service is enabled.');
                    return `2D imager OK — decoded: ${val}`;
                  } finally {
                    await reader.release('troubleshoot-qr').catch(() => {});
                  }
                });
              }}
              busy={busy === 'qrTest'}
              disabled={!reader.integrated || busy !== null}
              tall={false}
            />
            <Button
              label="5. Open full Reader check"
              kind="tealSoft"
              onPress={() => nav.navigate('SD-03')}
              disabled={!reader.integrated}
              tall={false}
            />
          </Card>
        </View>

        {/* Raw Live Diagnostics */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Live hardware diagnostics</SectionLabel>
          <Card style={{ padding: 12, gap: 8 }}>
            {[
              { k: 'Driver', v: diag?.vendor ?? (reader.integrated ? 'CHAINWAY_C72' : 'NONE') },
              { k: 'Model', v: diag ? `${diag.manufacturer} ${diag.model}` : (status.modelLabel ?? 'Unknown') },
              { k: 'Android API', v: diag?.androidApi != null ? String(diag.androidApi) : '—' },
              { k: 'Connected', v: (diag?.connected ?? status.connected) ? 'Yes' : 'No' },
              { k: 'Phase', v: diag?.phase ?? (status.connected ? 'IDLE' : 'DISCONNECTED') },
              { k: 'Reader mode', v: diag?.readerMode ?? 'RFID' },
              { k: 'Scan mode', v: diag?.scanMode ?? 'CONTINUOUS' },
              { k: '2D Optical service', v: diag?.opticalAvailable ? 'Installed' : 'Unavailable' },
              { k: 'Battery', v: status.batteryPct !== null ? `${Math.round(status.batteryPct)}%` : '—' },
            ].map((row, idx, arr) => (
              <View
                key={row.k}
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingBottom: idx === arr.length - 1 ? 0 : 8,
                  borderBottomWidth: idx === arr.length - 1 ? 0 : 1,
                  borderBottomColor: c.line,
                }}
              >
                <AppText size={13} color={c.muted}>{row.k}</AppText>
                <AppText size={13} weight={700}>{row.v}</AppText>
              </View>
            ))}
            <View style={{ paddingTop: 4 }}>
              <Button label="Refresh diagnostics" kind="secondary" onPress={() => { void refreshDiag(); }} disabled={!reader.integrated} tall={false} />
            </View>
          </Card>
        </View>
      </ScrollView>
    </ScreenFrame>
  );
}
