import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { openDb } from '../../data/db/open';
import { reader } from '../../reader';
import { signalPercent } from '../../ops/rules';
import {
  ActionSheet,
  BulkBar,
  formatEpcGrouped,
  formatEpcShort,
  LinkTagSheet,
  ProgressStrip,
  SCAN_ROW_HEIGHT,
  ScanListRow,
  SheetOptionButton,
  SV,
  TabGrid,
  type LinkSheetMode,
} from '../../components/scan-v2';
import { loadAssignListSnapshot, type AssignAssetItem } from '../../scan-v2/assignEngine';
import { undoTagLinkV2 } from '../../scan-v2/linkChecks';

type AssignTab = 'not_tagged' | 'new_tags' | 'tagged' | 'assigned_now';
type AssignedRecord = { assetId: string; assetName: string; assetCode: string; epc: string; clientId: string };

const OWNER = 'SV-04-ASSIGN';

/** SV-04 Assign (list): 2x2 tabs (Not tagged, New tags, Tagged, Assigned now) + LinkTagSheet. */
export function SV04Assign() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const locationId: string = route.params?.locationId ?? '';
  const locationName: string = route.params?.locationName ?? 'Location';
  const locationPath: string = route.params?.locationPath ?? locationId;

  const [tab, setTab] = useState<AssignTab>('not_tagged');
  const [total, setTotal] = useState(0);
  const [taggedCount, setTaggedCount] = useState(0);
  const [startTaggedCount, setStartTaggedCount] = useState<number | null>(null);
  const [notTagged, setNotTagged] = useState<AssignAssetItem[]>([]);
  const [tagged, setTagged] = useState<AssignAssetItem[]>([]);
  const [newTags, setNewTags] = useState<Array<{ epc: string; rssi: number | null }>>([]);
  const [assignedNow, setAssignedNow] = useState<AssignedRecord[]>([]);
  const [changedCount, setChangedCount] = useState(0);
  const [reading, setReading] = useState(false);

  const [linkModal, setLinkModal] = useState<{
    mode: LinkSheetMode;
    asset?: { id: string; name: string; code: string; subtitle?: string; currentEpc?: string | null };
    initialEpc?: string;
    initialNearestPct?: number | null;
  } | null>(null);
  const [undoItem, setUndoItem] = useState<AssignedRecord | null>(null);
  const [findingNearest, setFindingNearest] = useState(false);
  const [nearestHit, setNearestHit] = useState<{ epc: string; pct: number } | null>(null);
  const [nearestError, setNearestError] = useState<string | null>(null);
  const newTagsListRef = useRef<FlatList<{ epc: string; rssi: number | null }>>(null);

  const reload = useCallback(async () => {
    const db = await openDb();
    const snap = await loadAssignListSnapshot(db, locationPath);
    setTotal(snap.total);
    setTaggedCount(snap.taggedCount);
    setStartTaggedCount((prev) => (prev === null ? snap.taggedCount : prev));
    setNotTagged(snap.notTagged);
    setTagged(snap.tagged);
  }, [locationPath]);

  useFocusEffect(useCallback(() => { void reload(); }, [reload]));

  const toggleRead = useCallback(async () => {
    if (reading) {
      await reader.stopInventory();
      setReading(false);
      return;
    }
    const ok = await reader.claim(OWNER);
    if (!ok) return;
    await reader.setTriggerMode('rfid-continuous');
    await reader.startInventory();
    setReading(true);
  }, [reading]);

  useFocusEffect(
    useCallback(() => {
      const unsubTags = reader.onTags((reads) => {
        setNewTags((prev) => {
          const map = new Map(prev.map((x) => [x.epc, x]));
          for (const r of reads) {
            const epc = r.epc.toUpperCase();
            map.set(epc, { epc, rssi: r.rssi });
          }
          return [...map.values()].slice(0, 100);
        });
      });
      const unsubTrig = reader.onTrigger((e) => {
        if (e.pressed && !linkModal) void toggleRead();
      });
      return () => {
        unsubTags();
        unsubTrig();
        void reader.stopInventory().catch(() => {});
        void reader.release(OWNER);
      };
    }, [linkModal, toggleRead]),
  );

  const handleFindNearestTag = useCallback(async () => {
    if (findingNearest) return;
    setFindingNearest(true);
    setNearestError(null);
    let snapState: Awaited<ReturnType<typeof reader.pauseForSheet>> | null = null;
    try {
      const ok = await reader.claim(OWNER);
      if (!ok) {
        setNearestError('Scanner not available.');
        return;
      }
      if (reading) {
        await reader.stopInventory().catch(() => {});
        setReading(false);
      }
      snapState = await reader.pauseForSheet();
      const res = await reader.readNearest({ powerDbm: 15, windowMs: 650, marginDb: 6 });
      if (!res.best) {
        setNearestError('No tag detected nearby. Hold the handheld closer to the tag and try again.');
        return;
      }
      const epc = res.best.epc.toUpperCase();
      const pct = signalPercent(res.best.rssi);
      setNearestHit({ epc, pct });
      setTab('new_tags');
      setNewTags((prev) => {
        const exists = prev.some((x) => x.epc === epc);
        if (exists) return prev.map((x) => (x.epc === epc ? { epc, rssi: res.best!.rssi } : x));
        return [{ epc, rssi: res.best!.rssi }, ...prev].slice(0, 100);
      });
      setTimeout(() => {
        const idx = newTags.findIndex((x) => x.epc === epc);
        newTagsListRef.current?.scrollToIndex({ index: idx >= 0 ? idx : 0, animated: true, viewPosition: 0.3 });
      }, 100);
      if (pct >= 100) {
        setLinkModal({ mode: 'tag-first', initialEpc: epc, initialNearestPct: pct });
      }
    } catch {
      setNearestError('Could not read nearest tag. Check scanner connection.');
    } finally {
      if (snapState) await reader.resumeFromSheet(snapState).catch(() => {});
      setFindingNearest(false);
    }
  }, [findingNearest, reading, newTags]);

  const handleUndo = async () => {
    if (!undoItem) return;
    const db = await openDb();
    await undoTagLinkV2(db, { tagLinkClientId: undoItem.clientId, assetId: undoItem.assetId, epc: undoItem.epc });
    setAssignedNow((prev) => prev.filter((x) => x.clientId !== undoItem.clientId));
    setUndoItem(null);
    await reload();
  };

  const notTaggedCount = Math.max(0, total - taggedCount);

  return (
    <ScreenFrame
      routeId="SV-04-ASSIGN"
      frame="inner"
      title={`Assign tags · ${locationName}`}
      sub={`${total.toLocaleString()} assets`}
    >
      <View style={styles.root}>
        <View style={styles.top}>
          <ProgressStrip
            tone="purple"
            progress={total > 0 ? taggedCount / total : 0}
            state={reading ? 'scanning' : 'paused'}
            ringLabel={reading ? 'PAUSE' : 'READ'}
            title={`${taggedCount.toLocaleString()} of ${total.toLocaleString()} tagged`}
            subtitle={`${assignedNow.length} assigned now · ${newTags.length} new tags read`}
            onRingPress={() => void toggleRead()}
          />

          <TabGrid
            columns={2}
            activeKey={tab}
            onSelect={setTab}
            items={[
              { key: 'not_tagged', label: 'Not tagged', count: notTaggedCount, tone: 'slate' },
              { key: 'new_tags', label: 'New tags', count: newTags.length, tone: 'purple' },
              { key: 'tagged', label: 'Tagged', count: taggedCount, tone: 'green' },
              { key: 'assigned_now', label: 'Assigned now', count: assignedNow.length, tone: 'purple' },
            ]}
          />

          {tab === 'not_tagged' ? (
            <BulkBar
              tone="slate"
              text="Grey = no tag yet. Tap an asset, or scan the nearest tag already stuck on it."
            />
          ) : tab === 'new_tags' ? (
            <BulkBar
              tone="purple"
              text="Tap Find nearest tag while holding close, or tap any tag below to verify % and assign."
            />
          ) : null}

          {tab === 'not_tagged' || tab === 'new_tags' ? (
            <Pressable
              onPress={() => void handleFindNearestTag()}
              disabled={findingNearest}
              style={({ pressed }) => [
                styles.nearestBtn,
                findingNearest && { opacity: 0.6 },
                pressed && !findingNearest && { opacity: 0.85 },
              ]}
            >
              <AppText size={14} weight={800} color="#FFFFFF">
                {findingNearest
                  ? 'Finding nearest tag…'
                  : nearestHit
                    ? `Find nearest tag · Last: …${nearestHit.epc.slice(-6)} (${nearestHit.pct}%)`
                    : 'Find nearest tag (hold close)'}
              </AppText>
            </Pressable>
          ) : null}

          {nearestError ? (
            <AppText size={12} weight={700} color={SV.redDark}>{nearestError}</AppText>
          ) : null}
        </View>

        {tab === 'not_tagged' ? (
          <FlatList
            data={notTagged}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.list}
            getItemLayout={(_, i) => ({ length: SCAN_ROW_HEIGHT, offset: SCAN_ROW_HEIGHT * i, index: i })}
            renderItem={({ item }) => (
              <ScanListRow
                variant="not_tagged"
                title={item.name}
                subtitle={`${item.assetCode}${item.categoryName ? ` · ${item.categoryName}` : ''}`}
                onPress={() =>
                  setLinkModal({
                    mode: 'asset-first',
                    asset: { id: item.id, name: item.name, code: item.assetCode, subtitle: `${item.assetCode} · no tag` },
                  })
                }
              />
            )}
          />
        ) : null}

        {tab === 'new_tags' ? (
          <FlatList
            ref={newTagsListRef}
            data={newTags}
            keyExtractor={(item) => item.epc}
            contentContainerStyle={styles.list}
            onScrollToIndexFailed={() => {}}
            renderItem={({ item }) => {
              const isNearest = nearestHit?.epc === item.epc;
              return (
                <View style={isNearest ? styles.nearestHighlight : undefined}>
                  <ScanListRow
                    variant="unknown"
                    title={formatEpcShort(item.epc)}
                    subtitle={`${formatEpcGrouped(item.epc)} · not assigned`}
                    rssi={item.rssi}
                    badge={isNearest ? `Nearest · ${nearestHit!.pct}%` : undefined}
                    badgeTone={isNearest ? 'purple' : undefined}
                    onPress={() =>
                      setLinkModal({
                        mode: 'tag-first',
                        initialEpc: item.epc,
                        initialNearestPct: isNearest ? nearestHit!.pct : null,
                      })
                    }
                  />
                </View>
              );
            }}
          />
        ) : null}

        {tab === 'tagged' ? (
          <FlatList
            data={tagged}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.list}
            getItemLayout={(_, i) => ({ length: SCAN_ROW_HEIGHT, offset: SCAN_ROW_HEIGHT * i, index: i })}
            renderItem={({ item }) => (
              <ScanListRow
                variant="found"
                title={item.name}
                subtitle={`${item.assetCode}${item.currentEpc ? ` · tag ${formatEpcShort(item.currentEpc)}` : ''}`}
                onPress={() =>
                  setLinkModal({
                    mode: 'change',
                    asset: { id: item.id, name: item.name, code: item.assetCode, currentEpc: item.currentEpc },
                  })
                }
              />
            )}
          />
        ) : null}

        {tab === 'assigned_now' ? (
          <FlatList
            data={assignedNow}
            keyExtractor={(item) => item.clientId}
            contentContainerStyle={styles.list}
            renderItem={({ item }) => (
              <ScanListRow
                variant="assigned_now"
                title={item.assetName}
                subtitle={`${item.assetCode} · tag ${formatEpcShort(item.epc)}`}
                badge="Assigned"
                onPress={() => setUndoItem(item)}
              />
            )}
          />
        ) : null}

        <View style={[styles.footer, { paddingBottom: Math.max(12, insets.bottom + 4) }]}>
          <View style={{ flex: 1 }}>
            <AppText size={15} weight={800} color={SV.ink}>{notTaggedCount.toLocaleString()} still not tagged</AppText>
            <AppText size={12} color={SV.muted}>Finish any time; the rest stay here</AppText>
          </View>
          <Pressable
            onPress={() =>
              nav.navigate('SV-08', {
                locationName,
                total,
                taggedCount,
                startTaggedCount: startTaggedCount ?? taggedCount,
                assigned: assignedNow,
                changedCount,
                blockedCount: 0,
              })
            }
            style={styles.finishBtn}
          >
            <AppText size={16} weight={800} color="#FFFFFF">Finish</AppText>
          </Pressable>
        </View>

        <LinkTagSheet
          visible={!!linkModal}
          onClose={() => { setLinkModal(null); void reload(); }}
          mode={linkModal?.mode ?? 'asset-first'}
          asset={linkModal?.asset}
          initialEpc={linkModal?.initialEpc}
          initialNearestPct={linkModal?.initialNearestPct}
          nearbyTags={newTags.map((t) => ({ epc: t.epc, subtitle: 'Read in this session' }))}
          locationPath={locationPath}
          onLinked={({ assetId, epc, clientId }) => {
            if (linkModal?.mode === 'change') {
              setChangedCount((c) => c + 1);
            } else {
              const name = linkModal?.asset?.name ?? 'Asset';
              const code = linkModal?.asset?.code ?? '';
              setAssignedNow((prev) => [{ assetId, assetName: name, assetCode: code, epc, clientId }, ...prev]);
              setNewTags((prev) => prev.filter((x) => x.epc !== epc));
            }
            void reload();
          }}
          onLocate={(epc) => { setLinkModal(null); nav.navigate('SC-08', { epc, name: epc, locateOnly: true }); }}
        />

        <ActionSheet
          visible={!!undoItem}
          onClose={() => setUndoItem(null)}
          title={undoItem?.assetName}
          subtitle={undoItem ? `${undoItem.assetCode} · linked to ${formatEpcShort(undoItem.epc)}` : ''}
          footer={
            <Pressable onPress={() => setUndoItem(null)} style={{ alignItems: 'center', paddingVertical: 8 }}>
              <AppText size={16} weight={700} color={SV.inkSoft}>Cancel</AppText>
            </Pressable>
          }
        >
          <SheetOptionButton
            title="Undo this tag link"
            subtitle="Removes the tag from this asset and puts it back in Not tagged"
            variant="danger"
            onPress={() => void handleUndo()}
          />
        </ActionSheet>
      </View>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: SV.bg },
  top: { paddingHorizontal: 14, paddingTop: 10, gap: 8 },
  nearestBtn: {
    height: 44,
    borderRadius: 12,
    backgroundColor: SV.assignPurple,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  nearestHighlight: {
    borderRadius: 14,
    borderWidth: 2,
    borderColor: SV.assignPurple,
    overflow: 'hidden',
  },
  list: { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 20, gap: 6 },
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
