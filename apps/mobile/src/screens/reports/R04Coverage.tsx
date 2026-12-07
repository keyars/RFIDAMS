import { useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import Svg, { Circle, Text as SvgText } from 'react-native-svg';
import { useNavigation } from '@react-navigation/native';
import { int, pct } from '../../dashboard/format';
import type { Snap } from '../../dashboard/model';
import { useCached } from '../../dashboard/useCached';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { SectionLabel } from '../../ui/SectionLabel';
import { StatusTabs } from '../../ui/StatusTabs';

type CovRow = {
  id: string;
  name: string;
  last_audited_at: string | null;
  next_audit_due: string | null;
  state: 'never' | 'on_time' | 'due_soon' | 'overdue';
  last_found_pct: string | null;
};

export function R04Coverage() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const cov = useCached<{ today: string; rows: CovRow[] }>('coverage', 'dashboard/coverage');
  const sum = useCached<Snap>('summary:month', 'dashboard/summary?period=month');
  const [tab, setTab] = useState<'all' | 'overdue' | 'never' | 'on_time'>('all');

  const rows = useMemo(() => cov.data?.rows ?? [], [cov.data]);
  const counts = useMemo(() => ({
    all: rows.length,
    overdue: rows.filter((r) => r.state === 'overdue').length,
    never: rows.filter((r) => r.state === 'never').length,
    on_time: rows.filter((r) => r.state === 'on_time').length,
  }), [rows]);
  const visible = useMemo(() => (tab === 'all' ? rows : rows.filter((r) => r.state === tab)), [rows, tab]);

  const k = sum.data?.coverage;
  const cats = sum.data?.categoryCoverage ?? [];
  const R = 36;
  const circ = 2 * Math.PI * R;

  return (
    <ScreenFrame routeId="R-04" frame="inner" title="Audit coverage" sub="30-day branch report">
      <View style={{ paddingTop: 12, paddingBottom: 8 }}>
        <StatusTabs
          active={tab}
          onChange={(v) => setTab(v as typeof tab)}
          tabs={[
            { key: 'all', label: 'All', count: counts.all },
            { key: 'overdue', label: 'Overdue', count: counts.overdue },
            { key: 'never', label: 'Never', count: counts.never },
            { key: 'on_time', label: 'On time', count: counts.on_time },
          ]}
        />
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}>
        {k ? (
          <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <Svg width={90} height={90} viewBox="0 0 90 90">
              <Circle cx={45} cy={45} r={R} fill="none" stroke={c.line} strokeWidth={10} />
              <Circle
                cx={45}
                cy={45}
                r={R}
                fill="none"
                stroke="#0D9488"
                strokeWidth={10}
                strokeLinecap="round"
                strokeDasharray={`${(circ * (k.pct ?? 0)) / 100} ${circ}`}
                rotation={-90}
                origin="45, 45"
              />
              <SvgText x={45} y={50} textAnchor="middle" fontSize={16} fontWeight="800" fill={c.text}>{pct(k.pct)}</SvgText>
            </Svg>
            <View style={{ flex: 1, gap: 4 }}>
              <AppText size={16} weight={800}>{k.onTime} of {k.total} locations on time</AppText>
              <AppText size={13} color={c.muted}>{int(k.overdue)} overdue · {int(k.dueThisWeek)} due this week</AppText>
            </View>
          </Card>
        ) : null}

        {cats.length > 0 ? (
          <View style={{ gap: 8 }}>
            <SectionLabel>Coverage by category</SectionLabel>
            <Card style={{ padding: 12, gap: 10 }}>
              {cats.slice(0, 10).map((cat) => (
                <View key={cat.name} style={{ gap: 4 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <AppText size={14} weight={700}>{cat.name}</AppText>
                    <AppText size={13} weight={700} color={c.muted}>{pct(cat.pct)}</AppText>
                  </View>
                  <View style={{ height: 6, borderRadius: 3, backgroundColor: c.line, overflow: 'hidden' }}>
                    <View style={{ width: `${Math.max(4, Math.round(cat.pct ?? 0))}%`, height: '100%', backgroundColor: '#0D9488' }} />
                  </View>
                </View>
              ))}
            </Card>
          </View>
        ) : null}

        <SectionLabel>{`Locations (${visible.length})`}</SectionLabel>
        {visible.length === 0 ? (
          <Card>
            <EmptyState title={cov.loading ? 'Loading coverage…' : 'No locations in this filter'} hint={cov.error ?? undefined} />
          </Card>
        ) : (
          visible.map((r) => {
            const tone = r.state === 'overdue' ? 'danger' : r.state === 'never' ? 'warning' : r.state === 'on_time' ? 'success' : 'primary';
            const label = r.state === 'on_time' ? 'On time' : r.state === 'due_soon' ? 'Due soon' : r.state === 'never' ? 'Never' : 'Overdue';
            return (
              <Pressable key={r.id} onPress={() => nav.navigate('I-03', { id: r.id })} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
                <Card style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: 12 }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <AppText size={15} weight={700}>{r.name}</AppText>
                    <AppText size={12} color={c.muted}>
                      {[r.next_audit_due ? `Next due ${r.next_audit_due}` : null, r.last_found_pct ? `Last ${r.last_found_pct}%` : null].filter(Boolean).join(' · ') || 'Not audited yet'}
                    </AppText>
                  </View>
                  <Chip label={label} tone={tone} />
                </Card>
              </Pressable>
            );
          })
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
