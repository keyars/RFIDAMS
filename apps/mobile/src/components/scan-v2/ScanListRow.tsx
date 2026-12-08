import { Pressable, StyleSheet, View } from 'react-native';
import { AppText } from '../../ui/AppText';
import { ProgressRing } from '../../ui/ProgressRing';
import { LEVEL_COLOR, levelOf, signalPercent } from '../../ops/rules';
import { SV } from './tokens';

export type ScanRowVariant =
  | 'found'
  | 'missing'
  | 'not_tagged'
  | 'unknown'
  | 'misplaced'
  | 'from_lost'
  | 'old_tag'
  | 'assigned_now';

export type ScanListRowProps = {
  variant: ScanRowVariant;
  title: string;
  subtitle: string;
  /** Optional RSSI in dBm to draw the 4-bar signal meter (unknown / misplaced / locate). */
  rssi?: number | null;
  /** Optional right-side pill badge, e.g. "No tag", "Old tag", "Confirmed missing", "Assigned". */
  badge?: string;
  /** Optional badge colour override. */
  badgeTone?: 'grey' | 'green' | 'amber' | 'red' | 'purple' | 'blue';
  /** Show chevron › on the right (default true when onPress is set). */
  chevron?: boolean;
  onPress?: () => void;
};

const STRIPE: Record<ScanRowVariant, string> = {
  found: SV.auditGreen,
  missing: SV.red,
  not_tagged: SV.greyStripe,
  unknown: SV.assignPurple,
  misplaced: SV.amber,
  from_lost: SV.verifyBlue,
  old_tag: SV.mutedLight,
  assigned_now: SV.assignPurple,
};

const SIGNAL_COLOR: Partial<Record<ScanRowVariant, string>> = {
  unknown: SV.assignPurple,
  misplaced: SV.amber,
  from_lost: SV.verifyBlue,
  found: SV.auditGreen,
};

const BADGE_STYLES: Record<NonNullable<ScanListRowProps['badgeTone']>, { bg: string; text: string; border: string }> = {
  grey: { bg: '#FFFFFF', text: SV.inkSoft, border: SV.borderStrong },
  green: { bg: SV.auditGreenSoft, text: SV.auditGreenDark, border: SV.auditGreenBorder },
  amber: { bg: SV.amberSoft, text: SV.amberDark, border: SV.amberBorder },
  red: { bg: SV.redSoft, text: SV.redDark, border: SV.redBorder },
  purple: { bg: SV.assignPurpleSoft, text: SV.assignPurple, border: SV.assignPurpleBorder },
  blue: { bg: SV.verifyBlueSoft, text: SV.verifyBlue, border: SV.verifyBlueBorder },
};

function SignalRing({ rssi }: { rssi: number }) {
  const pct = signalPercent(rssi);
  const color = LEVEL_COLOR[levelOf(pct)];
  return (
    <View accessibilityLabel={`Signal ${pct} percent, ${rssi} dBm`} style={{ alignItems: 'center', justifyContent: 'center' }}>
      <ProgressRing fraction={pct / 100} size={38} stroke={4} color={color}>
        <AppText size={10} weight={800} color={color}>{pct}%</AppText>
      </ProgressRing>
    </View>
  );
}

/** Fixed-height list row matching SV-03 and SV-04 screenshots (ready for FlashList). */
export function ScanListRow({
  variant,
  title,
  subtitle,
  rssi,
  badge,
  badgeTone,
  chevron,
  onPress,
}: ScanListRowProps) {
  const isGrey = variant === 'not_tagged' || variant === 'old_tag';
  const showChevron = chevron ?? !!onPress;
  const resolvedBadge = badge ?? (variant === 'not_tagged' ? 'No tag' : variant === 'old_tag' ? 'Old tag' : undefined);
  const resolvedBadgeTone = badgeTone ?? (variant === 'assigned_now' ? 'purple' : 'grey');
  const bStyle = BADGE_STYLES[resolvedBadgeTone];

  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => [
        styles.row,
        isGrey && styles.rowGrey,
        variant === 'old_tag' && styles.rowOldTag,
        pressed && onPress ? { opacity: 0.82 } : null,
      ]}
    >
      <View style={[styles.stripe, { backgroundColor: STRIPE[variant] }]} />
      <View style={styles.textWrap}>
        <AppText
          size={15}
          weight={800}
          color={isGrey ? SV.inkSoft : SV.ink}
          numberOfLines={1}
        >
          {title}
        </AppText>
        <AppText size={12} color={SV.muted} numberOfLines={1} style={{ marginTop: 2 }}>
          {subtitle}
        </AppText>
      </View>

      {rssi !== null && rssi !== undefined ? (
        <SignalRing rssi={rssi} />
      ) : null}

      {resolvedBadge ? (
        <View style={[styles.badge, { backgroundColor: bStyle.bg, borderColor: bStyle.border }]}>
          <AppText size={11} weight={700} color={bStyle.text}>{resolvedBadge}</AppText>
        </View>
      ) : null}

      {showChevron ? (
        <AppText size={18} weight={600} color={SV.mutedLight} style={{ marginLeft: 2 }}>›</AppText>
      ) : null}
    </Pressable>
  );
}

export const SCAN_ROW_HEIGHT = 66;

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: SV.border,
    paddingVertical: 11,
    paddingHorizontal: 12,
    minHeight: 60,
    gap: 10,
  },
  rowGrey: {
    backgroundColor: SV.greyRow,
    borderColor: '#E2E8F0',
  },
  rowOldTag: {
    borderStyle: 'dashed',
    opacity: 0.85,
  },
  stripe: {
    width: 4,
    height: 36,
    borderRadius: 2,
  },
  textWrap: { flex: 1, minWidth: 0 },
  bars: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2.5,
    height: 18,
  },
  bar: {
    width: 4,
    borderRadius: 1.5,
  },
  badge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
});
