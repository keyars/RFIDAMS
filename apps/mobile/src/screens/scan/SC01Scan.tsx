import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useCallback } from 'react';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { BottomSheet } from '../../ui/BottomSheet';
import { Button } from '../../ui/Button';
import { Chip } from '../../ui/Chip';
import { Icon } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { useSync } from '../../sync/syncStore';
import { reader, requireScanner } from '../../reader';
import { setLocationOffline, useOfflineBusy } from '../../inventory/offline';
import { int } from '../../dashboard/format';
import { useScanChoice, type Purpose } from '../../scan/choice';
import type { Place } from '../../scan/places';
import { openDb } from '../../data/db/open';
import { scanLocationQr } from '../../scan/locationTag';
import { PlaceRadio, SectionTitle, ToolButton } from './parts';
import { usePlaces } from './usePlaces';

const NEED: Record<Purpose, { perm: string; title: string; sub: string; icon: 'checkSquare' | 'tag' }> = {
  audit: { perm: 'audit.execute_handheld', title: 'Audit', sub: 'Count what is here and find what is missing', icon: 'checkSquare' },
  assign: { perm: 'tag.bind_handheld', title: 'Assign tags', sub: 'Put tags on assets that have none', icon: 'tag' },
};

/** SC-01: choose what to scan for and where, then go. Nothing here reads a tag until Next. */
export function SC01Scan() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const perms = useSync((s) => s.settings?.permissions ?? null);
  const choice = useScanChoice();
  const places = usePlaces();
  const busy = useOfflineBusy((x) => x.busy);
  const [finding, setFinding] = useState(false);
  const [qrMatch, setQrMatch] = useState<Place | null>(null);

  useFocusEffect(useCallback(() => { void places.reload(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []));

  const can = (p: Purpose) => !!perms?.includes(NEED[p].perm);
  // The purpose the person may use: keep their choice, else the first one allowed.
  const purpose: Purpose = can(choice.purpose) ? choice.purpose : can('audit') ? 'audit' : can('assign') ? 'assign' : choice.purpose;

  // Show all active locations: chosen place first, then task places, then recent, then all remaining branch locations.
  const list: Place[] = useMemo(() => {
    const out: Place[] = [];
    const add = (p: Place | null | undefined) => { if (p && !out.some((x) => x.id === p.id)) out.push(p); };
    if (choice.locationId) add(places.place(choice.locationId));
    places.tasks.forEach(add); places.recent.forEach(add);
    if (places.tree.length > 0) {
      const flat: typeof places.tree = [];
      const walk = (nodes: typeof places.tree) => { for (const n of nodes) { flat.push(n); if (n.children.length) walk(n.children); } };
      walk(places.tree);
      flat.sort((a, b) => Number(b.downloaded || b.keptByTask) - Number(a.downloaded || a.keptByTask) || b.assets - a.assets || a.name.localeCompare(b.name));
      for (const n of flat) add(places.place(n.id));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choice.locationId, places.tasks, places.recent, places.tree]);
  const selected = list.find((p) => p.id === choice.locationId) ?? list[0] ?? null;

  useEffect(() => { if (selected && choice.locationId !== selected.id && !choice.locationId) choice.set({ locationId: selected.id, taskId: selected.taskId }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [selected?.id]);

  const pick = (p: Place) => choice.set({ locationId: p.id, taskId: p.taskId, chosenBy: 'list' });

  const proceedWith = (target: Place, chosenBy = choice.chosenBy) => {
    if (!requireScanner()) return;
    if (!target.onPhone) {
      Alert.alert('Download this place first', `${target.name} is not on this handheld yet, so it cannot be ${purpose === 'audit' ? 'audited' : 'tagged'} offline. Download its ${int(target.assets)} assets now?`, [
        { text: 'Not now', style: 'cancel' },
        { text: 'Download', onPress: async () => { const r = await setLocationOffline(target.id, 'add'); if (!r.ok) Alert.alert('Could not download', r.error); else void places.reload(); } },
      ]);
      return;
    }
    if (purpose === 'assign') {
      nav.navigate('TA-01', { locationId: target.id, locationLabel: target.name });
      return;
    }
    nav.navigate('SC-03', { locationId: target.id, taskId: target.taskId, chosenBy });
  };

  const next = () => {
    if (!selected) return;
    proceedWith(selected);
  };

  const byTag = async () => {
    if (!requireScanner() || finding) return;
    setFinding(true);
    try {
      const r = await scanLocationQr(reader, await openDb());
      if ('locationId' in r) {
        const p = places.place(r.locationId);
        if (p) setQrMatch(p);
        else Alert.alert('Place not on this handheld', 'That location QR belongs to a place this handheld has not downloaded.');
      } else if (r.error === 'not_found') {
        Alert.alert('Location not found', `QR code "${r.raw ?? ''}" did not match any location in this branch.`);
      } else {
        Alert.alert(
          r.error === 'timeout' ? 'No QR code scanned' : r.error === 'busy' ? 'Scanner is busy' : 'Could not scan QR',
          r.error === 'timeout' ? 'Aim the red laser at the location QR code and try again.' : 'Try again in a moment.',
        );
      }
    } finally { setFinding(false); }
  };

  const tool = (to: string) => { if (requireScanner()) nav.navigate(to); };
  const noRights = !can('audit') && !can('assign') && perms !== null;

  return (
    <ScreenFrame routeId="SC-01" frame="tab" title="Scan">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }}>
        <SectionTitle>1 · WHAT ARE YOU SCANNING FOR?</SectionTitle>
        <View style={{ flexDirection: 'row', gap: 12 }}>
          {(['audit', 'assign'] as Purpose[]).map((p) => {
            const on = purpose === p; const ok = can(p);
            return (
              <Pressable key={p} accessibilityRole="radio" accessibilityState={{ selected: on, disabled: !ok }} disabled={!ok} onPress={() => choice.set({ purpose: p })}
                style={{ flex: 1, minHeight: 124, padding: 14, borderRadius: 16, backgroundColor: on ? c.successTint : c.card, borderWidth: 2, borderColor: on ? c.success : c.cardBorder, gap: 6, opacity: ok ? 1 : 0.5 }}>
                <Icon name={NEED[p].icon} size={22} color={on ? c.successText : c.primary} />
                <AppText head weight={800} size={17}>{NEED[p].title}</AppText>
                <AppText size={13} color={c.muted}>{ok ? NEED[p].sub : 'Your role cannot do this on a handheld'}</AppText>
              </Pressable>
            );
          })}
        </View>

        <SectionTitle right={<Pressable accessibilityRole="button" onPress={() => nav.navigate('SC-02')} hitSlop={10}><AppText size={14} weight={800} color={c.primary}>Search all</AppText></Pressable>}>2 · WHERE?</SectionTitle>
        {places.loading && !list.length ? <ActivityIndicator color={c.primary} /> : null}
        {list.map((p) => <PlaceRadio key={p.id} place={p} selected={selected?.id === p.id} onPress={() => pick(p)} />)}
        {!places.loading && !list.length ? (
          <View style={{ padding: 16, borderRadius: 14, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder, gap: 6 }}>
            <AppText weight={800}>{places.error ? 'Could not read the places' : 'No places to choose yet'}</AppText>
            <AppText size={14} color={c.muted}>{places.error ?? 'You have no audit tasks and have not scanned a place on this handheld. Tap Search all to pick one.'}</AppText>
          </View>
        ) : null}
        <Pressable accessibilityRole="button" onPress={byTag} disabled={finding} style={{ minHeight: 52, borderRadius: 14, borderWidth: 2, borderStyle: 'dashed', borderColor: c.inputBorder, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
          {finding ? <ActivityIndicator color={c.successText} /> : <Icon name="scan" size={18} color={c.successText} />}
          <AppText size={15} weight={800} color={c.successText}>{finding ? 'Aim laser at location QR code…' : 'Or scan location QR code'}</AppText>
        </Pressable>

        <Pressable accessibilityRole="button" accessibilityState={{ disabled: !selected || noRights || !!(selected && busy[selected.id]) }} disabled={!selected || noRights} onPress={next}
          style={{ minHeight: 64, borderRadius: 16, backgroundColor: selected && !noRights ? c.success : '#D5DCE8', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 }}>
          <AppText head weight={800} size={18} color={selected && !noRights ? '#FFFFFF' : c.muted}>{purpose === 'audit' ? 'Next: start audit' : 'Next: assign tags'}</AppText>
          <AppText size={13} color={selected && !noRights ? '#FFFFFF' : c.muted} numberOfLines={1}>{noRights ? 'Your role cannot scan on a handheld' : selected ? `${selected.name} · ${int(selected.assets)} ${purpose === 'audit' ? 'assets expected' : 'assets'}` : 'Choose a place first'}</AppText>
        </Pressable>

        <View style={{ flexDirection: 'row', gap: 10 }}>
          <ToolButton icon="search" label="Look up" color={c.primary} onPress={() => tool('SC-05')} />
          <ToolButton icon="pin" label="Find asset" color={c.successText} onPress={() => tool('SC-08')} />
        </View>
      </ScrollView>

      <BottomSheet visible={!!qrMatch} onClose={() => setQrMatch(null)} label="Confirm scanned location">
        {qrMatch ? (
          <View style={{ gap: 12, paddingBottom: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                <View style={{ width: 42, height: 42, borderRadius: 12, backgroundColor: c.successTint, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="pin" size={22} color={c.successText} />
                </View>
                <View style={{ flex: 1 }}>
                  <AppText size={12} weight={800} color={c.successText}>LOCATION QR MATCHED</AppText>
                  <AppText size={18} weight={800} head numberOfLines={2}>{qrMatch.name}</AppText>
                </View>
              </View>
              <Chip label={qrMatch.onPhone ? 'Ready offline' : 'Download'} tone={qrMatch.onPhone ? 'success' : 'warning'} />
            </View>
            <AppText size={14} color={c.muted}>
              {[qrMatch.sub, `${int(qrMatch.assets)} assets expected`].filter(Boolean).join(' · ')}
            </AppText>
            <AppText size={14} color={c.textSecondary}>
              Is this your current location to {purpose === 'audit' ? 'start the audit' : 'assign tags'}?
            </AppText>
            <Button
              label={purpose === 'audit' ? 'Confirm & start audit' : 'Confirm & assign tags'}
              color={c.success}
              onPress={() => {
                const target = qrMatch;
                setQrMatch(null);
                choice.set({ locationId: target.id, taskId: target.taskId, chosenBy: 'location_tag_scan' });
                proceedWith(target, 'location_tag_scan');
              }}
            />
            <Button label="Dismiss" kind="secondary" tall={false} onPress={() => setQrMatch(null)} />
          </View>
        ) : null}
      </BottomSheet>
    </ScreenFrame>
  );
}
