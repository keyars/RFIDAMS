import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import Svg, { Circle, Text as SvgText } from 'react-native-svg';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { int } from '../../dashboard/format';
import { readTaggingReport, type TaggingReport } from '../../reports/data';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { StatusTabs } from '../../ui/StatusTabs';

export function R06Tagging() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const [report, setReport] = useState<TaggingReport | null>(null);
  const [tab, setTab] = useState<'locations' | 'categories' | 'jobs'>('locations');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const db = await openDb();
      setReport(await readTaggingReport(db));
    } catch { /* ignore */ }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const R = 36;
  const circ = 2 * Math.PI * R;
  const pctVal = report?.taggedPct ?? 0;

  return (
    <ScreenFrame routeId="R-06" frame="inner" title="Tagging progress" sub="RFID coverage on this handheld">
      <View style={{ paddingTop: 12, paddingBottom: 8 }}>
        <StatusTabs
          active={tab}
          onChange={(k) => setTab(k as typeof tab)}
          tabs={[
            { key: 'locations', label: 'By location', count: report?.byLocation.length ?? 0 },
            { key: 'categories', label: 'By category', count: report?.byCategory.length ?? 0 },
            { key: 'jobs', label: 'Tagging jobs', count: report?.jobs.length ?? 0 },
          ]}
        />
      </View>

      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.primary} />}
      >
        {/* Summary Ring */}
        <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <Svg width={90} height={90} viewBox="0 0 90 90">
            <Circle cx={45} cy={45} r={R} fill="none" stroke={c.line} strokeWidth={10} />
            <Circle
              cx={45}
              cy={45}
              r={R}
              fill="none"
              stroke="#7C3AED"
              strokeWidth={10}
              strokeLinecap="round"
              strokeDasharray={`${(circ * pctVal) / 100} ${circ}`}
              rotation={-90}
              origin="45, 45"
            />
            <SvgText x={45} y={50} textAnchor="middle" fontSize={16} fontWeight="800" fill={c.text}>{pctVal}%</SvgText>
          </Svg>
          <View style={{ flex: 1, gap: 4 }}>
            <AppText size={16} weight={800}>{int(report?.taggedCount ?? 0)} of {int(report?.totalAssets ?? 0)} tagged</AppText>
            <AppText size={13} color={c.muted}>{int(report?.untaggedCount ?? 0)} assets still need RFID tags</AppText>
          </View>
        </Card>

        {tab === 'locations' ? (
          (report?.byLocation ?? []).length === 0 ? (
            <Card><EmptyState title="No asset locations synced yet" /></Card>
          ) : (
            report!.byLocation.map((row) => (
              <Pressable
                key={row.id}
                disabled={row.id === '__none__'}
                onPress={() => nav.navigate('I-03', { id: row.id })}
                style={({ pressed }) => ({ opacity: pressed && row.id !== '__none__' ? 0.7 : 1 })}
              >
                <Card style={{ gap: 6, padding: 12 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <View style={{ flex: 1 }}>
                      <AppText size={15} weight={700}>{row.name}</AppText>
                      {row.sub ? <AppText size={12} color={c.muted} numberOfLines={1}>{row.sub}</AppText> : null}
                    </View>
                    <Chip label={row.untagged > 0 ? `${int(row.untagged)} left` : '100%'} tone={row.untagged > 0 ? 'warning' : 'success'} />
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: c.line, overflow: 'hidden' }}>
                      <View style={{ width: `${Math.max(4, row.pct)}%`, height: '100%', backgroundColor: '#7C3AED' }} />
                    </View>
                    <AppText size={12} weight={700} color={c.muted}>{row.tagged}/{row.total}</AppText>
                  </View>
                </Card>
              </Pressable>
            ))
          )
        ) : tab === 'categories' ? (
          (report?.byCategory ?? []).length === 0 ? (
            <Card><EmptyState title="No categories synced yet" /></Card>
          ) : (
            report!.byCategory.map((row) => (
              <Card key={row.id} style={{ gap: 6, padding: 12 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <AppText size={15} weight={700} style={{ flex: 1 }}>{row.name}</AppText>
                  <Chip label={row.untagged > 0 ? `${int(row.untagged)} left` : '100%'} tone={row.untagged > 0 ? 'warning' : 'success'} />
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: c.line, overflow: 'hidden' }}>
                    <View style={{ width: `${Math.max(4, row.pct)}%`, height: '100%', backgroundColor: '#7C3AED' }} />
                  </View>
                  <AppText size={12} weight={700} color={c.muted}>{row.tagged}/{row.total}</AppText>
                </View>
              </Card>
            ))
          )
        ) : (report?.jobs ?? []).length === 0 ? (
          <Card><EmptyState title="No tagging jobs" hint="Assigned and recent tagging jobs appear here." /></Card>
        ) : (
          report!.jobs.map((j) => (
            <Pressable
              key={j.id}
              onPress={() => (j.localRunId ? nav.navigate('SC-04', { runId: j.localRunId }) : nav.navigate('T-02', { id: j.id }))}
              style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
            >
              <Card style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: 12 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText size={15} weight={700}>{j.title}</AppText>
                  <AppText size={12} color={c.muted}>
                    {int(j.done)} of {int(j.target)} tagged{j.dueDate ? ` · due ${j.dueDate}` : ''}
                  </AppText>
                </View>
                <Chip label={j.status.replace(/_/g, ' ')} tone={j.status === 'completed' ? 'success' : 'primary'} />
              </Card>
            </Pressable>
          ))
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
