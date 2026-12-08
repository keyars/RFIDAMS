import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppText } from '../../ui/AppText';
import { SV } from './tokens';

export type FoldRowProps = {
  /** e.g. "Far away" or "Maybe next door" */
  title: string;
  /** e.g. "14 weak reads · not counted" */
  subtitle: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  children?: ReactNode;
};

/** Collapsible row for folded weak/far-away reads (§8.2 / §10 S3). */
export function FoldRow({ title, subtitle, count, expanded, onToggle, children }: FoldRowProps) {
  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        style={({ pressed }) => [styles.header, pressed && { opacity: 0.8 }]}
      >
        <View style={styles.left}>
          <AppText size={14} weight={700} color={SV.inkSoft}>{title}</AppText>
          <AppText size={12} color={SV.muted} style={{ marginTop: 1 }}>{subtitle}</AppText>
        </View>
        <View style={styles.countPill}>
          <AppText size={12} weight={800} color={SV.inkSoft}>{count}</AppText>
        </View>
        <AppText size={16} weight={700} color={SV.muted} style={{ marginLeft: 4 }}>
          {expanded ? '▴' : '▾'}
        </AppText>
      </Pressable>
      {expanded && children ? <View style={styles.body}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    borderRadius: 14,
    backgroundColor: SV.greyRow,
    borderWidth: 1,
    borderColor: SV.borderStrong,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 11,
    gap: 8,
  },
  left: { flex: 1, minWidth: 0 },
  countPill: {
    backgroundColor: SV.card,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: SV.borderStrong,
    paddingHorizontal: 9,
    paddingVertical: 2,
  },
  body: {
    paddingHorizontal: 10,
    paddingBottom: 10,
    gap: 6,
  },
});
