import { useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { BottomSheet } from '../../ui/BottomSheet';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { PinnedFooter } from '../../ui/PinnedFooter';
import { RadioOption } from '../../ui/RadioOption';
import { reader, requireScanner } from '../../reader';
import { useReaderStatus } from '../../reader/useReaderStatus';
import { useTheme } from '../../theme/ThemeProvider';
import { openDb } from '../../data/db/open';
import { useSync } from '../../sync/syncStore';
import { dateInZone, daysBetween, dayWord, formatDate, relativeDate, type Period } from '../../dashboard/dates';
import { int, money } from '../../dashboard/format';
import { loadLocal } from '../../dashboard/data';
import { overdueTasks, type TaskItem } from '../../dashboard/model';
import { periodDates } from '../../dashboard/dates';
import { useCached } from '../../dashboard/useCached';

type Row = { id: string; locationId?: string | null; code?: string; title: string; meta: string; right?: string; sub?: string; pill?: { text: string; tone: 0 | 1 | 2 | 3 } };
type Missing = { id: string; asset_id?: string | null; asset_code: string; asset_name: string; category_id: string | null; home_location_id: string | null; missing_since: string; book_value: number | null; loc: string | null; cat: string | null; last_seen_at: string | null };
type Server = { ageBandsDays: number[]; misplaced: Array<{ id: string; asset_code: string; asset_name: string; home_location_name: string | null; seen_location_name: string; seen_at: string }>; unknown: Array<{ id: string; epc: string; seen_location_name: string; seen_at: string }> };

const TITLES: Record<string, string> = { tasks: 'My tasks', overdue: 'Overdue', offline: 'Total assets', missing: 'Missing', misplaced: 'Misplaced', unknown: 'Unknown tags', toAssign: 'Tags to assign' };

/** D-02: the rows behind one card's number. */
export function D02CardDetail() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { card = 'missing', period = 'today' } = (useRoute().params ?? {}) as { card?: string; period?: Period };
  const s = useSync((x) => x.settings);
  const readerStatus = useReaderStatus();
  const scannerOn = reader.integrated && readerStatus.connected;
  const today = s ? dateInZone(Date.now() + useSync.getState().clockOffsetMs, s.company.timeZone) : '';
  const [rows, setRows] = useState<Row[] | null>(null);
  const [tiles, setTiles] = useState<Array<{ big: string; small: string; tone?: string }>>([]);
  const [missing, setMissing] = useState<Missing[] | null>(null);
  const server = useCached<Server>('missing', 'dashboard/missing', card === 'misplaced' || card === 'unknown');
  const [filters, setFilters] = useState<{ loc: string | null; age: number | null; cat: string | null }>({ loc: null, age: null, cat: null });
  const [sort, setSort] = useState<'seen' | 'value' | 'location'>('seen');
  const [sheet, setSheet] = useState<null | 'loc' | 'age' | 'cat'>(null);
  const [pulling, setPulling] = useState(false);
  const [tick, setTick] = useState(0);
  const bands = s?.rules.missingAgeBandsDays ?? [7, 30, 90];

  const onPullRefresh = async () => {
    setPulling(true);
    try {
      await server.refresh().catch(() => {});
      setTick((t) => t + 1);
    } finally {
      setPulling(false);
    }
  };

  useEffect(() => {
    if (!s) return;
    void (async () => {
      const db = await openDb();
      const fmt = s.company.dateFormat;
      if (card === 'missing') {
        const r = await db.all<{ asset_id: string | null; data: string; loc: string | null; cat: string | null }>(
          `SELECT m.asset_id, m.data, l.name AS loc, c.name AS cat FROM missing_cases m LEFT JOIN locations l ON l.id = m.home_location_id LEFT JOIN categories c ON c.id = m.category_id WHERE m.status IN ('missing', 'watching', 'write_off_requested')`);
        setMissing(r.map((x) => { const m = JSON.parse(x.data) as Missing; return { ...m, asset_id: x.asset_id ?? m.asset_id ?? null, book_value: m.book_value === null || m.book_value === undefined ? null : Number(m.book_value), loc: x.loc, cat: x.cat }; }));
      } else if (card === 'offline') {
        const r = await db.all<{ location_id: string | null; name: string | null; n: number }>(`SELECT a.location_id, l.name AS name, count(*) AS n FROM assets a LEFT JOIN locations l ON l.id = a.location_id GROUP BY a.location_id ORDER BY n DESC`);
        setRows(r.map((x, i) => ({ id: x.location_id ?? `loc-${i}`, locationId: x.location_id, title: x.name ?? 'No location', meta: 'Tap to open location assets', right: int(x.n) })));
        setTiles([{ big: int(r.reduce((a, b) => a + b.n, 0)), small: 'assets' }, { big: int(r.length), small: 'locations' }]);
      } else if (card === 'tasks' || card === 'overdue' || card === 'toAssign') {
        const { facts } = await loadLocal(db);
        const { from, to } = periodDates(today, period);
        const list: TaskItem[] = card === 'tasks' ? facts.tasks.filter((t) => t.dueDate && t.dueDate >= from && t.dueDate <= to) : card === 'overdue' ? overdueTasks(facts.tasks, today) : facts.tasks.filter((t) => t.kind === 'tagging' && !t.done);
        setRows(list.map((t) => ({ id: t.id, title: t.title, meta: t.sub, right: t.dueDate ? relativeDate(t.dueDate, today, fmt) : '', pill: { text: t.done ? 'Done' : t.dueDate && t.dueDate < today ? `${dayWord(daysBetween(t.dueDate, today))} late` : t.status.replace(/_/g, ' '), tone: t.done ? 0 : t.dueDate && t.dueDate < today ? 3 : 1 } })));
        setTiles([{ big: int(list.length), small: TITLES[card]!.toLowerCase() }, { big: int(list.filter((t) => t.done).length), small: 'done' }, { big: int(list.filter((t) => !t.done).length), small: 'to go' }]);
      }
    })();
  }, [card, period, s, today, tick]);

  useEffect(() => {
    if (!server.data || !s) return;
    const fmt = s.company.dateFormat;
    if (card === 'misplaced') {
      setRows(server.data.misplaced.map((m) => ({ id: m.id, code: m.asset_code, title: m.asset_name, meta: `Seen in ${m.seen_location_name}${m.home_location_name ? ` · belongs in ${m.home_location_name}` : ''}`, right: relativeDate(dateInZone(m.seen_at, s.company.timeZone), today, fmt) })));
      setTiles([{ big: int(server.data.misplaced.length), small: 'misplaced, last 30 days' }]);
    } else if (card === 'unknown') {
      setRows(server.data.unknown.map((m) => ({ id: m.id, code: m.epc, title: 'Not in the register', meta: `Seen in ${m.seen_location_name}`, right: relativeDate(dateInZone(m.seen_at, s.company.timeZone), today, fmt) })));
      setTiles([{ big: int(server.data.unknown.length), small: 'unknown tags, last 30 days' }]);
    }
  }, [server.data, card, s, today]);

  const ageOf = (m: Missing) => (s ? Math.max(0, daysBetween(dateInZone(m.missing_since, s.company.timeZone), today)) : 0);
  const bandOf = (age: number) => (age <= bands[0]! ? 0 : age <= bands[1]! ? 1 : age <= bands[2]! ? 2 : 3);
  const bandName = (i: number) => (i === 0 ? `0–${bands[0]} days` : i === 3 ? `Over ${bands[2]} days` : `${bands[i - 1]! + 1}–${bands[i]} days`);

  const shown = useMemo(() => {
    if (!missing) return [];
    const list = missing.filter((m) => (!filters.loc || m.home_location_id === filters.loc) && (!filters.cat || m.category_id === filters.cat) && (filters.age === null || bandOf(ageOf(m)) === filters.age));
    return [...list].sort((a, b) => (sort === 'value' ? (b.book_value ?? 0) - (a.book_value ?? 0) : sort === 'location' ? (a.loc ?? '').localeCompare(b.loc ?? '') : (b.missing_since < a.missing_since ? 1 : -1)));
  }, [missing, filters, sort, today]);

  if (!s) return <ScreenFrame routeId="D-02" frame="inner" title={TITLES[card] ?? 'Details'}><EmptyState title="Nothing downloaded yet" /></ScreenFrame>;
  const cur = s.company.currency;
  const PILL: Array<[string, string]> = [['#EEF1F6', '#4A5A78'], ['#FEF6E0', '#8A4B00'], ['#FDEEEE', '#A61B1B'], ['#FDEEEE', '#A61B1B']];

  if (card === 'missing') {
    const total = shown.reduce((n, m) => n + (m.book_value ?? 0), 0);
    const fresh = shown.filter((m) => dateInZone(m.missing_since, s.company.timeZone) === today).length;
    const locs = [...new Map((missing ?? []).filter((m) => m.home_location_id).map((m) => [m.home_location_id!, m.loc ?? ''])).entries()];
    const cats = [...new Map((missing ?? []).filter((m) => m.category_id).map((m) => [m.category_id!, m.cat ?? ''])).entries()];
    const sheetItems = sheet === 'loc' ? locs.map(([id, n]) => ({ id, name: n })) : sheet === 'cat' ? cats.map(([id, n]) => ({ id, name: n })) : [0, 1, 2, 3].map((i) => ({ id: String(i), name: bandName(i) }));
    const sheetVal = sheet === 'loc' ? filters.loc : sheet === 'cat' ? filters.cat : filters.age === null ? null : String(filters.age);
    const chip = (label: string, on: boolean, key: 'loc' | 'age' | 'cat') => (
      <Pressable key={key} accessibilityRole="button" onPress={() => setSheet(key)} style={{ flex: 1, height: 44, borderRadius: 999, borderWidth: 2, borderColor: on ? c.primary : c.inputBorder, backgroundColor: c.card, paddingHorizontal: 12, justifyContent: 'center' }}>
        <AppText size={13} weight={700} numberOfLines={1}>{label}</AppText>
      </Pressable>
    );
    return (
      <ScreenFrame routeId="D-02" frame="inner" title={`Missing · ${int(shown.length)} ${shown.length === 1 ? 'asset' : 'assets'}`} sub={`${s.branch?.name ?? ''} · from the Missing card`}>
        <FlatList
          data={shown} keyExtractor={(m) => m.id} contentContainerStyle={{ padding: 16, gap: 10 }}
          refreshControl={<RefreshControl refreshing={pulling} tintColor={c.primary} onRefresh={() => void onPullRefresh()} />}
          ListHeaderComponent={(
            <View style={{ gap: 12, marginBottom: 2 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {[{ big: int(shown.length), small: 'missing', col: '#A61B1B' }, ...(s.canSeeMoney ? [{ big: money(total, cur) ?? '', small: 'book value', col: c.text }] : []), { big: int(fresh), small: 'new today', col: '#8A4B00' }].map((t) => (
                  <View key={t.small} style={{ flex: 1, padding: 12, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: 1, gap: 2 }}>
                    <AppText head weight={800} size={20} color={t.col}>{t.big}</AppText><AppText size={13} color={c.muted}>{t.small}</AppText>
                  </View>
                ))}
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {chip(`Location: ${filters.loc ? locs.find(([id]) => id === filters.loc)?.[1] : 'All'}`, !!filters.loc, 'loc')}
                {chip(`Age: ${filters.age === null ? 'All' : bandName(filters.age)}`, filters.age !== null, 'age')}
                {chip(`Category: ${filters.cat ? cats.find(([id]) => id === filters.cat)?.[1] : 'All'}`, !!filters.cat, 'cat')}
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <AppText size={13} color={c.muted}>Sort:</AppText>
                {([['seen', 'Last seen'], ['value', 'Value'], ['location', 'Location']] as const).filter(([k]) => k !== 'value' || s.canSeeMoney).map(([k, label]) => (
                  <Pressable key={k} accessibilityRole="button" onPress={() => setSort(k)} style={{ height: 36, paddingHorizontal: 14, borderRadius: 10, backgroundColor: sort === k ? c.text : '#E3E8F0', justifyContent: 'center' }}>
                    <AppText size={13} weight={700} color={sort === k ? '#FFFFFF' : c.textSecondary}>{label}</AppText>
                  </Pressable>
                ))}
              </View>
            </View>
          )}
          ListEmptyComponent={<EmptyState title={missing ? 'Nothing is missing' : 'Loading…'} />}
          renderItem={({ item: m }) => {
            const age = ageOf(m); const b = bandOf(age);
            return (
              <Pressable
                accessibilityRole="button"
                onPress={() => nav.navigate('I-08', { id: m.asset_id ?? m.id })}
                style={({ pressed }) => ({
                  padding: 14, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: 1, flexDirection: 'row', gap: 10,
                  opacity: pressed ? 0.78 : 1, transform: [{ scale: pressed ? 0.99 : 1 }],
                })}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText size={13} weight={700} color={c.primary}>{m.asset_code}</AppText>
                  <AppText size={16} weight={700}>{m.asset_name}</AppText>
                  <AppText size={13} color={c.muted}>{[m.loc, m.cat].filter(Boolean).join(' · ')}</AppText>
                </View>
                <View style={{ alignItems: 'flex-end', justifyContent: 'space-between', gap: 6 }}>
                  <View style={{ paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999, backgroundColor: PILL[b]![0] }}><AppText size={12} weight={700} color={PILL[b]![1]}>{dayWord(age)}</AppText></View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    {s.canSeeMoney && m.book_value !== null ? <AppText size={13} color={c.muted}>{money(m.book_value, cur, false)}</AppText> : null}
                    <AppText size={16} color={c.faint}>›</AppText>
                  </View>
                </View>
              </Pressable>
            );
          }}
        />
        <PinnedFooter>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}><Button label="By location" kind="secondary" onPress={() => nav.navigate('D-04')} /></View>
            <View style={{ flex: 1.3 }}><Button label="Find with signal" kind="danger" disabled={!scannerOn} onPress={() => { if (requireScanner()) nav.navigate('SC-08'); }} /></View>
          </View>
        </PinnedFooter>
        <BottomSheet visible={sheet !== null} onClose={() => setSheet(null)} label="Filter">
          <AppText head weight={800} size={18}>{sheet === 'loc' ? 'Location' : sheet === 'cat' ? 'Category' : 'Age'}</AppText>
          <RadioOption label="All" selected={sheetVal === null} onPress={() => { setFilters((f) => ({ ...f, [sheet!]: null })); setSheet(null); }} />
          {sheetItems.map((o) => <RadioOption key={o.id} label={o.name} selected={sheetVal === o.id} onPress={() => { setFilters((f) => ({ ...f, [sheet!]: sheet === 'age' ? Number(o.id) : o.id })); setSheet(null); }} />)}
        </BottomSheet>
      </ScreenFrame>
    );
  }

  const openRow = (r: Row) => {
    if (card === 'offline') {
      if (r.locationId) nav.navigate('I-03', { id: r.locationId });
      else nav.navigate('I-05', { scope: { kind: 'all' }, title: 'All assets' });
    } else if (card === 'tasks' || card === 'overdue' || card === 'toAssign') {
      nav.navigate('T-02', { id: r.id });
    } else if (card === 'misplaced') {
      nav.navigate('I-08', { id: r.id, remote: true });
    } else if (card === 'unknown' && r.code) {
      nav.navigate('I-06', { initialQuery: r.code });
    }
  };

  const title = `${TITLES[card] ?? 'Details'}${rows ? ` · ${int(rows.length)}` : ''}`;
  return (
    <ScreenFrame routeId="D-02" frame="inner" title={title} sub={`${s.branch?.name ?? ''} · from the ${TITLES[card] ?? card} card`}>
      <FlatList
        data={rows ?? []} keyExtractor={(r) => r.id} contentContainerStyle={{ padding: 16, gap: 10 }}
        refreshControl={<RefreshControl refreshing={pulling} tintColor={c.primary} onRefresh={() => void onPullRefresh()} />}
        ListHeaderComponent={tiles.length ? (
          <View style={{ flexDirection: 'row', gap: 8, marginBottom: 2 }}>
            {tiles.map((t) => <View key={t.small} style={{ flex: 1, padding: 12, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: 1, gap: 2 }}><AppText head weight={800} size={20}>{t.big}</AppText><AppText size={13} color={c.muted}>{t.small}</AppText></View>)}
          </View>
        ) : null}
        ListEmptyComponent={<EmptyState title={rows === null ? (server.error ?? 'Loading…') : 'Nothing here'} />}
        renderItem={({ item: r }) => (
          <Pressable
            accessibilityRole="button"
            onPress={() => openRow(r)}
            style={({ pressed }) => ({
              padding: 14, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: 1, flexDirection: 'row', gap: 10,
              opacity: pressed ? 0.78 : 1, transform: [{ scale: pressed ? 0.99 : 1 }],
            })}
          >
            <View style={{ flex: 1, gap: 2 }}>
              {r.code ? <AppText size={13} weight={700} color={c.primary}>{r.code}</AppText> : null}
              <AppText size={16} weight={700}>{r.title}</AppText>
              <AppText size={13} color={c.muted}>{r.meta}</AppText>
            </View>
            <View style={{ alignItems: 'flex-end', justifyContent: 'space-between', gap: 6 }}>
              {r.pill ? <View style={{ paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999, backgroundColor: PILL[r.pill.tone]![0] }}><AppText size={12} weight={700} color={PILL[r.pill.tone]![1]}>{r.pill.text}</AppText></View> : null}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                {r.right ? <AppText size={13} color={c.muted}>{r.right}</AppText> : null}
                <AppText size={16} color={c.faint}>›</AppText>
              </View>
            </View>
          </Pressable>
        )}
      />
      {card === 'offline' ? (
        <PinnedFooter>
          <Button label="Browse all assets" onPress={() => nav.navigate('I-05', { scope: { kind: 'all' }, title: 'All assets' })} />
        </PinnedFooter>
      ) : null}
    </ScreenFrame>
  );
}
export { formatDate };
