import { Pressable, StyleSheet, View } from 'react-native';
import { AppText } from '../../ui/AppText';
import { SV } from './tokens';

export type NewReadsPillProps = {
  count: number;
  onPress: () => void;
};

/** Floating dark pill ("12 new · show") that keeps the list still while reading (§9 SV-03). */
export function NewReadsPill({ count, onPress }: NewReadsPillProps) {
  if (count <= 0) return null;
  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        style={({ pressed }) => [styles.pill, pressed && { opacity: 0.85 }]}
      >
        <AppText size={13} weight={800} color="#FFFFFF">
          {count} new · show
        </AppText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    marginVertical: 4,
  },
  pill: {
    backgroundColor: SV.navyPill,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    elevation: 3,
  },
});
