import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { AppText } from '../../ui/AppText';
import { SV, TONE_MAP, type AccentTone } from './tokens';

export type TabGridItem<K extends string = string> = {
  key: K;
  label: string;
  count: number;
  /** Accent when selected. */
  tone: AccentTone;
  /** Shows the red pending dot in the top-right corner when true. */
  pendingDot?: boolean;
};

export type TabGridProps<K extends string = string> = {
  items: TabGridItem<K>[];
  activeKey: K;
  onSelect: (key: K) => void;
  /** 3 for Audit (3×2), 2 for Assign (2×2). Ignored when layout='row'. */
  columns: 2 | 3;
  /** 'grid' (default) or compact single-row horizontal scrollable pills ('row'). */
  layout?: 'grid' | 'row';
};

export function TabGrid<K extends string>({ items, activeKey, onSelect, columns, layout = 'grid' }: TabGridProps<K>) {
  if (layout === 'row') {
    return (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.rowScroll}
      >
        {items.map((item) => {
          const active = item.key === activeKey;
          const t = TONE_MAP[item.tone];
          return (
            <Pressable
              key={item.key}
              onPress={() => onSelect(item.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              style={({ pressed }) => [
                styles.pill,
                active && { backgroundColor: t.soft, borderColor: t.border, borderWidth: 1.5 },
                pressed && { opacity: 0.8 },
              ]}
            >
              <AppText
                size={12}
                weight={700}
                color={active ? t.text : SV.inkSoft}
                numberOfLines={1}
              >
                {item.label}
              </AppText>
              <View style={[styles.pillCount, active && { backgroundColor: t.main }]}>
                <AppText
                  size={11}
                  weight={800}
                  color={active ? '#FFFFFF' : SV.ink}
                  numberOfLines={1}
                >
                  {item.count.toLocaleString()}
                </AppText>
              </View>
              {item.pendingDot ? <View style={styles.pillDot} /> : null}
            </Pressable>
          );
        })}
      </ScrollView>
    );
  }

  const tileWidth = columns === 3 ? '31.8%' : '48.6%';
  return (
    <View style={styles.grid}>
      {items.map((item) => {
        const active = item.key === activeKey;
        const t = TONE_MAP[item.tone];
        return (
          <Pressable
            key={item.key}
            onPress={() => onSelect(item.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={({ pressed }) => [
              styles.tile,
              { width: tileWidth },
              active && { backgroundColor: t.soft, borderColor: t.border, borderWidth: 1.5 },
              pressed && { opacity: 0.8 },
            ]}
          >
            {item.pendingDot ? <View style={styles.redDot} /> : null}
            <AppText
              size={18}
              weight={800}
              color={active ? t.text : SV.ink}
              numberOfLines={1}
            >
              {item.count.toLocaleString()}
            </AppText>
            <AppText
              size={12}
              weight={700}
              color={active ? t.text : SV.inkSoft}
              numberOfLines={1}
              style={{ marginTop: 1 }}
            >
              {item.label}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  rowScroll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 1,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: SV.card,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 9,
    height: 34,
    position: 'relative',
  },
  pillCount: {
    backgroundColor: SV.bg,
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 1,
    minWidth: 20,
    alignItems: 'center',
  },
  pillDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: SV.red,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 8,
  },
  tile: {
    backgroundColor: SV.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 10,
    paddingVertical: 9,
    minHeight: 54,
    justifyContent: 'center',
    position: 'relative',
  },
  redDot: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: SV.red,
  },
});
