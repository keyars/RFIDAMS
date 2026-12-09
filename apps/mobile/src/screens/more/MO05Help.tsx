import { useMemo, useState } from 'react';
import { Pressable, ScrollView, TextInput, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { body } from '../../theme/fonts';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { Icon } from '../../ui/Icon';
import { ListRow } from '../../ui/ListRow';
import { SectionLabel } from '../../ui/SectionLabel';

type HelpTopic = { id: string; title: string; body: string };

const TOPICS: HelpTopic[] = [
  {
    id: 'rfid',
    title: 'Scanning UHF RFID tags & 2D QR / Barcodes',
    body: 'Pull the pistol trigger to scan UHF RFID tags. Lower RF power to Near (12 dBm) in Scanner settings when isolating a single item, or raise to Warehouse (28 dBm) for wide rooms. For QR codes and barcodes, tap the QR/Barcode button and aim the red laser without pulling the trigger.',
  },
  {
    id: 'audit',
    title: 'Running an Audit (online or offline)',
    body: 'Open Scan → choose Audit → pick the room (or scan its location tag). Walk the room while pulling the trigger. When finished, review any Missing, Misplaced, or Unknown tags and submit. If offline, the audit is saved safely in the Upload queue and sends automatically when Wi-Fi returns.',
  },
  {
    id: 'lookup',
    title: 'Looking up a single asset',
    body: 'Tap Look up on the Dashboard or Scan tab. Near-range focus (12 dBm) turns on automatically so nearby shelves do not interfere. If several tags answer, the strongest signal appears first.',
  },
  {
    id: 'sync',
    title: 'Working offline, Upload queue & Conflicts',
    body: 'Open Sync center from the top Sync icon or More → Sync. You can download extra locations for offline use, inspect waiting/failed uploads, and resolve any 409 conflicts by choosing Keep mine, Keep server, or Send to admin.',
  },
  {
    id: 'find',
    title: 'Finding missing assets & Transfers',
    body: 'Use Find missing to sweep with the Geiger signal meter (stronger beep + bar as you get closer). Use Tasks → Transfers to scan items out when dispatching and scan them in when receiving.',
  },
];

export function MO05Help() {
  const { c, scale } = useTheme();
  const nav = useNavigation<any>();
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>('rfid');

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return TOPICS.filter((t) => !q || t.title.toLowerCase().includes(q) || t.body.toLowerCase().includes(q));
  }, [query]);

  return (
    <ScreenFrame routeId="MO-05" frame="inner" title="Help" sub="Field guide & diagnostics">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderColor: c.inputBorder, borderRadius: 12, paddingHorizontal: 12, minHeight: 46, backgroundColor: c.card }}>
          <Icon name="search" size={16} color={c.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search help topics…"
            placeholderTextColor={c.faint}
            autoCorrect={false}
            style={{ flex: 1, color: c.text, fontFamily: body[600], fontSize: 14 * scale }}
          />
        </View>

        <View style={{ gap: 8 }}>
          <SectionLabel>Quick guides</SectionLabel>
          {visible.map((topic) => {
            const expanded = openId === topic.id;
            return (
              <Card key={topic.id} style={{ padding: 0, overflow: 'hidden' }}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setOpenId(expanded ? null : topic.id)}
                  style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14, gap: 10 }}
                >
                  <AppText size={15} weight={700} style={{ flex: 1 }}>{topic.title}</AppText>
                  <Icon name={expanded ? 'chevronUp' : 'chevronDown'} size={18} color={c.muted} />
                </Pressable>
                {expanded ? (
                  <View style={{ paddingHorizontal: 14, paddingBottom: 14, borderTopWidth: 1, borderTopColor: c.line, paddingTop: 10 }}>
                    <AppText size={14} color={c.muted}>{topic.body}</AppText>
                  </View>
                ) : null}
              </Card>
            );
          })}
        </View>

        <View style={{ gap: 8 }}>
          <SectionLabel>Tools & troubleshooting</SectionLabel>
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <ListRow icon="scan" tint={c.primaryTint} color={c.primary} title="Reader check" sub="Test live UHF RFID, QR/Barcode, and beep" onPress={() => nav.navigate('SD-03')} />
            <ListRow icon="warn" tint={c.warningTint} color={c.warningText} title="Troubleshoot scanner" sub="Reconnect, reset mode, view diagnostics" onPress={() => nav.navigate('SD-05')} />
            <ListRow icon="sync" tint="#E6F4F5" color={c.primary} title="Sync center" sub="Check uploads, conflicts, and offline data" onPress={() => nav.navigate('SY-01')} />
            <ListRow icon="info" tint="#EFF2F6" color={c.textSecondary} title="About this handheld" sub="Version, serial number, check for updates" onPress={() => nav.navigate('MO-04')} last />
          </Card>
        </View>
      </ScrollView>
    </ScreenFrame>
  );
}
