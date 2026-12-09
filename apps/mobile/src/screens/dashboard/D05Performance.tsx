import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import Svg, { Line, Rect } from 'react-native-svg';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { EmptyState } from '../../ui/EmptyState';
import { useTheme } from '../../theme/ThemeProvider';
import { useDevice } from '../../device/deviceStore';
import { formatDate } from '../../dashboard/dates';
import { int, pct } from '../../dashboard/format';
import { niceMax } from '../../dashboard/model';
import { useCached } from '../../dashboard/useCached';
import { useSync } from '../../sync/syncStore';

type Perf = { days: number; auditsDone: number; waitingApproval: number; itemsScanned: number; accuracyPct: number | null; scansPerHour: number | null; perDay: Array<{ day: string; items: number }>; bestDay: { day: string; items: number } | null };
const weekday = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });

/** D-05: this person's own numbers over the last 7 or 30 days. */
export function D05Performance() {
  const { c } = useTheme();
  const user = useDevice((s) => s.user);
  const fmt = useSync((s) => s.settings?.company.dateFormat ?? 'DD MMM YYYY');
  const [days, setDays] = useState<7 | 30>(7);
  const { data, loading, error } = useCached<Perf>(`perf:${days}`, `dashboard/performance?days=${days}`);
  const max = niceMax(Math.max(...(data?.perDay ?? []).map((d) => d.items), 0));
  const W = 326, H = 170, left = 8, gap = 6;
  const n = data?.perDay.length ?? days;
  const bw = (W - left - gap * (n - 1)) / n;
  const off = (data?.perDay ?? []).filter((d) => d.items === 0).map((d) => weekday(d.day));
  const offDays = [...new Set(off)];
  const tiles = data ? [
    { label: 'Audits done', big: int(data.auditsDone), sub: `${data.waitingApproval} waiting approval` },
    { label: 'Items scanned', big: int(data.itemsScanned), sub: 'unique tags read' },
    { label: 'Found accuracy', big: pct(data.accuracyPct), sub: 'found ÷ expected', green: true },
    { label: 'Scans per hour', big: data.scansPerHour === null ? '—' : int(data.scansPerHour), sub: 'while scanning' },
  ] : [];
  return (
    <ScreenFrame routeId="D-05" frame="inner" title="My performance" sub={user ? `${user.name} · ${user.role}` : undefined}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
        <View style={{ flexDirection: 'row', gap: 4, padding: 4, borderRadius: 14, backgroundColor: '#E3E8F0' }}>
          {([7, 30] as const).map((d) => (
            <Pressable key={d} accessibilityRole="tab" accessibilityState={{ selected: days === d }} onPress={() => setDays(d)} style={{ flex: 1, height: 44, borderRadius: 10, backgroundColor: days === d ? '#FFFFFF' : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
              <AppText size={15} weight={700} color={days === d ? c.text : c.muted}>Last {d} days</AppText>
            </Pressable>
          ))}
        </View>
        {!data ? <EmptyState title={loading ? 'Loading…' : error ?? 'No data yet'} /> : (
          <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 10, justifyContent: 'space-between' }}>
              {tiles.map((t) => (
                <View key={t.label} style={{ width: '48%', padding: 14, borderRadius: 16, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: 1, gap: 4 }}>
                  <AppText size={13} color={c.muted}>{t.label}</AppText>
                  <AppText head weight={800} size={24} color={t.green ? '#126B34' : c.text}>{t.big}</AppText>
                  <AppText size={12} color={c.muted}>{t.sub}</AppText>
                </View>
              ))}
            </View>
            <View style={{ padding: 14, borderRadius: 18, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: 1, gap: 8 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <AppText head weight={800} size={16}>Items scanned per day</AppText>
                <AppText size={13} color={c.muted}>{data.perDay.length ? `${formatDate(data.perDay[0]!.day, fmt, false)} – ${formatDate(data.perDay[data.perDay.length - 1]!.day, fmt, false)}` : ''}</AppText>
              </View>
              <Svg viewBox={`0 0 ${W} ${H}`} width="100%" height={undefined} style={{ aspectRatio: W / H }}>
                {[0.33, 0.66, 1].map((f) => <Line key={f} x1={0} x2={W} y1={H - 14 - f * (H - 28)} y2={H - 14 - f * (H - 28)} stroke={c.line} />)}
                {data.perDay.map((d, i) => {
                  const h = (d.items / max) * (H - 28);
                  const best = data.bestDay?.day === d.day;
                  return <Rect key={d.day} x={left + i * (bw + gap)} y={H - 14 - h} width={bw} height={Math.max(h, 0)} rx={Math.min(4, bw / 2)} fill={best ? c.primary : '#93B4FF'} />;
                })}
              </Svg>
            </View>
            {data.bestDay ? (
              <View style={{ padding: 14, borderRadius: 14, backgroundColor: '#E6F4F5' }}>
                <AppText size={14} color="#00545A">Best day: {weekday(data.bestDay.day)}, {int(data.bestDay.items)} items.{offDays.length === 1 ? ` ${offDays[0]} was a day off.` : ''}</AppText>
              </View>
            ) : <AppText size={14} color={c.muted}>No scanning in this time yet.</AppText>}
          </>
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
