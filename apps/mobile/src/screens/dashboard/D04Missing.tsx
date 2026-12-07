import { useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { PinnedFooter } from '../../ui/PinnedFooter';
import { Icon } from '../../ui/Icon';
import { requireScanner } from '../../reader';
import { useTheme } from '../../theme/ThemeProvider';
import { int, money } from '../../dashboard/format';
import { useCached } from '../../dashboard/useCached';
import { useSync } from '../../sync/syncStore';

type Group = { location_id: string; name: string; count: number; value: string | null; oldest_days: number; new_today: number };
type Data = { ageBandsDays: number[]; bands: number[]; missingTotal: number; groups: Group[]; misplaced: Array<{ id: string; seen_location_id: string; seen_location_name: string; home_location_name: string | null }> };
const BAND_COLOURS = ['#FCA5A5', '#F87171', '#DC2626', '#991B1B'];

/** D-04: missing and misplaced assets, grouped by location. */
export function D04Missing() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const s = useSync((x) => x.settings);
  const { data, loading, error } = useCached<Data>('missing', 'dashboard/missing');
  const [tab, setTab] = useState<'missing' | 'misplaced'>('missing');
  const cur = s?.company.currency;
  const bands = data?.ageBandsDays ?? [];
  const bandName = (i: number) => (i === 0 ? `0–${bands[0]} days` : i === 3 ? `Over ${bands[2]} days` : `${bands[i - 1]! + 1}–${bands[i]} days`);
  const misplacedGroups = Object.values((data?.misplaced ?? []).reduce<Record<string, { id: string; name: string; count: number }>>((acc, m) => { (acc[m.seen_location_id] ??= { id: m.seen_location_id, name: m.seen_location_name, count: 0 }).count += 1; return acc; }, {})).sort((a, b) => b.count - a.count);
  const total = (data?.bands ?? []).reduce((a, b) => a + b, 0) || 1;

  const find = () => { if (requireScanner()) nav.navigate('SC-08'); };
  return (
    <ScreenFrame routeId="D-04" frame="inner" title="Missing and misplaced" sub={`${s?.branch?.name ?? 'My branch'} · updated after every audit`}>
      <FlatList
        data={tab === 'missing' ? (data?.groups ?? []) : misplacedGroups} keyExtractor={(g: any) => g.location_id ?? g.id} contentContainerStyle={{ padding: 16, gap: 10 }}
        ListHeaderComponent={(
          <View style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', gap: 4, padding: 4, borderRadius: 14, backgroundColor: '#E3E8F0' }}>
              {([['missing', `Missing · ${int(data?.missingTotal ?? 0)}`], ['misplaced', `Misplaced · ${int(data?.misplaced.length ?? 0)}`]] as const).map(([k, label]) => (
                <Pressable key={k} accessibilityRole="tab" accessibilityState={{ selected: tab === k }} onPress={() => setTab(k)} style={{ flex: 1, height: 44, borderRadius: 10, backgroundColor: tab === k ? '#FFFFFF' : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                  <AppText size={15} weight={700} color={tab === k ? c.text : c.muted}>{label}</AppText>
                </Pressable>
              ))}
            </View>
            {tab === 'missing' && data ? (
              <View style={{ padding: 14, borderRadius: 16, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: 1, gap: 8 }}>
                <AppText head weight={800} size={15}>How long they’ve been missing</AppText>
                <View style={{ flexDirection: 'row', height: 14, borderRadius: 4, overflow: 'hidden', gap: 2 }}>
                  {data.bands.map((n, i) => (n > 0 ? <View key={i} style={{ flex: n / total, backgroundColor: BAND_COLOURS[i] }} /> : null))}
                </View>
                <View style={{ flexDirection: 'row' }}>
                  {data.bands.map((n, i) => <View key={i} style={{ flex: 1, gap: 1 }}><AppText head weight={800} size={17} color="#A61B1B">{int(n)}</AppText><AppText size={12} color={c.muted}>{bandName(i)}</AppText></View>)}
                </View>
              </View>
            ) : null}
          </View>
        )}
        ListEmptyComponent={<EmptyState title={loading ? 'Loading…' : error ?? (tab === 'missing' ? 'Nothing is missing' : 'Nothing is misplaced')} />}
        renderItem={({ item }: { item: any }) => (
          <View style={{ padding: 14, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={{ flex: 1, gap: 2 }}>
              <AppText head weight={800} size={16}>{item.name}</AppText>
              <AppText size={13} color={c.muted}>
                {tab === 'missing'
                  ? [s?.branch?.name, s?.canSeeMoney ? money(item.value === null ? null : Number(item.value), cur) : null, item.new_today ? `${item.new_today} new today` : `oldest ${item.oldest_days} days`].filter(Boolean).join(' · ')
                  : `${item.count} seen here that belong elsewhere`}
              </AppText>
            </View>
            <AppText head weight={800} size={20} color="#A61B1B">{item.count}</AppText>
            <Pressable accessibilityRole="button" onPress={find} style={{ height: 44, paddingHorizontal: 14, borderRadius: 12, backgroundColor: '#FDEEEE', justifyContent: 'center' }}><AppText size={15} weight={800} color="#A61B1B">Find</AppText></Pressable>
          </View>
        )}
      />
      <PinnedFooter><Button label="Open signal finder" kind="danger" onPress={find} /></PinnedFooter>
    </ScreenFrame>
  );
}
export { Icon };
