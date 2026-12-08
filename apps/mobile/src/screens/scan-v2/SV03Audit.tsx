import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { openDb } from '../../data/db/open';
import { reader } from '../../reader';
import { useScannerPrefs } from '../../reader/settings';
import type { TagRead } from '../../reader/types';
import { signalPercent } from '../../ops/rules';
import { useDevice } from '../../device/deviceStore';
import { useSync } from '../../sync/syncStore';
import {
  ActionSheet,
  BulkBar,
  FoldRow,
  formatElapsed,
  LinkTagSheet,
  NewReadsPill,
  type LinkSheetMode,
  ProgressStrip,
  SCAN_ROW_HEIGHT,
  ScanListRow,
  SheetOptionButton,
  SV,
  TabGrid,
  type ScanRowVariant,
} from '../../components/scan-v2';
import {
  bulkDecideAuditTabV2,
  decideAuditItemV2,
  finishAuditSessionV2,
  loadAuditSnapshotV2,
  lookupEpcsOnDemand,
  recordAuditReadsBatch,
  startAuditSessionV2,
  type AuditItemRow,
  type AuditSnapshotV2,
  type AuditTabKey,
  type TagLookupEntry,
} from '../../scan-v2/auditEngine';

const OWNER = 'SV-03';

function decisionLabel(action: string | null): string | undefined {
  if (!action) return undefined;
  switch (action) {
    case 'confirmed_missing': return 'Confirmed';
    case 'seen_no_tag': return 'Seen · no tag';
    case 'not_here': return 'Not here';
    case 'ignored': return 'Ignored';
    case 'department_changed': return 'Moved here';
    case 'flagged_to_return': return 'To return';
    case 'marked_found': return 'Found here';
    case 'marked_misplaced': return 'Misplaced';
    case 'tag_assigned': return 'Tagged';
    case 'tag_changed': return 'Tag changed';
    default: return action;
  }
}

/** SV-03: Live Audit screen matching all 7 SV03-Audit-*.png screenshots (§8 & §9). */
export function SV03Audit() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const branchId = useDevice((s) => s.workingBranch?.id ?? null);
  const weakReadDbm = useSync((s) => (s.settings as { device?: { weakReadDbm?: number } } | null)?.device?.weakReadDbm ?? -65);

  const [sessionId, setSessionId] = useState<string | null>(route.params?.sessionId ?? null);
  const [snap, setSnap] = useState<AuditSnapshotV2>(() => {
    const exp = Number(route.params?.expectedCount ?? 0);
    const notTag = Number(route.params?.notTaggedCount ?? 0);
    return {
      sessionId: route.params?.sessionId ?? '',
      locationId: route.params?.locationId ?? '',
      locationName: route.params?.locationName ?? 'Location',
      locationPath: route.params?.locationPath ?? route.params?.locationId ?? '',
      status: 'ready',
      startedAt: Date.now(),
      expectedCount: exp,
      notTaggedCount: notTag,
      totalReads: 0,
      counts: { found: 0, missing: exp, notTagged: notTag, unknown: 0, weakUnknown: 0, misplaced: 0, weakMisplaced: 0, fromLost: 0 },
      found: [],
      missing: [],
      notTagged: [],
      unknown: [],
      weakUnknown: [],
      misplaced: [],
      weakMisplaced: [],
      fromLost: [],
      oldTags: [],
      pending: exp + notTag,
      pendingByTab: { found: 0, missing: exp, not_tagged: notTag, unknown: 0, misplaced: 0, from_lost: 0 },
      report: {
        foundRead: 0, taggedDuringAudit: 0, missingConfirmed: 0, notTaggedSeen: 0, notTaggedNotHere: 0,
        unknownAssigned: 0, unknownIgnored: 0, unknownWeak: 0, misplacedMoved: 0, misplacedFlagged: 0,
        misplacedWeak: 0, fromLostMarkedFound: 0, fromLostMisplaced: 0, tagsChanged: 0,
      },
    };
  });
  const [activeTab, setActiveTab] = useState<AuditTabKey>(route.params?.initialTab ?? 'found');
  const [scanning, setScanning] = useState(false);
  const [hasStarted, setHasStarted] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [liveReadPulse, setLiveReadPulse] = useState(0);
  const [pendingNewReads, setPendingNewReads] = useState(0);
  const [weakExpanded, setWeakExpanded] = useState(false);
  const [readerError, setReaderError] = useState<string | null>(null);
  const [sheetItem, setSheetItem] = useState<{ tab: AuditTabKey; item: AuditItemRow } | null>(null);
  const lastTriggerAtRef = useRef(0);
  const triggerDownAtRef = useRef(0);
  const startedByTriggerRef = useRef(false);
  const [linkModal, setLinkModal] = useState<{
    mode: LinkSheetMode;
    asset?: { id: string; name: string; code: string; subtitle?: string; currentEpc?: string | null };
    initialEpc?: string;
    initialNearestPct?: number | null;
  } | null>(null);
  const [findingNearest, setFindingNearest] = useState(false);
  const [nearestHit, setNearestHit] = useState<{ epc: string; pct: number } | null>(null);
  const listRef = useRef<FlatList<AuditItemRow>>(null);

  const readBufferRef = useRef<TagRead[]>([]);
  const flushingRef = useRef(false);
  const tagCacheRef = useRef<Map<string, TagLookupEntry>>(new Map());
  const seenEpcsRef = useRef<Set<string>>(new Set());
  const sessionIdRef = useRef<string | null>(sessionId);
  sessionIdRef.current = sessionId;
  const scanningRef = useRef(scanning);
  scanningRef.current = scanning;

  // Allow SV-07 to jump back to a specific tab
  useEffect(() => {
    if (route.params?.initialTab) setActiveTab(route.params.initialTab);
  }, [route.params?.initialTab]);

  // Background 1-second batch persist to SQLite (§7) — NEVER blocks UI or runs heavy refresh while scanning
  const flushReads = useCallback(async () => {
    const id = sessionIdRef.current;
    if (!id || flushingRef.current || readBufferRef.current.length === 0) return;
    flushingRef.current = true;
    const batch = readBufferRef.current.splice(0);
    try {
      const db = await openDb();
      await recordAuditReadsBatch(db, id, batch, weakReadDbm, tagCacheRef.current);
    } finally {
      flushingRef.current = false;
    }
  }, [weakReadDbm]);

  const refresh = useCallback(async (id?: string | null) => {
    const target = id ?? sessionIdRef.current;
    if (!target) return;
    // Always flush any buffered in-memory reads to SQLite before reloading snapshot so Found items are never lost
    await flushReads();
    const db = await openDb();
    const s = await loadAuditSnapshotV2(db, target);
    if (s) {
      // Seed seenEpcsRef so in-memory live classification deduplicates against already-saved reads
      const seen = seenEpcsRef.current;
      for (const r of [...s.found, ...s.unknown, ...s.weakUnknown, ...s.misplaced, ...s.weakMisplaced, ...s.fromLost]) {
        if (r.epc) seen.add(r.epc.toUpperCase());
      }
      for (const o of s.oldTags) seen.add(o.epc.toUpperCase());
      setSnap(s);
      if (s.totalReads > 0 || s.status !== 'ready') setHasStarted(true);
    }
  }, [flushReads]);

  // Initialize or load existing audit session
  useEffect(() => {
    let alive = true;
    void (async () => {
      const db = await openDb();
      let id: string | null = route.params?.sessionId ?? null;
      if (!id && route.params?.locationId) {
        id = await startAuditSessionV2(db, {
          locationId: route.params.locationId,
          locationName: route.params.locationName ?? 'Location',
          locationPath: route.params.locationPath ?? route.params.locationId,
          branchId,
          taskId: route.params.taskId ?? null,
          chosenBy: route.params.chosenBy ?? 'list',
        });
      }
      if (!alive || !id) return;
      setSessionId(id);
      sessionIdRef.current = id;
      if (!route.params?.sessionId) {
        // Fresh audit session: clear native hardware duplicate-beep cache once
        void reader.clearCache?.().catch(() => {});
      }
      await refresh(id);
      const handoffReads = route.params?.initialReads as TagRead[] | undefined;
      if (alive && Array.isArray(handoffReads) && handoffReads.length > 0) {
        setHasStarted(true);
        readBufferRef.current.push(...handoffReads);
        void applyReadsInMemory(handoffReads);
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));

  // Timer ticks while scanning
  useEffect(() => {
    if (!scanning) return;
    const iv = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(iv);
  }, [scanning]);

  useEffect(() => {
    const iv = setInterval(() => { void flushReads(); }, 1000);
    return () => clearInterval(iv);
  }, [flushReads]);

  // On-demand ~2ms indexed lookup + live UI update for every brand-new EPC batch while trigger is held!
  const applyReadsInMemory = useCallback(
    async (reads: TagRead[]) => {
      if (reads.length === 0) return;
      const seen = seenEpcsRef.current;
      const freshReads: TagRead[] = [];
      const rssiUpdates = new Map<string, number>();
      for (const r of reads) {
        const epc = r.epc.trim().toUpperCase();
        if (!epc) continue;
        if (r.rssi !== null) rssiUpdates.set(epc, r.rssi);
        if (seen.has(epc)) continue;
        seen.add(epc);
        freshReads.push({ ...r, epc });
      }
      if (freshReads.length === 0) {
        // Update live RSSI on already-listed rows so % rings and nearest sort stay fresh
        if (rssiUpdates.size > 0) {
          setSnap((prev) => {
            const patch = (arr: AuditItemRow[]) => {
              let changed = false;
              const next = arr.map((row) => {
                const k = (row.epc ?? row.key).toUpperCase();
                const nr = rssiUpdates.get(k);
                if (nr !== undefined && row.rssi !== nr) { changed = true; return { ...row, rssi: nr }; }
                return row;
              });
              return changed ? next : arr;
            };
            const f = patch(prev.found);
            const u = patch(prev.unknown);
            const wu = patch(prev.weakUnknown);
            const m = patch(prev.misplaced);
            const wm = patch(prev.weakMisplaced);
            const fl = patch(prev.fromLost);
            if (f === prev.found && u === prev.unknown && wu === prev.weakUnknown && m === prev.misplaced && wm === prev.weakMisplaced && fl === prev.fromLost) return prev;
            return { ...prev, found: f, unknown: u, weakUnknown: wu, misplaced: m, weakMisplaced: wm, fromLost: fl };
          });
        }
        return;
      }
      setLiveReadPulse(seen.size);

      // Query ONLY these brand-new EPCs on demand via indexed `WHERE epc IN (...)` (~2ms!)
      const db = await openDb();
      const lookup = await lookupEpcsOnDemand(db, freshReads.map((r) => r.epc));
      for (const [k, v] of lookup) tagCacheRef.current.set(k, v);

      setSnap((prev) => {
        const subtreePrefix = `${prev.locationPath}.`;
        const nextFound = [...prev.found];
        const nextMissing = [...prev.missing];
        const nextUnknown = [...prev.unknown];
        const nextWeakUnknown = [...prev.weakUnknown];
        const nextMisplaced = [...prev.misplaced];
        const nextWeakMisplaced = [...prev.weakMisplaced];
        const nextFromLost = [...prev.fromLost];
        const nextOldTags = [...prev.oldTags];
        const counts = { ...prev.counts };
        const pendingByTab = { ...prev.pendingByTab };
        let addedVisible = 0;

        for (const r of freshReads) {
          const isWeak = (r.source ?? 'rfid') === 'rfid' && r.rssi !== null && r.rssi < weakReadDbm;
          const tag = lookup?.get(r.epc);
          if (tag && tag.state === 'replaced') {
            nextOldTags.unshift({
              epc: r.epc,
              assetName: tag.assetName,
              assetCode: tag.assetCode,
              replaceReason: tag.replaceReason,
            });
            continue;
          }
          if (!tag) {
            const row: AuditItemRow = {
              key: r.epc,
              assetId: null,
              epc: r.epc,
              title: r.epc.length > 6 ? `...${r.epc.slice(-6)}` : r.epc,
              subtitle: `${r.epc.replace(/(.{4})/g, '$1 ').trim()} · not assigned`,
              rssi: r.rssi,
              weak: isWeak,
              decision: null,
              homeLocationName: null,
              lastSeenAt: null,
              missingSince: null,
            };
            if (isWeak) {
              nextWeakUnknown.unshift(row);
              counts.weakUnknown++;
            } else {
              nextUnknown.unshift(row);
              counts.unknown++;
              pendingByTab.unknown++;
              addedVisible++;
            }
          } else if (tag.hasOpenMissing) {
            nextFromLost.unshift({
              key: tag.assetId,
              assetId: tag.assetId,
              epc: r.epc,
              title: tag.assetName,
              subtitle: `${tag.assetCode} · missing${tag.missingSince ? ` since ${tag.missingSince.slice(0, 10)}` : ''}`,
              rssi: r.rssi,
              weak: false,
              decision: null,
              homeLocationName: tag.locationName,
              lastSeenAt: null,
              missingSince: tag.missingSince,
            });
            counts.fromLost++;
            pendingByTab.from_lost++;
            addedVisible++;
          } else if (
            tag.locationPath &&
            (tag.locationPath === prev.locationPath || tag.locationPath.startsWith(subtreePrefix))
          ) {
            nextFound.unshift({
              key: tag.assetId,
              assetId: tag.assetId,
              epc: r.epc,
              title: tag.assetName,
              subtitle: `${tag.assetCode}${tag.locationName ? ` · ${tag.locationName}` : ''}`,
              rssi: r.rssi,
              weak: false,
              decision: null,
              homeLocationName: tag.locationName,
              lastSeenAt: null,
              missingSince: null,
            });
            counts.found++;
            counts.missing = Math.max(0, counts.missing - 1);
            pendingByTab.missing = Math.max(0, pendingByTab.missing - 1);
            const mi = nextMissing.findIndex((m) => m.assetId === tag.assetId);
            if (mi >= 0) nextMissing.splice(mi, 1);
            addedVisible++;
          } else {
            const row: AuditItemRow = {
              key: tag.assetId,
              assetId: tag.assetId,
              epc: r.epc,
              title: tag.assetName,
              subtitle: `${tag.assetCode} · belongs to ${tag.locationName ?? 'another location'}`,
              rssi: r.rssi,
              weak: isWeak,
              decision: null,
              homeLocationName: tag.locationName,
              lastSeenAt: null,
              missingSince: null,
            };
            if (isWeak) {
              nextWeakMisplaced.unshift(row);
              counts.weakMisplaced++;
            } else {
              nextMisplaced.unshift(row);
              counts.misplaced++;
              pendingByTab.misplaced++;
              addedVisible++;
            }
          }
        }

        if (addedVisible > 0 && scanningRef.current) {
          setPendingNewReads((c) => c + addedVisible);
        }
        const pending =
          pendingByTab.missing +
          pendingByTab.not_tagged +
          pendingByTab.unknown +
          pendingByTab.misplaced +
          pendingByTab.from_lost;

        return {
          ...prev,
          totalReads: seen.size,
          counts,
          pending,
          pendingByTab,
          found: nextFound.slice(0, 200),
          missing: nextMissing,
          unknown: nextUnknown.slice(0, 200),
          weakUnknown: nextWeakUnknown.slice(0, 100),
          misplaced: nextMisplaced.slice(0, 200),
          weakMisplaced: nextWeakMisplaced.slice(0, 100),
          fromLost: nextFromLost.slice(0, 200),
          oldTags: nextOldTags.slice(0, 100),
        };
      });
    },
    [weakReadDbm],
  );

  const startScanning = useCallback(async () => {
    setReaderError(null);
    scanningRef.current = true;
    setScanning(true);
    setHasStarted(true);
    try {
      let ok = await reader.claim(OWNER);
      if (!ok) {
        // Recover if another screen or earlier error left the reader unclaimed/disconnected
        await reader.reconnect().catch(() => {});
        ok = await reader.claim(OWNER);
      }
      if (!ok) {
        scanningRef.current = false;
        setScanning(false);
        setReaderError('Scanner is not ready or busy. Tap Start again or Reconnect.');
        return;
      }
      reader.setWeakReadDbm?.(weakReadDbm);
      await reader.setTriggerMode('rfid-continuous');
      try {
        await reader.startInventory();
      } catch {
        // Recover from Chainway HAL ERROR state (e.g. after a failed stopInventory)
        await reader.resetToRfid?.().catch(() => {});
        await reader.reconnect().catch(() => {});
        await reader.claim(OWNER);
        await reader.startInventory();
      }
    } catch (e) {
      scanningRef.current = false;
      setReaderError(e instanceof Error ? e.message : 'Could not start RFID scanning.');
      setScanning(false);
    }
  }, [weakReadDbm]);

  const pauseScanning = useCallback(async () => {
    scanningRef.current = false;
    setScanning(false);
    try {
      await reader.stopInventory();
    } catch { /* ignore */ }
    await flushReads();
    setPendingNewReads(0);
  }, [flushReads]);

  const toggleScanning = useCallback(() => {
    const now = Date.now();
    if (now - lastTriggerAtRef.current < 300) return;
    lastTriggerAtRef.current = now;
    if (scanningRef.current) void pauseScanning();
    else void startScanning();
  }, [pauseScanning, startScanning]);

  // Subscribe to RFID batches & physical trigger ONLY while SV-03 is focused!
  useFocusEffect(
    useCallback(() => {
      void reader.claim(OWNER).catch(() => {});
      const unsubTags = reader.onTags((reads) => {
        if (reads.length > 0) {
          readBufferRef.current.push(...reads);
          void applyReadsInMemory(reads);
        }
      });
      const unsubTrig = reader.onTrigger((e) => {
        if (linkModal) return;
        const trigMode = useScannerPrefs.getState().triggerMode;
        if (trigMode === 'toggle') {
          if (e.pressed) toggleScanning();
          return;
        }
        // Smart hold-or-tap trigger:
        // - Quick pull & release (< 350ms) toggles Start/Pause like tapping the Start circle
        // - Press & hold (>= 350ms) scans while held and pauses on release
        if (e.pressed) {
          if (scanningRef.current) {
            startedByTriggerRef.current = false;
            void pauseScanning();
          } else {
            triggerDownAtRef.current = Date.now();
            startedByTriggerRef.current = true;
            void startScanning();
          }
        } else if (startedByTriggerRef.current && scanningRef.current) {
          const heldMs = Date.now() - triggerDownAtRef.current;
          startedByTriggerRef.current = false;
          if (heldMs >= 350) void pauseScanning();
        }
      });
      const unsubProb = reader.onProblem((p) => {
        setReaderError(p.message);
      });
      return () => {
        unsubTags();
        unsubTrig();
        unsubProb();
        void flushReads();
        void reader.stopInventory().catch(() => {});
        void reader.release(OWNER);
        setScanning(false);
      };
    }, [flushReads, applyReadsInMemory, startScanning, pauseScanning, toggleScanning, linkModal]),
  );

  const handleBulkAction = async () => {
    if (!sessionId) return;
    const actionMap: Partial<Record<AuditTabKey, string>> = {
      missing: 'confirmed_missing',
      not_tagged: 'not_here',
      unknown: 'ignored',
      misplaced: 'flagged_to_return',
      from_lost: 'marked_found',
    };
    const bulkAct = actionMap[activeTab];
    // Instant optimistic UI update (0ms)
    if (bulkAct) {
      setSnap((prev) => {
        if (!prev) return prev;
        const mark = (arr: AuditItemRow[]) => arr.map((r) => (r.decision ? r : { ...r, decision: bulkAct }));
        const nextPendingByTab = { ...prev.pendingByTab, [activeTab]: 0 };
        const pending =
          nextPendingByTab.missing +
          nextPendingByTab.not_tagged +
          nextPendingByTab.unknown +
          nextPendingByTab.misplaced +
          nextPendingByTab.from_lost;
        return {
          ...prev,
          pending,
          pendingByTab: nextPendingByTab,
          missing: activeTab === 'missing' ? mark(prev.missing) : prev.missing,
          notTagged: activeTab === 'not_tagged' ? mark(prev.notTagged) : prev.notTagged,
          unknown: activeTab === 'unknown' ? mark(prev.unknown) : prev.unknown,
          weakUnknown: activeTab === 'unknown' ? mark(prev.weakUnknown) : prev.weakUnknown,
          misplaced: activeTab === 'misplaced' ? mark(prev.misplaced) : prev.misplaced,
          weakMisplaced: activeTab === 'misplaced' ? mark(prev.weakMisplaced) : prev.weakMisplaced,
          fromLost: activeTab === 'from_lost' ? mark(prev.fromLost) : prev.fromLost,
        };
      });
    }
    const db = await openDb();
    void bulkDecideAuditTabV2(db, sessionId, activeTab);
  };

  const handleDecision = async (action: string) => {
    if (!sessionId || !sheetItem) return;
    const { tab, item } = sheetItem;
    const resultMap: Record<AuditTabKey, 'missing' | 'not_tagged' | 'unknown' | 'misplaced' | 'found_from_lost' | 'found'> = {
      found: 'found',
      missing: 'missing',
      not_tagged: 'not_tagged',
      unknown: 'unknown',
      misplaced: 'misplaced',
      from_lost: 'found_from_lost',
    };
    // Close sheet and update row badge + pending count INSTANTLY (0ms)!
    setSheetItem(null);
    setSnap((prev) => {
      if (!prev) return prev;
      const hadDecision = !!item.decision;
      const patchRow = (arr: AuditItemRow[]) => arr.map((r) => (r.key === item.key ? { ...r, decision: action } : r));
      const nextPendingByTab = { ...prev.pendingByTab };
      if (!hadDecision && tab !== 'found') {
        nextPendingByTab[tab] = Math.max(0, nextPendingByTab[tab] - 1);
      }
      const pending =
        nextPendingByTab.missing +
        nextPendingByTab.not_tagged +
        nextPendingByTab.unknown +
        nextPendingByTab.misplaced +
        nextPendingByTab.from_lost;
      return {
        ...prev,
        pending,
        pendingByTab: nextPendingByTab,
        found: tab === 'found' ? patchRow(prev.found) : prev.found,
        missing: tab === 'missing' ? patchRow(prev.missing) : prev.missing,
        notTagged: tab === 'not_tagged' ? patchRow(prev.notTagged) : prev.notTagged,
        unknown: tab === 'unknown' ? patchRow(prev.unknown) : prev.unknown,
        weakUnknown: tab === 'unknown' ? patchRow(prev.weakUnknown) : prev.weakUnknown,
        misplaced: tab === 'misplaced' ? patchRow(prev.misplaced) : prev.misplaced,
        weakMisplaced: tab === 'misplaced' ? patchRow(prev.weakMisplaced) : prev.weakMisplaced,
        fromLost: tab === 'from_lost' ? patchRow(prev.fromLost) : prev.fromLost,
      };
    });
    // Persist asynchronously to SQLite without blocking the UI
    const db = await openDb();
    void decideAuditItemV2(db, sessionId, {
      itemKey: item.key,
      result: resultMap[tab],
      action,
      locationId: action === 'department_changed' ? snap?.locationId : undefined,
    });
  };

  const handleFinish = async () => {
    if (!sessionId) return;
    if (scanning) await pauseScanning();
    const db = await openDb();
    await finishAuditSessionV2(db, sessionId);
    nav.navigate('SV-07', { sessionId });
  };

  const foundCount = snap.counts.found;
  const expectedCount = snap.expectedCount;
  const missingCount = snap.counts.missing;
  const notTaggedCount = snap.counts.notTagged;
  const unknownCount = snap.counts.unknown + snap.counts.weakUnknown;
  const misplacedCount = snap.counts.misplaced + snap.counts.weakMisplaced;
  const fromLostCount = snap.counts.fromLost;
  const totalReadsShown = Math.max(snap.totalReads, liveReadPulse);
  const progress = expectedCount > 0 ? foundCount / expectedCount : 0;

  const allUnknown = [...snap.unknown, ...snap.weakUnknown];
  const allMisplaced = [...snap.misplaced, ...snap.weakMisplaced];

  const rawListData: AuditItemRow[] = snap
    ? activeTab === 'found'
      ? snap.found
      : activeTab === 'missing'
        ? snap.missing
        : activeTab === 'not_tagged'
          ? snap.notTagged
          : activeTab === 'unknown'
            ? allUnknown
            : activeTab === 'misplaced'
              ? allMisplaced
              : snap.fromLost
    : [];

  // Sort Found, Misplaced, From lost, and Unknown by signal % descending (nearest at top!)
  const listData: AuditItemRow[] =
    activeTab === 'found' || activeTab === 'misplaced' || activeTab === 'from_lost' || activeTab === 'unknown'
      ? [...rawListData].sort((a, b) => signalPercent(b.rssi) - signalPercent(a.rssi))
      : rawListData;

  const rowVariant: ScanRowVariant =
    activeTab === 'found'
      ? 'found'
      : activeTab === 'missing'
        ? 'missing'
        : activeTab === 'not_tagged'
          ? 'not_tagged'
          : activeTab === 'unknown'
            ? 'unknown'
            : activeTab === 'misplaced'
              ? 'misplaced'
              : 'from_lost';

  const bulkConfig = (() => {
    if (!snap || !hasStarted) return null;
    if (activeTab === 'missing' && snap.missing.length > 0) {
      return {
        tone: 'red' as const,
        text: 'Confirm the ones you have checked. Missing assets become missing cases.',
        actionLabel: `Confirm all ${snap.pendingByTab.missing}`,
        disabled: snap.pendingByTab.missing === 0,
      };
    }
    if (activeTab === 'not_tagged' && snap.notTagged.length > 0) {
      return {
        tone: 'slate' as const,
        text: "No tag, so these can't be read. Each needs a decision before you submit.",
        actionLabel: 'Mark all not here',
        disabled: snap.pendingByTab.not_tagged === 0,
      };
    }
    if (activeTab === 'unknown' && allUnknown.length > 0) {
      return {
        tone: 'purple' as const,
        text: 'Tags read that belong to no asset. Tap one to assign it.',
        actionLabel: 'Ignore all',
        disabled: allUnknown.every((r) => !!r.decision),
      };
    }
    if (activeTab === 'misplaced' && allMisplaced.length > 0) {
      return {
        tone: 'amber' as const,
        text: 'Belongs to another location. Tap an item to move it here or retag it.',
        actionLabel: 'Flag all to return',
        disabled: allMisplaced.every((r) => !!r.decision),
      };
    }
    if (activeTab === 'from_lost' && snap.fromLost.length > 0) {
      return {
        tone: 'blue' as const,
        text: 'Marked missing earlier, now read here.',
        actionLabel: 'Mark all found here',
        disabled: snap.pendingByTab.from_lost === 0,
      };
    }
    return null;
  })();

  const handleFindNearestUnknown = useCallback(async () => {
    if (findingNearest) return;
    setFindingNearest(true);
    setReaderError(null);
    let snapState: Awaited<ReturnType<typeof reader.pauseForSheet>> | null = null;
    try {
      if (scanningRef.current) await pauseScanning();
      snapState = await reader.pauseForSheet();
      const res = await reader.readNearest({ powerDbm: 15, windowMs: 650, marginDb: 6 });
      const unknownEpcs = new Set(snap.unknown.map((u) => (u.epc ?? u.key).toUpperCase()));
      const matchedCandidate =
        res.candidates.find((c) => unknownEpcs.has(c.epc.toUpperCase())) ??
        (res.best && unknownEpcs.has(res.best.epc.toUpperCase()) ? res.best : null);
      if (!matchedCandidate) {
        setReaderError('No unknown tag detected nearby. Hold the handheld closer to the tag and try again.');
        return;
      }
      const epc = matchedCandidate.epc.toUpperCase();
      const pct = signalPercent(matchedCandidate.rssi);
      setNearestHit({ epc, pct });
      const idx = snap.unknown.findIndex((u) => (u.epc ?? u.key).toUpperCase() === epc);
      if (idx >= 0) {
        setTimeout(() => {
          listRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.3 });
        }, 80);
      }
      if (pct >= 100) {
        setLinkModal({ mode: 'tag-first', initialEpc: epc, initialNearestPct: pct });
      }
    } catch {
      setReaderError('Could not read nearest tag. Check scanner connection.');
    } finally {
      if (snapState) await reader.resumeFromSheet(snapState).catch(() => {});
      setFindingNearest(false);
    }
  }, [findingNearest, pauseScanning, snap.unknown]);

  const listHeader = (
    <View style={styles.listHeaderSection}>
      {bulkConfig ? (
        <BulkBar
          tone={bulkConfig.tone}
          text={bulkConfig.text}
          actionLabel={bulkConfig.actionLabel}
          disabled={bulkConfig.disabled}
          onAction={() => void handleBulkAction()}
        />
      ) : null}

      {activeTab === 'unknown' && allUnknown.length > 0 ? (
        <Pressable
          onPress={() => void handleFindNearestUnknown()}
          disabled={findingNearest}
          style={({ pressed }) => [
            styles.nearestBtn,
            findingNearest && { opacity: 0.6 },
            pressed && !findingNearest && { opacity: 0.85 },
          ]}
        >
          <AppText size={14} weight={800} color="#FFFFFF">
            {findingNearest
              ? 'Finding nearest tag…'
              : nearestHit
                ? `Find nearest tag · Last: …${nearestHit.epc.slice(-6)} (${nearestHit.pct}%)`
                : 'Find nearest unknown tag (hold close)'}
          </AppText>
        </Pressable>
      ) : null}

      <NewReadsPill count={pendingNewReads} onPress={() => setPendingNewReads(0)} />
    </View>
  );

  return (
    <ScreenFrame
      routeId="SV-03"
      frame="inner"
      title={`Audit · ${snap?.locationName ?? route.params?.locationName ?? 'Location'}`}
      sub={`${expectedCount.toLocaleString()} tagged expected`}
    >
      <View style={styles.root}>
        {/* Pinned compact progress + single-row tabs so switching tabs never resets scroll or hides Found */}
        <View style={styles.pinnedTop}>
          <ProgressStrip
            tone="green"
            compact
            progress={progress}
            state={scanning ? 'scanning' : hasStarted ? 'paused' : 'ready'}
            title={`${foundCount.toLocaleString()} of ${expectedCount.toLocaleString()} found`}
            subtitle={
              hasStarted || totalReadsShown > 0
                ? `${totalReadsShown.toLocaleString()} tags read · ${formatElapsed(elapsedSec)}`
                : 'Pull trigger or tap Start'
            }
            onRingPress={toggleScanning}
          />

          {readerError ? (
            <View style={{ backgroundColor: SV.redSoft, borderRadius: 10, padding: 8, borderWidth: 1, borderColor: SV.redBorder }}>
              <AppText size={12} weight={700} color={SV.redDark}>{readerError}</AppText>
            </View>
          ) : null}

          <TabGrid
            columns={3}
            layout="row"
            activeKey={activeTab}
            onSelect={(k) => {
              setActiveTab(k);
              setWeakExpanded(false);
            }}
            items={[
              { key: 'found', label: 'Found', count: foundCount, tone: 'green' },
              { key: 'missing', label: 'Missing', count: missingCount, tone: 'red', pendingDot: hasStarted && (snap?.pendingByTab.missing ?? 0) > 0 },
              { key: 'not_tagged', label: 'Not tagged', count: notTaggedCount, tone: 'slate', pendingDot: hasStarted && (snap?.pendingByTab.not_tagged ?? 0) > 0 },
              { key: 'unknown', label: 'Unknown', count: unknownCount, tone: 'purple', pendingDot: snap.pendingByTab.unknown > 0 },
              { key: 'misplaced', label: 'Misplaced', count: misplacedCount, tone: 'amber', pendingDot: snap.pendingByTab.misplaced > 0 },
              { key: 'from_lost', label: 'From lost', count: fromLostCount, tone: 'blue', pendingDot: (snap?.pendingByTab.from_lost ?? 0) > 0 },
            ]}
          />
        </View>

        <FlatList
          ref={listRef}
          data={listData}
          keyExtractor={(item) => item.key}
          contentContainerStyle={styles.listContent}
          onScrollToIndexFailed={() => {}}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={
            <View style={styles.emptyReady}>
              <AppText size={14} color={SV.muted} style={{ textAlign: 'center', lineHeight: 21 }}>
                {!hasStarted && activeTab === 'found'
                  ? 'Nothing read yet. Hold the trigger or tap Start,\nthen walk slowly past every shelf.'
                  : 'No items in this tab yet.'}
              </AppText>
            </View>
          }
          renderItem={({ item }) => {
            const itemEpc = (item.epc ?? item.key).toUpperCase();
            const isNearest = activeTab === 'unknown' && nearestHit?.epc === itemEpc;
            return (
              <View style={isNearest ? styles.nearestHighlight : undefined}>
                <ScanListRow
                  variant={rowVariant}
                  title={item.title}
                  subtitle={item.subtitle}
                  rssi={activeTab === 'found' || activeTab === 'unknown' || activeTab === 'misplaced' || activeTab === 'from_lost' ? item.rssi : undefined}
                  badge={isNearest ? `Nearest · ${nearestHit!.pct}%` : decisionLabel(item.decision)}
                  badgeTone={isNearest ? 'purple' : item.decision ? 'green' : undefined}
                  onPress={() => setSheetItem({ tab: activeTab, item })}
                />
              </View>
            );
          }}
          ListFooterComponent={
            <View style={{ gap: 8, marginTop: 6 }}>
              {/* Old replaced tags (never counted, §8.2) */}
              {activeTab === 'unknown' && (snap?.oldTags.length ?? 0) > 0
                ? snap!.oldTags.map((o) => (
                    <ScanListRow
                      key={o.epc}
                      variant="old_tag"
                      title={`Old tag of ${o.assetName}`}
                      subtitle={`${o.assetCode}${o.replaceReason ? ` · Replaced (${o.replaceReason})` : ''} · not counted`}
                    />
                  ))
                : null}
            </View>
          }
        />

        {/* Sticky footer */}
        <View style={[styles.footer, { paddingBottom: Math.max(12, insets.bottom + 4) }]}>
          <View style={{ flex: 1 }}>
            <AppText size={15} weight={800} color={!hasStarted ? SV.ink : (snap?.pending ?? 0) > 0 ? SV.redDark : SV.auditGreenDark}>
              {!hasStarted
                ? 'Not started'
                : (snap?.pending ?? 0) > 0
                  ? `${snap!.pending} to decide`
                  : 'All decided'}
            </AppText>
            <AppText size={12} color={SV.muted} style={{ marginTop: 1 }}>
              {!hasStarted
                ? `${expectedCount.toLocaleString()} tagged assets expected`
                : 'Decide now, or on the report'}
            </AppText>
          </View>
          <Pressable
            onPress={() => void handleFinish()}
            disabled={!hasStarted}
            style={({ pressed }) => [
              styles.finishBtn,
              !hasStarted && { backgroundColor: '#CBD5E1' },
              pressed && hasStarted && { opacity: 0.85 },
            ]}
          >
            <AppText size={16} weight={800} color="#FFFFFF">Finish audit</AppText>
          </Pressable>
        </View>

        {/* Per-tab row decision sheet (§8.3) */}
        <ActionSheet
          visible={!!sheetItem}
          onClose={() => setSheetItem(null)}
          title={sheetItem?.item.title}
          subtitle={sheetItem?.item.subtitle}
          footer={
            <Pressable onPress={() => setSheetItem(null)} style={{ alignItems: 'center', paddingVertical: 8 }}>
              <AppText size={16} weight={700} color={SV.inkSoft}>Cancel</AppText>
            </Pressable>
          }
        >
          {sheetItem?.tab === 'missing' ? (
            <>
              <SheetOptionButton title="Confirm missing" subtitle="Marks this asset missing in the report" variant="danger" onPress={() => void handleDecision('confirmed_missing')} />
              {sheetItem.item.epc ? (
                <SheetOptionButton
                  title="Find it"
                  subtitle="Open the signal finder to locate this tag"
                  variant="outline"
                  onPress={async () => {
                    const it = sheetItem.item;
                    setSheetItem(null);
                    if (scanningRef.current) { void reader.stopInventory().catch(() => {}); setScanning(false); }
                    void flushReads();
                    await reader.release(OWNER).catch(() => {});
                    nav.navigate('SC-08', {
                      assetId: it.assetId ?? undefined,
                      epc: it.epc,
                      name: it.title,
                      code: it.subtitle.split(' · ')[0] ?? undefined,
                      locateOnly: true,
                      auditSessionId: sessionId ?? undefined,
                      fromMissingAudit: true,
                    });
                  }}
                />
              ) : null}
            </>
          ) : null}

          {sheetItem?.tab === 'not_tagged' ? (
            <>
              <SheetOptionButton
                title="Assign a tag"
                subtitle="Stick a tag on it and link it now"
                variant="primary"
                onPress={() => {
                  const it = sheetItem.item;
                  setSheetItem(null);
                  setLinkModal({
                    mode: 'asset-first',
                    asset: { id: it.assetId ?? it.key, name: it.title, code: it.subtitle.split(' · ')[0] ?? '', subtitle: `${it.subtitle} · no tag` },
                  });
                }}
              />
              <SheetOptionButton title="Seen, no tag yet" subtitle="Checked by eye or by its QR or barcode label" variant="outline" onPress={() => void handleDecision('seen_no_tag')} />
              <SheetOptionButton title="Not here" subtitle="Counts as missing" variant="danger" onPress={() => void handleDecision('not_here')} />
            </>
          ) : null}

          {sheetItem?.tab === 'unknown' ? (
            <>
              <SheetOptionButton
                title="Assign to an asset"
                subtitle="Verify nearest % and pick the asset this tag is on"
                variant="purple"
                onPress={() => {
                  const epc = (sheetItem.item.epc ?? sheetItem.item.key).toUpperCase();
                  const pct = nearestHit?.epc === epc ? nearestHit.pct : null;
                  setSheetItem(null);
                  setLinkModal({ mode: 'tag-first', initialEpc: epc, initialNearestPct: pct });
                }}
              />
              <SheetOptionButton title="Ignore this tag" subtitle="Not an asset in this audit" variant="outline" onPress={() => void handleDecision('ignored')} />
            </>
          ) : null}

          {sheetItem?.tab === 'misplaced' ? (
            <>
              <SheetOptionButton
                title="Move here (Change location)"
                subtitle={`Update location to ${snap?.locationName ?? 'this location'}`}
                variant="primary"
                onPress={() => void handleDecision('department_changed')}
              />
              {sheetItem.item.epc ? (
                <SheetOptionButton
                  title="Retag to another asset"
                  subtitle="Wrongly tagged before? Link this tag to the right asset"
                  variant="purple"
                  onPress={() => {
                    const epc = sheetItem.item.epc!.toUpperCase();
                    setSheetItem(null);
                    setLinkModal({ mode: 'tag-first', initialEpc: epc });
                  }}
                />
              ) : null}
              <SheetOptionButton
                title="Flag to return"
                subtitle="Leave home location unchanged and flag for return"
                variant="outline"
                onPress={() => void handleDecision('flagged_to_return')}
              />
              {sheetItem.item.epc ? (
                <SheetOptionButton
                  title="Find signal"
                  subtitle="Locate this asset with the RFID signal meter"
                  variant="outline"
                  onPress={async () => {
                    const it = sheetItem.item;
                    setSheetItem(null);
                    if (scanningRef.current) { void reader.stopInventory().catch(() => {}); setScanning(false); }
                    await flushReads();
                    await reader.release(OWNER).catch(() => {});
                    nav.navigate('SC-08', {
                      assetId: it.assetId ?? undefined,
                      epc: it.epc,
                      name: it.title,
                      code: it.subtitle.split(' · ')[0] ?? undefined,
                      locateOnly: true,
                    });
                  }}
                />
              ) : null}
            </>
          ) : null}

          {sheetItem?.tab === 'from_lost' ? (
            <>
              <SheetOptionButton
                title="Mark found here"
                subtitle={`Closes the missing case · location becomes ${snap?.locationName ?? 'here'}`}
                variant="primary"
                onPress={() => void handleDecision('marked_found')}
              />
              <SheetOptionButton
                title="Mark misplaced"
                subtitle="Found, but it belongs somewhere else"
                variant="outline"
                onPress={() => void handleDecision('marked_misplaced')}
              />
            </>
          ) : null}

          {sheetItem?.tab === 'found' ? (
            <>
              <SheetOptionButton
                title="Change tag"
                subtitle="Replace a damaged or wrong tag on this asset"
                variant="outline"
                onPress={() => {
                  const it = sheetItem.item;
                  setSheetItem(null);
                  setLinkModal({
                    mode: 'change',
                    asset: { id: it.assetId ?? it.key, name: it.title, code: it.subtitle.split(' · ')[0] ?? '', currentEpc: it.epc },
                  });
                }}
              />
              <SheetOptionButton
                title="Find signal"
                subtitle="Locate this asset with the RFID signal meter"
                variant="outline"
                onPress={async () => {
                  const it = sheetItem.item;
                  setSheetItem(null);
                  if (it.epc) {
                    if (scanningRef.current) { void reader.stopInventory().catch(() => {}); setScanning(false); } void flushReads(); await reader.release(OWNER).catch(() => {});
                    nav.navigate('SC-08', {
                      assetId: it.assetId ?? undefined,
                      epc: it.epc,
                      name: it.title,
                      code: it.subtitle.split(' · ')[0] ?? undefined,
                      locateOnly: true,
                    });
                  }
                }}
              />
            </>
          ) : null}
        </ActionSheet>

        {/* SV-06 Link Tag Sheet (4 modes, §6 pause/resume + §8.4 in-audit linking) */}
        <LinkTagSheet
          visible={!!linkModal}
          onClose={() => {
            setLinkModal(null);
            setScanning(false);
            void refresh();
          }}
          mode={linkModal?.mode ?? 'asset-first'}
          asset={linkModal?.asset}
          initialEpc={linkModal?.initialEpc}
          initialNearestPct={linkModal?.initialNearestPct}
          nearbyTags={(snap?.unknown ?? []).map((u) => ({ epc: u.epc ?? u.key, subtitle: u.subtitle }))}
          locationPath={snap?.locationPath}
          sessionId={sessionId}
          onLinked={() => void refresh()}
          onLocate={async (epc) => {
            setLinkModal(null);
            if (scanningRef.current) { void reader.stopInventory().catch(() => {}); setScanning(false); } void flushReads(); await reader.release(OWNER).catch(() => {});
            nav.navigate('SC-08', { epc, name: epc, locateOnly: true });
          }}
        />
      </View>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: SV.bg },
  pinnedTop: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 6, gap: 6, backgroundColor: SV.bg, borderBottomWidth: 1, borderBottomColor: SV.border },
  listHeaderSection: { gap: 6, paddingBottom: 4 },
  listContent: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 20, gap: 6 },
  nearestBtn: {
    height: 44,
    borderRadius: 12,
    backgroundColor: SV.assignPurple,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  nearestHighlight: {
    borderRadius: 14,
    borderWidth: 2,
    borderColor: SV.assignPurple,
    overflow: 'hidden',
  },
  emptyReady: { alignItems: 'center', justifyContent: 'center', paddingVertical: 32, paddingHorizontal: 20 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.card,
    borderTopWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 12,
  },
  finishBtn: {
    backgroundColor: SV.auditGreen,
    paddingHorizontal: 22,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
