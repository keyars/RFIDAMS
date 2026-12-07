import { useMemo } from 'react';
import { FlatList, View } from 'react-native';
import Svg, { Circle, Text as SvgText } from 'react-native-svg';
import { useNavigation } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { requireScanner } from '../../reader';
import { useTheme } from '../../theme/ThemeProvider';
import { dateInZone, daysBetween, dayWord, formatDate, relativeDate } from '../../dashboard/dates';
import { int, pct } from '../../dashboard/format';
import type { Snap } from '../../dashboard/model';
import { useCached } from '../../dashboard/useCached';
import { useSync } from '../../sync/syncStore';

type Row = { id: string; name: string; depth: number; last_audited_at: string | null; next_audit_due: string | null; state: 'never' | 'on_time' | 'due_soon' | 'overdue'; last_found_pct: string | null; task_id: string | null; task_status: string | null; task_progress: number | null; task_is_mine: boolean | null };

/** D-03: audit coverage of the branch, location by location. */
export function D03Coverage() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const s = useSync((x) => x.settings);
  const cov = useCached<{ today: string; rows: Row[] }>('coverage', 'dashboard/coverage');
  const sum = useCached<Snap>('summary:month', 'dashboard/summary?period=month');
  const today = cov.data?.today ?? '';
  const fmt = s?.company.dateFormat ?? 'DD MMM YYYY';
  const tz = s?.company.timeZone ?? 'UTC';
  const rows = useMemo(() => cov.data?.rows ?? [], [cov.data]);
  const last = rows.map((r) => r.last_audited_at).filter(Boolean).sort().pop() ?? null;
  const k = sum.data?.coverage;
  const R = 36, circ = 2 * Math.PI * R;

  const info = (r: Row): { text: string; late: boolean } => {
    if (r.task_status === 'in_progress') return { text: 'In progress now', late: false };
    if (r.state === 'overdue' && r.next_audit_due) return { text: `Overdue by ${dayWord(daysBetween(r.next_audit_due, today))}`, late: true };
    if (r.state === 'never') return { text: 'Never audited', late: true };
    const was = r.last_audited_at ? `Audited ${relativeDate(dateInZone(r.last_audited_at, tz), today, fmt)}` : '';
    const next = r.next_audit_due ? `next ${r.next_audit_due === today ? 'today' : relativeDate(r.next_audit_due, today, fmt).toLowerCase() === r.next_audit_due ? formatDate(r.next_audit_due, fmt, false) : relativeDate(r.next_audit_due, today, fmt).toLowerCase()}` : '';
    return { text: [was, next].filter(Boolean).join(' · '), late: false };
  };

  return (
    <ScreenFrame routeId="D-03" frame="inner" title="Audit coverage · 30 days" sub={k ? `${pct(k.pct)} of locations audited on time` : undefined}>
      <FlatList
        data={rows} keyExtractor={(r) => r.id} contentContainerStyle={{ padding: 16, gap: 0 }}
        ListHeaderComponent={(
          <View style={{ gap: 12, marginBottom: 12 }}>
            {k ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, borderRadius: 18, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: 1 }}>
                <Svg width={90} height={90} viewBox="0 0 90 90">
                  <Circle cx={45} cy={45} r={R} fill="none" stroke={c.line} strokeWidth={10} />
                  <Circle cx={45} cy={45} r={R} fill="none" stroke="#0D9488" strokeWidth={10} strokeLinecap="round" strokeDasharray={`${(circ * (k.pct ?? 0)) / 100} ${circ}`} rotation={-90} origin="45, 45" />
                  <SvgText x={45} y={50} textAnchor="middle" fontSize={16} fontWeight="800" fill={c.text}>{pct(k.pct)}</SvgText>
                </Svg>
                {[{ big: `${k.onTime}/${k.total}`, small: 'locations on time', col: '#0B6E66' }, { big: int(k.overdue), small: 'overdue', col: '#A61B1B' }, { big: int(k.dueThisWeek), small: 'due this week', col: '#8A4B00' }].map((t) => (
                  <View key={t.small} style={{ flex: 1, gap: 2 }}><AppText head weight={800} size={17} color={t.col}>{t.big}</AppText><AppText size={12} color={c.muted}>{t.small}</AppText></View>
                ))}
              </View>
            ) : null}
            <View style={{ padding: 14, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: 1, gap: 2 }}>
              <AppText head weight={800} size={18}>{s?.branch?.name ?? 'Branch'}</AppText>
              <AppText size={13} color={c.muted}>{int(rows.length)} locations{last ? ` · last audit ${relativeDate(dateInZone(last, tz), today, fmt).toLowerCase()}` : ''}</AppText>
            </View>
          </View>
        )}
        ListEmptyComponent={<EmptyState title={cov.loading ? 'Loading…' : cov.error ?? 'No locations to show'} />}
        renderItem={({ item: r }) => {
          const i = info(r);
          const inProgress = r.task_status === 'in_progress';
          const p = Math.round(inProgress ? Number(r.task_progress ?? 0) : Number(r.last_found_pct ?? 0));
          const bad = i.late || inProgress;
          const col = bad ? '#DC2626' : '#0D9488';
          return (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderTopWidth: 1, borderLeftWidth: 1, borderRightWidth: 1 }}>
              <View style={{ flex: 1, gap: 4 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><AppText head weight={800} size={16} style={{ paddingLeft: Math.min(r.depth, 4) * 6 }}>{r.name}</AppText><AppText size={15} weight={800} color={bad ? '#A61B1B' : '#0B6E66'}>{p}%</AppText></View>
                <View style={{ height: 8, borderRadius: 4, backgroundColor: c.line }}><View style={{ width: `${Math.max(p, 1)}%`, height: 8, borderRadius: 4, backgroundColor: col }} /></View>
                <AppText size={12} color={i.late ? '#A61B1B' : c.muted}>{i.text}</AppText>
              </View>
              {r.task_id && r.task_is_mine ? <View style={{ width: 76 }}><Button label="Start" tall={false} color="#16A34A" onPress={() => { if (requireScanner()) nav.navigate('SC-01', { taskId: r.task_id }); }} /></View> : null}
            </View>
          );
        }}
        ListFooterComponent={<View style={{ borderTopWidth: 1, borderTopColor: c.cardBorder }} />}
      />
    </ScreenFrame>
  );
}
