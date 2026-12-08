import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '../../ui/AppText';
import { BackHeader } from '../../shell/BackHeader';
import { reader } from '../../reader';
import type { InventorySnapshot, ReadNearestResult, TriggerEngineMode } from '../../reader/types';
import { matchImagerCode, type ImagerMatch } from '../../reader/imagerMatch';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';

const OWNER = 'SV-DEV-READER';

/** Hidden dev screen to exercise all Scan v2 §6 reader & imager APIs on a Chainway C72. */
export function SVDevReader() {
  const nav = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const branchId = useDevice((s) => s.workingBranch?.id ?? null);

  const [claimed, setClaimed] = useState(false);
  const [mode, setMode] = useState<TriggerEngineMode>('off');
  const [nearest, setNearest] = useState<ReadNearestResult | null>(null);
  const [imagerText, setImagerText] = useState<string>('—');
  const [imagerMatch, setImagerMatch] = useState<ImagerMatch | null>(null);
  const [locateEpc, setLocateEpc] = useState<string | null>(null);
  const [locateRssi, setLocateRssi] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<InventorySnapshot | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const locateStopRef = useRef<(() => void) | null>(null);

  const pushLog = (line: string) =>
    setLog((prev) => [`${new Date().toLocaleTimeString()} · ${line}`, ...prev].slice(0, 20));

  useEffect(() => {
    let alive = true;
    void reader.claim(OWNER).then((ok) => {
      if (!alive) return;
      setClaimed(ok);
      pushLog(ok ? 'Claimed reader' : 'Reader claim returned false (no scanner or busy)');
    });
    const unsubTrig = reader.onTrigger((e) => {
      pushLog(`Trigger ${e.pressed ? 'DOWN' : 'UP'} (mode=${reader.getTriggerMode()})`);
    });
    return () => {
      alive = false;
      unsubTrig();
      locateStopRef.current?.();
      void reader.release(OWNER);
    };
  }, []);

  const chooseMode = async (m: TriggerEngineMode) => {
    await reader.setTriggerMode(m);
    setMode(m);
    pushLog(`Trigger mode → ${m}`);
  };

  const runNearest = async () => {
    pushLog('Running readNearest (12 dBm, 650ms, 6 dB margin)...');
    try {
      const res = await reader.readNearest({ powerDbm: 12, windowMs: 650, marginDb: 6 });
      setNearest(res);
      pushLog(
        res.best
          ? `Nearest: ${res.best.epc.slice(-6)} (${res.best.rssi ?? '?'} dBm) · clear=${String(res.clear)} (${res.candidates.length} tags)`
          : 'Nearest: no tags read',
      );
    } catch (e) {
      pushLog(`readNearest error: ${String(e)}`);
    }
  };

  const runImager = async () => {
    pushLog('Scanning 2D imager (8s timeout)...');
    try {
      const res = await reader.scanImager(8000);
      if (!res) {
        setImagerText('Timed out / no barcode');
        setImagerMatch(null);
        pushLog('Imager timed out');
        return;
      }
      setImagerText(`${res.value} (${res.symbology})`);
      const db = await openDb();
      const matched = await matchImagerCode(db, res.value, branchId);
      setImagerMatch(matched);
      pushLog(`Imager → ${res.symbology}: ${res.value} → match=${matched.kind}`);
    } catch (e) {
      pushLog(`scanImager error: ${String(e)}`);
    }
  };

  const toggleLocate = () => {
    if (locateStopRef.current) {
      locateStopRef.current();
      locateStopRef.current = null;
      setLocateEpc(null);
      setLocateRssi(null);
      pushLog('Stopped locate');
      return;
    }
    const target = nearest?.best?.epc;
    if (!target) {
      pushLog('Run readNearest first to pick a target EPC for locate');
      return;
    }
    setLocateEpc(target);
    locateStopRef.current = reader.locate(target, (ev) => {
      setLocateRssi(ev.rssi);
    });
    pushLog(`Locating ${target.slice(-8)}...`);
  };

  const runPause = async () => {
    const snap = await reader.pauseForSheet();
    setSnapshot(snap);
    setMode(reader.getTriggerMode());
    pushLog(`pauseForSheet → saved power=${snap.powerDbm} dBm, wasReading=${String(snap.wasReading)}, mode=${snap.triggerMode}`);
  };

  const runResume = async () => {
    if (!snapshot) return;
    await reader.resumeFromSheet(snapshot);
    setMode(reader.getTriggerMode());
    pushLog(`resumeFromSheet → restored power=${snapshot.powerDbm} dBm, mode=${snapshot.triggerMode}`);
    setSnapshot(null);
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <BackHeader title="Scan v2 · Reader Dev" sub={claimed ? 'Reader claimed' : 'No hardware / unclaimed'} onBack={() => nav.goBack()} />
      <ScrollView contentContainerStyle={styles.body}>
        <AppText weight={700} size={14}>1. Trigger mode (§6)</AppText>
        <View style={styles.row}>
          {(['rfid-continuous', 'rfid-nearest', 'imager', 'off'] as TriggerEngineMode[]).map((m) => (
            <Pressable key={m} onPress={() => void chooseMode(m)} style={[styles.chip, mode === m && styles.chipActive]}>
              <AppText size={12} weight={600} color={mode === m ? '#FFFFFF' : '#1E293B'}>{m}</AppText>
            </Pressable>
          ))}
        </View>

        <AppText weight={700} size={14}>2. Actions</AppText>
        <View style={styles.row}>
          <Pressable onPress={() => void runNearest()} style={styles.btn}><AppText size={13} weight={600} color="#FFF">readNearest</AppText></Pressable>
          <Pressable onPress={() => void runImager()} style={styles.btn}><AppText size={13} weight={600} color="#FFF">scanImager</AppText></Pressable>
          <Pressable onPress={toggleLocate} style={[styles.btn, locateEpc ? styles.btnWarn : null]}>
            <AppText size={13} weight={600} color="#FFF">{locateEpc ? 'Stop locate' : 'Locate best'}</AppText>
          </Pressable>
        </View>

        <View style={styles.row}>
          <Pressable onPress={() => void runPause()} style={styles.btnOutline}><AppText size={13} weight={600}>pauseForSheet</AppText></Pressable>
          <Pressable onPress={() => void runResume()} disabled={!snapshot} style={[styles.btnOutline, !snapshot && { opacity: 0.4 }]}>
            <AppText size={13} weight={600}>resumeFromSheet</AppText>
          </Pressable>
        </View>

        <View style={styles.card}>
          <AppText weight={700} size={13}>Last readNearest</AppText>
          <AppText size={12} color="#475569">
            {nearest ? `clear=${String(nearest.clear)} · count=${nearest.candidates.length} · best=${nearest.best?.epc ?? 'none'} (${nearest.best?.rssi ?? '?'} dBm)` : '—'}
          </AppText>
          <AppText weight={700} size={13} style={{ marginTop: 8 }}>Last imager + match</AppText>
          <AppText size={12} color="#475569">{imagerText}</AppText>
          <AppText size={12} color="#0F766E">{imagerMatch ? JSON.stringify(imagerMatch) : '—'}</AppText>
          <AppText weight={700} size={13} style={{ marginTop: 8 }}>Locate RSSI</AppText>
          <AppText size={12} color="#475569">{locateEpc ? `${locateEpc} → ${locateRssi ?? 'searching…'} dBm` : '—'}</AppText>
        </View>

        <AppText weight={700} size={14}>Event log</AppText>
        <View style={styles.card}>
          {log.length === 0 ? <AppText size={12} color="#64748B">No events yet</AppText> : log.map((l, i) => <AppText key={i} size={11} color="#334155">{l}</AppText>)}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F5F7FB' },
  body: { padding: 16, gap: 10 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, backgroundColor: '#E2E8F0' },
  chipActive: { backgroundColor: '#1E40AF' },
  btn: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10, backgroundColor: '#0F766E' },
  btnWarn: { backgroundColor: '#B45309' },
  btnOutline: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: '#94A3B8', backgroundColor: '#FFF' },
  card: { backgroundColor: '#FFF', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#E2E8F0', gap: 4 },
});
