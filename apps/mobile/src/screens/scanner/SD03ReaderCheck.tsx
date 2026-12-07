import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { reader, requireScanner } from '../../reader';
import { useScannerPrefs } from '../../reader/settings';
import type { ReaderDiagnostics, TagRead } from '../../reader/types';
import { useReaderStatus } from '../../reader/useReaderStatus';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { SectionLabel } from '../../ui/SectionLabel';

type SeenTag = { epc: string; rssi: number | null; count: number; lastAt: number };

function rssiPercent(rssi: number | null): number {
  if (rssi === null) return 0;
  return Math.max(5, Math.min(100, Math.round(((rssi + 90) / 55) * 100)));
}

export function SD03ReaderCheck() {
  const { c } = useTheme();
  const status = useReaderStatus();
  const { triggerMode, powerDbm } = useScannerPrefs();

  const [diag, setDiag] = useState<ReaderDiagnostics | null>(null);
  const [reading, setReading] = useState(false);
  const [tags, setTags] = useState<SeenTag[]>([]);
  const [totalReads, setTotalReads] = useState(0);
  const [qrBusy, setQrBusy] = useState(false);
  const [qrResult, setQrResult] = useState<{ value: string; at: string } | null>(null);
  const [beepResult, setBeepResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const readingRef = useRef(false);
  const claimedRef = useRef(false);

  const loadDiag = useCallback(async () => {
    if (!reader.integrated || !reader.getDiagnostics) return;
    try { setDiag(await reader.getDiagnostics()); } catch { /* ignore */ }
  }, []);

  const stopUhf = useCallback(async () => {
    readingRef.current = false;
    setReading(false);
    await reader.stopInventory().catch(() => {});
  }, []);

  const startUhf = useCallback(async () => {
    if (!requireScanner()) return;
    setError(null);
    try {
      if (!claimedRef.current) {
        const ok = await reader.claim('reader-check');
        if (!ok) { setError('Scanner is busy with another screen.'); return; }
        claimedRef.current = true;
      }
      await reader.setPower(powerDbm).catch(() => {});
      await reader.startInventory();
      readingRef.current = true;
      setReading(true);
    } catch (e) {
      readingRef.current = false;
      setReading(false);
      setError(e instanceof Error ? e.message : 'Could not start UHF test.');
    }
  }, [powerDbm]);

  useEffect(() => {
    void loadDiag();
    if (!reader.integrated) return;
    let alive = true;
    void reader.claim('reader-check').then((ok) => { if (alive) claimedRef.current = ok; });

    const offTags = reader.onTags((batch: TagRead[]) => {
      setTotalReads((n) => n + batch.reduce((s, r) => s + r.count, 0));
      setTags((prev) => {
        const map = new Map(prev.map((t) => [t.epc, t]));
        for (const r of batch) {
          const cur = map.get(r.epc);
          map.set(r.epc, {
            epc: r.epc,
            rssi: r.rssi ?? cur?.rssi ?? null,
            count: (cur?.count ?? 0) + r.count,
            lastAt: r.at,
          });
        }
        return Array.from(map.values()).sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
      });
    });

    const offTrigger = reader.onTrigger((ev) => {
      if (triggerMode === 'hold') {
        if (ev.pressed && !readingRef.current) void startUhf();
        else if (!ev.pressed && readingRef.current) void stopUhf();
      } else if (ev.pressed) {
        if (readingRef.current) void stopUhf();
        else void startUhf();
      }
    });

    const offProblem = reader.onProblem((p) => { setError(p.message); });

    return () => {
      alive = false;
      offTags();
      offTrigger();
      offProblem();
      readingRef.current = false;
      claimedRef.current = false;
      void reader.stopInventory().catch(() => {});
      void reader.release('reader-check').catch(() => {});
    };
  }, [loadDiag, triggerMode, startUhf, stopUhf]);

  const onClear = useCallback(async () => {
    setTags([]);
    setTotalReads(0);
    await reader.clearCache?.().catch(() => {});
  }, []);

  const onTestQr = useCallback(async () => {
    if (!requireScanner() || qrBusy) return;
    setError(null);
    await stopUhf();
    setQrBusy(true);
    try {
      if (!claimedRef.current) {
        const ok = await reader.claim('reader-check');
        if (!ok) { setError('Scanner is busy.'); return; }
        claimedRef.current = true;
      }
      const val = await reader.scanBarcode?.(6000);
      if (val) {
        setQrResult({ value: val, at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) });
      } else {
        Alert.alert('No barcode / QR read', 'Point the red laser at a barcode or QR code and try again.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'QR test failed.');
    } finally {
      setQrBusy(false);
    }
  }, [qrBusy, stopUhf]);

  const onTestBeep = useCallback(async () => {
    const ok = await reader.playBeep?.();
    setBeepResult(ok ? 'Beep played' : 'No audio (check volume or non-scanner device)');
  }, []);

  return (
    <ScreenFrame routeId="SD-03" frame="inner" title="Reader check" sub="Live hardware test bench">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}>
        {!reader.integrated ? (
          <Card>
            <EmptyState
              title="No scanner integrated"
              hint="This device does not have a built-in Chainway RFID or 2D imager module."
            />
          </Card>
        ) : null}

        {error ? (
          <Card style={{ backgroundColor: c.dangerTint }}>
            <AppText size={13} weight={700} color={c.dangerText}>{error}</AppText>
          </Card>
        ) : null}

        {/* Hardware Health Checklist */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Hardware status</SectionLabel>
          <Card style={{ padding: 12, gap: 8 }}>
            {[
              { label: 'UHF RFID Module', ok: status.connected, detail: status.connected ? `Connected (${powerDbm} dBm)` : 'Disconnected' },
              { label: '2D Optical Imager', ok: !!diag?.opticalAvailable, detail: diag?.opticalAvailable ? 'Chainway scanner service ready' : (diag?.opticalUnavailableReason || 'Not detected') },
              { label: 'Battery', ok: status.batteryPct === null || status.batteryPct >= 15, detail: status.batteryPct !== null ? `${Math.round(status.batteryPct)}%` : 'Unknown' },
            ].map((row, idx, arr) => (
              <View
                key={row.label}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  paddingBottom: idx === arr.length - 1 ? 0 : 8,
                  borderBottomWidth: idx === arr.length - 1 ? 0 : 1,
                  borderBottomColor: c.line,
                }}
              >
                <View style={{ flex: 1 }}>
                  <AppText size={14} weight={700}>{row.label}</AppText>
                  <AppText size={12} color={c.muted}>{row.detail}</AppText>
                </View>
                <Chip label={row.ok ? 'OK' : 'Check'} tone={row.ok ? 'success' : 'danger'} />
              </View>
            ))}
          </Card>
        </View>

        {/* Live UHF RFID Test */}
        <View style={{ gap: 8 }}>
          <SectionLabel>{`Live UHF RFID test (${tags.length} unique · ${totalReads} reads)`}</SectionLabel>
          <Card style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Button
                  label={reading ? 'Stop UHF test' : 'Start UHF test'}
                  kind={reading ? 'danger' : 'primary'}
                  onPress={() => { if (reading) void stopUhf(); else void startUhf(); }}
                  disabled={!reader.integrated}
                  tall={false}
                />
              </View>
              <Button label="Clear" kind="secondary" onPress={() => { void onClear(); }} disabled={tags.length === 0} tall={false} />
            </View>
            <AppText size={12} color={c.muted}>
              You can also pull the pistol trigger ({triggerMode === 'hold' ? 'hold to read' : 'press to toggle'}).
            </AppText>

            {tags.length === 0 ? (
              <EmptyState title="No tags detected yet" hint="Tap Start UHF test or pull the trigger near an RFID tag." />
            ) : (
              <View style={{ gap: 8 }}>
                {tags.slice(0, 20).map((t) => {
                  const pct = rssiPercent(t.rssi);
                  return (
                    <View key={t.epc} style={{ backgroundColor: c.bg, borderRadius: 10, padding: 10, gap: 6 }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <AppText size={13} weight={700} style={{ flex: 1 }} numberOfLines={1}>{t.epc}</AppText>
                        <Chip label={t.rssi !== null ? `${Math.round(t.rssi)} dBm` : '—'} tone={pct >= 65 ? 'success' : pct >= 35 ? 'warning' : 'neutral'} />
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: c.line, overflow: 'hidden' }}>
                          <View style={{ width: `${pct}%`, height: '100%', backgroundColor: pct >= 65 ? c.success : pct >= 35 ? c.warning : c.primary }} />
                        </View>
                        <AppText size={12} color={c.muted}>{t.count}×</AppText>
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </Card>
        </View>

        {/* Live 2D Barcode / QR Test */}
        <View style={{ gap: 8 }}>
          <SectionLabel>2D Barcode / QR test</SectionLabel>
          <Card style={{ gap: 10 }}>
            <Button
              label={qrBusy ? 'Aim laser at barcode / QR…' : 'Test QR / Barcode scan'}
              kind="secondary"
              onPress={() => { void onTestQr(); }}
              busy={qrBusy}
              disabled={!reader.integrated || qrBusy}
              tall={false}
            />
            {qrResult ? (
              <View style={{ backgroundColor: c.successTint, borderRadius: 10, padding: 10, gap: 2 }}>
                <AppText size={12} weight={700} color={c.successText}>Decoded at {qrResult.at}</AppText>
                <AppText size={14} weight={700} color={c.text}>{qrResult.value}</AppText>
              </View>
            ) : null}
          </Card>
        </View>

        {/* Sound Check */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Audio feedback</SectionLabel>
          <Card style={{ gap: 8 }}>
            <Button label="Play test beep" kind="secondary" onPress={() => { void onTestBeep(); }} disabled={!reader.integrated} tall={false} />
            {beepResult ? <AppText size={13} color={c.muted}>{beepResult}</AppText> : null}
          </Card>
        </View>
      </ScrollView>
    </ScreenFrame>
  );
}
