import { Pressable, ScrollView, View } from 'react-native';
import { AppText } from './AppText';
import { useTheme } from '../theme/ThemeProvider';

export type StatusTab = { key: string; label: string; count?: number; badge?: number };

export function StatusTabs({ tabs, active, onChange }: { tabs: StatusTab[]; active: string; onChange: (key: string) => void }) {
  const { c } = useTheme();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}>
      {tabs.map((t) => {
        const on = t.key === active;
        return (
          <Pressable key={t.key} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => onChange(t.key)}
            style={{ minHeight: 48, paddingHorizontal: 14, borderRadius: 12, justifyContent: 'center', backgroundColor: on ? c.primaryTint : c.card, borderWidth: on ? 2 : c.cardBorderWidth, borderColor: on ? c.primary : c.cardBorder }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <AppText size={14} weight={700} color={on ? c.primary : c.text}>{t.label}</AppText>
              {t.count !== undefined ? <AppText size={14} weight={700} color={c.muted}>{t.count}</AppText> : null}
              {t.badge ? <View style={{ minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, backgroundColor: c.danger, alignItems: 'center', justifyContent: 'center' }}><AppText size={11} weight={700} color="#FFFFFF">{t.badge}</AppText></View> : null}
            </View>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
