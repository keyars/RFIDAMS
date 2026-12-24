import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { BottomSheet } from '../../ui/BottomSheet';
import { Icon } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { openDb } from '../../data/db/open';
import { int } from '../../dashboard/format';
import { useClock, useLocal } from '../../inventory/hooks';
import { NO_FILTERS, activeFilterCount, countAssets, distinctValues, groupCounts, pageAssets, type Filters, type Group, type ListRow, type Scope, type Sort, type TagFilter } from '../../inventory/queries';
import { serverNow, useSync } from '../../sync/syncStore';
import { syncBranch } from '../../sync/engine';
import { useDevice } from '../../device/deviceStore';
import { useShell } from '../../state/shellStore';
import { AssetRowView, HEADER_HEIGHT, ROW_HEIGHT } from './parts';

const PAGE = 40;
type Item = { t: 'h'; key: string; label: string } | { t: 'r'; key: string; row: ListRow };
const SORTS: Array<{ id: Sort; label: string }> = [{ id: 'last_seen', label: 'Last seen' }, { id: 'code', label: 'Code' }, { id: 'name', label: 'Name' }, { id: 'location', label: 'Location' }, { id: 'value', label: 'Value' }];
const GROUPS: Array<{ id: Group; label: string }> = [{ id: 'none', label: 'None' }, { id: 'location', label: 'Location' }, { id: 'category', label: 'Category' }, { id: 'status', label: 'Status' }, { id: 'custodian', label: 'Custodian' }];
const TAGS: Array<{ id: TagFilter; label: string }> = [{ id: 'tagged', label: 'Tagged' }, { id: 'not_tagged', label: 'Not tagged' }, { id: 'printed', label: 'Label printed' }];
const SEEN: Array<{ id: NonNullable<Filters['lastSeen']>; label: string }> = [{ id: 'today', label: 'Today' }, { id: '7', label: '7 days' }, { id: '30', label: '30 days' }, { id: 'over30', label: 'Over 30 days' }];
const AUDITED: Array<{ id: NonNullable<Filters['lastAudited']>; label: string }> = [{ id: 'week', label: 'This week' }, { id: 'month', label: 'This month' }, { id: 'overdue', label: 'Overdue' }];

/** Words for a status or condition code: the company's own labels from the lookup lists. */
function useLabels(listType: 'asset_status' | 'condition') {
  const { data } = useLocal(async (db) => new Map((await db.all<{ id: string; label: string | null; data: string }>('SELECT id, label, data FROM lookup_values WHERE list_type = ?', [listType])).map((r) => { let code = r.id; try { code = (JSON.parse(r.data) as { code?: string }).code ?? r.id; } catch { /* keep id */ } return [code, r.label ?? code] as const; })), [listType]);
  return (code: string) => data?.get(code) ?? code.replace(/_/g, ' ').replace(/^\w/, (m) => m.toUpperCase());
}

/** I-05 with the I-07 filter sheet: any set of assets, filtered, sorted and grouped from the local database. */
export function I05AssetList() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { scope = { kind: 'all' }, title = 'Assets', subtitle } = (useRoute().params ?? {}) as { scope?: Scope; title?: string; subtitle?: string };
  const clock = useClock();
  const money = useSync((x) => x.settings?.canSeeMoney ?? false);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [sort, setSort] = useState<Sort>('last_seen');
  const [group, setGroup] = useState<Group>('none');
  const [sheet, setSheet] = useState<'filter' | 'sort' | 'group' | null>(null);
  const [rows, setRows] = useState<ListRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [heads, setHeads] = useState<Map<string, number>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pulling, setPulling] = useState(false);
  const online = useShell((x) => x.online);
  const run = useRef(0);
  const more = useRef(false);
  const statusLabel = useLabels('asset_status');
  const conditionLabel = useLabels('condition');
  const scopeKey = JSON.stringify(scope);
  const filterKey = JSON.stringify(filters);

  const load = useCallback(async (reset: boolean) => {
    if (!clock) return;
    const mine = reset ? ++run.current : run.current;
    if (!reset && more.current) return;
    more.current = !reset;
    try {
      const db = await openDb();
      const offset = reset ? 0 : rowsRef.current.length;
      if (reset) {
        // Run page query, count, and group counts in parallel for instant first paint
        const [page, n, g] = await Promise.all([
          pageAssets(db, scope, filters, clock, { sort, group, limit: PAGE, offset: 0 }),
          countAssets(db, scope, filters, clock),
          group === 'none' ? Promise.resolve([]) : groupCounts(db, scope, filters, clock, group),
        ]);
        if (mine !== run.current) return;
        setTotal(n); setHeads(new Map(g.map((x) => [x.grp, x.n]))); setRows(page); rowsRef.current = page;
      } else {
        const page = await pageAssets(db, scope, filters, clock, { sort, group, limit: PAGE, offset });
        if (mine !== run.current) return;
        const next = rowsRef.current.concat(page); rowsRef.current = next; setRows(next);
      }
      setError(null);
    } catch (e) {
      if (mine === run.current) setError(e instanceof Error ? e.message : 'Could not read the saved assets.');
    } finally {
      more.current = false;
      if (mine === run.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clock?.today, scopeKey, filterKey, sort, group]);
  const rowsRef = useRef<ListRow[]>([]);
  const downloads = useSync((x) => Math.floor(x.assetsRows / 2000) + (x.assetsRunning ? 0.5 : 0));
  useEffect(() => { setLoading(true); void load(true); }, [load, downloads]);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    let last: string | null | undefined;
    for (const r of rows) {
      if (group !== 'none' && r.grp !== last) { last = r.grp; out.push({ t: 'h', key: `h:${r.grp}`, label: `${(r.grp ?? '').toUpperCase()} · ${int(heads.get(r.grp ?? '') ?? 0)}` }); }
      out.push({ t: 'r', key: r.id, row: r });
    }
    return out;
  }, [rows, group, heads]);

  const ctx = clock ? { today: clock.today, timeZone: clock.timeZone, nowMs: serverNow(), hereId: scope.kind === 'location' ? scope.id : null } : null;
  const count = activeFilterCount(filters);
  const chips: Array<{ key: string; label: string; clear: () => void }> = [
    ...filters.status.map((v) => ({ key: `s${v}`, label: statusLabel(v), clear: () => setFilters((f) => ({ ...f, status: f.status.filter((x) => x !== v) })) })),
    ...filters.tag.map((v) => ({ key: `t${v}`, label: TAGS.find((t) => t.id === v)?.label ?? v, clear: () => setFilters((f) => ({ ...f, tag: f.tag.filter((x) => x !== v) })) })),
    ...(filters.custodian ? [{ key: 'cu', label: filters.custodian === 'has' ? 'Has a custodian' : 'Pool', clear: () => setFilters((f) => ({ ...f, custodian: null })) }] : []),
    ...(filters.lastSeen ? [{ key: 'ls', label: `Seen: ${SEEN.find((x) => x.id === filters.lastSeen)?.label}`, clear: () => setFilters((f) => ({ ...f, lastSeen: null })) }] : []),
    ...(filters.lastAudited ? [{ key: 'la', label: `Audited: ${AUDITED.find((x) => x.id === filters.lastAudited)?.label}`, clear: () => setFilters((f) => ({ ...f, lastAudited: null })) }] : []),
    ...filters.condition.map((v) => ({ key: `c${v}`, label: conditionLabel(v), clear: () => setFilters((f) => ({ ...f, condition: f.condition.filter((x) => x !== v) })) })),
  ];
  const control = (label: string, onPress: () => void, active?: boolean, badge?: number) => (
    <Pressable key={label} accessibilityRole="button" onPress={onPress} style={{ flex: 1, minHeight: 48, borderRadius: 24, borderWidth: 2, borderColor: active ? '#0284C7' : c.inputBorder, backgroundColor: active ? '#E3F1FA' : c.card, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6, paddingHorizontal: 6 }}>
      <AppText size={14} weight={800} numberOfLines={2} style={{ textAlign: 'center', flexShrink: 1 }}>{label}</AppText>
      {badge ? <View style={{ minWidth: 22, height: 22, borderRadius: 11, backgroundColor: '#0284C7', alignItems: 'center', justifyContent: 'center' }}><AppText size={12} weight={800} color="#FFFFFF">{badge}</AppText></View> : null}
    </Pressable>
  );

  const getItemLayout = useMemo(
    () => (group === 'none' ? (_: unknown, index: number) => ({ length: ROW_HEIGHT, offset: ROW_HEIGHT * index, index }) : undefined),
    [group],
  );

  return (
    <ScreenFrame routeId="I-05" frame="inner" title={title} sub={subtitle ?? (total === null ? undefined : `${int(total)} ${total === 1 ? 'asset' : 'assets'}`)}>
      {/* Pinned Filter / Sort / Group controls above FlatList so scrolling & updates never remount header */}
      <View style={{ backgroundColor: c.bg, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 8, gap: 8 }}>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {control('Filter', () => setSheet('filter'), count > 0, count)}
          {control(`Sort: ${SORTS.find((x) => x.id === sort)?.label}`, () => setSheet('sort'))}
          {control(`Group: ${GROUPS.find((x) => x.id === group)?.label}`, () => setSheet('group'), group !== 'none')}
        </View>
        {(chips.length > 0 || total !== null) ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {chips.map((ch) => <Chip key={ch.key} label={`${ch.label} ×`} tone="primary" onPress={ch.clear} />)}
            <AppText size={13} color={c.muted} style={{ marginLeft: 'auto' }}>{total === null ? '' : `${int(total)} shown`}</AppText>
          </View>
        ) : null}
      </View>

      <FlatList
        data={items} keyExtractor={(i) => i.key} extraData={ctx?.today}
        refreshControl={
          <RefreshControl
            refreshing={pulling}
            tintColor={c.primary}
            onRefresh={async () => {
              setPulling(true);
              try {
                const b = useDevice.getState().workingBranch?.id;
                if (online && b) await syncBranch(b, { withAssets: true, force: true }).catch(() => {});
                await load(true);
              } finally {
                setPulling(false);
              }
            }}
          />
        }
        getItemLayout={getItemLayout}
        initialNumToRender={12} maxToRenderPerBatch={16} windowSize={7} removeClippedSubviews
        onEndReached={() => { if (rows.length < (total ?? 0)) void load(false); }} onEndReachedThreshold={0.6}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24, flexGrow: 1 }}
        ListEmptyComponent={error ? <View style={{ gap: 12 }}><EmptyState title="Could not read the saved assets" hint={error} /><Button label="Try again" onPress={() => void load(true)} /></View>
          : loading ? <EmptyState title="Loading…" />
          : count > 0 ? <View style={{ gap: 12 }}><EmptyState title="No asset matches" hint="Clear a filter to see more." /><Button label="Clear all filters" kind="secondary" onPress={() => setFilters(NO_FILTERS)} /></View>
          : <EmptyState title="No assets here" hint="Nothing is downloaded for this list yet. Download the location in Locations, or sync." />}
        renderItem={({ item }) => item.t === 'h'
          ? <View style={{ height: HEADER_HEIGHT, justifyContent: 'flex-end', paddingBottom: 6 }}><AppText size={13} weight={800} color={c.muted}>{item.label}</AppText></View>
          : <AssetRowView row={item.row} ctx={ctx!} onPress={() => nav.navigate('I-08', { id: item.row.id })} second={group === 'location' ? item.row.custodian_name ?? undefined : undefined} />}
      />

      <BottomSheet visible={sheet === 'sort'} onClose={() => setSheet(null)} label="Sort">
        <AppText head weight={800} size={18}>Sort by</AppText>
        {SORTS.filter((x) => x.id !== 'value' || money).map((x) => <OptionRow key={x.id} label={x.label} selected={sort === x.id} onPress={() => { setSort(x.id); setSheet(null); }} />)}
      </BottomSheet>
      <BottomSheet visible={sheet === 'group'} onClose={() => setSheet(null)} label="Group">
        <AppText head weight={800} size={18}>Group by</AppText>
        {GROUPS.map((x) => <OptionRow key={x.id} label={x.label} selected={group === x.id} onPress={() => { setGroup(x.id); setSheet(null); }} />)}
      </BottomSheet>
      <FilterSheet visible={sheet === 'filter'} onClose={() => setSheet(null)} scope={scope} value={filters} onApply={setFilters} statusLabel={statusLabel} conditionLabel={conditionLabel} />
    </ScreenFrame>
  );
}

function OptionRow({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ selected }} onPress={onPress} style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: c.line }}>
      <AppText size={17} weight={selected ? 800 : 600}>{label}</AppText>{selected ? <Icon name="check" size={20} color={c.primary} /> : null}
    </Pressable>
  );
}

/** I-07: the filter sheet. Choices come from what the downloaded assets really have; the button shows the live count. */
function FilterSheet({ visible, onClose, scope, value, onApply, statusLabel, conditionLabel }: { visible: boolean; onClose: () => void; scope: Scope; value: Filters; onApply: (f: Filters) => void; statusLabel: (c: string) => string; conditionLabel: (c: string) => string }) {
  const { c } = useTheme();
  const clock = useClock();
  const [draft, setDraft] = useState<Filters>(value);
  const [n, setN] = useState<number | null>(null);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [conditions, setConditions] = useState<string[]>([]);
  useEffect(() => { if (visible) setDraft(value); }, [visible, value]);
  useEffect(() => {
    if (!visible || !clock) return;
    let live = true;
    void openDb().then(async (db) => { const [s, k] = await Promise.all([distinctValues(db, 'status', scope, clock), distinctValues(db, 'condition', scope, clock)]); if (live) { setStatuses(s); setConditions(k); } });
    return () => { live = false; };
  }, [visible, clock?.today, JSON.stringify(scope)]);
  useEffect(() => {
    if (!visible || !clock) return;
    let live = true;
    const t = setTimeout(() => { void openDb().then((db) => countAssets(db, scope, draft, clock)).then((x) => { if (live) setN(x); }).catch(() => { if (live) setN(null); }); }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [visible, JSON.stringify(draft), clock?.today, JSON.stringify(scope)]);

  const toggle = <K extends 'status' | 'tag' | 'condition'>(k: K, v: Filters[K][number]) => setDraft((d) => { const list = d[k] as string[]; return { ...d, [k]: list.includes(v as string) ? list.filter((x) => x !== v) : [...list, v] } as Filters; });
  const one = <K extends 'custodian' | 'lastSeen' | 'lastAudited'>(k: K, v: Filters[K]) => setDraft((d) => ({ ...d, [k]: d[k] === v ? null : v }));
  const group = (title: string, chips: Array<{ id: string; label: string; on: boolean; press: () => void }>) => chips.length === 0 ? null : (
    <View style={{ gap: 8 }}>
      <AppText size={12} weight={800} color={c.muted}>{title.toUpperCase()}</AppText>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {chips.map((ch) => (
          <Pressable key={ch.id} accessibilityRole="checkbox" accessibilityState={{ checked: ch.on }} onPress={ch.press} style={{ minHeight: 44, paddingHorizontal: 16, borderRadius: 22, borderWidth: 2, borderColor: ch.on ? '#0284C7' : c.inputBorder, backgroundColor: ch.on ? '#E3F1FA' : c.card, justifyContent: 'center' }}>
            <AppText size={15} weight={700}>{ch.on ? '✓ ' : ''}{ch.label}</AppText>
          </Pressable>
        ))}
      </View>
    </View>
  );
  return (
    <BottomSheet visible={visible} onClose={onClose} label="Filter">
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <AppText head weight={800} size={20}>Filter</AppText>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: c.line, alignItems: 'center', justifyContent: 'center' }}><Icon name="close" size={18} /></Pressable>
      </View>
      <View style={{ gap: 14, maxHeight: 440 }}>
        {group('Status', statuses.map((v) => ({ id: v, label: statusLabel(v), on: draft.status.includes(v), press: () => toggle('status', v) })))}
        {group('Tag state', TAGS.map((t) => ({ id: t.id, label: t.label, on: draft.tag.includes(t.id), press: () => toggle('tag', t.id) })))}
        {group('Custodian', [{ id: 'has', label: 'Has a custodian', on: draft.custodian === 'has', press: () => one('custodian', 'has') }, { id: 'pool', label: 'Pool', on: draft.custodian === 'pool', press: () => one('custodian', 'pool') }])}
        {group('Last seen', SEEN.map((t) => ({ id: t.id, label: t.label, on: draft.lastSeen === t.id, press: () => one('lastSeen', t.id) })))}
        {group('Last audited', AUDITED.map((t) => ({ id: t.id, label: t.label, on: draft.lastAudited === t.id, press: () => one('lastAudited', t.id) })))}
        {group('Condition', conditions.map((v) => ({ id: v, label: conditionLabel(v), on: draft.condition.includes(v), press: () => toggle('condition', v) })))}
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1 }}><Button label="Clear all" kind="secondary" onPress={() => setDraft(NO_FILTERS)} /></View>
        <View style={{ flex: 1.4 }}><Button label={n === null ? 'Show assets' : `Show ${int(n)} ${n === 1 ? 'asset' : 'assets'}`} disabled={n === 0} onPress={() => { onApply(draft); onClose(); }} /></View>
      </View>
      {n === 0 ? <AppText size={13} color={c.muted} style={{ textAlign: 'center' }}>No asset matches. Clear a filter.</AppText> : null}
    </BottomSheet>
  );
}
