import { Pressable, StyleSheet, View } from 'react-native';
import { AppText } from '../../ui/AppText';
import { ActionSheet } from './ActionSheet';
import { SV } from './tokens';

export type KeypadMatchItem = {
  id: string;
  name: string;
  code: string;
  subline: string;
};

export type KeypadSheetProps = {
  visible: boolean;
  onClose: () => void;
  /** Prefix displayed before the typed digits, e.g. "AST - ..." */
  prefix?: string;
  value: string;
  onChangeValue: (next: string) => void;
  matches: KeypadMatchItem[];
  onPickMatch: (item: KeypadMatchItem) => void;
  onConfirm?: () => void;
};

const KEYS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['DEL', '0', 'OK'],
] as const;

/** Numeric last-digits keypad sheet matching SV04-Assign-Barcode-Keypad.png. */
export function KeypadSheet({
  visible,
  onClose,
  prefix = 'AST - ...',
  value,
  onChangeValue,
  matches,
  onPickMatch,
  onConfirm,
}: KeypadSheetProps) {
  const pressKey = (k: string) => {
    if (k === 'DEL') {
      onChangeValue(value.slice(0, -1));
      return;
    }
    if (k === 'OK') {
      if (matches.length === 1) onPickMatch(matches[0]!);
      else onConfirm?.();
      return;
    }
    if (value.length < 10) onChangeValue(value + k);
  };

  return (
    <ActionSheet
      visible={visible}
      onClose={onClose}
      title="Last digits of the asset code"
      footer={
        <Pressable onPress={onClose} style={styles.cancelBtn}>
          <AppText size={16} weight={700} color={SV.inkSoft}>Cancel</AppText>
        </Pressable>
      }
    >
      <View style={styles.displayBox}>
        <AppText size={24} weight={800} color={SV.ink} style={{ letterSpacing: 2 }}>
          {prefix}
          {value || '____'}
        </AppText>
      </View>

      <AppText size={13} color={SV.muted}>
        {value.length === 0
          ? 'Type the last 3–6 digits to search on this handheld'
          : `${matches.length} ${matches.length === 1 ? 'match' : 'matches'} · searched on this handheld`}
      </AppText>

      {matches.slice(0, 4).map((m) => (
        <Pressable
          key={m.id}
          onPress={() => onPickMatch(m)}
          style={({ pressed }) => [styles.matchRow, pressed && { opacity: 0.78 }]}
        >
          <AppText size={15} weight={800} color={SV.ink} numberOfLines={1}>{m.name}</AppText>
          <AppText size={12} color={SV.muted} numberOfLines={1} style={{ marginTop: 2 }}>
            {m.code} · {m.subline}
          </AppText>
        </Pressable>
      ))}

      <View style={styles.pad}>
        {KEYS.map((row, ri) => (
          <View key={ri} style={styles.padRow}>
            {row.map((k) => (
              <Pressable
                key={k}
                onPress={() => pressKey(k)}
                accessibilityRole="button"
                accessibilityLabel={k === 'DEL' ? 'Backspace' : k}
                style={({ pressed }) => [styles.key, pressed && styles.keyPressed]}
              >
                <AppText size={20} weight={800} color={SV.ink}>
                  {k === 'DEL' ? '⌫' : k}
                </AppText>
              </Pressable>
            ))}
          </View>
        ))}
      </View>
    </ActionSheet>
  );
}

const styles = StyleSheet.create({
  displayBox: {
    borderWidth: 2,
    borderColor: SV.verifyBlue,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: SV.card,
  },
  matchRow: {
    borderWidth: 1,
    borderColor: SV.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    backgroundColor: SV.card,
  },
  pad: { gap: 8, marginTop: 4 },
  padRow: { flexDirection: 'row', gap: 8 },
  key: {
    flex: 1,
    height: 52,
    borderRadius: 12,
    backgroundColor: SV.bg,
    borderWidth: 1,
    borderColor: SV.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyPressed: { backgroundColor: '#E2E8F0' },
  cancelBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
  },
});
