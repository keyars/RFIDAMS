import { useEffect, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { ApiError, handheldCall } from '../../api/client';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { PinnedFooter } from '../../ui/PinnedFooter';
import { useTheme } from '../../theme/ThemeProvider';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { useSync } from '../../sync/syncStore';
import { defaultLayout, readLayout, saveLayout, WIDGETS, type Widget } from '../../dashboard/data';

/** D-06: show, hide and reorder the Dashboard sections. Saved on this handheld first, then to the server. */
export function D06Customize() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const perms = useSync((s) => s.settings?.permissions ?? []);
  const [items, setItems] = useState<Widget[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void openDb().then(readLayout).then(setItems); }, []);
  // A section the person cannot use is not offered (quick actions need at least one action they may take; the rest are always allowed).
  const label = (k: string) => WIDGETS.find((w) => w.key === k)?.label ?? k;
  const move = (i: number, d: -1 | 1) => setItems((list) => { if (!list) return list; const j = i + d; if (j < 0 || j >= list.length) return list; const next = [...list]; [next[i], next[j]] = [next[j]!, next[i]!]; return next.map((w, n) => ({ ...w, order: n })); });
  const toggle = (i: number) => setItems((list) => list?.map((w, n) => (n === i ? { ...w, visible: !w.visible } : w)) ?? list);
  const shown = items?.filter((w) => w.visible).length ?? 0;

  const save = async () => {
    if (!items) return;
    setError(null);
    const db = await openDb();
    let synced = false;
    const d = useDevice.getState();
    if (d.server && d.deviceId && d.token && d.workingBranch) {
      try {
        await handheldCall('PUT', `dashboard/layout?branch=${d.workingBranch.id}`, { server: d.server, deviceId: d.deviceId, token: d.token, body: { widgets: items } });
        synced = true;
      } catch (e) { if (!(e instanceof ApiError && e.network)) setError(e instanceof Error ? e.message : 'Could not save to the server.'); }
    }
    await saveLayout(db, items, synced);
    nav.goBack();
  };

  return (
    <ScreenFrame routeId="D-06" frame="inner" title="Customize dashboard" sub="Show, hide and reorder · saved on this handheld">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
        {items?.map((w, i) => (
          <View key={w.key} style={{ minHeight: 60, padding: 10, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: w.visible }} accessibilityLabel={label(w.key)} onPress={() => toggle(i)} style={{ width: 28, height: 28, borderRadius: 7, backgroundColor: w.visible ? c.primary : c.card, borderWidth: 2, borderColor: w.visible ? c.primary : c.inputBorder, alignItems: 'center', justifyContent: 'center' }}>
              {w.visible ? <Icon name="check" size={18} color="#FFFFFF" /> : null}
            </Pressable>
            <AppText size={16} weight={700} style={{ flex: 1 }}>{label(w.key)}</AppText>
            {(['up', 'down'] as const).map((dir) => (
              <Pressable key={dir} accessibilityRole="button" accessibilityLabel={`Move ${label(w.key)} ${dir}`} onPress={() => move(i, dir === 'up' ? -1 : 1)} style={{ width: 44, height: 44, borderRadius: 12, backgroundColor: '#F1F4F9', alignItems: 'center', justifyContent: 'center' }}>
                <AppText size={18} weight={700} color={c.textSecondary}>{dir === 'up' ? '↑' : '↓'}</AppText>
              </Pressable>
            ))}
          </View>
        ))}
        {error ? <AppText size={14} weight={600} color={c.dangerText}>{error}</AppText> : null}
      </ScrollView>
      <PinnedFooter>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}><Button label="Reset" kind="secondary" onPress={() => setItems(defaultLayout())} /></View>
          <View style={{ flex: 1.6 }}><Button label={`Save · ${shown} shown`} onPress={save} /></View>
        </View>
      </PinnedFooter>
    </ScreenFrame>
  );
}
