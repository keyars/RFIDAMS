import { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { openDb } from '../../data/db/open';
import { reader } from '../../reader';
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
  } | null>(null);
  const [undoItem, setUndoItem] = useState<AssignedRecord | null>(null);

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
              text="Grey = no tag yet. Tap an asset, then read the tag you stuck on it."
            />
          ) : tab === 'new_tags' ? (
            <BulkBar
              tone="purple"
              text="Pull the trigger to read nearby tags. Tap one to assign it to an asset."
            />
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
            data={newTags}
            keyExtractor={(item) => item.epc}
            contentContainerStyle={styles.list}
            renderItem={({ item }) => (
              <ScanListRow
                variant="unknown"
                title={formatEpcShort(item.epc)}
                subtitle={`${formatEpcGrouped(item.epc)} · not assigned`}
                rssi={item.rssi}
                onPress={() => setLinkModal({ mode: 'tag-first', initialEpc: item.epc })}
              />
            )}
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
          onLocate={(epc) => { setLinkModal(null); nav.navigate('SC-08', { epc, name: epc }); }}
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
