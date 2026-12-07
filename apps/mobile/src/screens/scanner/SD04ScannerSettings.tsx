import { useCallback, useState } from 'react';
import { Alert, Pressable, ScrollView, View } from 'react-native';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { reader } from '../../reader';
import {
  POWER_MAX,
  POWER_MIN,
  POWER_PRESETS,
  resetScannerPrefs,
  saveScannerPrefs,
  useScannerPrefs,
  type TriggerMode,
} from '../../reader/settings';
import { useReaderStatus } from '../../reader/useReaderStatus';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { RadioOption } from '../../ui/RadioOption';
import { SectionLabel } from '../../ui/SectionLabel';
import { Switch } from '../../ui/Switch';

export function SD04ScannerSettings() {
  const { c } = useTheme();
  const status = useReaderStatus();
  const prefs = useScannerPrefs();
  const deviceSettings = useDevice((s) => s.settings);
  const [applying, setApplying] = useState(false);

  const companyPower = deviceSettings?.rfidPowerDbm ?? 20;

  const setPower = useCallback(async (nextDbm: number) => {
    const clamped = Math.max(POWER_MIN, Math.min(POWER_MAX, Math.round(nextDbm)));
    setApplying(true);
    try {
      const db = await openDb();
      await saveScannerPrefs(db, { powerDbm: clamped });
      if (reader.integrated && status.connected) await reader.setPower(clamped);
    } catch (e) {
      Alert.alert('Could not change power', e instanceof Error ? e.message : 'Check scanner connection.');
    } finally {
      setApplying(false);
    }
  }, [status.connected]);

  const setTrigger = useCallback(async (mode: TriggerMode) => {
    const db = await openDb();
    await saveScannerPrefs(db, { triggerMode: mode });
  }, []);

  const setBeep = useCallback(async (on: boolean) => {
    const db = await openDb();
    await saveScannerPrefs(db, { beepEnabled: on });
  }, []);

  const onResetDefaults = useCallback(() => {
    Alert.alert(
      'Reset scanner settings?',
      `Restore RF power to company default (${companyPower} dBm), Hold trigger mode, and scan sound ON?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          onPress: () => {
            void (async () => {
              const db = await openDb();
              const next = await resetScannerPrefs(db, companyPower);
              if (reader.integrated && status.connected) await reader.setPower(next.powerDbm).catch(() => {});
            })();
          },
        },
      ],
    );
  }, [companyPower, status.connected]);

  return (
    <ScreenFrame routeId="SD-04" frame="inner" title="Scanner settings" sub={status.modelLabel ?? 'Reader preferences'}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}>
        {/* RF Power */}
        <View style={{ gap: 8 }}>
          <SectionLabel>UHF read power</SectionLabel>
          <Card style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View>
                <AppText size={22} weight={800} head>{prefs.powerDbm} dBm</AppText>
                <AppText size={12} color={c.muted}>Range {POWER_MIN}–{POWER_MAX} dBm · Company default {companyPower} dBm</AppText>
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Decrease power"
                  disabled={applying || prefs.powerDbm <= POWER_MIN}
                  onPress={() => { void setPower(prefs.powerDbm - 1); }}
                  style={{ width: 46, height: 46, borderRadius: 12, borderWidth: 2, borderColor: c.inputBorder, alignItems: 'center', justifyContent: 'center', backgroundColor: c.bg }}
                >
                  <AppText size={22} weight={800}>−</AppText>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Increase power"
                  disabled={applying || prefs.powerDbm >= POWER_MAX}
                  onPress={() => { void setPower(prefs.powerDbm + 1); }}
                  style={{ width: 46, height: 46, borderRadius: 12, borderWidth: 2, borderColor: c.inputBorder, alignItems: 'center', justifyContent: 'center', backgroundColor: c.bg }}
                >
                  <AppText size={22} weight={800}>+</AppText>
                </Pressable>
              </View>
            </View>

            <View style={{ flexDirection: 'row', gap: 8 }}>
              {POWER_PRESETS.map((p) => {
                const active = prefs.powerDbm === p.dbm;
                return (
                  <Pressable
                    key={p.key}
                    onPress={() => { void setPower(p.dbm); }}
                    style={{
                      flex: 1,
                      padding: 10,
                      borderRadius: 12,
                      borderWidth: 2,
                      borderColor: active ? c.primary : c.inputBorder,
                      backgroundColor: active ? c.primaryTint : c.bg,
                      alignItems: 'center',
                      gap: 2,
                    }}
                  >
                    <AppText size={14} weight={800} color={active ? c.primary : c.text}>{p.label}</AppText>
                    <AppText size={12} color={active ? c.primary : c.muted}>{p.dbm} dBm</AppText>
                  </Pressable>
                );
              })}
            </View>
          </Card>
        </View>

        {/* Trigger Mode */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Trigger button behavior</SectionLabel>
          <Card style={{ gap: 10 }}>
            <RadioOption
              label="Hold trigger to read"
              sub="Reads while you hold the pistol trigger, stops when you let go."
              selected={prefs.triggerMode === 'hold'}
              onPress={() => { void setTrigger('hold'); }}
            />
            <RadioOption
              label="Press once to start, again to stop"
              sub="Best for long room sweeps so you don't have to hold the trigger."
              selected={prefs.triggerMode === 'toggle'}
              onPress={() => { void setTrigger('toggle'); }}
            />
          </Card>
        </View>

        {/* Sound Feedback */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Audio feedback</SectionLabel>
          <Card style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <View style={{ flex: 1 }}>
                <AppText size={16} weight={700}>Beep on scan</AppText>
                <AppText size={13} color={c.muted}>Play confirmation beep when tags or barcodes are detected.</AppText>
              </View>
              <Switch value={prefs.beepEnabled} onValueChange={(v) => { void setBeep(v); }} label="Beep on scan" />
            </View>
            {reader.integrated ? (
              <Button label="Test beep sound" kind="secondary" onPress={() => { void reader.playBeep?.(); }} tall={false} />
            ) : null}
          </Card>
        </View>

        {/* Company Policy (Read-Only) */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Company reader policy</SectionLabel>
          <Card style={{ padding: 12, gap: 8 }}>
            {[
              { k: 'Default RF power', v: `${companyPower} dBm` },
              { k: 'Gen2 session', v: deviceSettings?.gen2Session ?? 'S1' },
              { k: 'Default scan mode', v: (deviceSettings?.scanMode ?? 'rfid').toUpperCase() },
              { k: 'Weak-read threshold', v: `${deviceSettings?.weakReadDbm ?? -70} dBm` },
              { k: 'Settings version', v: deviceSettings?.version ? `v${deviceSettings.version}` : 'Local default' },
            ].map((row, idx, arr) => (
              <View
                key={row.k}
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingBottom: idx === arr.length - 1 ? 0 : 8,
                  borderBottomWidth: idx === arr.length - 1 ? 0 : 1,
                  borderBottomColor: c.line,
                }}
              >
                <AppText size={14} color={c.muted}>{row.k}</AppText>
                <Chip label={row.v} tone="neutral" />
              </View>
            ))}
          </Card>
        </View>

        <Button label="Reset to company defaults" kind="secondary" onPress={onResetDefaults} tall={false} />
      </ScrollView>
    </ScreenFrame>
  );
}
