import type { ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '../../ui/AppText';
import { SV } from './tokens';

export type ActionSheetProps = {
  visible: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  /** Optional leading icon badge next to the title (e.g. purple tag badge on SV-06). */
  headerBadge?: ReactNode;
  children: ReactNode;
  /** Buttons pinned at the bottom of the sheet — never scroll off screen (§9/§10). */
  footer?: ReactNode;
  /** Max height percentage (default '88%'). */
  maxHeightPct?: `${number}%`;
};

/** Bottom sheet shell with drag handle, scrollable body, and pinned bottom buttons. */
export function ActionSheet({
  visible,
  onClose,
  title,
  subtitle,
  headerBadge,
  children,
  footer,
  maxHeightPct = '88%',
}: ActionSheetProps) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.sheet, { maxHeight: maxHeightPct, paddingBottom: Math.max(16, insets.bottom + 8) }]}>
          <View style={styles.handle} />
          {title ? (
            <View style={styles.headerRow}>
              {headerBadge ? <View style={styles.badgeWrap}>{headerBadge}</View> : null}
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText size={19} weight={800} color={SV.ink} numberOfLines={2}>{title}</AppText>
                {subtitle ? (
                  <AppText size={13} color={SV.muted} style={{ marginTop: 3 }} numberOfLines={2}>{subtitle}</AppText>
                ) : null}
              </View>
            </View>
          ) : null}

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {children}
          </ScrollView>

          {footer ? <View style={styles.footer}>{footer}</View> : null}
        </View>
      </View>
    </Modal>
  );
}

export type SheetOptionVariant = 'primary' | 'outline' | 'danger' | 'yellow' | 'purple';

export type SheetOptionButtonProps = {
  title: string;
  subtitle?: string;
  variant?: SheetOptionVariant;
  onPress: () => void;
  disabled?: boolean;
};

/** Full-width tactile option card button matching SV03-Audit-NotTagged.png. */
export function SheetOptionButton({
  title,
  subtitle,
  variant = 'outline',
  onPress,
  disabled,
}: SheetOptionButtonProps) {
  const palette =
    variant === 'primary'
      ? { bg: SV.verifyBlue, border: SV.verifyBlue, title: '#FFFFFF', sub: '#DBEAFE' }
      : variant === 'purple'
        ? { bg: SV.assignPurple, border: SV.assignPurple, title: '#FFFFFF', sub: '#EDE9FE' }
        : variant === 'yellow'
          ? { bg: SV.triggerYellow, border: SV.triggerYellowDark, title: SV.ink, sub: SV.inkSoft }
          : variant === 'danger'
            ? { bg: SV.redSoft, border: SV.redBorder, title: SV.redDark, sub: SV.muted }
            : { bg: SV.card, border: SV.borderStrong, title: SV.ink, sub: SV.muted };

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.optBtn,
        { backgroundColor: palette.bg, borderColor: palette.border },
        disabled && { opacity: 0.45 },
        pressed && !disabled && { opacity: 0.82 },
      ]}
    >
      <AppText size={16} weight={800} color={palette.title}>{title}</AppText>
      {subtitle ? <AppText size={13} color={palette.sub} style={{ marginTop: 2 }}>{subtitle}</AppText> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.52)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: SV.card,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 10,
    paddingHorizontal: 18,
  },
  handle: {
    width: 42,
    height: 5,
    borderRadius: 3,
    backgroundColor: '#CBD5E1',
    alignSelf: 'center',
    marginBottom: 14,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    marginBottom: 14,
  },
  badgeWrap: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: SV.assignPurpleSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: { flexGrow: 0 },
  scrollContent: { gap: 10, paddingBottom: 8 },
  footer: {
    borderTopWidth: 1,
    borderTopColor: SV.border,
    paddingTop: 12,
    marginTop: 6,
    gap: 8,
  },
  optBtn: {
    borderRadius: 14,
    borderWidth: 1.5,
    paddingHorizontal: 16,
    paddingVertical: 13,
    minHeight: 54,
    justifyContent: 'center',
  },
});
