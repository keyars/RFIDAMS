import { useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, SectionList, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { useShell } from '../../state/shellStore';
import { reader } from '../../reader';
import { useSync } from '../../sync/syncStore';
import { syncBranch } from '../../sync/engine';
import { ago, formatDate } from '../../dashboard/dates';
import { int } from '../../dashboard/format';
import { useLocal } from '../../inventory/hooks';
import { useTasks } from '../../tasks/useTasks';
import { readMyAudits } from '../../tasks/myAudits';
import { DEFAULT_PREFS, readTaskPrefs, saveTaskPrefs, type TaskPrefs } from '../../tasks/prefs';
import { KIND_COLOR, KIND_LABEL, MONTHS, dueLabel, groupByPlace, monthGrid, shiftMonth, sortRows, tabOf, view, weekday, type Filter, type Tab, type TaskRow } from '../../tasks/model';
import { Segmented, TaskRowView } from './parts';

const TABS: Array<{ id: Tab; label: string }> = [{ id: 'today', label: 'Today' }, { id: 'upcoming', label: 'Upcoming' }, { id: 'overdue', label: 'Overdue' }, { id: 'done', label: 'Done' }];
const EMPTY_TAB: Record<Tab, string> = { today: 'Nothing due today', upcoming: 'Nothing coming up', overdue: 'Nothing is late', done: 'Nothing finished in the last 30 days' };
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** T-01: everything assigned to this person in the working branch, from the handheld's copy (works offline). */
export function T01Tasks() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const person = useDevice((s) => s.lastLoginId);
  const branchId = useSync((s) => s.settings?.branch?.id ?? null);
  const lastSyncedAt = useSync((s) => s.lastSyncedAt);
  const syncFailed = useSync((s) => (s.status === 'failed' ? s.error : null));
  const { data, error, loading, reload, today, dateFormat, ready } = useTasks();
  const rejected = useLocal(async (db) => (await readMyAudits(db)).filter((a) => a.status === 'rejected' && a.canReAudit).length, [lastSyncedAt]);

  const [prefs, setPrefs] = useState<TaskPrefs | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [cal, setCal] = useState<{ year: number; month: number } | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => { let off = false; void openDb().then((db) => readTaskPrefs(db, person)).then((p) => { if (!off) setPrefs(p); }).catch(() => { if (!off) setPrefs(DEFAULT_PREFS); }); return () => { off = true; }; }, [person]);
  const p = prefs ?? DEFAULT_PREFS;
  const change = (patch: Partial<TaskPrefs>) => { const next = { ...p, ...patch }; setPrefs(next); void openDb().then((db) => saveTaskPrefs(db, person, next)).catch(() => {}); };

  const rows = data ?? [];
  // Keep the tab badge equal to what this screen counts (today + late), also after local changes
  useEffect(() => {
    if (!today || !data) return;
    useShell.getState().patch({ newTaskCount: data.filter((r) => { const t = tabOf(r, today); return t === 'today' || t === 'overdue'; }).length });
  }, [data, today]);

  const v = useMemo(() => (today ? view(rows, today, p.tab, filter) : null), [rows, today, p.tab, filter]);
  // A type chip that no longer has tasks (after a sync) falls back to All
  useEffect(() => { if (v && filter !== 'all' && !v.kinds.includes(filter)) setFilter('all'); }, [v, filter]);

  const ym = cal ?? (today ? { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) } : { year: 2026, month: 1 });
  const selected = day ?? today;
  const grid = useMemo(() => (today ? monthGrid(ym.year, ym.month, rows, today) : []), [rows, today, ym.year, ym.month]);
  const dayRows = useMemo(() => sortRows(rows.filter((r) => r.due === selected), 'today'), [rows, selected]);

  const open = (t: TaskRow) => nav.navigate('T-02', { kind: t.kind, id: t.id });
  const refresh = async () => {
    setRefreshing(true);
    try { if (branchId) await syncBranch(branchId, { withAssets: false }).catch(() => {}); await reload(); rejected.reload(); } finally { setRefreshing(false); }
  };

  const sections = (() => {
    if (!v || !today) return [];
    if (p.mode === 'calendar') return [{ title: '', data: dayRows }];
    return p.grouped ? groupByPlace(v.rows).map((g) => ({ title: g.title, data: g.rows })) : [{ title: '', data: v.rows }];
  })();

  const header = (
    <View style={{ gap: 12, paddingBottom: 4 }}>
      {!reader.integrated ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => nav.navigate('MA-01')}
          style={({ pressed }) => ({
            padding: 16,
            borderRadius: 18,
            backgroundColor: '#0F766E',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            opacity: pressed ? 0.85 : 1,
            transform: [{ scale: pressed ? 0.98 : 1 }],
          })}
        >
          <View style={{ width: 46, height: 46, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="checkSquare" size={24} color="#FFFFFF" />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <AppText head weight={800} size={17} color="#FFFFFF">Manual &amp; QR Checklist Audit</AppText>
            <AppText size={13} color="#CCFBF1">Tick assets manually or verify with Camera QR / Barcode</AppText>
          </View>
          <Icon name="chevronRight" size={18} color="#FFFFFF" />
        </Pressable>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <Segmented items={[{ id: 'list', label: 'List', icon: 'list' }, { id: 'calendar', label: 'Calendar', icon: 'calendar' }]} value={p.mode} onChange={(m) => change({ mode: m })} />
        <Pressable accessibilityRole="button" accessibilityLabel={`My audits${rejected.data ? `, ${rejected.data} sent back` : ''}`} onPress={() => nav.navigate('A-07')}
          style={{ height: 48, paddingHorizontal: 14, borderRadius: 14, borderWidth: 2, borderColor: c.inputBorder, backgroundColor: c.card, justifyContent: 'center' }}>
          <AppText size={15} weight={800} color={c.successText}>My audits</AppText>
          {rejected.data ? <View style={{ position: 'absolute', top: -4, right: -4, width: 12, height: 12, borderRadius: 6, backgroundColor: c.danger, borderWidth: 2, borderColor: c.card }} /> : null}
        </Pressable>
      </View>

      {p.mode === 'list' && v ? (
        <>
          <View style={{ flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: c.cardBorder }}>
            {TABS.map((t) => {
              const on = p.tab === t.id;
              const n = v.counts[t.id];
              return (
                <Pressable key={t.id} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={`${t.label}, ${n}`} onPress={() => change({ tab: t.id })}
                  style={{ flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: on ? c.primary : 'transparent' }}>
                  <AppText size={14} weight={800} color={on ? c.text : c.muted} numberOfLines={1}>
                    {t.label} <AppText size={14} weight={800} color={t.id === 'overdue' && n ? c.danger : on ? c.primary : c.faint}>{n}</AppText>
                  </AppText>
                </Pressable>
              );
            })}
          </View>
          {v.kinds.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {(['all', ...v.kinds] as Filter[]).map((k) => {
                const on = filter === k;
                return (
                  <Pressable key={k} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => setFilter(k)}
                    style={{ height: 40, paddingHorizontal: 16, borderRadius: 999, borderWidth: 1.5, borderColor: on ? '#0B1B3F' : c.inputBorder, backgroundColor: on ? '#0B1B3F' : c.card, justifyContent: 'center' }}>
                    <AppText size={15} weight={700} color={on ? '#FFFFFF' : c.text}>{k === 'all' ? 'All' : KIND_LABEL[k]}{on && k !== 'all' ? ` · ${v.counts[p.tab]}` : ''}</AppText>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <AppText size={13} color={c.muted}>{int(v.rows.length)} {v.rows.length === 1 ? 'task' : 'tasks'}</AppText>
            <Pressable accessibilityRole="switch" accessibilityState={{ checked: p.grouped }} onPress={() => change({ grouped: !p.grouped })} hitSlop={8}>
              <AppText size={14} weight={800} color={c.primary}>{p.grouped ? 'Show as one list' : 'Group by location'}</AppText>
            </Pressable>
          </View>
        </>
      ) : null}

      {p.mode === 'calendar' && today ? (
        <>
          <View style={{ padding: 14, borderRadius: 18, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder, gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Pressable accessibilityRole="button" accessibilityLabel="Previous month" onPress={() => setCal(shiftMonth(ym.year, ym.month, -1))} hitSlop={10} style={{ padding: 4 }}><Icon name="back" size={18} color={c.text} /></Pressable>
              <AppText head weight={800} size={17} style={{ flex: 1 }}>{MONTHS[ym.month - 1]} {ym.year}</AppText>
              <Pressable accessibilityRole="button" accessibilityLabel="Next month" onPress={() => setCal(shiftMonth(ym.year, ym.month, 1))} hitSlop={10} style={{ padding: 4 }}><Icon name="chevronRight" size={18} color={c.text} /></Pressable>
              <Pressable accessibilityRole="button" onPress={() => nav.navigate('CA-01')} hitSlop={8}><AppText size={14} weight={800} color={c.primary}>Full calendar ›</AppText></Pressable>
            </View>
            <View style={{ flexDirection: 'row' }}>{WEEK.map((w) => <AppText key={w} size={12} weight={700} color={c.muted} style={{ flex: 1, textAlign: 'center' }}>{w}</AppText>)}</View>
            {grid.map((week) => (
              <View key={week[0]!.date} style={{ flexDirection: 'row' }}>
                {week.map((d) => {
                  const sel = d.date === selected;
                  return (
                    <Pressable key={d.date} accessibilityRole="button" accessibilityLabel={`${weekday(d.date)} ${d.day}, ${d.count} ${d.count === 1 ? 'task' : 'tasks'}`} accessibilityState={{ selected: sel }}
                      onPress={() => { setDay(d.date); if (!d.inMonth) setCal({ year: Number(d.date.slice(0, 4)), month: Number(d.date.slice(5, 7)) }); }}
                      style={{ flex: 1, alignItems: 'center', paddingVertical: 4 }}>
                      <View style={{ width: 42, height: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', gap: 3, backgroundColor: d.today ? c.primary : 'transparent', borderWidth: sel && !d.today ? 2 : 0, borderColor: c.primary }}>
                        <AppText size={16} weight={700} color={d.today ? '#FFFFFF' : !d.inMonth ? c.faint : d.late ? c.dangerText : c.text}>{d.day}</AppText>
                        <View style={{ flexDirection: 'row', gap: 3, height: 6, alignItems: 'center' }}>
                          {d.dots.map((k) => <View key={k} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: d.today ? '#FFFFFF' : KIND_COLOR[k].fg }} />)}
                          {d.more ? <AppText size={9} weight={800} color={d.today ? '#FFFFFF' : c.muted}>+</AppText> : null}
                        </View>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </View>
          {selected ? (
            <AppText size={12} weight={800} color={c.muted} style={{ letterSpacing: 0.5 }}>
              {`${weekday(selected)} ${Number(selected.slice(8))} ${MONTHS[Number(selected.slice(5, 7)) - 1]!.toUpperCase()} · ${dayRows.length} ${dayRows.length === 1 ? 'TASK' : 'TASKS'}${selected === today ? ' · TODAY' : selected < today ? ' · PAST' : ''}`}
            </AppText>
          ) : null}
        </>
      ) : null}
    </View>
  );

  const body = (() => {
    if (!ready || (loading && !data)) return <EmptyState title="Getting your tasks ready" hint={syncFailed ?? 'Tasks arrive with the first download.'} />;
    if (error) return <View style={{ gap: 12 }}><EmptyState title="Could not read your tasks" hint={error} /><Button label="Try again" onPress={() => void reload()} /></View>;
    if (!rows.length) return <EmptyState title="Nothing assigned to you" hint={lastSyncedAt ? `Last checked ${ago(lastSyncedAt, Date.now())}. New tasks arrive with the next sync.` : 'New tasks arrive with the next sync.'} />;
    if (p.mode === 'calendar') return dayRows.length ? null : <EmptyState title="Nothing on this day" hint={selected ? formatDate(selected, dateFormat) : undefined} />;
    return v && !v.rows.length ? <EmptyState title={EMPTY_TAB[p.tab]} hint={filter !== 'all' ? `Showing ${KIND_LABEL[filter as keyof typeof KIND_LABEL].toLowerCase()} tasks only.` : undefined} /> : null;
  })();

  return (
    <ScreenFrame routeId="T-01" frame="tab" title="Tasks">
      <SectionList
        sections={body ? [] : sections}
        keyExtractor={(t) => t.key}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ padding: 16, gap: 10 }}
        ListHeaderComponent={header}
        ListFooterComponent={body ? <View style={{ paddingTop: 8 }}>{body}</View> : null}
        renderSectionHeader={({ section }) => (section.title ? <AppText size={12} weight={800} color={c.muted} style={{ letterSpacing: 0.5, marginTop: 6 }}>{section.title.toUpperCase()} · {section.data.length}</AppText> : null)}
        renderItem={({ item }) => <TaskRowView t={item} due={today ? dueLabel(item, today, dateFormat) : { text: '', late: false }} onPress={() => open(item)} />}
        initialNumToRender={12}
        windowSize={7}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      />
    </ScreenFrame>
  );
}
