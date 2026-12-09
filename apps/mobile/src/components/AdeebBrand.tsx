import { Image, StyleSheet, View, type ViewStyle } from 'react-native';
import { AppText } from '../ui/AppText';

const ADEEB_MARK_TEAL = require('../../assets/branding/adeeb-mark-teal.png');
const ADEEB_MARK_WHITE = require('../../assets/branding/adeeb-mark-white.png');
const CORENINE_PARTNER = require('../../assets/branding/corenine-partner.png');
const CORENINE_PARTNER_WHITE = require('../../assets/branding/corenine-partner-white.png');

export type BrandVariant = 'light' | 'dark';

export function AdeebLogoLockup({
  variant = 'light',
  centered = false,
  style,
}: {
  variant?: BrandVariant;
  centered?: boolean;
  style?: ViewStyle;
}) {
  const isDark = variant === 'dark';
  return (
    <View style={[styles.lockupRow, centered && styles.centered, style]}>
      <Image
        source={isDark ? ADEEB_MARK_WHITE : ADEEB_MARK_TEAL}
        style={styles.mark}
        resizeMode="contain"
        accessibilityLabel="Adeeb Group logo"
      />
      <View
        style={[
          styles.divider,
          { backgroundColor: isDark ? 'rgba(255,255,255,0.28)' : 'rgba(0,106,113,0.22)' },
        ]}
      />
      <View style={styles.textCol}>
        <AppText
          head
          weight={800}
          size={18}
          color={isDark ? '#FFFFFF' : '#002E31'}
          style={styles.brandTitle}
          numberOfLines={1}
        >
          Adeeb Group
        </AppText>
        <AppText
          size={11}
          weight={600}
          color={isDark ? '#A7D3D6' : '#4A5A78'}
          numberOfLines={1}
        >
          (Member of Sultan Bin Rashed Group)
        </AppText>
      </View>
    </View>
  );
}

export function CoreNinePartnerBadge({
  variant = 'light',
  style,
}: {
  variant?: BrandVariant;
  style?: ViewStyle;
}) {
  const isDark = variant === 'dark';
  return (
    <View style={[styles.partnerWrap, style]}>
      <AppText
        size={10}
        weight={700}
        color={isDark ? '#A7D3D6' : '#64748B'}
        style={styles.partnerLabel}
      >
        TECHNOLOGY PARTNER
      </AppText>
      <Image
        source={isDark ? CORENINE_PARTNER_WHITE : CORENINE_PARTNER}
        style={styles.partnerLogo}
        resizeMode="contain"
        accessibilityLabel="CoreNine Technology Partner"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  lockupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  centered: {
    justifyContent: 'center',
  },
  mark: {
    width: 40,
    height: 39,
  },
  divider: {
    width: 1,
    height: 32,
  },
  textCol: {
    flexShrink: 1,
    gap: 1,
  },
  brandTitle: {
    letterSpacing: -0.2,
    lineHeight: 22,
  },
  partnerWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  partnerLabel: {
    letterSpacing: 0.9,
  },
  partnerLogo: {
    width: 112,
    height: 30,
  },
});
