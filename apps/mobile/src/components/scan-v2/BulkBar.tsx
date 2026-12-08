import { Pressable, StyleSheet, View } from 'react-native';
import { AppText } from '../../ui/AppText';
import { SV, TONE_MAP, type AccentTone } from './tokens';

export type BulkBarProps = {
  tone: AccentTone;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  disabled?: boolean;
};

/** Contextual helper & bulk-action strip shown above a Scan v2 tab list. */
export function BulkBar({ tone, text, actionLabel, onAction, disabled }: BulkBarProps) {
  const t = TONE_MAP[tone];
  return (
    <View style={[styles.bar, { backgroundColor: t.soft }]}>
      <AppText size={13} color={SV.inkSoft} style={styles.text}>
        {text}
      </AppText>
      {actionLabel && onAction ? (
        <Pressable
          onPress={onAction}
          disabled={disabled}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.btn,
            { borderColor: t.border },
            disabled && { opacity: 0.45 },
            pressed && !disabled && { opacity: 0.78 },
          ]}
        >
          <AppText size={13} weight={800} color={t.text}>{actionLabel}</AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
  },
  text: { flex: 1, lineHeight: 18 },
  btn: {
    backgroundColor: SV.card,
    borderWidth: 1.5,
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 38,
    justifyContent: 'center',
  },
});
