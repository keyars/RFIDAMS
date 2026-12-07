import { useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { useTheme } from '../../theme/ThemeProvider';
import { useSync } from '../../sync/syncStore';
import { syncBranch } from '../../sync/engine';
import { openDb } from '../../data/db/open';
import { deleteUnfinishedAudit } from '../../scan/sessions';
import { flushOutbox } from '../../outbox/outbox';
import { requireScanner } from '../../reader';
import { useLocal } from '../../inventory/hooks';
import { auditLine, filterOf, readMyAudits, type AuditFilter, type MyAudit } from '../../tasks/myAudits';

const FILTERS: Array<{ id: AuditFilter; label: string }> = [{ id: 'all', label: 'All' }, { id: 'on_hold', label: 'On hold' }, { id: 'waiting', label: 'Waiting' }, { id: 'approved', label: 'Approved' }, { id: 'rejected', label: 'Rejected' }];
type Look = { edge: string; chipBg: string; chipFg: string; chip: string };

/** A-07: the audits this person ran in the last 90 days, from any handheld, plus what is still on this one. */
export function A07MyAudits() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const params = (useRoute().params ?? {}) as { filter?: AuditFilter };
  const s = useSync((x) => x.settings);
  const [filter, setFilter] = useState<AuditFilter>(FILTERS.some((f) => f.id === params.filter) ? params.filter! : 'all');
  const [refreshing, setRefreshing] = useState(false);
  const going = useRef(false);
  const list = useLocal(readMyAudits, []);
  const all = list.data ?? [];
  const counts = useMemo(() => { const n: Record<AuditFilter, number> = { all: all.length, on_hold: 0, waiting: 0, approved: 0, rejected: 0 }; for (const a of all) n[filterOf(a)] += 1; return n; }, [all]);
  const rows = filter === 'all' ? all : all.filter((a) => filterOf(a) === filter);

  const look = (a: MyAudit): Look => {
    switch (a.status) {
      case 'on_hold': return { edge: '#CA8A04', chipBg: c.warningTint, chipFg: c.warningText, chip: 'On hold' };
      case 'in_progress': return { edge: '#CA8A04', chipBg: c.warningTint, chipFg: c.warningText, chip: 'Counting' };
      case 'sending': return { edge: c.primary, chipBg: c.primaryTint, chipFg: c.primary, chip: 'Waiting to sync' };
      case 'failed': return { edge: c.danger, chipBg: c.dangerTint, chipFg: c.dangerText, chip: 'Not sent' };
      case 'waiting': return { edge: c.primary, chipBg: c.primaryTint, chipFg: c.primary, chip: 'Waiting for approval' };
      case 'approved': return { edge: c.success, chipBg: c.successTint, chipFg: c.successText, chip: 'Approved' };
      case 'rejected': return { edge: c.danger, chipBg: c.dangerTint, chipFg: c.dangerText, chip: a.canReAudit ? 'Rejected · re-audit' : 'Rejected' };
    }
  };

  const once = (fn: () => void) => { if (going.current) return; going.current = true; fn(); setTimeout(() => { going.current = false; }, 800); };
  const reAudit = (a: MyAudit) => once(() => {
    if (!a.taskId) return;
    if (!a.locationId) { nav.navigate('T-02', { kind: 'audit', id: a.taskId }); return; }
    if (!requireScanner()) return;
    // A new session linked to the same task; the rejected report stays in this list
    nav.navigate('SC-03', { locationId: a.locationId, taskId: a.taskId, chosenBy: 'task' });
  });
  const openLocal = (a: MyAudit) => once(() => { if (a.localId) nav.navigate(a.status === 'in_progress' ? 'SC-03' : 'SC-10', { sessionId: a.localId }); });

  const refresh = async () => {
    setRefreshing(true);
    try {
      void flushOutbox().catch(() => {});
      if (s?.branch?.id) await syncBranch(s.branch.id, { withAssets: false }).catch((e) => Alert.alert('Could not refresh', e instanceof Error ? e.message : 'Try again when online.'));
      await list.reload();
    } finally { setRefreshing(false); }
  };

  const confirmDelete = (a: MyAudit) => {
    if (!a.localId) return;
    Alert.alert(
      'Delete unfinished audit?',
      `Permanently delete the unfinished audit for ${a.place}? All unsent scans for this session will be removed.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            void openDb().then((db) => deleteUnfinishedAudit(db, a.localId!)).then(() => list.reload());
          },
        },
      ],
    );
  };

  const card = ({ item: a }: { item: MyAudit }) => {
    const l = look(a);
    return (
      <View style={{ flexDirection: 'row', borderRadius: 16, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder, overflow: 'hidden' }}>
        <View style={{ width: 4, backgroundColor: l.edge }} />
        <View style={{ flex: 1, padding: 14, gap: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
            <AppText head weight={800} size={16} style={{ flex: 1 }} numberOfLines={2}>{a.place}</AppText>
            <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: l.chipBg }}><AppText size={12} weight={800} color={l.chipFg}>{l.chip}</AppText></View>
          </View>
          <AppText size={13} color={c.textSecondary}>{s ? auditLine(a, s.today, s.company.timeZone, s.company.dateFormat) : ''}</AppText>
          {a.status === 'rejected' && a.comment ? (
            <View style={{ padding: 10, borderRadius: 12, backgroundColor: c.dangerTint }}>
              <AppText size={14} color={c.dangerText}>{a.reviewer ? <AppText size={14} weight={800} color={c.dangerText}>{a.reviewer}: </AppText> : null}{a.comment}</AppText>
            </View>
          ) : null}
          {a.status === 'on_hold' && a.localId ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}><Button label="Open report" color="#CA8A04" tall={false} onPress={() => openLocal(a)} /></View>
              <View style={{ flex: 1 }}><Button label="Delete" kind="dangerSoft" tall={false} onPress={() => confirmDelete(a)} /></View>
            </View>
          ) : null}
          {a.status === 'on_hold' && !a.localId ? <AppText size={12} color={c.muted}>The report is on {a.deviceName ?? 'another handheld'}.</AppText> : null}
          {a.status === 'in_progress' && a.localId ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}><Button label="Continue audit" color="#16A34A" tall={false} onPress={() => { if (requireScanner()) openLocal(a); }} /></View>
              <View style={{ flex: 1 }}><Button label="Delete" kind="dangerSoft" tall={false} onPress={() => confirmDelete(a)} /></View>
            </View>
          ) : null}
          {(a.status === 'sending' || a.status === 'failed') && a.localId ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}><Button label="Open" kind="secondary" tall={false} onPress={() => openLocal(a)} /></View>
              <View style={{ flex: 1 }}><Button label="Delete" kind="dangerSoft" tall={false} onPress={() => confirmDelete(a)} /></View>
            </View>
          ) : null}
          {a.status === 'rejected' && a.canReAudit && a.taskId ? <View style={{ alignSelf: 'flex-start' }}><Button label="Start re-audit" kind="danger" tall={false} onPress={() => reAudit(a)} /></View> : null}
        </View>
      </View>
    );
  };

  return (
    <ScreenFrame routeId="A-07" frame="inner" title="My audits" sub="Status of audits you ran">
      <View style={{ paddingTop: 12 }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}>
          {FILTERS.map((f) => {
            const on = filter === f.id;
            return (
              <Pressable key={f.id} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => setFilter(f.id)}
                style={{ height: 40, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1.5, borderColor: on ? '#0B1B3F' : c.inputBorder, backgroundColor: on ? '#0B1B3F' : c.card, justifyContent: 'center' }}>
                <AppText size={15} weight={700} color={on ? '#FFFFFF' : c.text}>{f.label} {counts[f.id]}</AppText>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      <FlatList
        data={rows}
        keyExtractor={(a) => a.key}
        renderItem={card}
        contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        ListEmptyComponent={
          list.error ? <View style={{ gap: 12 }}><EmptyState title="Could not read your audits" hint={list.error} /><Button label="Try again" onPress={() => void list.reload()} /></View>
            : list.loading ? null
            : all.length ? <EmptyState title="None with this status" />
            : <EmptyState title="You have not run an audit yet" hint="Audits you count, on any handheld, show here for 90 days. Pull down to check again." />
        }
      />
    </ScreenFrame>
  );
}
