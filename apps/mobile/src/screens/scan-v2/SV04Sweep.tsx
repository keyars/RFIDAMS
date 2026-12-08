import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { openDb } from '../../data/db/open';
import { reader } from '../../reader';
import {
  BulkBar,
  formatEpcGrouped,
  formatEpcShort,
  ProgressStrip,
  ScanListRow,
  SV,
  TabGrid,
} from '../../components/scan-v2';
import {
  flushSweepAppliedBatch,
  loadSweepSnapshot,
  type SweepSnapshot,
} from '../../scan-v2/assignEngine';

type SweepTab = 'applied' | 'not_read' | 'wrong_place' | 'unknown';
const OWNER = 'SV-04-SWEEP';

/** SV-04 Sweep: Confirm printed labels by walking with the trigger held (SV04-Assign-Sweep.png). */
export function SV04Sweep() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const locationName: string = route.params?.locationName ?? 'Location';
  const printBatchId: string = route.params?.printBatchId ?? '';

  const [tab, setTab] = useState<SweepTab>('not_read');
  const [snap, setSnap] = useState<SweepSnapshot | null>(null);
  const [scanning, setScanning] = useState(false);
  const [openRacks, setOpenRacks] = useState<Record<string, boolean>>({});
  const [unknownEpcs, setUnknownEpcs] = useState<string[]>([]);
  const [appliedThisRun, setAppliedThisRun] = useState(0);

  const pendingFlushRef = useRef<Set<string>>(new Set());
  const snapRef = useRef<SweepSnapshot | null>(null);
  snapRef.current = snap;

  const reload = useCallback(async () => {
    if (!printBatchId) return;
    const db = await openDb();
    const s = await loadSweepSnapshot(db, printBatchId);
    if (s) setSnap(s);
  }, [printBatchId]);

  useFocusEffect(useCallback(() => { void reload(); }, [reload]));

  // §7 Sweep: flush applied EPCs in batches every 1 second (up to 500 per outbox item)
  const flushNow = useCallback(async () => {
    if (!printBatchId || pendingFlushRef.current.size === 0) return;
    const batch = [...pendingFlushRef.current];
    pendingFlushRef.current.clear();
    const db = await openDb();
    const n = await flushSweepAppliedBatch(db, printBatchId, batch);
    if (n > 0) {
      setAppliedThisRun((c) => c + n);
      await reload();
    }
  }, [printBatchId, reload]);

  useEffect(() => {
    const iv = setInterval(() => { void flushNow(); }, 1000);
    return () => clearInterval(iv);
  }, [flushNow]);

  const toggleScan = useCallback(async () => {
    if (scanning) {
      await reader.stopInventory();
      setScanning(false);
      await flushNow();
      return;
    }
    const ok = await reader.claim(OWNER);
    if (!ok) return;
    await reader.setTriggerMode('rfid-continuous');
    await reader.startInventory();
    setScanning(true);
  }, [scanning, flushNow]);

  useFocusEffect(
    useCallback(() => {
      const unsubTags = reader.onTags((reads) => {
        const s = snapRef.current;
        if (!s) return;
        const newUnknown: string[] = [];
        for (const r of reads) {
          const epc = r.epc.toUpperCase();
          if (s.plannedEpcSet.has(epc)) {
            if (!s.appliedEpcSet.has(epc)) {
              s.appliedEpcSet.add(epc);
              pendingFlushRef.current.add(epc);
            }
          } else {
            newUnknown.push(epc);
          }
        }
        if (newUnknown.length > 0) {
          setUnknownEpcs((prev) => [...new Set([...newUnknown, ...prev])].slice(0, 100));
        }
      });
      const unsubTrig = reader.onTrigger((e) => {
        if (e.pressed) void toggleScan();
      });
      return () => {
        unsubTags();
        unsubTrig();
        void flushNow();
        void reader.stopInventory().catch(() => {});
        void reader.release(OWNER);
      };
    }, [flushNow, toggleScan]),
  );

  const appliedCount = snap?.appliedCount ?? 0;
  const totalCount = snap?.totalCount ?? 0;
  const notReadCount = snap?.notReadCount ?? 0;

  return (
    <ScreenFrame
      routeId="SV-04-SWEEP"
      frame="inner"
      title="Confirm printed labels"
      sub={`${locationName} · ${totalCount.toLocaleString()} assets`}
    >
      <View style={styles.root}>
        <View style={styles.top}>
          <ProgressStrip
            tone="purple"
            progress={totalCount > 0 ? appliedCount / totalCount : 0}
            state={scanning ? 'scanning' : 'paused'}
            ringLabel={scanning ? 'PAUSE' : 'START'}
            title={`${appliedCount.toLocaleString()} of ${totalCount.toLocaleString()} applied`}
            subtitle={`Batch ${snap?.batchCode ?? '—'} · ${notReadCount.toLocaleString()} not read yet`}
            statusLabel={scanning ? 'Hold the trigger and walk' : 'Paused'}
            onRingPress={() => void toggleScan()}
          />

          <TabGrid
            columns={2}
            activeKey={tab}
            onSelect={setTab}
            items={[
              { key: 'applied', label: 'Applied', count: appliedCount, tone: 'green' },
              { key: 'not_read', label: 'Not read yet', count: notReadCount, tone: 'slate' },
              { key: 'wrong_place', label: 'Wrong place', count: 0, tone: 'red' },
              { key: 'unknown', label: 'Unknown tags', count: unknownEpcs.length, tone: 'purple' },
            ]}
          />

          {tab === 'not_read' ? (
            <BulkBar
              tone="slate"
              text="Grouped by rack, biggest gaps first. Open a rack to see its labels, or walk it again with the trigger held."
            />
          ) : null}
        </View>

        <ScrollView contentContainerStyle={styles.list}>
          {tab === 'not_read'
            ? (snap?.notReadGroups ?? []).map((g) => {
                const open = !!openRacks[g.rackName];
                return (
                  <View key={g.rackName} style={styles.rackCard}>
                    <Pressable
                      onPress={() => setOpenRacks((prev) => ({ ...prev, [g.rackName]: !prev[g.rackName] }))}
                      style={styles.rackHeader}
                    >
                      <View style={styles.rackStripe} />
                      <View style={{ flex: 1 }}>
                        <AppText size={15} weight={800} color={SV.ink}>
                          {open ? '▾ ' : '▸ '}
                          {g.rackName}
                        </AppText>
                        <AppText size={12} color={SV.muted} style={{ marginTop: 2 }}>
                          {g.count} {g.count === 1 ? 'label' : 'labels'} not read yet · {g.count > 30 ? 'walk this rack' : 'mostly done'}
                        </AppText>
                      </View>
                      <View style={styles.countPill}>
                        <AppText size={13} weight={800} color={SV.inkSoft}>{g.count}</AppText>
                      </View>
                    </Pressable>
                    {open ? (
                      <View style={styles.rackItems}>
                        {g.items.map((it) => (
                          <ScanListRow
                            key={it.id}
                            variant="not_tagged"
                            title={it.assetName}
                            subtitle={`${it.assetCode} · ${formatEpcShort(it.epcPlanned)}`}
                            badge="Locate"
                            badgeTone="purple"
                            onPress={() => nav.navigate('SC-08', { epc: it.epcPlanned, name: it.assetName })}
                          />
                        ))}
                      </View>
                    ) : null}
                  </View>
                );
              })
            : null}

          {tab === 'applied' ? (
            <View style={styles.infoBox}>
              <AppText size={15} weight={800} color={SV.auditGreenDark}>
                {appliedCount.toLocaleString()} labels confirmed
              </AppText>
              <AppText size={13} color={SV.muted} style={{ marginTop: 4 }}>
                Confirmed labels are synced in batches of up to 500 EPCs.
              </AppText>
            </View>
          ) : null}

          {tab === 'unknown'
            ? unknownEpcs.map((epc) => (
                <ScanListRow
                  key={epc}
                  variant="unknown"
                  title={formatEpcShort(epc)}
                  subtitle={`${formatEpcGrouped(epc)} · not in batch ${snap?.batchCode ?? ''}`}
                />
              ))
            : null}
        </ScrollView>

        <View style={[styles.footer, { paddingBottom: Math.max(12, insets.bottom + 4) }]}>
          <View style={{ flex: 1 }}>
            <AppText size={15} weight={800} color={SV.ink}>{notReadCount.toLocaleString()} still to confirm</AppText>
            <AppText size={12} color={SV.muted}>Finish any time; unread labels stay listed</AppText>
          </View>
          <Pressable
            onPress={async () => {
              await flushNow();
              nav.navigate('SV-08', {
                locationName,
                total: totalCount,
                taggedCount: appliedCount,
                startTaggedCount: Math.max(0, appliedCount - appliedThisRun),
                assigned: [],
                assignedCountOverride: appliedThisRun,
                changedCount: 0,
                blockedCount: 0,
              });
            }}
            style={styles.finishBtn}
          >
            <AppText size={16} weight={800} color="#FFFFFF">Finish</AppText>
          </Pressable>
        </View>
      </View>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: SV.bg },
  top: { paddingHorizontal: 14, paddingTop: 10, gap: 8 },
  list: { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 24, gap: 8 },
  rackCard: {
    backgroundColor: SV.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: SV.border,
    overflow: 'hidden',
  },
  rackHeader: { flexDirection: 'row', alignItems: 'center', padding: 12, gap: 10 },
  rackStripe: { width: 4, height: 34, borderRadius: 2, backgroundColor: SV.greyStripe },
  countPill: {
    backgroundColor: SV.greyRow,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  rackItems: { paddingHorizontal: 10, paddingBottom: 10, gap: 6 },
  infoBox: {
    backgroundColor: SV.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: SV.border,
    padding: 16,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.card,
    borderTopWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 12,
  },
  finishBtn: {
    backgroundColor: SV.assignPurple,
    paddingHorizontal: 24,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
