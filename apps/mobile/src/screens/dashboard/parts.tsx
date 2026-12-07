import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { AppText } from '../../ui/AppText';
import { Icon, iconPaths, type IconName } from '../../ui/Icon';
import { tokens } from '../../theme/tokens';
import { useTheme } from '../../theme/ThemeProvider';
import { int, pct } from '../../dashboard/format';
import { niceMax, type AuditRow, type Bar, type CardId, type CardModel, type ListRow, type Snap, type TaskItem } from '../../dashboard/model';

const T = tokens.type_color as unknown as { [K in keyof typeof tokens.type_color]: [string, string, string] };

/** Icon and tint of each data card, taken from the design tokens (not retyped colours). */
export const CARD_LOOK: Record<CardId, { path: string; hex: string; tint: string; value?: string }> = {
  tasks: { path: iconPaths.tasks, hex: '#1F5EFF', tint: '#EEF3FF' },
  overdue: { path: 'M12 8v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', hex: T.find[0], tint: T.find[1], value: T.find[2] },
  offline: { path: iconPaths.inventory, hex: T.profile[0], tint: '#EAF5FC' },
  audited: { path: 'M9 4h6v3H9zM9 5H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-3M9 14l2 2 4-4', hex: T.audit[0], tint: '#EAF7EF' },
  coverage: { path: 'M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z', hex: T.move[0], tint: T.move[1] },
  accuracy: { path: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', hex: T.audit[0], tint: '#EAF7EF', value: T.audit[2] },
  missing: { path: 'M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15zM21 21l-5.2-5.2', hex: T.find[0], tint: T.find[1], value: T.find[2] },
  misplaced: { path: 'M7 7h13l-3-3M17 17H4l3 3', hex: T.checkout[0], tint: T.checkout[1], value: '#8A4B00' },
  unknown: { path: 'M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17h.01', hex: T.tagging[0], tint: T.tagging[1], value: '#5B21B6' },
  toAssign: { path: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z', hex: T.tagging[0], tint: T.tagging[1] },
  waiting: { path: iconPaths.sync, hex: T.sync[0], tint: T.sync[1] },
};

export function Panel({ children, onPress, gap = 10 }: { children: ReactNode; onPress?: () => void; gap?: number }) {
  const { c } = useTheme();
  const style = { backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, borderRadius: 18, padding: 14, gap } as const;
  return onPress ? <Pressable accessibilityRole="button" onPress={onPress} style={style}>{children}</Pressable> : <View style={style}>{children}</View>;
}
export const H2 = ({ children, size = 17 }: { children: ReactNode; size?: number }) => <AppText head weight={800} size={size}>{children}</AppText>;

export function DataCard({ card, onPress }: { card: CardModel; onPress: () => void }) {
  const { c } = useTheme();
  const look = CARD_LOOK[card.id];
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={{ width: '48%', minHeight: 104, padding: 12, borderRadius: 16, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, gap: 6 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <AppText size={13} weight={600} color={c.muted} style={{ flexShrink: 1 }}>{card.label}</AppText>
        <View style={{ width: 28, height: 28, borderRadius: 9, backgroundColor: look.tint, alignItems: 'center', justifyContent: 'center' }}>
          <Svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke={look.hex} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"><Path d={look.path} /></Svg>
        </View>
      </View>
      <AppText head weight={800} size={24} color={look.value ?? c.text}>{card.value}</AppText>
      <AppText size={12} color={c.muted}>{card.sub}</AppText>
    </Pressable>
  );
}

export function WaitingRow({ card, onPress }: { card: CardModel; onPress: () => void }) {
  const { c } = useTheme();
  const look = CARD_LOOK.waiting;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 16, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth }}>
      <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: look.tint, alignItems: 'center', justifyContent: 'center' }}>
        <Svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke={look.hex} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"><Path d={look.path} /></Svg>
      </View>
      <View style={{ flex: 1 }}>
        <AppText size={13} weight={600} color={c.muted}>{card.label}</AppText>
        <AppText head weight={800} size={20}>{card.value} {card.value === '1' ? 'item' : 'items'}</AppText>
      </View>
      <AppText size={12} weight={700} color={card.tone === 'warning' ? c.warningText : c.successText}>{card.sub}</AppText>
    </Pressable>
  );
}

const PILL: Record<AuditRow['status'], [string, string]> = { 'In progress': ['#EAF7EF', '#126B34'], 'Waiting approval': ['#FEF6E0', '#8A4B00'], Approved: ['#E7F6EC', '#126B34'], Redo: ['#FDEEEE', '#A61B1B'] };
export function AuditRows({ rows, onPress }: { rows: AuditRow[]; onPress: (r: AuditRow) => void }) {
  const { c } = useTheme();
  return (
    <>
      {rows.map((r, i) => (
        <Pressable key={r.id} accessibilityRole="button" onPress={() => onPress(r)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingVertical: 6, borderTopWidth: i ? 1 : 0, borderTopColor: c.line }}>
          <View style={{ flex: 1, gap: 2 }}>
            <AppText size={15} weight={700}>{r.name}</AppText>
            <AppText size={12} color={c.muted}>{r.meta}</AppText>
          </View>
          <View style={{ paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999, backgroundColor: PILL[r.status][0] }}><AppText size={12} weight={700} color={PILL[r.status][1]}>{r.status}</AppText></View>
        </Pressable>
      ))}
    </>
  );
}

export function ProgressBars({ rows }: { rows: Bar[] }) {
  const { c } = useTheme();
  const color = { done: c.success, idle: '#B5BFD0', partial: c.warning } as const;
  return (
    <>
      {rows.map((r) => (
        <View key={r.id} style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <AppText size={13} weight={600} style={{ flexShrink: 1 }}>{r.name}</AppText>
            <AppText size={13} color={c.muted}>{r.label}</AppText>
          </View>
          <View style={{ height: 10, borderRadius: 5, backgroundColor: c.line }}><View style={{ width: `${Math.max(r.pct, 1)}%`, height: 10, borderRadius: 5, backgroundColor: color[r.tone] }} /></View>
        </View>
      ))}
    </>
  );
}

/** Found per day above the line, new missing below it on its own smaller scale (D-01). All scales come from the data. */
export function FoundVsMissing({ days }: { days: Snap['foundVsMissing'] }) {
  const { c } = useTheme();
  const maxF = niceMax(Math.max(...days.map((d) => d.found), 0));
  const maxM = Math.max(...days.map((d) => d.missing), 1);
  const x0 = 34, step = 20.6;
  const grid = [0, maxF / 2, maxF].map((v) => ({ y: 124 - (v / maxF) * 104, label: v === 0 ? '0' : v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : `${Math.round(v)}` }));
  return (
    <Svg viewBox="0 0 326 192" width="100%" height={undefined} style={{ aspectRatio: 326 / 192 }}>
      {grid.map((g, gi) => (
        <G key={gi}>
          <Line x1={28} x2={326} y1={g.y} y2={g.y} stroke={c.line} />
          <SvgText x={24} y={g.y + 3} textAnchor="end" fontSize={10} fontWeight="500" fill="#6B7A95">{g.label}</SvgText>
        </G>
      ))}
      {days.map((d, i) => {
        const h = (d.found / maxF) * 104, mh = (d.missing / maxM) * 30;
        return (
          <G key={d.day}>
            <Rect x={x0 + i * step} y={124 - h} width={14} height={Math.max(h, 0)} rx={3} fill="#16A34A" />
            <Rect x={x0 + i * step} y={140} width={14} height={Math.max(mh, 0)} rx={3} fill="#DC2626" />
          </G>
        );
      })}
      <Line x1={28} x2={326} y1={134} y2={134} stroke="#D5DCE8" />
      <SvgText x={24} y={160} textAnchor="end" fontSize={10} fontWeight="600" fill="#A61B1B">miss</SvgText>
      {days.map((d, i) => (i % 2 === 1 ? <SvgText key={d.day} x={x0 + i * step + 7} y={186} textAnchor="middle" fontSize={10} fontWeight="500" fill="#6B7A95">{String(Number(d.day.slice(8)))}</SvgText> : null))}
    </Svg>
  );
}

const CAT_COLOURS = ['#0284C7', '#CA8A04', '#EA580C', '#0D9488', '#DB2777', '#7C3AED', '#475569'];
export function CategoryCoverage({ cats, overall }: { cats: Snap['categoryCoverage']; overall: number | null }) {
  const { c } = useTheme();
  const r = 44, circ = 2 * Math.PI * r, f = Math.max(0, Math.min(1, (overall ?? 0) / 100));
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
      <Svg width={112} height={112} viewBox="0 0 112 112">
        <Circle cx={56} cy={56} r={r} fill="none" stroke={c.line} strokeWidth={14} />
        <Circle cx={56} cy={56} r={r} fill="none" stroke={c.primary} strokeWidth={14} strokeDasharray={`${circ * f} ${circ}`} rotation={-90} origin="56, 56" />
        <SvgText x={56} y={58} textAnchor="middle" fontSize={22} fontWeight="800" fill={c.text}>{pct(overall)}</SvgText>
        <SvgText x={56} y={74} textAnchor="middle" fontSize={11} fontWeight="500" fill={c.muted}>overall</SvgText>
      </Svg>
      <View style={{ flex: 1, gap: 7 }}>
        {cats.slice(0, 5).map((k, i) => (
          <View key={k.id} style={{ gap: 3 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><AppText size={12}>{k.name}</AppText><AppText size={12} weight={700}>{pct(k.pct)}</AppText></View>
            <View style={{ height: 6, borderRadius: 3, backgroundColor: c.line }}><View style={{ width: `${Math.max(k.pct, 1)}%`, height: 6, borderRadius: 3, backgroundColor: k.colour ?? CAT_COLOURS[i % CAT_COLOURS.length] }} /></View>
          </View>
        ))}
      </View>
    </View>
  );
}

const ROW_TONE = (c: ReturnType<typeof useTheme>['c'], tone: ListRow['tone']) => (tone === 'ok' ? c.successText : tone === 'late' ? c.dangerText : tone === 'link' ? c.primary : c.textSecondary);
const ROW_BAR = (c: ReturnType<typeof useTheme>['c'], tone: ListRow['tone']) => (tone === 'ok' ? c.success : tone === 'late' ? c.danger : tone === 'link' ? '#DB2777' : T.transfer[0]);
export function ListRows({ rows, onPress }: { rows: ListRow[]; onPress: (r: ListRow) => void }) {
  const { c } = useTheme();
  return (
    <>
      {rows.map((r) => (
        <Pressable key={r.id} accessibilityRole="button" onPress={() => onPress(r)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingVertical: 6, borderTopWidth: 1, borderTopColor: c.line }}>
          <View style={{ width: 8, height: 36, borderRadius: 4, backgroundColor: ROW_BAR(c, r.tone) }} />
          <View style={{ flex: 1, gap: 2 }}><AppText size={15} weight={700}>{r.title}</AppText><AppText size={12} color={c.muted}>{r.meta}</AppText></View>
          <AppText size={12} weight={700} color={ROW_TONE(c, r.tone)} style={{ textAlign: 'right' }}>{r.right}</AppText>
        </Pressable>
      ))}
    </>
  );
}

export type Quick = { id: string; name: string; hex: string; tint: string; text: string; icon: string };
export function QuickGrid({ items, onPress }: { items: Quick[]; onPress: (q: Quick) => void }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 10, justifyContent: 'space-between' }}>
      {items.map((q) => (
        <Pressable key={q.id} accessibilityRole="button" onPress={() => onPress(q)} style={{ width: '48%', height: 64, paddingHorizontal: 12, borderRadius: 16, backgroundColor: q.tint, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: q.hex, alignItems: 'center', justifyContent: 'center' }}>
            <Svg width={19} height={19} viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"><Path d={q.icon} /></Svg>
          </View>
          <AppText size={15} weight={700} color={q.text}>{q.name}</AppText>
        </Pressable>
      ))}
    </View>
  );
}

/** The dark banner for the audit being worked on. */
export function ActiveTaskCard({ task, started, onContinue }: { task: TaskItem; started: string | null; onContinue: () => void }) {
  const { c } = useTheme();
  const expected = task.expected ?? 0;
  const p = Math.max(0, Math.min(100, Math.round(task.progressPct ?? 0)));
  const found = Math.round((p / 100) * expected);
  const circ = 2 * Math.PI * 40;
  return (
    <View style={{ backgroundColor: c.text, borderRadius: 20, padding: 16, gap: 12 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: c.success }}><AppText size={12} weight={700} color="#FFFFFF">{task.status === 'on_hold' ? 'Audit on hold' : 'Audit in progress'}</AppText></View>
        {started ? <AppText size={13} color="#A9B6D3">{started}</AppText> : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Svg width={96} height={96} viewBox="0 0 96 96">
          <Circle cx={48} cy={48} r={40} fill="none" stroke="#1E3366" strokeWidth={10} />
          <Circle cx={48} cy={48} r={40} fill="none" stroke="#22C55E" strokeWidth={10} strokeLinecap="round" strokeDasharray={`${(circ * p) / 100} ${circ}`} rotation={-90} origin="48, 48" />
          <SvgText x={48} y={54} textAnchor="middle" fontSize={22} fontWeight="800" fill="#FFFFFF">{p}%</SvgText>
        </Svg>
        <View style={{ flex: 1, gap: 6 }}>
          <AppText head weight={800} size={19} color="#FFFFFF">{task.title}</AppText>
          <AppText size={14} color="#C9D3E6">{int(found)} of {int(expected)} found</AppText>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            {task.misplacedCount ? <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: '#3B2A0A' }}><AppText size={12} weight={700} color="#FCD34D">{task.misplacedCount} misplaced</AppText></View> : null}
            {task.unknownCount ? <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: '#2E1F5C' }}><AppText size={12} weight={700} color="#C4B5FD">{task.unknownCount} unknown</AppText></View> : null}
          </View>
        </View>
      </View>
      <Pressable accessibilityRole="button" onPress={onContinue} style={{ height: 56, borderRadius: 14, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}>
        <AppText size={17} weight={800} color={c.text}>Continue audit</AppText>
      </Pressable>
    </View>
  );
}
export { Icon, type IconName };
