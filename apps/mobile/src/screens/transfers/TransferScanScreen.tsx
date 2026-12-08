import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, FlatList, Modal, Pressable, ScrollView, TextInput, Vibration, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { reader, requireScanner } from '../../reader';
import { useScannerPrefs } from '../../reader/settings';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { TransferScanEngine, type TransferCounts, type TransferMode } from '../../transfers/engine';
import {
  deleteTransferScan,
  fetchTransferDetail,
  loadTransferScans,
  saveTransferScan,
  submitTransferDispatch,
  submitTransferReceive,
  type HandheldTransfer,
} from '../../transfers/store';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { BottomSheet } from '../../ui/BottomSheet';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { ProgressRing } from '../../ui/ProgressRing';
import { RadioOption } from '../../ui/RadioOption';
import { StatusTabs } from '../../ui/StatusTabs';

interface LocChoice {
  id: string;
  name: string;
  path: string;
}

type TabKey = 'scanned' | 'remaining' | 'extra';

/** Shared live scan screen for TR-02 (Scan out / Dispatch) and TR-03 (Scan in / Receive). */
export function TransferScanScreen({ mode, routeId }: { mode: TransferMode; routeId: 'TR-02' | 'TR-03' }) {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { transferId } = (useRoute().params ?? {}) as { transferId?: string };
  const branchId = useDevice((s) => s.workingBranch?.id ?? '');

  const [transfer, setTransfer] = useState<HandheldTransfer | null>(null);
  const [counts, setCounts] = useState<TransferCounts>({ expected: 0, scanned: 0, remaining: 0, extra: 0, damaged: 0, percent: 0 });
  const [tab, setTab] = useState<TabKey>('remaining');
  const [scanning, setScanning] = useState(false);
  const [carrierNote, setCarrierNote] = useState('');
  const [destLoc, setDestLoc] = useState<LocChoice | null>(null);
  const [locations, setLocations] = useState<LocChoice[]>([]);
  const [locModal, setLocModal] = useState(false);
  const [locSearch, setLocSearch] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [strip, setStrip] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const engineRef = useRef<TransferScanEngine | null>(null);
  const scanningRef = useRef(false);
  const offsRef = useRef<Array<() => void>>([]);
  const owner = `transfer-${mode}`;

  const syncUi = useCallback(() => {
    const eng = engineRef.current;
    if (!eng) return;
    setCounts(eng.getCounts());
    setVersion((v) => v + 1);
  }, []);

  const stopReader = useCallback(async () => {
    offsRef.current.forEach((f) => f());
    offsRef.current = [];
    scanningRef.current = false;
    setScanning(false);
    await reader.stopInventory().catch(() => {});
    await reader.release(owner).catch(() => {});
  }, [owner]);

  useEffect(() => {
    let off = false;
    (async () => {
      if (!transferId) { setError('No transfer selected.'); setLoading(false); return; }
      try {
        const db = await openDb();
        const [trf, restored, locs] = await Promise.all([
          fetchTransferDetail(db, branchId, transferId),
          loadTransferScans(db, transferId, mode),
          db.all<LocChoice>('SELECT id, name, path FROM locations WHERE path IS NOT NULL ORDER BY path LIMIT 500'),
        ]);
        if (off) return;
        if (!trf) { setError('Transfer details are not cached offline yet.'); setLoading(false); return; }
        const eng = new TransferScanEngine(trf.items, { mode, selectionMode: trf.selectionMode, restored });
        engineRef.current = eng;
        setTransfer(trf);
        setCarrierNote(trf.carrierNote ?? '');
        setLocations(locs);
        if (mode === 'receive' && trf.toLocationId) {
          const found = locs.find((l) => l.id === trf.toLocationId) ?? null;
          if (found) setDestLoc(found);
        }
        syncUi();
      } catch (e) {
        if (!off) setError(e instanceof Error ? e.message : 'Could not load transfer.');
      } finally {
        if (!off) setLoading(false);
      }
    })();
    return () => {
      off = true;
      void stopReader();
    };
  }, [branchId, mode, stopReader, syncUi, transferId]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active' && scanningRef.current) void stopReader();
    });
    return () => sub.remove();
  }, [stopReader]);

  useEffect(() => {
    const unsub = nav.addListener('beforeRemove', (e: any) => {
      if (!scanningRef.current) return;
      e.preventDefault();
      Alert.alert('Leave transfer scan?', 'Your scanned items are saved on this handheld.', [
        { text: 'Stay', style: 'cancel' },
        { text: 'Leave', style: 'destructive', onPress: async () => { await stopReader(); nav.dispatch(e.data.action); } },
      ]);
    });
    return unsub;
  }, [nav, stopReader]);

  const handleEpcs = useCallback(async (epcs: string[]) => {
    const eng = engineRef.current;
    if (!eng || !transferId) return;
    const db = await openDb();
    let changed = false;
    for (const epc of epcs) {
      const hit = eng.readEpc(epc);
      if (hit.kind === 'matched' && !hit.repeated) {
        await saveTransferScan(db, transferId, mode, { assetId: hit.item.assetId, epc: hit.item.epc, damaged: false, scannedAt: Date.now() });
        try { Vibration.vibrate(25); } catch { /* ignore */ }
        changed = true;
      } else if (hit.kind === 'extra' && !hit.repeated) {
        setStrip(`Unexpected tag ${epc.slice(-6)} — shown in Extra.`);
        changed = true;
      }
    }
    if (changed) syncUi();
  }, [mode, syncUi, transferId]);

  const start = useCallback(async () => {
    if (!requireScanner()) return;
    if (!(await reader.claim(owner))) { setStrip('Could not claim scanner. Tap Start again.'); return; }
    setStrip(null);
    offsRef.current.push(
      reader.onTags((batch) => {
        if (!scanningRef.current) return;
        const epcs = batch.map((b) => b.epc).filter(Boolean);
        if (epcs.length) void handleEpcs(epcs);
      }),
    );
    offsRef.current.push(reader.onProblem((p) => setStrip(p.message)));
    scanningRef.current = true;
    setScanning(true);
    try {
      await reader.startInventory();
    } catch (e) {
      setStrip(e instanceof Error ? e.message : 'The scanner did not start.');
      await stopReader();
    }
  }, [handleEpcs, owner, stopReader]);

  const triggerDownAtRef = useRef(0);
  const startedByTriggerRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      void reader.claim(owner).catch(() => {});
      const off = reader.onTrigger((e) => {
        const trigMode = useScannerPrefs.getState().triggerMode;
        if (trigMode === 'toggle') {
          if (e.pressed) {
            if (scanningRef.current) void stopReader();
            else void start();
          }
          return;
        }
        if (e.pressed) {
          if (scanningRef.current) {
            startedByTriggerRef.current = false;
            void stopReader();
          } else {
            triggerDownAtRef.current = Date.now();
            startedByTriggerRef.current = true;
            void start();
          }
        } else if (startedByTriggerRef.current && scanningRef.current) {
          const heldMs = Date.now() - triggerDownAtRef.current;
          startedByTriggerRef.current = false;
          if (heldMs >= 350) void stopReader();
        }
      });
      return () => { off(); };
    }, [owner, start, stopReader]),
  );

  const manualVerify = async (assetId: string) => {
    const eng = engineRef.current;
    if (!eng || !transferId) return;
    const item = eng.verifyAsset(assetId);
    if (!item) return;
    const db = await openDb();
    await saveTransferScan(db, transferId, mode, { assetId: item.assetId, epc: item.epc, damaged: false, scannedAt: Date.now() });
    syncUi();
  };

  const toggleDamaged = async (assetId: string) => {
    const eng = engineRef.current;
    if (!eng || !transferId) return;
    const damaged = eng.toggleDamaged(assetId);
    const db = await openDb();
    const cur = eng.scannedList().find((x) => x.item.assetId === assetId);
    if (cur) await saveTransferScan(db, transferId, mode, { ...cur.scan, damaged });
    syncUi();
  };

  const unverify = async (assetId: string) => {
    const eng = engineRef.current;
    if (!eng || !transferId) return;
    eng.unverifyAsset(assetId);
    await deleteTransferScan(await openDb(), transferId, mode, assetId);
    syncUi();
  };

  const submitNow = async () => {
    const eng = engineRef.current;
    if (!eng || !transfer || busy) return;
    if (mode === 'receive' && !destLoc) { setError('Choose a destination location first.'); return; }
    setBusy(true);
    setError(null);
    try {
      await stopReader();
      const sub = eng.buildSubmission();
      const db = await openDb();
      if (mode === 'dispatch') {
        await submitTransferDispatch(db, {
          transferId: transfer.id,
          transferCode: transfer.code,
          epcs: sub.epcs,
          assetIds: sub.assetIds,
          carrierNote,
        });
      } else {
        await submitTransferReceive(db, {
          transferId: transfer.id,
          transferCode: transfer.code,
          epcs: sub.epcs,
          assetIds: sub.assetIds,
          damagedEpcs: sub.damagedEpcs,
          damagedAssetIds: sub.damagedAssetIds,
          toLocationId: destLoc!.id,
          partial: counts.remaining > 0,
        });
      }
      setConfirmOpen(false);
      nav.goBack();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save transfer.');
    } finally {
      setBusy(false);
    }
  };

  const filteredLocs = useMemo(() => {
    const q = locSearch.trim().toLowerCase();
    if (!q) return locations;
    return locations.filter((l) => l.name.toLowerCase().includes(q) || l.path.toLowerCase().includes(q));
  }, [locations, locSearch]);

  const scannedRows = useMemo(() => engineRef.current?.scannedList() ?? [], [version]);
  const remainingRows = useMemo(() => engineRef.current?.remainingList() ?? [], [version]);
  const extraRows = useMemo(() => engineRef.current?.extraList() ?? [], [version]);

  if (loading) {
    return (
      <ScreenFrame routeId={routeId} frame="inner" title={mode === 'dispatch' ? 'Scan out' : 'Scan in'}>
        <View style={{ padding: 32, alignItems: 'center' }}><ActivityIndicator color={c.primary} /></View>
      </ScreenFrame>
    );
  }

  if (error && !transfer) {
    return (
      <ScreenFrame routeId={routeId} frame="inner" title={mode === 'dispatch' ? 'Scan out' : 'Scan in'}>
        <View style={{ padding: 16 }}><AppText color={c.dangerText}>{error}</AppText></View>
      </ScreenFrame>
    );
  }

  const accent = mode === 'dispatch' ? '#0284C7' : '#0F766E';
  const sendPreview = (kind: 'next' | 'all' | 'extra' | 'qr') => {
    const rem = remainingRows;
    if (kind === 'next' && rem[0]) {
      if (rem[0].epc) void handleEpcs([rem[0].epc]);
      else void manualVerify(rem[0].assetId);
    }
    if (kind === 'all') {
      for (const r of rem) {
        if (r.epc) void handleEpcs([r.epc]);
        else void manualVerify(r.assetId);
      }
    }
    if (kind === 'qr' && rem[0]) void manualVerify(rem[0].assetId);
    if (kind === 'extra') void handleEpcs(['E280EXTRA000000000000001']);
  };

  return (
    <ScreenFrame
      routeId={routeId}
      frame="inner"
      title={`${mode === 'dispatch' ? 'Scan out' : 'Scan in'} · ${transfer?.code ?? ''}`}
      sub={transfer ? `${transfer.from} → ${transfer.to}` : undefined}
    >
      <View style={{ paddingHorizontal: 16, paddingTop: 10, gap: 10 }}>
        {/* Destination location picker for TR-03 Receive */}
        {mode === 'receive' ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => { setLocSearch(''); setLocModal(true); }}
            style={{
              padding: 12,
              borderRadius: 12,
              borderWidth: 1.5,
              borderColor: destLoc ? '#0F766E' : '#FCA5A5',
              backgroundColor: destLoc ? '#F0FDFA' : '#FEF2F2',
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <View style={{ flex: 1 }}>
              <AppText size={11} weight={800} color={destLoc ? '#0F766E' : '#B91C1C'}>DESTINATION LOCATION</AppText>
              <AppText size={14} weight={700} numberOfLines={1}>{destLoc ? destLoc.name : 'Choose where assets arrived…'}</AppText>
            </View>
            <AppText size={13} weight={800} color={accent}>Change ›</AppText>
          </Pressable>
        ) : null}

        {/* Ring */}
        <View style={{ alignItems: 'center', gap: 6 }}>
          <ProgressRing fraction={counts.expected > 0 ? counts.scanned / counts.expected : 0} size={136} stroke={10} color={accent}>
            <Pressable
              accessibilityRole="button"
              onPress={() => void (scanning ? stopReader() : start())}
              style={{
                width: 102,
                height: 102,
                borderRadius: 51,
                backgroundColor: scanning ? '#E0F2FE' : '#FACC15',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <AppText head weight={800} size={scanning ? 20 : 16} color="#0F172A">
                {scanning ? `${counts.percent}%` : 'Start'}
              </AppText>
              <AppText size={11} weight={700} color="#334155">
                {`${counts.scanned} / ${counts.expected}`}
              </AppText>
            </Pressable>
          </ProgressRing>
        </View>

        {strip ? (
          <View style={{ padding: 10, borderRadius: 10, backgroundColor: c.warningTint }}>
            <AppText size={13} weight={700} color={c.warningText}>{strip}</AppText>
          </View>
        ) : null}

        {error ? <AppText accessibilityRole="alert" weight={700} color={c.dangerText}>{error}</AppText> : null}

        {__DEV__ ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <AppText size={11} weight={700} color={c.muted}>PREVIEW:</AppText>
            {(['next', 'all', 'qr', 'extra'] as const).map((k) => (
              <Pressable key={k} onPress={() => sendPreview(k)} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, backgroundColor: '#EEF2FF' }}>
                <AppText size={11} weight={700} color="#3730A3">{k}</AppText>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>

      <View style={{ marginTop: 10 }}>
        <StatusTabs
          active={tab}
          onChange={(k) => setTab(k as TabKey)}
          tabs={[
            { key: 'remaining', label: 'Remaining', count: counts.remaining },
            { key: 'scanned', label: 'Scanned', count: counts.scanned },
            { key: 'extra', label: 'Extra', count: counts.extra, badge: counts.extra > 0 ? counts.extra : undefined },
          ]}
        />
      </View>

      {tab === 'remaining' ? (
        <FlatList
          data={remainingRows}
          keyExtractor={(it) => it.assetId}
          contentContainerStyle={{ padding: 16, gap: 8 }}
          ListEmptyComponent={<Card><AppText size={14} color={c.muted}>All listed assets have been scanned ✓</AppText></Card>}
          renderItem={({ item }) => (
            <Card style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <AppText weight={700} size={14} numberOfLines={2}>{item.name}</AppText>
                <AppText size={12} color={c.muted}>{item.code}{item.epc ? '' : ' · No tag'}</AppText>
              </View>
              <Pressable onPress={() => void manualVerify(item.assetId)} style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#E0F2FE' }}>
                <AppText size={12} weight={700} color="#0369A1">Verify</AppText>
              </Pressable>
            </Card>
          )}
        />
      ) : tab === 'scanned' ? (
        <FlatList
          data={scannedRows}
          keyExtractor={(x) => x.item.assetId}
          contentContainerStyle={{ padding: 16, gap: 8 }}
          ListEmptyComponent={<Card><AppText size={14} color={c.muted}>No items scanned yet.</AppText></Card>}
          renderItem={({ item: { item, scan } }) => (
            <Card style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <AppText weight={700} size={14} numberOfLines={2}>{item.name}</AppText>
                <AppText size={12} color={c.muted}>{item.code}{scan.damaged ? ' · Damaged' : ''}</AppText>
              </View>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {mode === 'receive' ? (
                  <Chip label="Damaged" tone="danger" selected={scan.damaged} onPress={() => void toggleDamaged(item.assetId)} />
                ) : null}
                <Pressable onPress={() => void unverify(item.assetId)} style={{ paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: '#F1F5F9' }}>
                  <AppText size={12} weight={700} color="#475569">Remove</AppText>
                </Pressable>
              </View>
            </Card>
          )}
        />
      ) : (
        <FlatList
          data={extraRows}
          keyExtractor={(x) => x.key}
          contentContainerStyle={{ padding: 16, gap: 8 }}
          ListEmptyComponent={<Card><AppText size={14} color={c.muted}>No unexpected tags read.</AppText></Card>}
          renderItem={({ item }) => (
            <Card style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <AppText weight={700} size={14}>{item.code ?? item.epc ?? item.key}</AppText>
                <AppText size={12} color={c.muted}>{item.name ?? 'Not listed on this transfer'}</AppText>
              </View>
              <Pressable
                onPress={() => { engineRef.current?.dismissExtra(item.key); syncUi(); }}
                style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#F1F5F9' }}
              >
                <AppText size={12} weight={700} color="#475569">Ignore</AppText>
              </Pressable>
            </Card>
          )}
        />
      )}

      {/* Footer */}
      <View style={{ flexDirection: 'row', gap: 10, padding: 14, borderTopWidth: 1, borderTopColor: c.cardBorder, backgroundColor: c.bg }}>
        <View style={{ flex: 1 }}>
          <Button label={scanning ? 'Pause' : 'Scan'} kind="secondary" onPress={() => void (scanning ? stopReader() : start())} />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            label={mode === 'dispatch' ? `Dispatch (${counts.scanned})` : `Receive (${counts.scanned})`}
            color={accent}
            disabled={counts.scanned === 0 || (mode === 'receive' && !destLoc)}
            onPress={() => setConfirmOpen(true)}
          />
        </View>
      </View>

      {/* Discrepancy & confirmation sheet */}
      <BottomSheet visible={confirmOpen} onClose={() => setConfirmOpen(false)} label="Confirm transfer">
        <AppText head weight={800} size={18}>
          {mode === 'dispatch' ? `Dispatch ${transfer?.code}?` : `Receive ${transfer?.code}?`}
        </AppText>
        <AppText size={14} color={c.text}>
          {`${counts.scanned} of ${counts.expected} assets scanned`}
          {counts.remaining > 0 ? ` · ${counts.remaining} missing` : ' · All matched ✓'}
          {mode === 'receive' && counts.damaged > 0 ? ` · ${counts.damaged} damaged` : ''}
        </AppText>
        {mode === 'dispatch' ? (
          <TextInput
            value={carrierNote}
            onChangeText={setCarrierNote}
            maxLength={200}
            placeholder="Carrier / vehicle / handover note (optional)"
            placeholderTextColor={c.muted}
            style={{ minHeight: 46, borderRadius: 10, borderWidth: 1.5, borderColor: c.inputBorder, backgroundColor: c.bg, paddingHorizontal: 12, color: c.text }}
          />
        ) : (
          <AppText size={13} color={c.muted}>
            Destination: {destLoc?.name}{counts.remaining > 0 ? ' · Missing items will mark this transfer partially received and add them to the discrepancy watchlist.' : ''}
          </AppText>
        )}
        <Button label={busy ? 'Saving…' : mode === 'dispatch' ? 'Confirm dispatch' : 'Confirm receive'} color={accent} busy={busy} onPress={() => void submitNow()} />
      </BottomSheet>

      <Modal visible={locModal} animationType="slide" onRequestClose={() => setLocModal(false)}>
        <View style={{ flex: 1, backgroundColor: c.bg, padding: 16, gap: 12 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <AppText head weight={800} size={18}>Choose destination location</AppText>
            <Pressable onPress={() => setLocModal(false)} style={{ padding: 8 }}>
              <AppText weight={700} color={c.primary}>Close</AppText>
            </Pressable>
          </View>
          <TextInput
            value={locSearch}
            onChangeText={setLocSearch}
            placeholder="Search locations…"
            placeholderTextColor={c.muted}
            style={{ minHeight: 46, borderRadius: 12, borderWidth: 1.5, borderColor: c.inputBorder, backgroundColor: c.card, paddingHorizontal: 14, color: c.text }}
          />
          <ScrollView contentContainerStyle={{ gap: 8 }}>
            {filteredLocs.map((l) => (
              <RadioOption key={l.id} label={l.name} sub={l.path} selected={destLoc?.id === l.id} onPress={() => { setDestLoc(l); setLocModal(false); }} />
            ))}
          </ScrollView>
        </View>
      </Modal>
    </ScreenFrame>
  );
}
