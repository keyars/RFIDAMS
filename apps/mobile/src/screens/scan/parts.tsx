import { Pressable, View } from 'react-native';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { int } from '../../dashboard/format';
import type { Place } from '../../scan/places';

export const SectionTitle = ({ children, right }: { children: string; right?: React.ReactNode }) => {
  const { c } = useTheme();
  return <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}><AppText size={13} weight={800} color={c.textSecondary} style={{ letterSpacing: 0.6 }}>{children}</AppText>{right}</View>;
};

/** SC-01's radio row: a place, how many assets, and whether the person chose it. */
export function PlaceRadio({ place, selected, onPress }: { place: Place; selected: boolean; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ selected }} accessibilityLabel={`${place.name}, ${place.sub}, ${place.assets} assets`} onPress={onPress}
      style={{ minHeight: 64, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 14, backgroundColor: c.card, borderWidth: 2, borderColor: selected ? c.success : c.cardBorder, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: selected ? c.success : c.inputBorder, alignItems: 'center', justifyContent: 'center' }}>
        {selected ? <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: c.success }} /> : null}
      </View>
      <View style={{ flex: 1 }}>
        <AppText head weight={800} size={16} numberOfLines={1}>{place.name}</AppText>
        <AppText size={13} color={place.late ? c.dangerText : c.muted} numberOfLines={1}>{place.sub || '—'}</AppText>
      </View>
      <AppText head weight={800} size={15} color={c.successText}>{int(place.assets)} {place.assets === 1 ? 'asset' : 'assets'}</AppText>
    </Pressable>
  );
}

/** SC-02's row: name, count, and whether the place is on this handheld for offline work. */
export function PlaceCard({ place, onPress }: { place: Place; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${place.name}, ${place.sub}, ${place.assets} assets, ${place.onPhone ? 'available offline' : 'online only'}`} onPress={onPress}
      style={{ minHeight: 60, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 14, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <View style={{ flex: 1 }}>
        <AppText head weight={800} size={16} numberOfLines={1}>{place.name}</AppText>
        <AppText size={13} color={place.late ? c.dangerText : c.muted} numberOfLines={1}>{place.sub || '—'}</AppText>
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <AppText head weight={800} size={15}>{int(place.assets)} {place.assets === 1 ? 'asset' : 'assets'}</AppText>
        <AppText size={13} weight={600} color={place.onPhone ? c.successText : c.warningText}>{place.onPhone ? 'Offline ✓' : 'Online only'}</AppText>
      </View>
    </Pressable>
  );
}

export function ToolButton({ icon, label, color, onPress }: { icon: 'search' | 'pin' | 'tag'; label: string; color: string; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={{ flex: 1, minHeight: 48, borderRadius: 14, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
      <Icon name={icon} size={18} color={color} />
      <AppText size={15} weight={700}>{label}</AppText>
    </Pressable>
  );
}
