import { useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { int, money } from '../../dashboard/format';
import { useCached } from '../../dashboard/useCached';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useSync } from '../../sync/syncStore';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { SectionLabel } from '../../ui/SectionLabel';

type Group = { location_id: string; name: string; count: number; value: string | null; oldest_days: number; new_today: number };
type MissingData = { ageBandsDays: number[]; bands: number[]; missingTotal: number; groups: Group[] };
const BAND_COLORS = ['#FCA5A5', '#F87171', '#DC2626', '#991B1B'];

export function R05MissingByAge() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const settings = useSync((s) => s.settings);
  const { data, loading, error } = useCached<MissingData>('missing', 'dashboard/missing');
  const [selectedBand, setSelectedBand] = useState<number | null>(null);

  const bands = data?.ageBandsDays ?? [7, 30, 90];
  const bandLabel = (i: number) => (i === 0 ? `0–${bands[0]}d` : i === 3 ? `${bands[2]}d+` : `${bands[i - 1]! + 1}–${bands[i]}d`);
  const bandMatches = (oldestDays: number, i: number) => {
    if (i === 0) return oldestDays <= bands[0]!;
    if (i === 3) return oldestDays > bands[2]!;
    return oldestDays > bands[i - 1]! && oldestDays <= bands[i]!;
  };

  const groups = useMemo(() => {
    const all = data?.groups ?? [];
    if (selectedBand === null) return all;
    return all.filter((g) => bandMatches(g.oldest_days, selectedBand));
  }, [data, selectedBand]);

  const totalBandCount = (data?.bands ?? []).reduce((a, b) => a + b, 0) || 1;
  const totalValue = useMemo(() => {
    if (!settings?.canSeeMoney || !data?.groups) return null;
    const sum = data.groups.reduce((acc, g) => acc + (g.value ? Number(g.value) : 0), 0);
    return Number.isFinite(sum) && sum > 0 ? sum : null;
  }, [settings?.canSeeMoney, data]);

  return (
    <ScreenFrame routeId="R-05" frame="inner" title="Missing by age" sub="Branch missing report">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}>
        {/* Summary & Age Band Selector */}
        <Card style={{ gap: 12 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View>
              <AppText size={13} color={c.muted}>Total open missing</AppText>
              <AppText size={26} weight={800} head color={c.danger}>{int(data?.missingTotal ?? 0)}</AppText>
            </View>
            {totalValue !== null ? (
              <View style={{ alignItems: 'flex-end' }}>
                <AppText size={12} color={c.muted}>Book value</AppText>
                <AppText size={16} weight={800}>{money(totalValue, settings?.company.currency)}</AppText>
              </View>
            ) : null}
          </View>

          {data ? (
            <>
              <View style={{ flexDirection: 'row', height: 14, borderRadius: 4, overflow: 'hidden', gap: 2 }}>
                {data.bands.map((n, i) => (n > 0 ? <View key={i} style={{ flex: n / totalBandCount, backgroundColor: BAND_COLORS[i] }} /> : null))}
              </View>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {data.bands.map((n, i) => {
                  const on = selectedBand === i;
                  return (
                    <Pressable
                      key={i}
                      onPress={() => setSelectedBand(on ? null : i)}
                      style={{
                        flex: 1,
                        padding: 8,
                        borderRadius: 10,
                        borderWidth: on ? 2 : 1,
                        borderColor: on ? c.danger : c.cardBorder,
                        backgroundColor: on ? c.dangerTint : c.bg,
                        alignItems: 'center',
                      }}
                    >
                      <AppText size={16} weight={800} color={c.dangerText}>{int(n)}</AppText>
                      <AppText size={11} color={c.muted}>{bandLabel(i)}</AppText>
                    </Pressable>
                  );
                })}
              </View>
              <AppText size={12} color={c.muted}>
                {selectedBand === null ? 'Tap an age band to filter locations below.' : `Filtered by ${bandLabel(selectedBand)} · tap again to show all.`}
              </AppText>
            </>
          ) : null}
        </Card>

        <Button label="Open Find missing" kind="secondary" onPress={() => nav.navigate('F-01')} tall={false} />

        <SectionLabel>{`Locations with missing assets (${groups.length})`}</SectionLabel>
        {groups.length === 0 ? (
          <Card>
            <EmptyState
              title={loading ? 'Loading missing report…' : error ? 'Could not load report' : 'No missing assets in this view'}
              hint={error ?? 'All expected assets are accounted for.'}
            />
          </Card>
        ) : (
          groups.map((g) => (
            <Pressable key={g.location_id} onPress={() => nav.navigate('I-03', { id: g.location_id })} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
              <Card style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: 12 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText size={15} weight={700}>{g.name}</AppText>
                  <AppText size={12} color={c.muted}>
                    Oldest {g.oldest_days}d{g.new_today > 0 ? ` · ${g.new_today} new today` : ''}
                    {settings?.canSeeMoney && g.value ? ` · ${money(Number(g.value), settings.company.currency)}` : ''}
                  </AppText>
                </View>
                <Chip label={`${int(g.count)} missing`} tone="danger" />
              </Card>
            </Pressable>
          ))
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
