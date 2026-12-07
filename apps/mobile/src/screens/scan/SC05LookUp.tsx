import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import {
  classifyLookupOutcome,
  formatEpc,
  recordLookupSighting,
  resolveBarcodeOrText,
  resolveScannedTags,
  type LookupCandidate,
} from '../../lookup/resolve';
import { reader, requireScanner } from '../../reader';
import { useScannerPrefs } from '../../reader/settings';
import type { TagRead } from '../../reader/types';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { body } from '../../theme/fonts';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { Icon } from '../../ui/Icon';
import { SectionLabel } from '../../ui/SectionLabel';
import { Switch } from '../../ui/Switch';

type RecentEntry = { key: string; title: string; sub: string; route: 'I-08' | 'I-03' | 'SC-07'; params: object };

export function SC05LookUp() {
  const { c, scale } = useTheme();
  const nav = useNavigation<any>();
  const routeParams = (useRoute().params ?? {}) as { lowPower?: boolean };
  const savedPower = useScannerPrefs((s) => s.powerDbm);

  const [nearMode, setNearMode] = useState(routeParams.lowPower ?? true);
  const [scanning, setScanning] = useState(false);
  const [qrBusy, setQrBusy] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [liveCount, setLiveCount] = useState(0);
  const [manualText, setManualText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [recent, setRecent] = useState<RecentEntry[]>([]);

  const burstRef = useRef<TagRead[]>([]);
  const scanningRef = useRef(false);
  const claimedRef = useRef(false);
  const autoStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const addRecent = useCallback((entry: RecentEntry) => {
    setRecent((prev) => [entry, ...prev.filter((r) => r.key !== entry.key)].slice(0, 6));
  }, []);

  const openCandidate = useCallback((cand: LookupCandidate) => {
    if (cand.kind === 'asset') {
      void recordLookupSighting(cand.epc, cand.rssi);
      addRecent({ key: `a:${cand.assetId}`, title: `${cand.code} · ${cand.name}`, sub: cand.locationPath ?? 'Asset', route: 'I-08', params: { id: cand.assetId } });
      nav.navigate('I-08', { id: cand.assetId });
    } else if (cand.kind === 'remote_asset') {
      void recordLookupSighting(cand.epc, cand.rssi);
      addRecent({ key: `a:${cand.assetId}`, title: `${cand.code} · ${cand.name}`, sub: cand.place ?? 'On server', route: 'I-08', params: { id: cand.assetId, remote: true } });
      nav.navigate('I-08', { id: cand.assetId, remote: true });
    } else if (cand.kind === 'location') {
      addRecent({ key: `l:${cand.locationId}`, title: cand.name, sub: cand.path, route: 'I-03', params: { id: cand.locationId } });
      nav.navigate('I-03', { id: cand.locationId });
    } else {
      addRecent({ key: `u:${cand.epc}`, title: formatEpc(cand.epc), sub: 'Unknown tag', route: 'SC-07', params: { epc: cand.epc, rssi: cand.rssi } });
      nav.navigate('SC-07', { epc: cand.epc, rssi: cand.rssi });
    }
  }, [addRecent, nav]);

  const finishBurst = useCallback(async () => {
    if (autoStopTimer.current) { clearTimeout(autoStopTimer.current); autoStopTimer.current = null; }
    if (!scanningRef.current) return;
    scanningRef.current = false;
    setScanning(false);
    await reader.stopInventory().catch(() => {});
    const reads = [...burstRef.current];
    burstRef.current = [];
    setLiveCount(0);
    if (reads.length === 0) {
      setError('No tag answered. Hold the handheld closer to the tag and try again.');
      return;
    }
    setResolving(true);
    try {
      const db = await openDb();
      const candidates = await resolveScannedTags(db, reads);
      const outcome = classifyLookupOutcome(candidates);
      if (outcome.action === 'empty') {
        setError('No tag answered. Try again.');
      } else if (outcome.action === 'single') {
        openCandidate(outcome.candidate);
      } else {
        nav.navigate('SC-06', { candidates });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Lookup failed.');
    } finally {
      setResolving(false);
    }
  }, [nav, openCandidate]);

  const startBurst = useCallback(async () => {
    if (!requireScanner() || scanningRef.current || qrBusy || resolving) return;
    setError(null);
    burstRef.current = [];
    setLiveCount(0);
    try {
      if (!claimedRef.current) {
        const ok = await reader.claim('lookup');
        if (!ok) { setError('Scanner is busy with another screen.'); return; }
        claimedRef.current = true;
      }
      const targetDbm = nearMode ? (routeParams.lowPower ? 10 : 12) : savedPower;
      await reader.setPower(targetDbm).catch(() => {});
      await reader.startInventory();
      scanningRef.current = true;
      setScanning(true);
      autoStopTimer.current = setTimeout(() => { void finishBurst(); }, 2500);
    } catch (e) {
      scanningRef.current = false;
      setScanning(false);
      setError(e instanceof Error ? e.message : 'Could not start RFID scan.');
    }
  }, [qrBusy, resolving, nearMode, routeParams.lowPower, savedPower, finishBurst]);

  // Claim reader while screen is focused; restore user's saved RF power on blur/unmount
  useFocusEffect(
    useCallback(() => {
      if (routeParams.lowPower) setNearMode(true);
      if (!reader.integrated) return undefined;
      let alive = true;
      void reader.claim('lookup').then((ok) => { if (alive) claimedRef.current = ok; });

      const offTags = reader.onTags((batch: TagRead[]) => {
        if (!scanningRef.current) return;
        burstRef.current.push(...batch);
        const uniq = new Set(burstRef.current.map((b) => b.epc.toUpperCase())).size;
        setLiveCount(uniq);
        // Once at least one tag answers, give a short 450 ms window to catch any stronger neighbor then resolve
        if (uniq > 0 && autoStopTimer.current) {
          clearTimeout(autoStopTimer.current);
          autoStopTimer.current = setTimeout(() => { void finishBurst(); }, 450);
        }
      });

      const offTrigger = reader.onTrigger((ev) => {
        if (ev.pressed && !scanningRef.current) void startBurst();
        else if (!ev.pressed && scanningRef.current) void finishBurst();
      });

      const offProblem = reader.onProblem((p) => { setError(p.message); });

      return () => {
        alive = false;
        if (autoStopTimer.current) { clearTimeout(autoStopTimer.current); autoStopTimer.current = null; }
        offTags();
        offTrigger();
        offProblem();
        scanningRef.current = false;
        setScanning(false);
        claimedRef.current = false;
        void reader.stopInventory().catch(() => {});
        void reader.setPower(savedPower).catch(() => {});
        void reader.release('lookup').catch(() => {});
      };
    }, [routeParams.lowPower, savedPower, startBurst, finishBurst]),
  );

  useEffect(() => () => {
    if (autoStopTimer.current) clearTimeout(autoStopTimer.current);
  }, []);

  const onScanQr = useCallback(async () => {
    if (!requireScanner() || qrBusy || scanningRef.current) return;
    setError(null);
    setQrBusy(true);
    try {
      if (!claimedRef.current) {
        const ok = await reader.claim('lookup');
        if (!ok) { setError('Scanner is busy.'); return; }
        claimedRef.current = true;
      }
      const val = await reader.scanBarcode?.(6000);
      if (!val) {
        setError('No barcode or QR code read. Aim the red laser and try again.');
        return;
      }
      const db = await openDb();
      const candidates = await resolveBarcodeOrText(db, val);
      const outcome = classifyLookupOutcome(candidates);
      if (outcome.action === 'single') openCandidate(outcome.candidate);
      else if (outcome.action === 'multiple') nav.navigate('SC-06', { candidates });
      else Alert.alert('No matching asset', `Code "${val}" was not found on this handheld.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Barcode scan failed.');
    } finally {
      setQrBusy(false);
    }
  }, [qrBusy, nav, openCandidate]);

  const onManualLookup = useCallback(async () => {
    const q = manualText.trim();
    if (!q) return;
    setError(null);
    setResolving(true);
    try {
      const db = await openDb();
      const candidates = await resolveBarcodeOrText(db, q);
      const outcome = classifyLookupOutcome(candidates);
      if (outcome.action === 'single') {
        setManualText('');
        openCandidate(outcome.candidate);
      } else if (outcome.action === 'multiple') {
        setManualText('');
        nav.navigate('SC-06', { candidates });
      } else {
        setError(`No asset or tag matched "${q}".`);
      }
    } finally {
      setResolving(false);
    }
  }, [manualText, nav, openCandidate]);

  const activeDbm = nearMode ? (routeParams.lowPower ? 10 : 12) : savedPower;

  return (
    <ScreenFrame routeId="SC-05" frame="inner" title="Look up" sub="Identify any asset or tag">
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
          {/* Primary RFID Scan Card */}
          <Card style={{ gap: 14, alignItems: 'stretch' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ width: 52, height: 52, borderRadius: 16, backgroundColor: scanning ? c.successTint : c.primaryTint, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="scan" size={26} color={scanning ? c.successText : c.primary} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <AppText size={18} weight={800} head>
                  {scanning ? (liveCount > 0 ? `${liveCount} tag${liveCount === 1 ? '' : 's'} answering…` : 'Listening for tag…') : resolving ? 'Looking up…' : 'Point & pull trigger'}
                </AppText>
                <AppText size={13} color={c.muted}>
                  {scanning ? 'Release trigger to open result' : `UHF RFID at ${activeDbm} dBm · or scan a 2D barcode / QR`}
                </AppText>
              </View>
            </View>

            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6, borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.line }}>
              <View style={{ flex: 1 }}>
                <AppText size={14} weight={700}>Near-range focus ({routeParams.lowPower ? '10' : '12'} dBm)</AppText>
                <AppText size={12} color={c.muted}>Reduces accidental reads from nearby items</AppText>
              </View>
              <Switch value={nearMode} onValueChange={setNearMode} label="Near-range focus" />
            </View>

            <Button
              label={scanning ? 'Stop & open result' : 'Scan RFID tag'}
              kind={scanning ? 'danger' : 'primary'}
              onPress={() => { if (scanning) void finishBurst(); else void startBurst(); }}
              busy={resolving}
              disabled={!reader.integrated || qrBusy || resolving}
            />
            <Button
              label={qrBusy ? 'Aim red laser at QR / Barcode…' : 'Scan QR / Barcode'}
              kind="secondary"
              onPress={() => { void onScanQr(); }}
              busy={qrBusy}
              disabled={!reader.integrated || scanning || qrBusy || resolving}
              tall={false}
            />
          </Card>

          {error ? (
            <Card style={{ backgroundColor: c.dangerTint }}>
              <AppText size={14} weight={700} color={c.dangerText}>{error}</AppText>
            </Card>
          ) : null}

          {/* Manual fallback */}
          <View style={{ gap: 8 }}>
            <SectionLabel>Or type code, barcode, serial, or EPC</SectionLabel>
            <Card style={{ gap: 10 }}>
              <TextInput
                value={manualText}
                onChangeText={setManualText}
                placeholder="e.g. AST-00123 or E200…"
                placeholderTextColor={c.faint}
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="search"
                onSubmitEditing={() => { void onManualLookup(); }}
                style={{
                  minHeight: 50,
                  borderRadius: 12,
                  borderWidth: 2,
                  borderColor: c.inputBorder,
                  backgroundColor: c.bg,
                  paddingHorizontal: 14,
                  color: c.text,
                  fontFamily: body[700],
                  fontSize: 16 * scale,
                }}
              />
              <Button label="Look up" kind="secondary" onPress={() => { void onManualLookup(); }} disabled={!manualText.trim() || resolving} tall={false} />
            </Card>
          </View>

          {/* Recent Lookups */}
          {recent.length > 0 ? (
            <View style={{ gap: 8 }}>
              <SectionLabel>Recent lookups</SectionLabel>
              <Card style={{ padding: 12, gap: 8 }}>
                {recent.map((r, idx) => (
                  <Pressable
                    key={r.key}
                    onPress={() => nav.navigate(r.route, r.params)}
                    style={({ pressed }) => ({
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      paddingBottom: idx === recent.length - 1 ? 0 : 8,
                      borderBottomWidth: idx === recent.length - 1 ? 0 : 1,
                      borderBottomColor: c.line,
                      opacity: pressed ? 0.65 : 1,
                    })}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <AppText size={14} weight={700} numberOfLines={1}>{r.title}</AppText>
                      <AppText size={12} color={c.muted} numberOfLines={1}>{r.sub}</AppText>
                    </View>
                    <Chip label={r.route === 'SC-07' ? 'Unknown' : r.route === 'I-03' ? 'Place' : 'Asset'} tone={r.route === 'SC-07' ? 'warning' : 'primary'} />
                  </Pressable>
                ))}
              </Card>
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenFrame>
  );
}
