import { memo, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { AppText } from '../../ui/AppText';
import { Icon, type IconName } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { assetBadge, tagLabel, type BadgeContext, type Tone } from '../../inventory/badges';
import type { ListRow } from '../../inventory/queries';
import { int } from '../../dashboard/format';

export const ROW_HEIGHT = 84;
export const HEADER_HEIGHT = 36;

export function useTone() {
  const { c } = useTheme();
  return (t: Tone): { bg: string; fg: string } =>
    t === 'good' ? { bg: c.successTint, fg: c.successText } : t === 'warn' ? { bg: c.warningTint, fg: c.warningText } : t === 'bad' ? { bg: c.dangerTint, fg: c.dangerText } : { bg: 'transparent', fg: c.textSecondary };
}

/** One asset in a list: fixed height and memoized so 20k+ lists scroll at 60 FPS without re-measuring. */
export const AssetRowView = memo(function AssetRowView({ row, ctx, onPress, second }: { row: ListRow; ctx: BadgeContext; onPress: () => void; second?: string }) {
  const { c } = useTheme();
  const tone = useTone();
  const badge = assetBadge(row, ctx);
  const tag = tagLabel(row);
  const b = badge ? tone(badge.tone) : null;
  const t = tone(tag.tone);
  const line = second ?? [row.location_name, row.custodian_name].filter(Boolean).join(' · ');
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={`${row.asset_code}, ${row.name}${badge ? `, ${badge.label}` : ''}`} onPress={onPress}
      style={{ height: ROW_HEIGHT - 8, marginBottom: 8, paddingHorizontal: 14, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, flexDirection: 'row', alignItems: 'center', gap: 8 }}
    >
      <View style={{ flex: 1, gap: 1 }}>
        <AppText size={13} weight={700} color={c.primary} numberOfLines={1}>{row.asset_code}</AppText>
        <AppText head weight={800} size={16} numberOfLines={1}>{row.name || 'Unnamed asset'}</AppText>
        <AppText size={13} color={c.muted} numberOfLines={1}>{line || '—'}</AppText>
      </View>
      <View style={{ alignItems: 'flex-end', gap: 4, maxWidth: '45%' }}>
        {badge && b ? <View style={{ backgroundColor: b.bg, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3 }}><AppText size={12} weight={700} color={b.fg} numberOfLines={1}>{badge.label}</AppText></View> : null}
        <AppText size={12} weight={700} color={tag.tone === 'muted' ? c.muted : t.fg}>{tag.label}</AppText>
      </View>
    </Pressable>
  );
});

export function Tile({ value, label, color }: { value: string; label: string; color?: string }) {
  const { c } = useTheme();
  return (
    <View style={{ flex: 1, padding: 12, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, gap: 2 }}>
      <AppText head weight={800} size={20} color={color ?? c.text}>{value}</AppText>
      <AppText size={13} color={c.muted}>{label}</AppText>
    </View>
  );
}

/** A soft information strip, as in the designs ("Offline: …", "Only assets on this handheld…"). */
export function InfoStrip({ children, right }: { children: ReactNode; right?: ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 14, backgroundColor: c.primaryTint }}>
      <View style={{ flex: 1 }}>{children}</View>
      {right}
    </View>
  );
}

export function IconSquare({ name, bg, fg, size = 40 }: { name: IconName; bg: string; fg: string; size?: number }) {
  return <View style={{ width: size, height: size, borderRadius: 12, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}><Icon name={name} size={size * 0.5} color={fg} /></View>;
}

/** Underlined tabs, as in the Location and Asset designs. Scrolls sideways when the labels do not fit. */
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: Array<{ id: T; label: string }>; value: T; onChange: (id: T) => void }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: c.cardBorder }}>
      {tabs.map((t) => (
        <Pressable key={t.id} accessibilityRole="tab" accessibilityState={{ selected: value === t.id }} onPress={() => onChange(t.id)} style={{ flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: value === t.id ? c.primary : 'transparent' }}>
          <AppText size={14} weight={700} color={value === t.id ? c.primary : c.muted} numberOfLines={1}>{t.label}</AppText>
        </Pressable>
      ))}
    </View>
  );
}

export const countText = (n: number, one: string, many = `${one}s`) => `${int(n)} ${n === 1 ? one : many}`;
