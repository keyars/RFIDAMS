import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '../../ui/AppText';
import { BackHeader } from '../../shell/BackHeader';
import {
  ActionSheet,
  BulkBar,
  FoldRow,
  formatEpcGrouped,
  formatEpcShort,
  KeypadSheet,
  NewReadsPill,
  ProgressStrip,
  ScanListRow,
  SheetOptionButton,
  SV,
  TabGrid,
} from '../../components/scan-v2';

/** Dev showcase of every Scan v2 shared component state (S3). */
export function SVDevComponents() {
  const nav = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const [auditTab, setAuditTab] = useState('found');
  const [assignTab, setAssignTab] = useState('not_tagged');
  const [foldOpen, setFoldOpen] = useState(false);
  const [newReads, setNewReads] = useState(12);
  const [actionOpen, setActionOpen] = useState(false);
  const [keypadOpen, setKeypadOpen] = useState(false);
  const [digits, setDigits] = useState('4233');

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <BackHeader title="Scan v2 · Components" sub="S3 shared component states" onBack={() => nav.goBack()} />
      <ScrollView contentContainerStyle={styles.body}>
        <AppText size={13} weight={800} color={SV.muted}>PROGRESS STRIP (AUDIT &amp; ASSIGN)</AppText>
        <ProgressStrip
          tone="green"
          progress={950 / 980}
          state="scanning"
          title="950 of 980 found"
          subtitle="1,007 tags read · 2:08"
          onRingPress={() => {}}
        />
        <ProgressStrip
          tone="purple"
          progress={605 / 640}
          state="paused"
          ringLabel="READ"
          title="605 of 640 tagged"
          subtitle="6 assigned now · 4 new tags read"
          onRingPress={() => {}}
        />

        <AppText size={13} weight={800} color={SV.muted} style={{ marginTop: 8 }}>3×2 AUDIT TAB GRID</AppText>
        <TabGrid
          columns={3}
          activeKey={auditTab}
          onSelect={setAuditTab}
          items={[
            { key: 'found', label: 'Found', count: 950, tone: 'green' },
            { key: 'missing', label: 'Missing', count: 30, tone: 'red', pendingDot: true },
            { key: 'not_tagged', label: 'Not tagged', count: 23, tone: 'slate', pendingDot: true },
            { key: 'unknown', label: 'Unknown tags', count: 10, tone: 'purple', pendingDot: true },
            { key: 'misplaced', label: 'Misplaced', count: 5, tone: 'amber', pendingDot: true },
            { key: 'from_lost', label: 'From lost', count: 8, tone: 'blue', pendingDot: true },
          ]}
        />

        <AppText size={13} weight={800} color={SV.muted} style={{ marginTop: 8 }}>2×2 ASSIGN TAB GRID</AppText>
        <TabGrid
          columns={2}
          activeKey={assignTab}
          onSelect={setAssignTab}
          items={[
            { key: 'not_tagged', label: 'Not tagged', count: 35, tone: 'slate' },
            { key: 'new_tags', label: 'New tags', count: 4, tone: 'purple' },
            { key: 'tagged', label: 'Tagged', count: 605, tone: 'green' },
            { key: 'assigned_now', label: 'Assigned now', count: 6, tone: 'purple' },
          ]}
        />

        <AppText size={13} weight={800} color={SV.muted} style={{ marginTop: 8 }}>NEW READS PILL &amp; BULK BARS</AppText>
        <NewReadsPill count={newReads} onPress={() => setNewReads(0)} />
        <BulkBar
          tone="slate"
          text="No tag, so these can’t be read. Each needs a decision before you submit."
          actionLabel="Mark all not here"
          onAction={() => {}}
        />
        <BulkBar
          tone="purple"
          text="Tags read that belong to no asset. Tap one to assign it."
          actionLabel="Ignore all"
          onAction={() => {}}
        />
        <BulkBar
          tone="amber"
          text="Read with a strong signal. Weak reads are folded below."
          actionLabel="Flag all to return"
          onAction={() => {}}
        />

        <AppText size={13} weight={800} color={SV.muted} style={{ marginTop: 8 }}>LIST ROW VARIANTS &amp; FOLD ROW</AppText>
        <ScanListRow variant="found" title="Dell Latitude 7450" subtitle="AST-001948 · Cabinet 1 · just now" onPress={() => setActionOpen(true)} />
        <ScanListRow variant="missing" title="Epson Projector EB-X51" subtitle="AST-000812 · Ceiling mount" onPress={() => setActionOpen(true)} />
        <ScanListRow variant="not_tagged" title="HP ProBook 450 G10" subtitle="AST-002208 · Laptops" onPress={() => setActionOpen(true)} />
        <ScanListRow
          variant="unknown"
          title={formatEpcShort('E2806894000040123F21')}
          subtitle={`${formatEpcGrouped('E2806894000040123F21')} · not assigned`}
          rssi={-46}
          onPress={() => setActionOpen(true)}
        />
        <ScanListRow variant="misplaced" title="Dell Latitude 5440" subtitle="AST-000431 · belongs to Room 304" rssi={-52} onPress={() => setActionOpen(true)} />
        <ScanListRow variant="from_lost" title="Cisco Switch 2960" subtitle="AST-000109 · missing since 12 Nov" onPress={() => setActionOpen(true)} />
        <ScanListRow variant="old_tag" title="Old tag of Dell Latitude 7450" subtitle="Replaced (Damaged) · not counted" />
        <ScanListRow variant="assigned_now" title="Zebra ZT411 label printer" subtitle="AST-002215 · ...40123F" badge="Assigned" onPress={() => setActionOpen(true)} />

        <FoldRow
          title="Maybe next door"
          subtitle="8 weak reads · not counted"
          count={8}
          expanded={foldOpen}
          onToggle={() => setFoldOpen((v) => !v)}
        >
          <ScanListRow variant="misplaced" title="HP EliteDesk 800" subtitle="AST-003011 · Room 305 · -74 dBm" rssi={-74} />
        </FoldRow>

        <AppText size={13} weight={800} color={SV.muted} style={{ marginTop: 8 }}>SHEETS</AppText>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Pressable onPress={() => setActionOpen(true)} style={styles.triggerBtn}>
            <AppText size={14} weight={700} color="#FFF">Open ActionSheet</AppText>
          </Pressable>
          <Pressable onPress={() => setKeypadOpen(true)} style={[styles.triggerBtn, { backgroundColor: SV.verifyBlue }]}>
            <AppText size={14} weight={700} color="#FFF">Open KeypadSheet</AppText>
          </Pressable>
        </View>
      </ScrollView>

      <ActionSheet
        visible={actionOpen}
        onClose={() => setActionOpen(false)}
        title="Brother QL-820 label printer"
        subtitle="AST-002101 · no tag · decide before you submit"
        footer={
          <Pressable onPress={() => setActionOpen(false)} style={{ alignItems: 'center', paddingVertical: 8 }}>
            <AppText size={16} weight={700} color={SV.inkSoft}>Cancel</AppText>
          </Pressable>
        }
      >
        <SheetOptionButton title="Assign a tag" subtitle="Stick a tag on it and link it now" variant="primary" onPress={() => setActionOpen(false)} />
        <SheetOptionButton title="Seen, no tag yet" subtitle="Checked by eye or by its QR or barcode label" variant="outline" onPress={() => setActionOpen(false)} />
        <SheetOptionButton title="Not here" subtitle="Counts as missing" variant="danger" onPress={() => setActionOpen(false)} />
      </ActionSheet>

      <KeypadSheet
        visible={keypadOpen}
        onClose={() => setKeypadOpen(false)}
        value={digits}
        onChangeValue={setDigits}
        matches={[
          { id: '1', name: 'Dell OptiPlex 7010', code: 'AST-104233', subline: 'Aisle A › Rack 02' },
          { id: '2', name: 'Steel cabinet 2-door', code: 'AST-114233', subline: 'Aisle D › Rack 08' },
        ]}
        onPickMatch={() => setKeypadOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: SV.bg },
  body: { padding: 14, gap: 10, paddingBottom: 32 },
  triggerBtn: {
    flex: 1,
    backgroundColor: SV.assignPurple,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
});
