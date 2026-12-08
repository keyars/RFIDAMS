import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { openDb } from '../../data/db/open';
import { reader } from '../../reader';
import { formatEpcShort, ProgressStrip, SV } from '../../components/scan-v2';
import { loadAssignListSnapshot, loadWalkQueue, type AssignAssetItem } from '../../scan-v2/assignEngine';
import { checkBeforeLink, executeTagLinkV2 } from '../../scan-v2/linkChecks';

const OWNER = 'SV-04-QUEUE';

/** SV-04 Queue: One asset at a time in walk order (SV04-Assign-Queue.png). */
export function SV04Queue() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const locationId: string = route.params?.locationId ?? '';
  const locationName: string = route.params?.locationName ?? 'Location';
  const locationPath: string = route.params?.locationPath ?? locationId;

  const [queue, setQueue] = useState<AssignAssetItem[]>([]);
  const [total, setTotal] = useState(0);
  const [taggedCount, setTaggedCount] = useState(0);
  const [startTaggedCount, setStartTaggedCount] = useState<number | null>(null);
  const [assigned, setAssigned] = useState<Array<{ assetId: string; assetName: string; assetCode: string; epc: string; clientId: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; isError?: boolean } | null>(null);

  const load = useCallback(async () => {
    const db = await openDb();
    const [q, snap] = await Promise.all([loadWalkQueue(db, locationPath), loadAssignListSnapshot(db, locationPath)]);
    setQueue(q);
    setTotal(snap.total);
    setTaggedCount(snap.taggedCount);
    setStartTaggedCount((prev) => (prev === null ? snap.taggedCount : prev));
  }, [locationPath]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const current = queue[0] ?? null;
  const upNext = queue.slice(1, 6);

  const linkCurrentNearest = useCallback(async () => {
    if (!current || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const ok = await reader.claim(OWNER);
      if (!ok) { setMsg({ text: 'Scanner not available.', isError: true }); return; }
      await reader.setTriggerMode('rfid-nearest');
      const res = await reader.readNearest({ powerDbm: 12, windowMs: 650, marginDb: 6 });
      if (!res.best) { setMsg({ text: 'No tag read nearby. Hold closer and pull again.', isError: true }); return; }
      if (!res.clear) { setMsg({ text: 'Several tags close together. Hold right next to the new tag.', isError: true }); return; }

      const epc = res.best.epc.toUpperCase();
      const db = await openDb();
      const check = await checkBeforeLink(db, { assetId: current.id, epc });
      if (check.status === 'blocked_on_other') {
        setMsg({ text: `Blocked: ${formatEpcShort(epc)} is already on ${check.otherAssetName}.`, isError: true });
        return;
      }

      const { clientId } = await executeTagLinkV2(db, {
        assetId: current.id,
        epc,
        method: 'guided_queue',
        source: 'rfid',
      });
      setAssigned((prev) => [{ assetId: current.id, assetName: current.name, assetCode: current.assetCode, epc, clientId }, ...prev]);
      setTaggedCount((c) => c + 1);
      setQueue((prev) => prev.slice(1));
      setMsg({ text: `✓ Linked ${current.name} → ${formatEpcShort(epc)}` });
    } finally {
      setBusy(false);
      await reader.release(OWNER);
    }
  }, [current, busy]);

  useFocusEffect(
    useCallback(() => {
      const unsub = reader.onTrigger((e) => {
        if (e.pressed && current && !busy) void linkCurrentNearest();
      });
      return unsub;
    }, [current, busy, linkCurrentNearest]),
  );

  const skipCurrent = () => {
    if (!current) return;
    setQueue((prev) => [...prev.slice(1), prev[0]!]);
    setMsg({ text: `Skipped ${current.name} — moved to the end` });
  };

  const notHereCurrent = () => {
    if (!current) return;
    setQueue((prev) => prev.slice(1));
    setMsg({ text: `Marked ${current.name} not here` });
  };

  return (
    <ScreenFrame
      routeId="SV-04-QUEUE"
      frame="inner"
      title="One at a time"
      sub={`${locationName} · ${total.toLocaleString()} assets`}
    >
      <View style={styles.root}>
        <ScrollView contentContainerStyle={styles.body}>
          <ProgressStrip
            tone="purple"
            progress={total > 0 ? taggedCount / total : 0}
            state="ready"
            title={`${taggedCount.toLocaleString()} of ${total.toLocaleString()} tagged`}
            subtitle={`${current?.locationName ?? locationName} · ${queue.length} left`}
          />

          {msg ? (
            <View style={[styles.msgBox, msg.isError && styles.msgError]}>
              <AppText size={13} weight={800} color={msg.isError ? SV.redDark : SV.auditGreenDark}>{msg.text}</AppText>
            </View>
          ) : null}

          {current ? (
            <View style={styles.nowCard}>
              <AppText size={11} weight={800} color={SV.assignPurple}>NOW · STICK A TAG ON</AppText>
              <AppText size={20} weight={800} color={SV.ink} style={{ marginTop: 6 }}>{current.name}</AppText>
              <AppText size={13} color={SV.muted} style={{ marginTop: 2 }}>
                {current.assetCode}{current.categoryName ? ` · ${current.categoryName}` : ''}
              </AppText>
              <View style={styles.wherePill}>
                <AppText size={13} color={SV.inkSoft}>Where: {current.locationName ?? locationName}</AppText>
              </View>

              <Pressable
                disabled={busy}
                onPress={() => void linkCurrentNearest()}
                style={({ pressed }) => [styles.yellowBtn, pressed && { opacity: 0.85 }]}
              >
                {busy ? <ActivityIndicator color={SV.ink} /> : <AppText size={16} weight={800} color={SV.ink}>Hold close, pull the trigger</AppText>}
              </Pressable>

              <View style={styles.secRow}>
                <Pressable onPress={skipCurrent} style={styles.secBtn}>
                  <AppText size={14} weight={800} color={SV.ink}>Skip for now</AppText>
                </Pressable>
                <Pressable onPress={notHereCurrent} style={[styles.secBtn, styles.secDanger]}>
                  <AppText size={14} weight={800} color={SV.redDark}>Not here</AppText>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={styles.doneBox}>
              <AppText size={18} weight={800} color={SV.auditGreenDark}>✓ Queue complete</AppText>
              <AppText size={13} color={SV.muted} style={{ marginTop: 4 }}>
                No more untagged assets in this walk queue.
              </AppText>
            </View>
          )}

          <AppText size={12} color={SV.muted} style={{ textAlign: 'center' }}>
            Skipped assets come back at the end
          </AppText>

          {upNext.length > 0 ? (
            <View style={{ gap: 6 }}>
              <AppText size={12} weight={800} color={SV.muted}>UP NEXT</AppText>
              {upNext.map((it) => (
                <View key={it.id} style={styles.upNextRow}>
                  <AppText size={14} weight={800} color={SV.ink}>{it.name}</AppText>
                  <AppText size={12} color={SV.muted}>{it.assetCode}{it.locationName ? ` · ${it.locationName}` : ''}</AppText>
                </View>
              ))}
            </View>
          ) : null}
        </ScrollView>

        <View style={[styles.footer, { paddingBottom: Math.max(12, insets.bottom + 4) }]}>
          <AppText size={12} color={SV.muted} style={{ flex: 1 }}>
            Ordered by aisle, rack and shelf, so you walk the route once.
          </AppText>
          <Pressable
            onPress={() =>
              nav.navigate('SV-08', {
                locationName,
                total,
                taggedCount,
                startTaggedCount: startTaggedCount ?? taggedCount,
                assigned,
                changedCount: 0,
                blockedCount: 0,
              })
            }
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
  body: { padding: 14, gap: 10, paddingBottom: 24 },
  msgBox: { backgroundColor: SV.auditGreenSoft, borderRadius: 12, padding: 10 },
  msgError: { backgroundColor: SV.redSoft },
  nowCard: {
    backgroundColor: SV.card,
    borderRadius: 18,
    borderWidth: 1.5,
    borderColor: SV.assignPurpleBorder,
    padding: 16,
  },
  wherePill: {
    backgroundColor: SV.bg,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginTop: 10,
  },
  yellowBtn: {
    marginTop: 14,
    height: 52,
    borderRadius: 14,
    backgroundColor: SV.triggerYellow,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  secBtn: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: SV.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: SV.card,
  },
  secDanger: { borderColor: SV.redBorder },
  doneBox: {
    backgroundColor: SV.auditGreenSoft,
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
  },
  upNextRow: {
    backgroundColor: SV.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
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
