import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { AppText } from '../../ui/AppText';
import { SV, TONE_MAP, type AccentTone } from './tokens';

export type ProgressStripState = 'ready' | 'scanning' | 'paused' | 'done';

export type ProgressStripProps = {
  /** Accent colour of the outer ring: 'green' (Audit), 'purple' (Assign), 'blue' (Verify). */
  tone: AccentTone;
  /** Completion ratio 0..1. */
  progress: number;
  /** Center button state & label. */
  state: ProgressStripState;
  /** Optional custom ring label (e.g. "READ", "START", "PAUSE", "RESUME"). */
  ringLabel?: string;
  /** Main headline, e.g. "950 of 980 found" or "605 of 640 tagged". */
  title: string;
  /** Secondary line, e.g. "1,007 tags read · 2:08". */
  subtitle: string;
  /** Status pill text, e.g. "Scanning", "Paused", "Ready". */
  statusLabel?: string;
  /** Tap handler for the ring button (Start / Pause / Resume). */
  onRingPress?: () => void;
  disabled?: boolean;
  /** Compact height variant to leave more room for list rows. */
  compact?: boolean;
};

export function ProgressStrip({
  tone,
  progress,
  state,
  ringLabel,
  title,
  subtitle,
  statusLabel,
  onRingPress,
  disabled,
  compact = false,
}: ProgressStripProps) {
  const size = compact ? 58 : 72;
  const stroke = compact ? 6 : 7;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const pct = Math.round(clamped * 100);
  const offset = circ * (1 - clamped);
  const accent = TONE_MAP[tone];

  const isScanning = state === 'scanning';
  const isPaused = state === 'paused';
  const isDone = state === 'done';

  const statusTone = isScanning
    ? { bg: SV.auditGreenSoft, dot: SV.auditGreen, text: SV.auditGreenDark, label: statusLabel ?? 'Scanning' }
    : isPaused
      ? { bg: SV.amberSoft, dot: SV.amberDark, text: SV.amberDark, label: statusLabel ?? 'Paused' }
      : isDone
        ? { bg: SV.auditGreenSoft, dot: SV.auditGreen, text: SV.auditGreenDark, label: statusLabel ?? 'Done' }
        : { bg: SV.greyRow, dot: SV.muted, text: SV.inkSoft, label: statusLabel ?? 'Ready' };

  const centerSub = ringLabel ?? (isScanning ? 'PAUSE' : isPaused ? 'RESUME' : isDone ? 'DONE' : 'START');

  return (
    <View style={[styles.card, compact && styles.cardCompact]}>
      <Pressable
        onPress={onRingPress}
        disabled={disabled || !onRingPress}
        accessibilityRole="button"
        accessibilityLabel={`${centerSub} (${pct}%)`}
        style={({ pressed }) => [
          styles.ringWrap,
          { width: size, height: size },
          pressed && onRingPress ? { opacity: 0.85 } : null,
        ]}
      >
        <Svg width={size} height={size} style={styles.svg}>
          <Circle cx={size / 2} cy={size / 2} r={r} stroke="#E2E8F0" strokeWidth={stroke} fill="none" />
          <Circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            stroke={accent.main}
            strokeWidth={stroke}
            fill="none"
            strokeDasharray={`${circ} ${circ}`}
            strokeDashoffset={offset}
            strokeLinecap="round"
            rotation={-90}
            origin={`${size / 2}, ${size / 2}`}
          />
        </Svg>
        <View
          style={[
            styles.ringCenter,
            { width: size - stroke * 2 - 4, height: size - stroke * 2 - 4 },
            !onRingPress && styles.ringCenterPassive,
          ]}
        >
          {isScanning ? (
            <>
              <AppText size={compact ? 14 : 16} weight={800} color={SV.ink} style={{ lineHeight: compact ? 15 : 18 }}>{pct}%</AppText>
              <AppText size={compact ? 8 : 9} weight={800} color={SV.ink} style={{ letterSpacing: 0.3 }}>{centerSub}</AppText>
            </>
          ) : onRingPress ? (
            <>
              <AppText size={compact ? 13 : 15} weight={800} color={SV.ink} style={{ lineHeight: compact ? 14 : 16 }}>▶</AppText>
              <AppText size={compact ? 8 : 9} weight={800} color={SV.ink} style={{ letterSpacing: 0.3, marginTop: 1 }}>{centerSub}</AppText>
            </>
          ) : (
            <AppText size={compact ? 13 : 15} weight={800} color={SV.ink}>{pct}%</AppText>
          )}
        </View>
      </Pressable>

      <View style={styles.info}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <AppText size={compact ? 16 : 18} weight={800} color={SV.ink} numberOfLines={1} style={{ flex: 1 }}>{title}</AppText>
          {compact ? (
            <View style={[styles.pill, { backgroundColor: statusTone.bg, marginTop: 0, paddingHorizontal: 8, paddingVertical: 2 }]}>
              <View style={[styles.dot, { backgroundColor: statusTone.dot }]} />
              <AppText size={11} weight={700} color={statusTone.text}>{statusTone.label}</AppText>
            </View>
          ) : null}
        </View>
        <AppText size={compact ? 12 : 13} color={SV.muted} numberOfLines={1} style={{ marginTop: 2 }}>{subtitle}</AppText>
        {!compact ? (
          <View style={[styles.pill, { backgroundColor: statusTone.bg }]}>
            <View style={[styles.dot, { backgroundColor: statusTone.dot }]} />
            <AppText size={12} weight={700} color={statusTone.text}>{statusTone.label}</AppText>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: SV.border,
    padding: 12,
    gap: 14,
  },
  cardCompact: {
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 10,
  },
  ringWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  svg: { position: 'absolute' },
  ringCenter: {
    borderRadius: 999,
    backgroundColor: SV.triggerYellow,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringCenterPassive: {
    backgroundColor: SV.bg,
  },
  info: { flex: 1, minWidth: 0 },
  pill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    marginTop: 6,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
});
