import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import Svg, { Line, Rect } from 'react-native-svg';
import { formatDate } from '../../dashboard/dates';
import { int, pct } from '../../dashboard/format';
import { niceMax } from '../../dashboard/model';
import { useCached } from '../../dashboard/useCached';
import { useDevice } from '../../device/deviceStore';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useSync } from '../../sync/syncStore';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';

type Perf = {
  days: number;
  auditsDone: number;
  waitingApproval: number;
  itemsScanned: number;
  accuracyPct: number | null;
  scansPerHour: number | null;
  perDay: Array<{ day: string; items: number }>;
  bestDay: { day: string; items: number } | null;
};

export function R07Productivity() {
  const { c } = useTheme();
  const user = useDevice((s) => s.user);
  const fmt = useSync((s) => s.settings?.company.dateFormat ?? 'DD MMM YYYY');
  const [days, setDays] = useState<7 | 30>(7);
  const { data, loading, error } = useCached<Perf>(`perf:${days}`, `dashboard/performance?days=${days}`);

  const max = niceMax(Math.max(...(data?.perDay ?? []).map((d) => d.items), 0));
  const W = 310;
  const H = 160;
  const n = data?.perDay.length || days;
  const gap = n > 14 ? 3 : 6;
  const bw = Math.max(4, (W - gap * (n - 1)) / n);
  const activeDays = (data?.perDay ?? []).filter((d) => d.items > 0);
  const avgPerActiveDay = activeDays.length > 0 ? Math.round((data?.itemsScanned ?? 0) / activeDays.length) : 0;

  const tiles = data
    ? [
        { label: 'Audits done', big: int(data.auditsDone), sub: `${data.waitingApproval} waiting review` },
        { label: 'Items scanned', big: int(data.itemsScanned), sub: `${int(avgPerActiveDay)}/active day` },
        { label: 'Found accuracy', big: pct(data.accuracyPct), sub: 'found ÷ expected', green: true },
        { label: 'Scans / hour', big: data.scansPerHour === null ? '—' : int(data.scansPerHour), sub: 'while scanning' },
      ]
    : [];

  return (
    <ScreenFrame routeId="R-07" frame="inner" title="Productivity" sub={user ? `${user.name} · ${user.role}` : 'My numbers'}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}>
        <View style={{ flexDirection: 'row', gap: 4, padding: 4, borderRadius: 14, backgroundColor: '#E3E8F0' }}>
          {([7, 30] as const).map((d) => (
            <Pressable
              key={d}
              accessibilityRole="tab"
              accessibilityState={{ selected: days === d }}
              onPress={() => setDays(d)}
              style={{ flex: 1, height: 44, borderRadius: 10, backgroundColor: days === d ? '#FFFFFF' : 'transparent', alignItems: 'center', justifyContent: 'center' }}
            >
              <AppText size={15} weight={700} color={days === d ? c.text : c.muted}>Last {d} days</AppText>
            </Pressable>
          ))}
        </View>

        {!data ? (
          <Card><EmptyState title={loading ? 'Loading productivity…' : error ?? 'No productivity data yet'} /></Card>
        ) : (
          <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 10, justifyContent: 'space-between' }}>
              {tiles.map((t) => (
                <Card key={t.label} style={{ width: '48%', padding: 14, gap: 4 }}>
                  <AppText size={13} color={c.muted}>{t.label}</AppText>
                  <AppText head weight={800} size={24} color={t.green ? '#126B34' : c.text}>{t.big}</AppText>
                  <AppText size={12} color={c.muted}>{t.sub}</AppText>
                </Card>
              ))}
            </View>

            <Card style={{ gap: 10 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <AppText head weight={800} size={16}>Items scanned per day</AppText>
                <AppText size={12} color={c.muted}>max {int(max)}</AppText>
              </View>
              <Svg width="100%" height={H + 8} viewBox={`0 0 ${W} ${H + 8}`}>
                <Line x1={0} y1={H} x2={W} y2={H} stroke={c.line} strokeWidth={1.5} />
                {data.perDay.map((d, i) => {
                  const h = max > 0 ? Math.max(d.items > 0 ? 4 : 0, (d.items / max) * (H - 12)) : 0;
                  const x = i * (bw + gap);
                  return (
                    <Rect
                      key={d.day}
                      x={x}
                      y={H - h}
                      width={bw}
                      height={h}
                      rx={3}
                      fill={data.bestDay?.day === d.day ? '#16A34A' : c.primary}
                    />
                  );
                })}
              </Svg>
              {data.bestDay ? (
                <AppText size={13} color={c.muted}>
                  Best day: <AppText size={13} weight={800} color={c.text}>{formatDate(data.bestDay.day, fmt, false)}</AppText> ({int(data.bestDay.items)} items)
                </AppText>
              ) : null}
            </Card>
          </>
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
