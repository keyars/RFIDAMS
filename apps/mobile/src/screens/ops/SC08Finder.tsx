import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Platform, Vibration, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { EmptyState } from '../../ui/EmptyState';
import { ProgressRing } from '../../ui/ProgressRing';
import { useTheme } from '../../theme/ThemeProvider';
import { openDb } from '../../data/db/open';
import { useLocal } from '../../inventory/hooks';
import { assetBadge } from '../../inventory/badges';
import { useSync, serverNow } from '../../sync/syncStore';
import { SignalBoard, readMissing, type Hunted } from '../../ops/finder';
import { beepGapMs, beepWord, LEVEL_COLOR, LEVEL_WORD, levelOf, percentToDbm } from '../../ops/rules';
import { submitSighting } from '../../ops/submit';
import { useClock } from '../../inventory/hooks';
import { ScanButton } from './parts';
import { useTagReads } from './useTagReads';

/** SC-08: walk and watch the meter. Signal comes from the reader; the list comes from what is missing on this handheld. */
export function SC08Finder() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { assetId, locationId } = (useRoute().params ?? {}) as { assetId?: string; locationId?: string };
  const clock = useClock();
  const [tab, setTab] = useState<'one' | 'many'>(assetId ? 'one' : 'many');
  const [targetId, setTargetId] = useState<string | null>(assetId ?? null);
  const [sound, setSound] = useState(true);
  const [found, setFound] = useState<Set<string>>(new Set());
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [msg, setMsg] = useState<string | null>(null);
  const board = useRef(new SignalBoard()).current;

  const list = useLocal(async (db) => {
    const path = locationId ? (await db.all<{ path: string | null }>('SELECT path FROM locations WHERE id = ?', [locationId]))[0]?.path ?? null : null;
    const place = locationId ? (await db.all<{ name: string | null }>('SELECT name FROM locations WHERE id = ?', [locationId]))[0]?.name ?? null : null;
    const all = await readMissing(db, path);
    // An asset opened from its own page may not be marked missing: still hunt it
    if (assetId && !all.some((a) => a.id === assetId)) {
      const one = (await db.all<{ id: string; asset_code: string; name: string; current_epc: string | null; missing_since: string | null; location_id: string | null }>('SELECT id, asset_code, name, current_epc, missing_since, location_id FROM assets WHERE id = ?', [assetId]))[0];
      if (one) all.unshift({ id: one.id, code: one.asset_code, name: one.name, epc: one.current_epc, missingSince: one.missing_since, locationId: one.location_id });
    }
    return { all, place };
  }, [assetId, locationId]);
  const items: Hunted[] = (list.data?.all ?? []).filter((a) => !found.has(a.id));
  const tagged = items.filter((a) => a.epc);
  const target: Hunted | null = items.find((a) => a.id === targetId) ?? (tab === 'one' ? (assetId ? items[0] : items.find((a) => a.epc && !skipped.has(a.id)) ?? items[0]) ?? null : null);

  const tags = useTagReads('finder', (epc, rssi) => board.read(epc, rssi, Date.now()), { repeats: true });
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);

  const pctOf = (a: Hunted | null) => (a ? (preview !== null && a.id === target?.id ? preview : board.percent(a.epc, now)) : 0);
  const pct = pctOf(target);
  const level = levelOf(pct);
  const gap = beepGapMs(pct, sound);

  // Beeps: faster the closer you are. The sound player itself is added with the scan sounds; this keeps the rhythm (and a buzz on Android).
  useEffect(() => {
    if (gap === null) return;
    const t = setInterval(() => { if (Platform.OS === 'android') Vibration.vibrate(30); }, gap);
    return () => clearInterval(t);
  }, [gap]);

  const ranked = useMemo(() => [...tagged].sort((a, b) => board.percent(b.epc, now) - board.percent(a.epc, now)), [tagged, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const wasFound = target ? found.has(target.id) : false;

  const markFound = () => {
    if (!target) return;
    nav.navigate('F-03', {
      assetId: target.id,
      assetCode: target.code,
      assetName: target.name,
      homeLocationId: target.locationId,
      homeLocationName: list.data?.place ?? null,
      locationId: locationId ?? target.locationId,
      rssi: preview === null && pct > 0 ? percentToDbm(pct) : null,
      mode: 'found',
      recoveryMethod: target.epc ? 'signal_finder' : 'visual',
    });
  };
  const notHere = () => {
    if (!target) return;
    nav.navigate('F-03', {
      assetId: target.id,
      assetCode: target.code,
      assetName: target.name,
      homeLocationId: target.locationId,
      homeLocationName: list.data?.place ?? null,
      locationId: locationId ?? target.locationId,
      mode: 'not_found',
    });
  };

  const tz = useSync((x) => x.settings?.company.timeZone) ?? 'UTC';
  const todayStr = clock?.today ?? '';
  const heading = (a: Hunted) => {
    const b = a.missingSince && todayStr ? assetBadge({ missing_since: a.missingSince, last_audited_at: null, last_seen_at: null, location_id: null, last_seen_location_id: null } as never, { today: todayStr, timeZone: tz, nowMs: serverNow() }) : null;
    return `${a.code}${b ? ` · ${b.label.toLowerCase()}` : ''}`;
  };

  return (
    <ScreenFrame routeId="SC-08" frame="inner" title="Find asset" sub={list.data?.place ? `${list.data.place} · walk and watch the meter` : 'Signal finder · walk and watch the meter'}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
        <View accessibilityRole="tablist" style={{ flexDirection: 'row', gap: 4, padding: 4, borderRadius: 14, backgroundColor: '#E3E8F0' }}>
          {([['one', 'One asset'], ['many', `List · ${items.length} missing`]] as const).map(([id, label]) => (
            <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: tab === id }} onPress={() => setTab(id)} style={{ flex: 1, minHeight: 44, borderRadius: 10, backgroundColor: tab === id ? '#FFFFFF' : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
              <AppText weight={800} size={15} color={tab === id ? '#0F766E' : c.muted}>{label}</AppText>
            </Pressable>
          ))}
        </View>

        {list.loading ? null : items.length === 0 ? (
          <EmptyState title={found.size ? 'All found' : 'Nothing is missing here'} hint={found.size ? `${found.size} found and saved for sync.` : 'There are no missing assets on this handheld.'} />
        ) : tab === 'one' ? (
          !target ? <EmptyState title="Choose an asset" hint="Open the list and tap one to hunt for it." /> : (
            <>
              <View style={{ padding: 14, borderRadius: 14, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder }}>
                <AppText size={13} weight={800} color={c.primary}>{heading(target)}</AppText>
                <AppText head weight={800} size={18}>{target.name}</AppText>
              </View>
              {!target.epc ? (
                <EmptyState title="This asset has no tag" hint="The finder looks for a tag. Find it by place instead." />
              ) : (
                <View style={{ alignItems: 'center', gap: 8, paddingVertical: 6 }}>
                  <ProgressRing fraction={pct / 100} size={210} stroke={22} color={LEVEL_COLOR[level]}>
                    <AppText head weight={800} size={46} color={LEVEL_COLOR[level]} accessibilityLiveRegion="polite">{pct}%</AppText>
                    <AppText size={15} color={c.muted}>{pct ? `${percentToDbm(pct)} dBm` : '—'}</AppText>
                  </ProgressRing>
                  <AppText head weight={800} size={20} color={LEVEL_COLOR[level]}>{wasFound ? 'Found ✓' : tags.on || preview !== null ? LEVEL_WORD[level] : 'Press Start and walk'}</AppText>
                  <AppText size={14} color={c.muted}>Beeps get faster as you get closer · {beepWord(pct, sound)}</AppText>
                </View>
              )}
            </>
          )
        ) : (
          <View style={{ gap: 8 }}>
            <AppText size={13} color={c.muted}>{`Hunting ${items.length} missing asset${items.length === 1 ? '' : 's'}${list.data?.place ? ` in ${list.data.place}` : ''}. Any one that answers moves to the top.`}</AppText>
            {[...ranked, ...items.filter((a) => !a.epc)].map((a) => {
              const p = pctOf(a); const lv = levelOf(p);
              return (
                <Pressable key={a.id} accessibilityRole="button" accessibilityLabel={`${a.name}, ${a.code}, ${a.epc ? `${p} percent` : 'no tag'}`} onPress={() => { setTargetId(a.id); setPreview(null); setTab('one'); }}
                  style={{ minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 14, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder }}>
                  <View style={{ flex: 1 }}><AppText weight={800} numberOfLines={1}>{a.name}</AppText><AppText size={13} color={c.muted}>{heading(a)}</AppText></View>
                  <AppText weight={800} color={a.epc ? LEVEL_COLOR[lv] : c.faint}>{a.epc ? (p ? `${p}%` : 'no signal') : 'no tag'}</AppText>
                </Pressable>
              );
            })}
          </View>
        )}
        {msg || tags.problem ? <AppText accessibilityRole="alert" weight={800} color={c.dangerText}>{msg ?? tags.problem}</AppText> : null}
        {tab === 'one' && target?.epc ? <ScanButton label={tags.on ? 'Stop' : 'Start'} onPress={() => void tags.toggle()} /> : null}
      </ScrollView>

      {tab === 'one' && target ? (
        <View style={{ padding: 16, paddingTop: 10, gap: 10, backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: c.cardBorder }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {__DEV__ ? (
              <>
                <Pressable accessibilityRole="button" onPress={() => setPreview(Math.max(0, (preview ?? pct) - 20))} style={{ flex: 1, minHeight: 48, borderRadius: 12, borderWidth: 1, borderColor: c.cardBorder, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}><AppText size={13} weight={800}>Preview: farther</AppText></Pressable>
                <Pressable accessibilityRole="button" onPress={() => setPreview(Math.min(100, (preview ?? pct) + 20))} style={{ flex: 1, minHeight: 48, borderRadius: 12, borderWidth: 1, borderColor: c.cardBorder, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}><AppText size={13} weight={800}>Preview: closer</AppText></Pressable>
              </>
            ) : null}
            <Pressable accessibilityRole="switch" accessibilityState={{ checked: sound }} onPress={() => setSound(!sound)} style={{ flex: 1, minHeight: 48, borderRadius: 12, backgroundColor: sound ? '#0B1B3F' : c.card, borderWidth: 1, borderColor: c.cardBorder, alignItems: 'center', justifyContent: 'center' }}><AppText size={13} weight={800} color={sound ? '#FFFFFF' : c.text}>{sound ? 'Sound on' : 'Muted'}</AppText></Pressable>
          </View>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <Pressable accessibilityRole="button" onPress={notHere} style={{ flex: 1, minHeight: 56, borderRadius: 16, borderWidth: 2, borderColor: c.cardBorder, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}><AppText head weight={800} size={16} color={c.dangerText}>Not found here</AppText></Pressable>
            <Pressable accessibilityRole="button" onPress={() => void markFound()} style={{ flex: 1.2, minHeight: 56, borderRadius: 16, backgroundColor: c.success, alignItems: 'center', justifyContent: 'center' }}><AppText head weight={800} size={16} color="#FFFFFF">I found it</AppText></Pressable>
          </View>
        </View>
      ) : null}
    </ScreenFrame>
  );
}
