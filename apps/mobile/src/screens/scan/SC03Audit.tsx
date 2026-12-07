import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { ProgressRing } from '../../ui/ProgressRing';
import { useTheme } from '../../theme/ThemeProvider';
import { useSync } from '../../sync/syncStore';
import { openDb } from '../../data/db/open';
import { reader, requireScanner } from '../../reader';
import { useScannerPrefs } from '../../reader/settings';
import { sqlLookup } from '../../scan/lookup';
import { ScanController } from '../../scan/controller';
import { beginAudit } from '../../scan/begin';
import { takeAuditChanged } from '../../scan/codes';
import { useAudit } from '../../scan/useAudit';
import { describeItems, type ItemView } from '../../scan/items';
import { clockText } from '../../scan/report';
import type { AuditAction, ResultKind } from '../../scan/types';
import { dateInZone, formatDate, timeInZone } from '../../dashboard/dates';
import { int } from '../../dashboard/format';
import { KIND_COLOR, KIND_TAB } from './kinds';
import { LostSheet, MisplacedSheet, UnknownSheet, type Decide } from './sheets';
import { PreviewRibbon } from './PreviewRibbon';

const TABS: ResultKind[] = ['found', 'missing', 'unknown', 'misplaced', 'found_from_lost'];
const PAGE = 100;
const ROW_H = 76;

/** SC-03: the audit. The ring starts and pauses reading; the tabs hold what was read; the sheets record what to do about each item. */
export function SC03Audit() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const params = (useRoute().params ?? {}) as { sessionId?: string; locationId?: string; taskId?: string | null; chosenBy?: string; tab?: ResultKind };
  const settings = useSync((s) => s.settings);
  const triggerMode = useScannerPrefs((s) => s.triggerMode);
  const [sid, setSid] = useState<string | null>(params.sessionId ?? null);
  const [startError, setStartError] = useState<string | null>(null);
  const { session, version, bump, reload, error, loading } = useAudit(sid);
  // Back from A-03 (an item marked found or noted there): read the saved audit again
  useFocusEffect(useCallback(() => { if (sid && takeAuditChanged(sid)) void reload(); }, [sid, reload]));
  const [tab, setTab] = useState<ResultKind>(params.tab && TABS.includes(params.tab) ? params.tab : 'found');
  const [rows, setRows] = useState<ItemView[]>([]);
  const [shown, setShown] = useState(PAGE);
  const [sheet, setSheet] = useState<ItemView | null>(null);
  const [now, setNow] = useState(Date.now());
  const [complete, setComplete] = useState(false);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const ctrl = useRef<ScanController | null>(null);
  const rate = useRef<Array<{ t: number; n: number }>>([]);

  // Begin or continue the audit of the chosen place.
  useEffect(() => {
    if (sid || !params.locationId) return;
    let off = false;
    (async () => {
      const r = await beginAudit(await openDb(), { locationId: params.locationId!, taskId: params.taskId ?? null, chosenBy: params.chosenBy, branchId: settings?.branch?.id ?? null });
      if (off) return;
      if ('error' in r) setStartError(r.error); else { setSid(r.id); if (r.resumed) setNotice('Continuing your audit from where you stopped.'); }
    })().catch((e) => { if (!off) setStartError(e instanceof Error ? e.message : 'Could not start the audit.'); });
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid, params.locationId]);

  // A finished or sent audit belongs on the report.
  useEffect(() => { if (session && ['on_hold', 'queued', 'uploaded'].includes(session.status)) nav.replace('SC-10', { sessionId: session.id }); }, [session, version, nav]);

  // The reader belongs to this screen while it is in front, and is given back when it is not.
  useFocusEffect(useCallback(() => {
    if (!session || !reader.integrated) return;
    let cancelled = false;
    (async () => {
      const lk = await sqlLookup(await openDb());
      const idle = settings?.rules.auditAutoCompleteIdleSeconds ?? 0;
      const ctl = new ScanController(reader, session, lk, {
        onBatch: (r) => { rate.current.push({ t: Date.now(), n: r.counts.totalReads }); rate.current = rate.current.filter((x) => Date.now() - x.t < 6000); if (r.fresh.length) setComplete(false); if (r.dropped) setNotice(`${r.dropped} item${r.dropped === 1 ? '' : 's'} you had confirmed ${r.dropped === 1 ? 'was' : 'were'} then found, so ${r.dropped === 1 ? 'that decision was' : 'those decisions were'} removed.`); bump(); },
        onReading: (v) => { setReading(v); bump(); },
        onIdleComplete: () => setComplete(true),
        onProblem: (m) => setProblem(m),
      }, { mode: triggerMode, idleSeconds: idle });
      if (cancelled) return;
      if (!(await ctl.attach())) { setProblem('The scanner is busy or not ready. Try Reconnect on the scanner bar.'); return; }
      ctrl.current = ctl;
    })().catch((e) => setProblem(e instanceof Error ? e.message : 'The scanner would not start.'));
    return () => {
      cancelled = true;
      const ctl = ctrl.current; ctrl.current = null;
      void (async () => { await ctl?.detach(); if (session.status === 'scanning') { await session.pause(Date.now()); } setReading(false); bump(); })().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id]));

  // The clock only runs while reading.
  useEffect(() => { if (!session || session.status !== 'scanning') return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [session, version]);

  const counts = useMemo(() => session?.counts() ?? null, [session, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const tabItems = useMemo(() => (session ? session.list(tab) : []), [session, tab, version]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setShown(PAGE); }, [tab]);

  // Name the rows on screen live while scanning: throttled (every 200ms) instead of debounced,
  // because incoming 100ms RFID batches would otherwise keep resetting a debounce timer indefinitely.
  const latestItemsRef = useRef(tabItems);
  latestItemsRef.current = tabItems;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const rowBusyRef = useRef(false);
  const rowDirtyRef = useRef(false);
  const lastRowAtRef = useRef(0);

  useEffect(() => {
    if (!session) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const run = async () => {
      if (!alive || rowBusyRef.current) { rowDirtyRef.current = true; return; }
      const wait = 200 - (Date.now() - lastRowAtRef.current);
      if (wait > 0 && lastRowAtRef.current > 0) {
        if (!timer) timer = setTimeout(() => { timer = null; void run(); }, wait);
        return;
      }
      rowBusyRef.current = true;
      rowDirtyRef.current = false;
      lastRowAtRef.current = Date.now();
      try {
        const v = await describeItems(await openDb(), latestItemsRef.current.slice(0, shownRef.current));
        if (alive) setRows(v);
      } catch {
        if (alive) setRows([]);
      } finally {
        rowBusyRef.current = false;
        if (alive && rowDirtyRef.current) {
          timer = setTimeout(() => { timer = null; void run(); }, 200);
        }
      }
    };
    void run();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [session, tab, version, shown]);

  const decide: Decide = useCallback(async (key, action, extra) => {
    if (!session) return 'The audit is not open.';
    const e = await session.decide(key, action, extra ?? {});
    bump();
    return e;
  }, [session, bump]);

  const place = session?.locationName ?? '';
  const total = counts?.expected ?? 0;
  const found = (counts?.found ?? 0) + (counts?.foundFromLost ?? 0);
  const pct = counts?.pct ?? 0;
  const fresh = !!session?.isFresh;
  const idleFor = session ? session.idleSeconds(now) : null;
  const perSec = (() => { const r = rate.current; if (r.length < 2) return 0; const a = r[0]!, b = r[r.length - 1]!; return b.t > a.t ? Math.max(0, Math.round((b.n - a.n) / ((b.t - a.t) / 1000))) : 0; })();
  const state: 'ready' | 'reading' | 'complete' | 'paused' | 'idle' = fresh ? 'ready' : reading ? (complete ? 'complete' : 'reading') : session?.status === 'paused' ? 'paused' : complete ? 'complete' : 'idle';

  const ring = async () => {
    if (!session) return;
    if (!requireScanner()) return;
    const ctl = ctrl.current;
    if (!ctl) { setProblem('The scanner is not ready. Try Reconnect on the scanner bar.'); return; }
    setProblem(null);
    if (state === 'reading') { await ctl.stop(); await session.pause(Date.now()); bump(); return; }
    if (session.status === 'paused') await session.resumeScanning(Date.now());
    setComplete(false);
    await ctl.start(); bump();
  };

  const finish = () => {
    if (!session || !counts) return;
    const go = async () => { try { await ctrl.current?.stop(); await session.finish(Date.now()); bump(); } catch (e) { Alert.alert('Could not finish', e instanceof Error ? e.message : 'Try again.'); } };
    if (counts.missing > 0) Alert.alert('Finish this audit?', `${int(counts.missing)} expected ${counts.missing === 1 ? 'asset has' : 'assets have'} not been seen. They will count as Missing.`, [{ text: 'Keep scanning', style: 'cancel' }, { text: 'Finish audit', style: 'default', onPress: () => void go() }]);
    else void go();
  };

  const confirmAll = (n: number) => Alert.alert(`Confirm all ${int(n)} as missing?`, `${int(n)} ${n === 1 ? 'asset' : 'assets'} not found in ${place} will be marked missing for the reviewer.`, [{ text: 'Cancel', style: 'cancel' }, { text: `Confirm all ${int(n)}`, style: 'destructive', onPress: () => void (async () => { await session?.decideAll('missing', 'confirmed_missing'); bump(); })() }]);

  const open = (it: ItemView) => { if (it.kind === 'unknown' || it.kind === 'misplaced' || it.kind === 'found_from_lost') setSheet(it); else if (it.assetId && session) nav.navigate('A-03', { sessionId: session.id, key: it.key }); };
  const find = (it: ItemView) => { if (!requireScanner()) return; nav.navigate('SC-08', { assetId: it.assetId, sessionId: session?.id }); };

  if (startError || error) return <ScreenFrame routeId="SC-03" frame="inner" title="Audit"><View style={{ padding: 16, gap: 12 }}><PreviewRibbon /><AppText weight={800} size={18}>Could not open this audit</AppText><AppText color={c.muted}>{startError ?? error}</AppText><Button label="Go back" kind="secondary" onPress={() => nav.goBack()} /></View></ScreenFrame>;
  if (loading || !session || !counts) return <ScreenFrame routeId="SC-03" frame="inner" title="Audit"><View style={{ padding: 32, alignItems: 'center' }}><ActivityIndicator color={c.primary} /></View></ScreenFrame>;

  const tz = settings?.company.timeZone ?? 'UTC';
  const kc = KIND_COLOR[tab];
  const decisionTab = tab !== 'found';
  const pendingIn = (k: ResultKind) => (k === 'found' ? 0 : session.list(k).filter((r) => !r.decided).length);
  const tabPending = Object.fromEntries(TABS.map((k) => [k, pendingIn(k)])) as Record<ResultKind, number>;
  const tabCount: Record<ResultKind, number> = { found: counts.found, missing: counts.missing, unknown: counts.unknown, misplaced: counts.misplaced, found_from_lost: counts.foundFromLost };
  const centre = state === 'ready'
    ? <><AppText head weight={800} size={34}>Start</AppText><AppText weight={700} size={13}>Tap or pull trigger</AppText></>
    : <><AppText weight={800} size={13} color={state === 'complete' ? '#126B34' : '#0B1B3F'}>{state === 'complete' ? 'Complete' : state === 'paused' ? 'Paused' : state === 'reading' ? 'Scanning…' : 'Stopped'}</AppText><AppText head weight={800} size={42}>{Math.round(pct)}%</AppText><AppText weight={700} size={14}>{int(found)} / {int(total)} found</AppText></>;
  const line = state === 'ready' ? 'Counts and assets appear below as tags are read' : `${int(counts.tagsRead)} tags read · ${state === 'reading' ? perSec : 0}/s · ${clockText(session.elapsedMs(now))}${idleFor !== null && idleFor >= 5 ? ` · no new tags for ${Math.floor(idleFor)} s` : ''}`;
  const pendingHere = tabPending[tab];

  return (
    <ScreenFrame routeId="SC-03" frame="inner" title={`Audit · ${place}`} sub={`${int(total)} assets expected`}>
      <PreviewRibbon />
      <FlatList
        data={rows} keyExtractor={(r) => `${r.kind}:${r.key}`} extraData={version} contentContainerStyle={{ padding: 16, gap: 8, flexGrow: 1 }}
        ListHeaderComponent={(
          <View style={{ gap: 10, marginBottom: 4 }}>
            {problem ? <View accessibilityRole="alert" style={{ padding: 12, borderRadius: 12, backgroundColor: c.dangerTint }}><AppText weight={700} color={c.dangerText}>{problem}</AppText></View> : null}
            {notice ? <Pressable accessibilityRole="button" onPress={() => setNotice(null)} style={{ padding: 12, borderRadius: 12, backgroundColor: c.primaryTint }}><AppText size={14} color={c.primary}>{notice}  ✕</AppText></Pressable> : null}
            <View style={{ alignItems: 'center' }}>
              <ProgressRing fraction={state === 'ready' ? 0 : pct / 100} size={204} stroke={12}>
                <Pressable accessibilityRole="button" accessibilityLabel={state === 'ready' ? 'Start scanning' : state === 'reading' ? 'Pause scanning' : 'Resume scanning'} onPress={() => void ring()} style={{ width: 160, height: 160, borderRadius: 80, backgroundColor: c.scan, alignItems: 'center', justifyContent: 'center', gap: 2 }}>{centre}</Pressable>
              </ProgressRing>
            </View>
            <AppText size={13} color={c.muted} style={{ textAlign: 'center' }}>{line}</AppText>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {TABS.map((k) => {
                const on = tab === k; const col = KIND_COLOR[k];
                return (
                  <Pressable key={k} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={`${KIND_TAB[k]}, ${state === 'ready' ? 'none yet' : tabCount[k]}${tabPending[k] ? `, ${tabPending[k]} need action` : ''}`} onPress={() => setTab(k)}
                    style={{ flex: 1, minHeight: 56, borderRadius: 12, backgroundColor: on ? col.tint : c.card, borderWidth: on ? 2 : 1, borderColor: on ? col.fg : c.cardBorder, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2 }}>
                    <AppText head weight={800} size={18} color={on ? col.text : c.text}>{int(tabCount[k])}</AppText>
                    <AppText size={11} weight={800} color={on ? col.text : c.textSecondary} numberOfLines={1} adjustsFontSizeToFit>{KIND_TAB[k]}</AppText>
                    {tabPending[k] > 0 ? <View style={{ position: 'absolute', top: -6, right: -2, minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 5, backgroundColor: '#DC2626', alignItems: 'center', justifyContent: 'center' }}><AppText size={11} weight={800} color="#FFFFFF">{tabPending[k] > 999 ? '999+' : tabPending[k]}</AppText></View> : null}
                  </Pressable>
                );
              })}
            </View>
            {state !== 'ready' ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 3, borderBottomColor: kc.fg, paddingBottom: 8, gap: 8 }}>
                {decisionTab && tabItems.length > 0
                  ? <AppText weight={800} size={14} color={pendingHere ? kc.text : c.successText}>{pendingHere ? `${int(pendingHere)} of ${int(tabItems.length)} need action` : `All ${int(tabItems.length)} done ✓`}</AppText>
                  : <AppText weight={800} size={14} color={kc.text}>{int(tabItems.length)} {KIND_TAB[tab].toLowerCase()}{tab === 'found' ? ' · newest first' : ''}</AppText>}
                {tab === 'missing' && pendingHere > 0 ? <Pressable accessibilityRole="button" onPress={() => confirmAll(pendingHere)} style={{ minHeight: 40, paddingHorizontal: 14, borderRadius: 12, backgroundColor: '#DC2626', justifyContent: 'center' }}><AppText weight={800} size={14} color="#FFFFFF">Confirm all {int(pendingHere)}</AppText></Pressable> : null}
              </View>
            ) : null}
          </View>
        )}
        ListEmptyComponent={<AppText color={c.muted} style={{ textAlign: 'center', marginTop: 16 }}>{state === 'ready' ? 'Tap Start. Found assets will list here as they are read.' : emptyText(tab)}</AppText>}
        renderItem={({ item, index }) => <Row item={item} fresh={tab === 'found' && index === 0 && state === 'reading'} tz={tz} fmt={settings?.company.dateFormat ?? 'DD MMM YYYY'} onOpen={() => open(item)} onFind={() => find(item)} onConfirm={() => void decide(item.key, 'confirmed_missing').then(() => undefined)} onUndo={() => void session.undo(item.key).then(bump)} />}
        ListFooterComponent={tabItems.length > shown ? <Pressable accessibilityRole="button" onPress={() => setShown((n) => n + PAGE)} style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center' }}><AppText weight={800} color={c.primary}>Show more ({int(tabItems.length - shown)} more)</AppText></Pressable> : null}
        initialNumToRender={12} windowSize={9} removeClippedSubviews
      />
      {state !== 'ready' ? (
        <View style={{ flexDirection: 'row', gap: 12, padding: 16, paddingTop: 8, backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: c.cardBorder }}>
          <Pressable accessibilityRole="button" onPress={() => void ring()} style={{ flex: 1, minHeight: 56, borderRadius: 16, backgroundColor: state === 'reading' ? '#0B1B3F' : c.primary, alignItems: 'center', justifyContent: 'center' }}><AppText head weight={800} size={17} color="#FFFFFF">{state === 'reading' ? 'Pause' : 'Keep scanning'}</AppText></Pressable>
          <Pressable accessibilityRole="button" onPress={finish} style={{ flex: 1, minHeight: 56, borderRadius: 16, backgroundColor: c.success, alignItems: 'center', justifyContent: 'center' }}><AppText head weight={800} size={17} color="#FFFFFF">Finish audit</AppText></Pressable>
        </View>
      ) : null}
      <UnknownSheet visible={sheet?.kind === 'unknown'} onClose={() => setSheet(null)} session={session} item={sheet?.kind === 'unknown' ? sheet : null} decide={decide} />
      <MisplacedSheet visible={sheet?.kind === 'misplaced'} onClose={() => setSheet(null)} session={session} item={sheet?.kind === 'misplaced' ? sheet : null} decide={decide} />
      <LostSheet visible={sheet?.kind === 'found_from_lost'} onClose={() => setSheet(null)} session={session} item={sheet?.kind === 'found_from_lost' ? sheet : null} decide={decide} />
    </ScreenFrame>
  );
}

const emptyText = (k: ResultKind) => ({ found: 'Nothing found yet.', missing: 'Nothing missing so far. Every expected asset has been seen.', unknown: 'No unknown tags.', misplaced: 'No misplaced assets.', found_from_lost: 'No lost assets found here.' }[k]);

const DONE: Partial<Record<AuditAction, string>> = {
  confirmed_missing: 'Confirmed missing ✓', linked_existing_asset: 'Tag assigned ✓', created_new_asset: 'New asset ✓', reported: 'Reported ✓', ignored: 'Ignored ✓',
  marked_found: 'Marked found ✓', marked_misplaced: 'Marked misplaced ✓', department_changed: 'Department changed ✓', flagged_to_return: 'Flagged to return ✓',
};

function Row({ item, fresh, tz, fmt, onOpen, onFind, onConfirm, onUndo }: { item: ItemView; fresh: boolean; tz: string; fmt: string; onOpen: () => void; onFind: () => void; onConfirm: () => void; onUndo: () => void }) {
  const { c } = useTheme();
  const col = KIND_COLOR[item.kind];
  const when = (iso: string | null) => (iso ? formatDate(dateInZone(iso, tz), fmt, false) : null);
  const ago = (ms: number) => { const s = Math.max(0, Math.round((Date.now() - ms) / 1000)); return s < 10 ? 'just now' : s < 60 ? `${s} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : timeInZone(ms, tz); };
  const title = item.kind === 'unknown' ? `New tag · ${item.shortEpc ?? '—'}` : item.name;
  const second = item.kind === 'found' ? [item.code, item.homeName, ago(item.at)].filter(Boolean).join(' · ')
    : item.kind === 'missing' ? [item.code, item.lastSeenAt ? `last seen ${when(item.lastSeenAt)}` : 'never seen'].filter(Boolean).join(' · ')
    : item.kind === 'unknown' ? `read ${ago(item.at)}${item.rssi !== null ? ` · ${item.rssi} dBm` : ''}`
    : item.kind === 'misplaced' ? [item.code, item.homeName ? `home ${item.homeName}` : null].filter(Boolean).join(' · ')
    : [item.code, item.lostSince ? `lost since ${when(item.lostSince)}` : null].filter(Boolean).join(' · ');
  const done = item.decided ? DONE[item.decided] : null;
  const tappable = item.kind === 'unknown' || item.kind === 'misplaced' || item.kind === 'found_from_lost' || ((item.kind === 'missing' || item.kind === 'found') && !!item.assetId && !item.gone);
  return (
    <Pressable accessibilityRole={tappable ? 'button' : undefined} accessibilityLabel={`${title}. ${second}${done ? `. ${done}` : ''}`} disabled={!tappable} onPress={onOpen}
      style={{ height: ROW_H - 8, paddingHorizontal: 14, borderRadius: 14, backgroundColor: fresh ? KIND_COLOR.found.tint : c.card, borderWidth: 1, borderColor: item.decided ? col.fg : c.cardBorder, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={{ flex: 1 }}>
        <AppText head weight={800} size={16} numberOfLines={1}>{title}</AppText>
        <AppText size={13} color={c.muted} numberOfLines={1}>{second || '—'}</AppText>
        {done ? <AppText size={13} weight={800} color={col.text} numberOfLines={1}>{done}</AppText> : null}
      </View>
      {item.kind === 'missing' ? (
        item.decided
          ? <Pressable accessibilityRole="button" onPress={onUndo} hitSlop={6} style={{ minHeight: 44, paddingHorizontal: 14, borderRadius: 12, borderWidth: 2, borderColor: c.inputBorder, justifyContent: 'center' }}><AppText weight={800} size={14}>Undo</AppText></Pressable>
          : <View style={{ flexDirection: 'row', gap: 8 }}>
              <Pressable accessibilityRole="button" onPress={onFind} style={{ minHeight: 44, paddingHorizontal: 14, borderRadius: 12, borderWidth: 2, borderColor: c.inputBorder, justifyContent: 'center' }}><AppText weight={800} size={14}>Find</AppText></Pressable>
              <Pressable accessibilityRole="button" onPress={onConfirm} style={{ minHeight: 44, paddingHorizontal: 14, borderRadius: 12, backgroundColor: '#DC2626', justifyContent: 'center' }}><AppText weight={800} size={14} color="#FFFFFF">Confirm</AppText></Pressable>
            </View>
      ) : tappable ? <AppText size={20} color={c.faint}>›</AppText> : null}
    </Pressable>
  );
}
