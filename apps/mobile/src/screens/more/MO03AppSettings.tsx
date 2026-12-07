import { useCallback } from 'react';
import { ScrollView, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { saveAppPrefs } from '../../state/prefsPersist';
import { usePrefs } from '../../state/prefsStore';
import type { TextSizeName } from '../../theme/tokens';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { ListRow } from '../../ui/ListRow';
import { RadioOption } from '../../ui/RadioOption';
import { SectionLabel } from '../../ui/SectionLabel';
import { Switch } from '../../ui/Switch';

const TEXT_SIZES: Array<{ key: TextSizeName; label: string; sub: string }> = [
  { key: 'small', label: 'Compact', sub: 'Fits more rows on screen' },
  { key: 'standard', label: 'Standard', sub: 'Default balanced size' },
  { key: 'large', label: 'Large', sub: 'Easier to read while walking' },
  { key: 'extra_large', label: 'Extra large', sub: 'Maximum readability outdoors' },
];

const LOCK_CHOICES: Array<{ value: number | null; label: string }> = [
  { value: null, label: 'Company default' },
  { value: 1, label: '1 minute' },
  { value: 3, label: '3 minutes' },
  { value: 5, label: '5 minutes' },
  { value: 15, label: '15 minutes' },
];

export function MO03AppSettings() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const textSize = usePrefs((s) => s.textSize);
  const highContrast = usePrefs((s) => s.highContrast);
  const autoLockMinutes = usePrefs((s) => s.autoLockMinutes);
  const companyLock = useDevice((s) => s.settings?.autoLockMinutes ?? 5);

  const update = useCallback(async (patch: { textSize?: TextSizeName; highContrast?: boolean; autoLockMinutes?: number | null }) => {
    try {
      const db = await openDb();
      await saveAppPrefs(db, patch);
    } catch { /* ignore */ }
  }, []);

  return (
    <ScreenFrame routeId="MO-03" frame="inner" title="App settings" sub="Display, accessibility & lock">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}>
        {/* Text Size */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Text size</SectionLabel>
          <Card style={{ gap: 8 }}>
            {TEXT_SIZES.map((t) => (
              <RadioOption
                key={t.key}
                label={t.label}
                sub={t.sub}
                selected={textSize === t.key}
                onPress={() => { void update({ textSize: t.key }); }}
              />
            ))}
          </Card>
        </View>

        {/* High Contrast */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Display</SectionLabel>
          <Card style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <AppText size={16} weight={700}>High contrast</AppText>
              <AppText size={13} color={c.muted}>Stronger borders and darker text for bright sunlight.</AppText>
            </View>
            <Switch value={highContrast} onValueChange={(v) => { void update({ highContrast: v }); }} label="High contrast" />
          </Card>
        </View>

        {/* Auto-lock */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Auto-lock timer</SectionLabel>
          <Card style={{ gap: 8 }}>
            <AppText size={12} color={c.muted}>
              Company maximum is {companyLock} min. You can choose a shorter lock time.
            </AppText>
            {LOCK_CHOICES.filter((o) => o.value === null || o.value <= companyLock).map((opt) => (
              <RadioOption
                key={String(opt.value)}
                label={opt.value === null ? `${opt.label} (${companyLock} min)` : opt.label}
                selected={autoLockMinutes === opt.value}
                onPress={() => { void update({ autoLockMinutes: opt.value }); }}
              />
            ))}
          </Card>
        </View>

        {/* Related Settings */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Related settings</SectionLabel>
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <ListRow icon="scan" tint="#FEF6E0" color={c.warningText} title="Scanner settings" sub="RF power, trigger mode, scan beep" onPress={() => nav.navigate('SD-04')} />
            <ListRow icon="sync" tint={c.primaryTint} color={c.primary} title="Sync preferences" sub="Wi-Fi only, offline data, upload queue" onPress={() => nav.navigate('SY-01')} last />
          </Card>
        </View>
      </ScrollView>
    </ScreenFrame>
  );
}
