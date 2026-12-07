import type { ReactNode } from 'react';
import { Modal, Pressable, View } from 'react-native';
import { tokens } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';

export function BottomSheet({ visible, onClose, children, label }: { visible: boolean; onClose: () => void; children: ReactNode; label: string }) {
  const { c } = useTheme();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close" onPress={onClose} style={{ flex: 1, backgroundColor: c.overlay }} />
      <View accessibilityViewIsModal accessibilityLabel={label} style={{ backgroundColor: c.card, borderTopLeftRadius: tokens.radius.sheet_top, borderTopRightRadius: tokens.radius.sheet_top, padding: 16, paddingTop: 10, gap: 12 }}>
        <View style={{ alignSelf: 'center', width: 44, height: 5, borderRadius: 3, backgroundColor: c.inputBorder }} />
        {children}
      </View>
    </Modal>
  );
}
