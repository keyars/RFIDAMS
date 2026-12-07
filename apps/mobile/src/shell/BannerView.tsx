import { Pressable, View } from 'react-native';
import { AppText } from '../ui/AppText';
import { Icon } from '../ui/Icon';
import { useTheme } from '../theme/ThemeProvider';
import type { BannerModel, BannerTone } from './banners';

const colors: Record<BannerTone, { bg: string; fg: string }> = {
  danger: { bg: '#FDEEEE', fg: '#A61B1B' },
  warning: { bg: '#FEF6E0', fg: '#8A4B00' },
  info: { bg: '#EEF1F6', fg: '#3B4A63' },
  update: { bg: '#EEEDFB', fg: '#3730A3' },
};
const actionLabel = { install: 'Install', reconnect: 'Reconnect', retry: 'Retry', sync: 'Sync' } as const;

export function BannerView({ banner, onAction }: { banner: BannerModel; onAction: (b: BannerModel) => void }) {
  const { c } = useTheme();
  const col = c.highContrast ? { bg: c.bg, fg: c.text } : colors[banner.tone];
  return (
    <View accessibilityLiveRegion="polite" style={{ minHeight: 52, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: col.bg, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: c.highContrast ? 2 : 0, borderBottomColor: c.cardBorder }}>
      <Icon name={banner.icon} size={20} color={col.fg} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText size={14} weight={700} color={col.fg}>{banner.title}</AppText>
        <AppText size={12} color={col.fg}>{banner.sub}</AppText>
      </View>
      {banner.action ? (
        <Pressable onPress={() => onAction(banner)} accessibilityRole="button" style={{ minHeight: 40, paddingHorizontal: 12, borderRadius: 10, borderWidth: 2, borderColor: col.fg, justifyContent: 'center' }}>
          <AppText size={13} weight={700} color={col.fg}>{actionLabel[banner.action]}</AppText>
        </Pressable>
      ) : null}
    </View>
  );
}
