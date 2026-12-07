import { useCallback, useState } from 'react';
import { Alert, Pressable, ScrollView, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { reader } from '../../reader';
import {
  POWER_PRESETS,
  saveScannerPrefs,
  useScannerPrefs,
  type TriggerMode,
} from '../../reader/settings';
import type { ReaderDiagnostics } from '../../reader/types';
import { useReaderStatus } from '../../reader/useReaderStatus';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { Icon } from '../../ui/Icon';
import { ListRow } from '../../ui/ListRow';
import { SectionLabel } from '../../ui/SectionLabel';
import { Switch } from '../../ui/Switch';

export function SD02ScannerPanel() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const status = useReaderStatus();
  const prefs = useScannerPrefs();

  const [diag, setDiag] = useState<ReaderDiagnostics | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDiag = useCallback(async () => {
    if (!reader.integrated || !reader.getDiagnostics) return;
    try { setDiag(await reader.getDiagnostics()); } catch { /* ignore */ }
  }, []);

  useFocusEffect(useCallback(() => { void loadDiag(); }, [loadDiag]));

  const onReconnect = useCallback(async () => {
    setBusy(true);
    try {
      await reader.reconnect();
      await reader.setPower(prefs.powerDbm).catch(() => {});
      await loadDiag();
    } catch (e) {
      Alert.alert('Could not connect scanner', e instanceof Error ? e.message : 'Open Troubleshoot scanner for recovery steps.');
    } finally {
      setBusy(false);
    }
  }, [prefs.powerDbm, loadDiag]);

  const onPickPower = useCallback(async (dbm: number) => {
    try {
      const db = await openDb();
      await saveScannerPrefs(db, { powerDbm: dbm });
      if (reader.integrated && status.connected) await reader.setPower(dbm);
    } catch (e) {
      Alert.alert('Could not apply power', e instanceof Error ? e.message : 'Try again.');
    }
  }, [status.connected]);

  const onToggleTrigger = useCallback(async (mode: TriggerMode) => {
    try {
      const db = await openDb();
      await saveScannerPrefs(db, { triggerMode: mode });
    } catch { /* ignore */ }
  }, []);

  const onToggleBeep = useCallback(async (on: boolean) => {
    try {
      const db = await openDb();
      await saveScannerPrefs(db, { beepEnabled: on });
    } catch { /* ignore */ }
  }, []);

  const hero = !reader.integrated
    ? { label: 'No scanner integrated', tone: 'neutral' as const, bg: c.line, fg: c.textSecondary, icon: 'readerOff' as const }
    : status.overheated
      ? { label: 'Overheated — paused', tone: 'warning' as const, bg: c.warningTint, fg: c.warningText, icon: 'warn' as const }
      : status.connected
        ? { label: status.readingTags !== undefined ? `Reading (${status.readingTags} tags)` : 'Connected & ready', tone: 'success' as const, bg: c.successTint, fg: c.successText, icon: 'reader' as const }
        : { label: 'Not connected', tone: 'danger' as const, bg: c.dangerTint, fg: c.dangerText, icon: 'readerOff' as const };

  return (
    <ScreenFrame routeId="SD-02" frame="inner" title="Scanner" sub={status.modelLabel ?? (reader.integrated ? 'Chainway C72' : 'No built-in reader')}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}>
        {/* Live Connection Card */}
        <Card style={{ gap: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ width: 48, height: 48, borderRadius: 14, backgroundColor: hero.bg, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name={hero.icon} size={24} color={hero.fg} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <AppText size={18} weight={800} head>{hero.label}</AppText>
              <AppText size={13} color={c.muted}>
                {[
                  status.modelLabel ?? (reader.integrated ? 'Chainway C72' : 'No scanner'),
                  status.batteryPct !== null ? `Battery ${Math.round(status.batteryPct)}%` : null,
                  status.tempC !== undefined ? `${Math.round(status.tempC)} °C` : null,
                ].filter(Boolean).join(' · ')}
              </AppText>
            </View>
          </View>

          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <Chip label={`UHF RFID · ${prefs.powerDbm} dBm`} tone={status.connected ? 'primary' : 'neutral'} />
            <Chip
              label={diag?.opticalAvailable ? '2D QR / Barcode ready' : reader.integrated ? '2D imager check' : 'No imager'}
              tone={diag?.opticalAvailable ? 'success' : 'neutral'}
            />
          </View>

          {reader.integrated ? (
            status.connected ? (
              <Button label="Open Reader check" onPress={() => nav.navigate('SD-03')} />
            ) : (
              <Button label={busy ? 'Connecting…' : 'Reconnect scanner'} onPress={() => { void onReconnect(); }} busy={busy} disabled={busy} />
            )
          ) : null}
        </Card>

        {/* Quick RF Power Presets */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Quick read range</SectionLabel>
          <Card style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {POWER_PRESETS.map((p) => {
                const active = prefs.powerDbm === p.dbm;
                return (
                  <Pressable
                    key={p.key}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => { void onPickPower(p.dbm); }}
                    style={{
                      flex: 1,
                      minHeight: 62,
                      borderRadius: 12,
                      borderWidth: 2,
                      borderColor: active ? c.primary : c.inputBorder,
                      backgroundColor: active ? c.primaryTint : c.bg,
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: 8,
                      gap: 2,
                    }}
                  >
                    <AppText size={15} weight={800} color={active ? c.primary : c.text}>{p.label}</AppText>
                    <AppText size={12} weight={600} color={active ? c.primary : c.muted}>{p.dbm} dBm</AppText>
                  </Pressable>
                );
              })}
            </View>
            <AppText size={12} color={c.muted}>
              Lower power avoids reading tags in neighboring rooms. Fine-tune 5–30 dBm in Scanner settings.
            </AppText>
          </Card>
        </View>

        {/* Quick Controls */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Quick controls</SectionLabel>
          <Card style={{ gap: 12 }}>
            <View style={{ gap: 6 }}>
              <AppText size={14} weight={700}>Trigger button</AppText>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {(['hold', 'toggle'] as const).map((m) => {
                  const active = prefs.triggerMode === m;
                  return (
                    <Pressable
                      key={m}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                      onPress={() => { void onToggleTrigger(m); }}
                      style={{
                        flex: 1,
                        minHeight: 46,
                        borderRadius: 12,
                        borderWidth: 2,
                        borderColor: active ? c.primary : c.inputBorder,
                        backgroundColor: active ? c.primaryTint : c.bg,
                        alignItems: 'center',
                        justifyContent: 'center',
                        paddingHorizontal: 10,
                      }}
                    >
                      <AppText size={14} weight={700} color={active ? c.primary : c.text}>
                        {m === 'hold' ? 'Hold to scan' : 'Press start / stop'}
                      </AppText>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={{ borderTopWidth: 1, borderTopColor: c.line, paddingTop: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View style={{ flex: 1 }}>
                <AppText size={15} weight={700}>Scan beep</AppText>
                <AppText size={12} color={c.muted}>Play sound on tag or barcode read</AppText>
              </View>
              <Switch value={prefs.beepEnabled} onValueChange={(v) => { void onToggleBeep(v); }} label="Scan beep" />
            </View>
          </Card>
        </View>

        {/* Sub-screens */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Tools & settings</SectionLabel>
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <ListRow
              icon="scan"
              tint={c.primaryTint}
              color={c.primary}
              title="Reader check"
              sub="Test live UHF RFID tags, 2D QR/barcode, and beep"
              onPress={() => nav.navigate('SD-03')}
            />
            <ListRow
              icon="gear"
              tint="#EFF2F6"
              color={c.textSecondary}
              title="Scanner settings"
              sub={`Power ${prefs.powerDbm} dBm · ${prefs.triggerMode === 'hold' ? 'Hold trigger' : 'Toggle trigger'}`}
              onPress={() => nav.navigate('SD-04')}
            />
            <ListRow
              icon="help"
              tint={c.warningTint}
              color={c.warningText}
              title="Troubleshoot scanner"
              sub="Reconnect, reset mode, clear cache, live diagnostics"
              onPress={() => nav.navigate('SD-05')}
              last
            />
          </Card>
        </View>
      </ScrollView>
    </ScreenFrame>
  );
}
