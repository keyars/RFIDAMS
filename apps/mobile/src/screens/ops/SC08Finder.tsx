import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Switch, Platform, Vibration, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { EmptyState } from '../../ui/EmptyState';
import { ProgressRing } from '../../ui/ProgressRing';
import { useTheme } from '../../theme/ThemeProvider';
import { reader } from '../../reader';
import { useScannerPrefs } from '../../reader/settings';
import { cleanEpc } from '../../scan/epc';
import { useLocal } from '../../inventory/hooks';
import { assetBadge } from '../../inventory/badges';
import { useSync, serverNow } from '../../sync/syncStore';
import { SignalBoard, readMissing, type Hunted } from '../../ops/finder';
import { SignalDirectionTracker, useCompassHeading } from '../../ops/compass';
import { beepGapMs, beepWord, LEVEL_COLOR, LEVEL_WORD, levelOf, percentToDbm } from '../../ops/rules';
import { openDb } from '../../data/db/open';
import { recordAuditReadsBatch } from '../../scan-v2/auditEngine';
import { useClock } from '../../inventory/hooks';
import { ScanButton } from './parts';
import { useTagReads } from './useTagReads';

/** SC-08: walk and watch the meter. Signal comes from the reader; the list comes from what is missing on this handheld. */
export function SC08Finder() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { assetId, epc: rawEpc, name: paramName, code: paramCode, locationId, locateOnly, auditSessionId, fromMissingAudit } = (useRoute().params ?? {}) as {
    assetId?: string;
    epc?: string;
    name?: string;
    code?: string;
    locationId?: string;
    locateOnly?: boolean;
    auditSessionId?: string;
    fromMissingAudit?: boolean;
  };
  const [markedAuditFound, setMarkedAuditFound] = useState(false);
  const auditRecordedRef = useRef(false);
  const paramEpc = rawEpc ? cleanEpc(rawEpc) : null;
  const singleMode = Boolean(assetId || paramEpc || locateOnly);
  const clock = useClock();
  const [tab, setTab] = useState<'one' | 'many'>(singleMode ? 'one' : 'many');
  const [targetId, setTargetId] = useState<string | null>(assetId ?? paramEpc ?? null);
  const [sound, setSound] = useState(true);
  const [found, setFound] = useState<Set<string>>(new Set());
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [msg, setMsg] = useState<string | null>(null);
  const board = useRef(new SignalBoard()).current;
  const dirTracker = useRef(new SignalDirectionTracker()).current;

  // Instant synchronous target when route params already carry epc + name (0ms open, no SQLite wait!)
  const instantTarget = useMemo<Hunted | null>(() => {
    if (!singleMode || !paramEpc) return null;
    return {
      id: assetId ?? paramEpc,
      code: paramCode ?? 'Tag',
      name: paramName ?? paramEpc,
      epc: paramEpc,
      missingSince: null,
      locationId: locationId ?? null,
    };
  }, [singleMode, assetId, paramEpc, paramCode, paramName, locationId]);

  const list = useLocal(async (db) => {
    if (singleMode) {
      if (instantTarget && !assetId) return { all: [instantTarget], place: null };
      let one: { id: string; asset_code: string; name: string; current_epc: string | null; missing_since: string | null; location_id: string | null } | undefined;
      if (assetId) {
        one = (await db.all<{ id: string; asset_code: string; name: string; current_epc: string | null; missing_since: string | null; location_id: string | null }>(
          'SELECT id, asset_code, name, current_epc, missing_since, location_id FROM assets WHERE id = ? LIMIT 1',
          [assetId],
        ))[0];
      } else if (paramEpc) {
        one = (await db.all<{ id: string; asset_code: string; name: string; current_epc: string | null; missing_since: string | null; location_id: string | null }>(
          `SELECT a.id, a.asset_code, a.name, COALESCE(a.current_epc, t.epc) AS current_epc, a.missing_since, a.location_id
             FROM assets a
             LEFT JOIN asset_tags t ON t.asset_id = a.id AND t.status = 'active'
            WHERE a.current_epc = ? OR t.epc = ?
            LIMIT 1`,
          [paramEpc, paramEpc],
        ))[0];
      }
      const targetRow: Hunted | null = one
        ? {
            id: one.id,
            code: one.asset_code,
            name: one.name,
            epc: one.current_epc ?? paramEpc,
            missingSince: one.missing_since,
            locationId: one.location_id,
          }
        : instantTarget;
      return { all: targetRow ? [targetRow] : [], place: null };
    }
    const path = locationId ? (await db.all<{ path: string | null }>('SELECT path FROM locations WHERE id = ?', [locationId]))[0]?.path ?? null : null;
    const place = locationId ? (await db.all<{ name: string | null }>('SELECT name FROM locations WHERE id = ?', [locationId]))[0]?.name ?? null : null;
    const all = await readMissing(db, path);
    return { all, place };
  }, [assetId, paramEpc, paramName, paramCode, locationId, singleMode, instantTarget]);
  const rawItems: Hunted[] = list.data?.all ?? (instantTarget ? [instantTarget] : []);
  const items: Hunted[] = rawItems.filter((a) => !found.has(a.id));
  const tagged = items.filter((a) => a.epc);
  const target: Hunted | null = singleMode
    ? (items[0] ?? instantTarget)
    : items.find((a) => a.id === targetId) ?? (tab === 'one' ? (items.find((a) => a.epc && !skipped.has(a.id)) ?? items[0]) ?? null : null);

  const tags = useTagReads(
    'finder',
    (epc, rssi) => {
      const nowMs = Date.now();
      board.read(epc, rssi, nowMs);
      // If locating a Missing asset from Audit (SV-03), record it as Found immediately so returning to Audit moves it into Found!
      if (fromMissingAudit && auditSessionId && !auditRecordedRef.current && targetEpcRef.current && epc.toUpperCase() === targetEpcRef.current.toUpperCase()) {
        auditRecordedRef.current = true;
        setMarkedAuditFound(true);
        void openDb()
          .then((db) =>
            recordAuditReadsBatch(db, auditSessionId, [{ epc: epc.toUpperCase(), rssi, count: 1, at: nowMs, source: 'rfid', weak: false }]),
          )
          .catch(() => {});
      }
    },
    { repeats: true, keepClaim: true, trigger: false },
  );
  const tagsRef = useRef(tags);
  tagsRef.current = tags;
  const targetEpc = target?.epc ?? null;
  const targetEpcRef = useRef<string | null>(targetEpc);
  targetEpcRef.current = targetEpc;
  const compassDeg = useCompassHeading(tab === 'one' && !!targetEpc);
  const compassRef = useRef<number | null>(null);
  compassRef.current = compassDeg;

  useEffect(() => {
    dirTracker.reset();
  }, [targetEpc, dirTracker]);

  // Claim 'finder' with short retry (beats previous screen's async release) so C72 physical trigger ALWAYS works
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      void (async () => {
        let ok = await reader.claim('finder');
        for (let i = 0; !ok && i < 4 && alive; i++) {
          await new Promise((r) => setTimeout(r, 100));
          ok = await reader.claim('finder');
        }
        if (alive && ok && singleMode && targetEpc && !tagsRef.current.on) {
          void tagsRef.current.start();
        }
      })();
      const off = reader.onTrigger((e) => {
        const trigMode = useScannerPrefs.getState().triggerMode;
        if (e.pressed) {
          if (trigMode === 'toggle') {
            void tagsRef.current.toggle();
          } else if (!tagsRef.current.on) {
            void tagsRef.current.start();
          }
        } else if (trigMode === 'hold' && tagsRef.current.on) {
          void tagsRef.current.stop();
        }
      });
      return () => {
        alive = false;
        off();
        void tagsRef.current.stop().finally(() => {
          void reader.release('finder').catch(() => {});
        });
      };
    }, [singleMode, targetEpc]),
  );

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 120); return () => clearInterval(t); }, []);

  const pctOf = (a: Hunted | null) => (a ? (preview !== null && a.id === target?.id ? preview : board.percent(a.epc, now)) : 0);
  const pct = pctOf(target);
  const level = levelOf(pct);
  const gap = beepGapMs(pct, sound);

  useEffect(() => {
    if (tab === 'one' && targetEpc) {
      dirTracker.record(pct, compassRef.current, now);
    }
  }, [tab, targetEpc, pct, now, dirTracker]);
  const dir = dirTracker.snapshot(pct, compassDeg, now);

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
      <ScrollView contentContainerStyle={{ padding: 12, gap: 10 }}>
        {!singleMode ? (
          <View accessibilityRole="tablist" style={{ flexDirection: 'row', gap: 4, padding: 4, borderRadius: 14, backgroundColor: '#E3E8F0' }}>
            {([['one', 'One asset'], ['many', `List · ${items.length} missing`]] as const).map(([id, label]) => (
              <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: tab === id }} onPress={() => setTab(id)} style={{ flex: 1, minHeight: 40, borderRadius: 10, backgroundColor: tab === id ? '#FFFFFF' : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                <AppText weight={800} size={14} color={tab === id ? '#0F766E' : c.muted}>{label}</AppText>
              </Pressable>
            ))}
          </View>
        ) : null}

        {list.loading && !instantTarget ? null : items.length === 0 ? (
          <EmptyState title={found.size ? 'All found' : 'Nothing is missing here'} hint={found.size ? `${found.size} found and saved for sync.` : 'There are no missing assets on this handheld.'} />
        ) : tab === 'one' ? (
          !target ? <EmptyState title="Choose an asset" hint="Open the list and tap one to hunt for it." /> : (
            <>
              {/* Compact top bar: Back to audit (small) + Sound toggle */}
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                {locateOnly ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => nav.goBack()}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 999,
                      backgroundColor: markedAuditFound ? '#DCFCE7' : c.primaryTint,
                      borderWidth: 1,
                      borderColor: markedAuditFound ? '#16A34A' : c.primary,
                    }}
                  >
                    <AppText size={13} weight={800} color={markedAuditFound ? '#15803D' : c.primary}>
                      {markedAuditFound ? '✓ Found · Back to audit' : '‹ Back to audit'}
                    </AppText>
                  </Pressable>
                ) : (
                  <View />
                )}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <AppText size={13} weight={700} color={c.muted}>Sound</AppText>
                  <Switch
                    value={sound}
                    onValueChange={setSound}
                    trackColor={{ false: '#CBD5E1', true: '#16A34A' }}
                    thumbColor="#FFFFFF"
                  />
                </View>
              </View>

              {/* Compact asset header */}
              <View style={{ paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder }}>
                <AppText size={12} weight={800} color={c.primary} numberOfLines={1}>{heading(target)}</AppText>
                <AppText head weight={800} size={16} numberOfLines={1}>{target.name}</AppText>
              </View>

              {!target.epc ? (
                <EmptyState title="This asset has no tag" hint="The finder looks for a tag. Find it by place instead." />
              ) : (
                <View style={{ alignItems: 'center', gap: 6, paddingVertical: 2 }}>
                  <ProgressRing fraction={pct / 100} size={172} stroke={18} color={LEVEL_COLOR[level]}>
                    {dir.relativeAngle !== null ? (
                      <View
                        style={{
                          marginBottom: 1,
                          transform: [{ rotate: `${dir.relativeAngle}deg` }],
                        }}
                      >
                        <Svg width={26} height={26} viewBox="0 0 24 24" fill="none">
                          <Path
                            d="M12 2L19 19L12 15L5 19L12 2Z"
                            fill={LEVEL_COLOR[level]}
                          />
                        </Svg>
                      </View>
                    ) : null}
                    <AppText head weight={800} size={38} color={LEVEL_COLOR[level]} accessibilityLiveRegion="polite">{pct}%</AppText>
                    <AppText size={13} color={c.muted}>{pct ? `${percentToDbm(pct)} dBm` : '—'}</AppText>
                  </ProgressRing>

                  {/* Warmer / Colder + Peak badge */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <View
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                        borderRadius: 999,
                        backgroundColor:
                          dir.trend === 'closer'
                            ? '#DCFCE7'
                            : dir.trend === 'farther'
                              ? '#FEE2E2'
                              : '#F1F5F9',
                      }}
                    >
                      <AppText
                        size={12}
                        weight={800}
                        color={
                          dir.trend === 'closer'
                            ? '#15803D'
                            : dir.trend === 'farther'
                              ? '#B91C1C'
                              : c.muted
                        }
                      >
                        {dir.trendLabel}
                      </AppText>
                    </View>
                    {dir.peakPct > 0 ? (
                      <Pressable
                        onPress={() => dirTracker.reset()}
                        style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: '#F1F5F9' }}
                      >
                        <AppText size={12} weight={700} color={c.muted}>Peak {dir.peakPct}% · Reset</AppText>
                      </Pressable>
                    ) : null}
                  </View>

                  {/* Compass + RSSI directional hint */}
                  <AppText head weight={800} size={16} color={LEVEL_COLOR[level]}>
                    {wasFound ? 'Found ✓' : tags.on || preview !== null ? dir.label : 'Press Start and walk'}
                  </AppText>
                  <AppText size={12} color={c.muted}>
                    {tags.on || preview !== null ? `${LEVEL_WORD[level]} · ${beepWord(pct, sound)}` : `Beeps get faster as you get closer · ${beepWord(pct, sound)}`}
                  </AppText>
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

      {tab === 'one' && target && !locateOnly ? (
        <View style={{ padding: 12, paddingTop: 8, backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: c.cardBorder }}>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Pressable accessibilityRole="button" onPress={notHere} style={{ flex: 1, minHeight: 48, borderRadius: 14, borderWidth: 2, borderColor: c.cardBorder, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}><AppText head weight={800} size={15} color={c.dangerText}>Not found here</AppText></Pressable>
            <Pressable accessibilityRole="button" onPress={() => void markFound()} style={{ flex: 1.2, minHeight: 48, borderRadius: 14, backgroundColor: c.success, alignItems: 'center', justifyContent: 'center' }}><AppText head weight={800} size={15} color="#FFFFFF">I found it</AppText></Pressable>
          </View>
        </View>
      ) : null}
    </ScreenFrame>
  );
}
