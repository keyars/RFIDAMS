import { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { keptAudits, type KeptAudit } from '../../scan/sessions';
import { loadActiveRun, type TagRunRow } from '../../tagging/store';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { EmptyState } from '../../ui/EmptyState';
import { requireScanner } from '../../reader';
import { useTheme } from '../../theme/ThemeProvider';
import { tokens } from '../../theme/tokens';
import { useDevice } from '../../device/deviceStore';
import { useSync } from '../../sync/syncStore';
import { timeInZone, type Period } from '../../dashboard/dates';
import { int } from '../../dashboard/format';
import { buildAudits, buildCards, buildLists, buildProgress, type CardId, type ListTab, type TaskItem } from '../../dashboard/model';
import { useDashboard } from '../../dashboard/useDashboard';
import { ActiveTaskCard, AuditRows, CategoryCoverage, DataCard, FoundVsMissing, H2, ListRows, Panel, ProgressBars, QuickGrid, WaitingRow, type Quick } from './parts';

const PERIODS: Array<{ id: Period; name: string; title: string }> = [
  { id: 'today', name: 'Today', title: 'Today at a glance' },
  { id: 'week', name: 'Week', title: 'This week at a glance' },
  { id: 'month', name: 'Month', title: 'This month at a glance' },
];
const T = tokens.type_color as unknown as Record<string, [string, string, string]>;
const QUICK: Array<Quick & { permission?: string; scanner?: boolean; go: string }> = [
  { id: 'audit', name: 'Start audit', hex: '#16A34A', tint: '#EAF7EF', text: '#126B34', icon: 'M9 4h6v3H9zM9 5H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-3M9 14l2 2 4-4', permission: 'audit.execute_handheld', scanner: true, go: 'SC-01' },
  { id: 'tag', name: 'Tag assign', hex: T.tagging![0], tint: '#F3EEFE', text: '#5B21B6', icon: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z', go: 'TA-01' },
  { id: 'find', name: 'Find missing', hex: '#DC2626', tint: '#FDEEEE', text: '#A61B1B', icon: 'M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15zM21 21l-5.2-5.2', go: 'F-01' },
  { id: 'lookup', name: 'Look up', hex: '#0284C7', tint: '#EAF5FC', text: '#035C8F', icon: 'M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M7 12h10', scanner: true, go: 'SC-05' },
];

/** D-01: the first screen after sign-in. Every number is counted from the local database or the server's snapshot. */
export function D01Dashboard() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const [period, setPeriod] = useState<Period>('today');
  const [tab, setTab] = useState<ListTab>('due');
  const [kept, setKept] = useState<KeptAudit[]>([]);
  const [activeTagRun, setActiveTagRun] = useState<TagRunRow | null>(null);
  const branchId = useDevice((x) => x.workingBranch?.id ?? '');
  const branchName = useDevice((x) => x.workingBranch?.name ?? '');
  useFocusEffect(
    useCallback(() => {
      let off = false;
      void openDb()
        .then(async (db) => {
          const [k, tr] = await Promise.all([keptAudits(db), branchId ? loadActiveRun(db, branchId) : Promise.resolve(null)]);
          if (!off) { setKept(k); setActiveTagRun(tr); }
        })
        .catch(() => {});
      return () => { off = true; };
    }, [branchId]),
  );
  const data = useDashboard(period);
  const perms = useSync((s) => s.settings?.permissions ?? []);
  const syncStatus = useSync((s) => s.status);
  const syncError = useSync((s) => s.error);
  const now = Date.now();
  const s = data.settings;

  const model = useMemo(() => {
    if (!s || !data.facts) return null;
    return {
      cards: buildCards(data.snap, data.facts, s, period, now),
      audits: buildAudits(data.facts.tasks, s),
      progress: buildProgress(data.facts.tasks),
      lists: buildLists(data.facts.tasks, data.recovered, data.hits, s, now),
    };
  }, [s, data.facts, data.snap, data.recovered, data.hits, period]);

  const go = (id: string, params?: object) => nav.navigate(id, params);
  const scanGo = (id: string) => { if (requireScanner()) go(id); };

  if (!s || !model || !data.facts) {
    return (
      <ScreenFrame routeId="D-01" frame="tab" title="Dashboard">
        <View style={{ flex: 1, padding: 16 }}>
          <EmptyState title={syncStatus === 'failed' ? 'The dashboard could not load' : 'Getting your dashboard ready'} hint={syncError ?? 'The first download needs a connection.'} />
        </View>
      </ScreenFrame>
    );
  }

  const active = data.facts.tasks.find((t) => t.kind === 'audit' && (t.status === 'in_progress' || t.status === 'on_hold')) ?? null;
  const started = active?.startedAt ? `Started ${timeInZone(active.startedAt, s.timeZone)}` : null;
  const cardById = Object.fromEntries(model.cards.map((x) => [x.id, x])) as Record<CardId, (typeof model.cards)[number]>;
  const tabs: Array<{ id: ListTab; name: string }> = [{ id: 'due', name: 'Due today' }, { id: 'overdue', name: 'Overdue' }, { id: 'recovered', name: 'Recovered' }, { id: 'watch', name: 'Watchlist near me' }, { id: 'redo', name: 'To redo' }];
  const quick = QUICK.filter((q) => !q.permission || perms.includes(q.permission));
  const snapAge = data.snapAt && data.snap ? Date.now() - data.snapAt : null;

  const taskTarget = (id: string, kind?: string) => (kind === 'redo' ? go('SC-01') : go('T-02', { id }));
  const widgets: Record<string, React.ReactNode> = {
    active_task: active ? (
      <ActiveTaskCard key="a" task={active} started={started} onContinue={() => scanGo('SC-03')} />
    ) : activeTagRun ? (
      <View key="atag" style={{ padding: 14, borderRadius: 16, backgroundColor: '#F3EEFE', borderWidth: 1.5, borderColor: '#7C3AED', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <View style={{ flex: 1 }}>
          <AppText size={11} weight={800} color="#5B21B6">TAGGING IN PROGRESS</AppText>
          <AppText head weight={800} size={16} color="#1E293B" numberOfLines={1}>{activeTagRun.scopeLabel}</AppText>
          <AppText size={13} color="#475569">
            {int(activeTagRun.doneCount)} of {int(activeTagRun.targetCount)} tagged
          </AppText>
        </View>
        <Pressable
          accessibilityRole="button"
          onPress={() => go('SC-04', { runId: activeTagRun.id })}
          style={{ paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, backgroundColor: '#7C3AED' }}
        >
          <AppText size={13} weight={800} color="#FFFFFF">Continue</AppText>
        </Pressable>
      </View>
    ) : null,
    data_cards: (
      <View key="cards" style={{ gap: 10 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <H2 size={18}>{PERIODS.find((p) => p.id === period)!.title}</H2>
          <AppText size={13} color={c.muted}>Tap a card for details</AppText>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 10, justifyContent: 'space-between' }}>
          {model.cards.filter((x) => x.id !== 'waiting').map((card) => <DataCard key={card.id} card={card} onPress={() => (['audited', 'coverage', 'accuracy'].includes(card.id) ? go('D-03') : go('D-02', { card: card.id, period }))} />)}
        </View>
        <WaitingRow card={cardById.waiting} onPress={() => go('SY-01')} />
        {snapAge !== null && snapAge > 5 * 60_000 ? <AppText size={12} color={c.muted}>Branch numbers as of {new Date(data.snapAt!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</AppText> : null}
      </View>
    ),
    my_audits: (
      <Panel key="audits">
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <H2>My audits</H2>
          <Pressable accessibilityRole="button" onPress={() => go('T-01')}><AppText size={14} weight={700} color={c.primary}>All</AppText></Pressable>
        </View>
        {model.audits.length ? <AuditRows rows={model.audits} onPress={(r) => go('T-02', { id: r.id })} /> : <AppText size={14} color={c.muted}>No audits yet.</AppText>}
      </Panel>
    ),
    audit_progress: (
      <Panel key="progress" onPress={() => go('D-03')}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}><H2>Audit progress by location</H2><AppText size={13} color={c.muted}>today</AppText></View>
        {model.progress.length ? <ProgressBars rows={model.progress} /> : <AppText size={14} color={c.muted}>No audits to do.</AppText>}
      </Panel>
    ),
    found_vs_missing: (
      <Panel key="fvm" gap={8} onPress={() => go('D-04')}>
        <H2>Found vs missing · last 14 days</H2>
        <View style={{ flexDirection: 'row', gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: '#16A34A' }} /><AppText size={12} color={c.muted}>Found per day</AppText></View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: '#DC2626' }} /><AppText size={12} color={c.muted}>New missing per day</AppText></View>
        </View>
        {data.snap ? <FoundVsMissing days={data.snap.foundVsMissing} /> : <AppText size={14} color={c.muted}>Not downloaded yet.</AppText>}
        <AppText size={12} color={c.muted}>Missing uses its own smaller scale under the line.</AppText>
      </Panel>
    ),
    category_coverage: (
      <Panel key="cats" onPress={() => go('D-03')}>
        <H2>Coverage by category · 30 days</H2>
        {data.snap && data.snap.categoryCoverage.length ? <CategoryCoverage cats={data.snap.categoryCoverage} overall={data.snap.coverage.pct} /> : <AppText size={14} color={c.muted}>Not downloaded yet.</AppText>}
      </Panel>
    ),
    scans_per_hour: (
      <Panel key="sph" gap={8} onPress={() => go('D-05')}>
        <H2>My scans per hour · today</H2>
        <AppText size={14} color={c.muted}>No scans yet today. They appear here as you count.</AppText>
      </Panel>
    ),
    lists: (
      <Panel key="lists">
        <H2>Lists</H2>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {tabs.map((t) => {
            const on = tab === t.id;
            return (
              <Pressable key={t.id} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => setTab(t.id)} style={{ height: 36, paddingHorizontal: 12, borderRadius: 999, borderWidth: 2, borderColor: on ? c.primary : c.inputBorder, backgroundColor: on ? c.primaryTint : c.card, justifyContent: 'center' }}>
                <AppText size={13} weight={700} color={on ? '#1747C7' : c.textSecondary}>{t.name} · {model.lists[t.id].length}</AppText>
              </Pressable>
            );
          })}
        </View>
        {model.lists[tab].length ? <ListRows rows={model.lists[tab]} onPress={(r) => (tab === 'watch' ? scanGo('SC-08') : tab === 'recovered' ? go('I-08', { id: r.id }) : taskTarget(r.id, tab === 'redo' ? 'redo' : undefined))} /> : <AppText size={14} color={c.muted}>Nothing here.</AppText>}
      </Panel>
    ),
    quick_actions: (
      <View key="quick" style={{ gap: 10 }}>
        <H2>Quick actions</H2>
        <QuickGrid items={quick} onPress={(q) => { const def = QUICK.find((x) => x.id === q.id)!; def.scanner ? scanGo(def.go) : go(def.go); }} />
      </View>
    ),
  };

  return (
    <ScreenFrame routeId="D-01" frame="tab" title="Dashboard">
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 14, gap: 16 }} refreshControl={<RefreshControl refreshing={data.refreshing} onRefresh={() => void data.refresh()} />}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View accessibilityRole="radiogroup" style={{ flex: 1, flexDirection: 'row', gap: 4, padding: 4, borderRadius: 14, backgroundColor: '#E3E8F0' }}>
            {PERIODS.map((p) => {
              const on = period === p.id;
              return (
                <Pressable key={p.id} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={() => setPeriod(p.id)} style={{ flex: 1, height: 40, borderRadius: 10, backgroundColor: on ? '#FFFFFF' : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                  <AppText size={14} weight={700} color={on ? c.text : c.muted}>{p.name}</AppText>
                </Pressable>
              );
            })}
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Customize dashboard" onPress={() => go('D-06')} style={{ width: 48, height: 48, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: 1, alignItems: 'center', justifyContent: 'center' }}>
            <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={c.text} strokeWidth={2} strokeLinecap="round"><Path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M16 4v4M10 10v4M18 16v4" /></Svg>
          </Pressable>
        </View>
        {kept.length ? (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <H2>My audits</H2>
              <Pressable accessibilityRole="button" onPress={() => go('A-07')} hitSlop={8}><AppText size={14} weight={700} color={c.primary}>See all</AppText></Pressable>
            </View>
            {kept.map((k) => (
              <Pressable key={k.id} accessibilityRole="button" accessibilityLabel={`${k.locationName}. ${k.reason}`} onPress={() => nav.navigate(k.status === 'scanning' || k.status === 'paused' ? 'SC-03' : 'SC-10', { sessionId: k.id })} style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 16, backgroundColor: c.card, borderWidth: 1, borderColor: k.status === 'failed' ? c.danger : c.cardBorder }}>
                <View style={{ flex: 1 }}>
                  <AppText head weight={800} size={16} numberOfLines={1}>{k.locationName}</AppText>
                  <AppText size={13} color={k.status === 'failed' ? c.dangerText : c.muted}>{k.reason}</AppText>
                </View>
                <AppText size={20} color={c.faint}>›</AppText>
              </Pressable>
            ))}
          </View>
        ) : null}
        {data.layout.filter((w) => w.visible).map((w) => widgets[w.key]).filter(Boolean)}
        <AppText size={12} color={c.faint} style={{ textAlign: 'center' }}>{branchName} · {int(data.facts.assetCount)} assets on this handheld</AppText>
      </ScrollView>
    </ScreenFrame>
  );
}
