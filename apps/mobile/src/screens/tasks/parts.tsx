import { Pressable, View } from 'react-native';
import { AppText } from '../../ui/AppText';
import { Icon, type IconName } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { KIND_COLOR, KIND_LABEL, type TaskKind, type TaskRow, type Tone } from '../../tasks/model';

export const KIND_ICON: Record<TaskKind, IconName> = { audit: 'checkSquare', tagging: 'tag', return: 'userPlus', transfer: 'swap', find: 'pin' };

export function useToneColors() {
  const { c } = useTheme();
  return (tone: Tone): [string, string] => ({
    neutral: [c.line, c.textSecondary], success: [c.successTint, c.successText], warning: [c.warningTint, c.warningText], danger: [c.dangerTint, c.dangerText], primary: [c.primaryTint, c.primary],
  } as Record<Tone, [string, string]>)[tone];
}

/** The small status pill on rows and cards (design: "Not started", "Due today", "Approved"). */
export function Pill({ label, tone }: { label: string; tone: Tone }) {
  const [bg, fg] = useToneColors()(tone);
  return <View style={{ alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: bg }}><AppText size={12} weight={700} color={fg}>{label}</AppText></View>;
}

export function KindIcon({ kind, size = 44 }: { kind: TaskKind; size?: number }) {
  const k = KIND_COLOR[kind];
  return <View accessibilityLabel={KIND_LABEL[kind]} style={{ width: size, height: size, borderRadius: 12, backgroundColor: k.bg, alignItems: 'center', justifyContent: 'center' }}><Icon name={KIND_ICON[kind]} size={size * 0.48} color={k.fg} /></View>;
}

export function Bar({ pct, color = '#16A34A', height = 6 }: { pct: number; color?: string; height?: number }) {
  const { c } = useTheme();
  const w = Math.max(0, Math.min(100, pct));
  return <View style={{ flex: 1, height, borderRadius: height, backgroundColor: c.line, overflow: 'hidden' }}><View style={{ width: `${w}%`, height, borderRadius: height, backgroundColor: color }} /></View>;
}
export const pctLabel = (p: number) => `${p > 0 && p < 1 ? '<1' : p > 99 && p < 100 ? Math.floor(p) : Math.round(p)}%`;

/** One task row (design T-01): type icon, title, due on the right, sub-line, then a chip or the progress bar. */
export function TaskRowView({ t, due, onPress }: { t: TaskRow; due: { text: string; late: boolean }; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${t.title}. ${due.text}${t.chip ? `. ${t.chip.label}` : ''}`} onPress={onPress}
      style={({ pressed }) => ({ flexDirection: 'row', gap: 12, padding: 14, borderRadius: 16, backgroundColor: pressed ? c.line : c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder })}>
      <KindIcon kind={t.kind} />
      <View style={{ flex: 1, gap: 3 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
          <AppText head weight={800} size={16} numberOfLines={2} style={{ flex: 1 }}>{t.title}</AppText>
          <AppText size={13} weight={800} color={due.late ? c.dangerText : c.text}>{due.text}</AppText>
        </View>
        {t.sub ? <AppText size={13} color={c.muted} numberOfLines={1}>{t.sub}</AppText> : null}
        {t.progress !== null && !t.chip ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 }}><Bar pct={t.progress} /><AppText size={13} weight={800}>{pctLabel(t.progress)}</AppText></View>
        ) : t.chip ? <View style={{ marginTop: 2 }}><Pill label={t.chip.label} tone={t.chip.tone} /></View> : null}
      </View>
    </Pressable>
  );
}

/** Two-part switch (List | Calendar), grey track with a white thumb, as designed. */
export function Segmented<T extends string>({ items, value, onChange }: { items: Array<{ id: T; label: string; icon: IconName }>; value: T; onChange: (v: T) => void }) {
  const { c } = useTheme();
  return (
    <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 4, padding: 4, borderRadius: 14, backgroundColor: '#E3E8F0' }}>
      {items.map((it) => {
        const on = it.id === value;
        return (
          <Pressable key={it.id} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={() => onChange(it.id)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingHorizontal: 14, borderRadius: 10, backgroundColor: on ? c.card : 'transparent' }}>
            <Icon name={it.icon} size={16} color={on ? c.primary : c.muted} />
            <AppText size={15} weight={700} color={on ? c.primary : c.muted}>{it.label}</AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A label/value table (T-02 facts, A-03 info). Long values wrap; nothing overflows. */
export function FactTable({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  const { c } = useTheme();
  return (
    <View style={{ borderRadius: 16, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder }}>
      {rows.map(([k, v], i) => (
        <View key={k} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 14, paddingVertical: 8, borderTopWidth: i ? 1 : 0, borderTopColor: c.line }}>
          <AppText size={14} color={c.textSecondary}>{k}</AppText>
          <View style={{ flex: 1, alignItems: 'flex-end' }}>{typeof v === 'string' ? <AppText size={14} weight={800} style={{ textAlign: 'right' }}>{v}</AppText> : v}</View>
        </View>
      ))}
    </View>
  );
}

export const Caps = ({ children }: { children: string }) => {
  const { c } = useTheme();
  return <AppText size={12} weight={800} color={c.muted} style={{ letterSpacing: 0.6, marginTop: 6 }}>{children.toUpperCase()}</AppText>;
};
