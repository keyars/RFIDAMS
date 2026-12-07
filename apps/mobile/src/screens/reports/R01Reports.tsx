import { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { int, pct } from '../../dashboard/format';
import { useDevice } from '../../device/deviceStore';
import { readReportsHubSummary, type ReportsHubSummary } from '../../reports/data';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { syncBranch } from '../../sync/engine';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { ListRow } from '../../ui/ListRow';
import { SectionLabel } from '../../ui/SectionLabel';

export function R01Reports() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const branch = useDevice((s) => s.workingBranch);

  const [summary, setSummary] = useState<ReportsHubSummary | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!branch?.id) return;
    try {
      const db = await openDb();
      setSummary(await readReportsHubSummary(db, branch.id));
    } catch { /* ignore */ }
  }, [branch?.id]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (branch?.id) await syncBranch(branch.id, { withAssets: false }).catch(() => {});
      await load();
    } finally {
      setRefreshing(false);
    }
  }, [branch?.id, load]);

  const kpis = [
    {
      label: 'Audit coverage',
      value: summary?.coveragePct != null ? pct(summary.coveragePct) : '—',
      sub: summary && summary.locationsTotal > 0 ? `${summary.locationsOnTime}/${summary.locationsTotal} on time` : '30-day window',
      color: c.primary,
    },
    {
      label: 'Tagged assets',
      value: summary ? `${summary.taggedPct}%` : '—',
      sub: summary ? `${int(summary.untaggedCount)} left of ${int(summary.totalAssets)}` : 'On handheld',
      color: '#5B21B6',
    },
    {
      label: 'Open missing',
      value: summary ? int(summary.missingTotal) : '—',
      sub: 'Active cases',
      color: summary && summary.missingTotal > 0 ? c.danger : c.successText,
    },
    {
      label: '7-day scans',
      value: summary?.scans7d != null ? int(summary.scans7d) : '—',
      sub: 'Your handheld reads',
      color: c.text,
    },
  ];

  return (
    <ScreenFrame routeId="R-01" frame="inner" title="Reports" sub={`${branch?.name ?? 'Working branch'} · view only`}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.primary} />}
      >
        {/* 2-column KPI grid */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 10, justifyContent: 'space-between' }}>
          {kpis.map((k) => (
            <Card key={k.label} style={{ width: '48%', padding: 12, gap: 4 }}>
              <AppText size={12} weight={700} color={c.muted}>{k.label}</AppText>
              <AppText size={24} weight={800} head color={k.color}>{k.value}</AppText>
              <AppText size={12} color={c.muted} numberOfLines={1}>{k.sub}</AppText>
            </Card>
          ))}
        </View>

        <View style={{ gap: 8 }}>
          <SectionLabel>Branch & personal reports</SectionLabel>
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <ListRow
              icon="checkSquare"
              tint="#EAF7EF"
              color="#126B34"
              title="Audit history"
              sub="Past 90 days of audit sessions & results"
              onPress={() => nav.navigate('R-02')}
            />
            <ListRow
              icon="layers"
              tint="#E8F6F4"
              color="#0B6E66"
              title="Audit coverage"
              sub={summary?.coveragePct != null ? `${pct(summary.coveragePct)} locations audited on time` : 'By location and category'}
              onPress={() => nav.navigate('R-04')}
            />
            <ListRow
              icon="search"
              tint="#FDEEEE"
              color="#A61B1B"
              title="Missing by age"
              sub={summary ? `${int(summary.missingTotal)} open missing cases` : 'Age bands & locations'}
              right={summary && summary.missingTotal > 0 ? <Chip label={int(summary.missingTotal)} tone="danger" /> : undefined}
              onPress={() => nav.navigate('R-05')}
            />
            <ListRow
              icon="tag"
              tint="#F3EEFE"
              color="#5B21B6"
              title="Tagging progress"
              sub={summary ? `${summary.taggedPct}% tagged · ${int(summary.untaggedCount)} untagged` : 'By location, category & jobs'}
              onPress={() => nav.navigate('R-06')}
            />
            <ListRow
              icon="chart"
              tint="#EEF3FF"
              color={c.primary}
              title="My productivity"
              sub="Audits done, items scanned, scans/hour"
              onPress={() => nav.navigate('R-07')}
              last
            />
          </Card>
        </View>
      </ScrollView>
    </ScreenFrame>
  );
}
