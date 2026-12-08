import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NavigationContainerRefWithCurrent } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { reader } from '../../reader';
import { useScannerPrefs } from '../../reader/settings';
import type { TagRead } from '../../reader/types';
import { lookupEpcsOnDemand, type TagLookupEntry } from '../../scan-v2/auditEngine';
import { LEVEL_COLOR, levelOf, signalPercent } from '../../ops/rules';
import { AppText } from '../../ui/AppText';
import { ProgressRing } from '../../ui/ProgressRing';
import { formatEpcShort, SV } from './index';

const OWNER = 'quick-trigger';

/** Screens that are pre-unlock or own the C72 physical trigger themselves. */
const EXCLUDED_ROUTES = new Set([
  'S-01', 'S-02', 'S-03', 'S-04', 'S-05', 'S-06', 'S-07', 'S-08',
  'SV-01', 'SV-02', 'SV-03', 'SV-04-METHOD', 'SV-04-ASSIGN', 'SV-04-SWEEP', 'SV-04-CODE-THEN-TAG', 'SV-04-QUEUE', 'SV-05', 'SV-DEV-READER',
  'SC-01', 'SC-02', 'SC-03', 'SC-04', 'SC-05', 'SC-06', 'SC-07', 'SC-08',
  'A-01', 'A-02', 'A-03', 'TA-01', 'TA-02', 'TA-03', 'TA-06',
  'MV-01', 'CO-01', 'CO-02',
  'F-02', 'TR-02', 'TR-03', 'SD-03', 'SD-05',
]);

type ScannedItem = {
  epc: string;
  rssi: number | null;
  pct: number;
  lastSeen: number;
  entry: TagLookupEntry | null;
};

type LocationTally = {
  locationId: string;
  locationName: string;
  locationPath: string;
  count: number;
};

export type QuickTriggerOverlayProps = {
  activeRoute: string | undefined;
  navRef: NavigationContainerRefWithCurrent<any>;
};

/**
 * Global ambient RFID trigger overlay: active anywhere after unlock except dedicated scan screens.
 * Pull the C72 trigger upon entering a room → shows a compact floating card with:
 *  - Nearest tag circular % ring + name
 *  - Dominant location count (e.g. "5 tags of Conference Room")
 *  - 1-tap "Start Audit" (with zero-lost-read handoff into SV-03) or "Assign"
 */
export function QuickTriggerOverlay({ activeRoute, navRef }: QuickTriggerOverlayProps) {
  const insets = useSafeAreaInsets();
  const token = useDevice((s) => s.token);
  const user = useDevice((s) => s.user);
  const workingBranch = useDevice((s) => s.workingBranch);

  const eligible = Boolean(token && user && workingBranch && activeRoute && !EXCLUDED_ROUTES.has(activeRoute));

  const [visible, setVisible] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [totalUnique, setTotalUnique] = useState(0);
  const [unknownCount, setUnknownCount] = useState(0);
  const [nearest, setNearest] = useState<ScannedItem | null>(null);
  const [topLocation, setTopLocation] = useState<LocationTally | null>(null);
  const [otherLocCount, setOtherLocCount] = useState(0);

  const visibleRef = useRef(false);
  const scanningRef = useRef(false);
  const itemsRef = useRef<Map<string, ScannedItem>>(new Map());
  const rawReadsRef = useRef<TagRead[]>([]);
  const lookupPendingRef = useRef<Set<string>>(new Set());
  const armedRef = useRef(false);

  const recomputeSummary = useCallback(() => {
    const items = [...itemsRef.current.values()];
    setTotalUnique(items.length);

    let best: ScannedItem | null = null;
    let unk = 0;
    const byLoc = new Map<string, LocationTally>();

    for (const it of items) {
      if (!best || it.pct > best.pct) best = it;
      if (it.entry?.locationId && it.entry.locationName) {
        const cur = byLoc.get(it.entry.locationId);
        if (cur) cur.count += 1;
        else {
          byLoc.set(it.entry.locationId, {
            locationId: it.entry.locationId,
            locationName: it.entry.locationName,
            locationPath: it.entry.locationPath ?? it.entry.locationId,
            count: 1,
          });
        }
      } else if (!it.entry) {
        unk += 1;
      }
    }

    const sortedLocs = [...byLoc.values()].sort((a, b) => b.count - a.count);
    setNearest(best);
    setUnknownCount(unk);
    setTopLocation(sortedLocs[0] ?? null);
    setOtherLocCount(Math.max(0, sortedLocs.length - 1));
  }, []);

  const stopScan = useCallback(async () => {
    if (!scanningRef.current) return;
    scanningRef.current = false;
    setScanning(false);
    await reader.stopInventory().catch(() => {});
  }, []);

  const dismiss = useCallback(async () => {
    await stopScan();
    visibleRef.current = false;
    itemsRef.current.clear();
    rawReadsRef.current = [];
    lookupPendingRef.current.clear();
    setVisible(false);
    setScanError(null);
    setTotalUnique(0);
    setUnknownCount(0);
    setNearest(null);
    setTopLocation(null);
    setOtherLocCount(0);
  }, [stopScan]);

  const startScan = useCallback(async () => {
    if (scanningRef.current || !armedRef.current) return;
    visibleRef.current = true;
    setVisible(true);
    setScanError(null);
    scanningRef.current = true;
    setScanning(true);
    try {
      const ok = await reader.claim(OWNER);
      if (!ok) {
        await reader.reconnect().catch(() => {});
        await reader.claim(OWNER);
      }
      const prefPower = useScannerPrefs.getState().powerDbm;
      if (prefPower) await reader.setPower(prefPower).catch(() => {});
      try {
        await reader.startInventory();
      } catch {
        await reader.reconnect().catch(() => {});
        await reader.claim(OWNER);
        await reader.startInventory();
      }
    } catch (e) {
      scanningRef.current = false;
      setScanning(false);
      setScanError(e instanceof Error ? e.message : 'Could not start RFID scan.');
    }
  }, []);

  // Arm/disarm the global trigger cleanly based on active route
  useEffect(() => {
    if (!eligible) {
      armedRef.current = false;
      if (scanningRef.current) {
        scanningRef.current = false;
        setScanning(false);
        void reader.stopInventory().catch(() => {});
      }
      setVisible(false);
      void reader.release(OWNER).catch(() => {});
      return;
    }

    let alive = true;
    void reader.claim(OWNER).then((ok) => {
      if (alive && ok) armedRef.current = true;
    });

    const offTrig = reader.onTrigger((e) => {
      if (!armedRef.current) return;
      const trigMode = useScannerPrefs.getState().triggerMode;
      if (e.pressed) {
        if (trigMode === 'toggle') {
          if (scanningRef.current) void stopScan();
          else void startScan();
        } else if (!scanningRef.current) {
          void startScan();
        }
      } else if (trigMode === 'hold' && scanningRef.current) {
        void stopScan();
      }
    });

    const offTags = reader.onTags((reads) => {
      if (!visibleRef.current || reads.length === 0) return;
      const now = Date.now();
      const brandNew: string[] = [];

      for (const r of reads) {
        const epc = r.epc.trim().toUpperCase();
        if (!epc) continue;
        rawReadsRef.current.push({ ...r, epc });
        const pct = signalPercent(r.rssi);
        const existing = itemsRef.current.get(epc);
        if (existing) {
          existing.rssi = r.rssi;
          existing.pct = pct;
          existing.lastSeen = now;
        } else {
          itemsRef.current.set(epc, { epc, rssi: r.rssi, pct, lastSeen: now, entry: null });
          if (!lookupPendingRef.current.has(epc)) {
            lookupPendingRef.current.add(epc);
            brandNew.push(epc);
          }
        }
      }

      recomputeSummary();

      if (brandNew.length > 0) {
        void openDb()
          .then((db) => lookupEpcsOnDemand(db, brandNew))
          .then((foundMap) => {
            for (const epc of brandNew) {
              lookupPendingRef.current.delete(epc);
              const it = itemsRef.current.get(epc);
              if (it) it.entry = foundMap.get(epc) ?? null;
            }
            recomputeSummary();
          })
          .catch(() => {
            for (const epc of brandNew) lookupPendingRef.current.delete(epc);
          });
      }
    });

    return () => {
      alive = false;
      armedRef.current = false;
      offTrig();
      offTags();
      if (scanningRef.current) {
        scanningRef.current = false;
        setScanning(false);
        void reader.stopInventory().catch(() => {});
      }
      void reader.release(OWNER).catch(() => {});
    };
  }, [eligible, startScan, stopScan, recomputeSummary]);

  const releaseAndNavigate = useCallback(
    async (routeName: string, params?: Record<string, unknown>) => {
      const handoffReads = [...rawReadsRef.current];
      armedRef.current = false;
      await dismiss();
      await reader.release(OWNER).catch(() => {});
      if (navRef.isReady()) {
        navRef.navigate(routeName, params ? { ...params, ...(routeName === 'SV-03' ? { initialReads: handoffReads } : {}) } : undefined);
      }
    },
    [dismiss, navRef],
  );

  const handleOpenAudit = useCallback(async () => {
    if (!topLocation) {
      await releaseAndNavigate('SV-02', { mode: 'audit' });
      return;
    }
    try {
      const db = await openDb();
      const cnt = (
        await db.all<{ total: number; tagged: number; not_tagged: number }>(
          `SELECT total, tagged, not_tagged FROM location_counts WHERE location_id = ? LIMIT 1`,
          [topLocation.locationId],
        )
      )[0];
      const task = (
        await db.all<{ id: string }>(
          `SELECT id FROM audit_tasks WHERE location_id = ? AND status IN ('not_started', 'in_progress', 'on_hold') LIMIT 1`,
          [topLocation.locationId],
        )
      )[0];
      await releaseAndNavigate('SV-03', {
        locationId: topLocation.locationId,
        locationName: topLocation.locationName,
        locationPath: topLocation.locationPath,
        expectedCount: Number(cnt?.tagged ?? 0),
        notTaggedCount: Number(cnt?.not_tagged ?? 0),
        taskId: task?.id ?? null,
        chosenBy: 'location_tag_scan',
      });
    } catch {
      await releaseAndNavigate('SV-03', {
        locationId: topLocation.locationId,
        locationName: topLocation.locationName,
        locationPath: topLocation.locationPath,
        chosenBy: 'location_tag_scan',
      });
    }
  }, [topLocation, releaseAndNavigate]);

  const handleOpenAssign = useCallback(async () => {
    if (!topLocation) {
      await releaseAndNavigate('SV-02', { mode: 'assign' });
      return;
    }
    await releaseAndNavigate('SV-04-ASSIGN', {
      locationId: topLocation.locationId,
      locationName: topLocation.locationName,
      locationPath: topLocation.locationPath,
    });
  }, [topLocation, releaseAndNavigate]);

  const handleOpenNearest = useCallback(async () => {
    if (!nearest) return;
    if (nearest.entry?.assetId) {
      await releaseAndNavigate('I-08', { id: nearest.entry.assetId });
    } else {
      await releaseAndNavigate('SV-05');
    }
  }, [nearest, releaseAndNavigate]);

  if (!visible) return null;

  const nearestPct = nearest?.pct ?? 0;
  const nearestLevel = levelOf(nearestPct);

  return (
    <View style={[styles.wrap, { top: Math.max(10, insets.top + 8) }]} pointerEvents="box-none">
      <View style={styles.card}>
        {/* Header row: status + close */}
        <View style={styles.headerRow}>
          <View style={styles.statusPill}>
            <View style={[styles.dot, { backgroundColor: scanning ? SV.auditGreen : SV.amber }]} />
            <AppText size={12} weight={800} color={SV.ink}>
              {scanning ? `Scanning · ${totalUnique} ${totalUnique === 1 ? 'tag' : 'tags'}` : `${totalUnique} ${totalUnique === 1 ? 'tag' : 'tags'} read`}
            </AppText>
          </View>
          <Pressable
            onPress={() => void dismiss()}
            hitSlop={10}
            style={styles.closeBtn}
            accessibilityRole="button"
            accessibilityLabel="Close quick scan"
          >
            <AppText size={15} weight={800} color={SV.muted}>✕</AppText>
          </Pressable>
        </View>

        {/* Nearest tag circular % + info */}
        {scanError ? (
          <AppText size={12} weight={700} color={SV.redDark}>{scanError}</AppText>
        ) : null}
        {nearest ? (
          <Pressable onPress={() => void handleOpenNearest()} style={styles.nearestRow}>
            <ProgressRing fraction={nearestPct / 100} size={56} stroke={6} color={LEVEL_COLOR[nearestLevel]}>
              <AppText size={14} weight={800} color={LEVEL_COLOR[nearestLevel]}>{nearestPct}%</AppText>
            </ProgressRing>
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText size={11} weight={800} color={SV.muted}>NEAREST TAG</AppText>
              <AppText size={15} weight={800} color={SV.ink} numberOfLines={1}>
                {nearest.entry ? nearest.entry.assetName : `Unknown · ${formatEpcShort(nearest.epc)}`}
              </AppText>
              <AppText size={12} color={SV.muted} numberOfLines={1}>
                {nearest.entry
                  ? `${nearest.entry.assetCode}${nearest.entry.locationName ? ` · ${nearest.entry.locationName}` : ''}`
                  : 'Not assigned to any asset'}
              </AppText>
            </View>
            <AppText size={18} color={SV.mutedLight}>›</AppText>
          </Pressable>
        ) : (
          <AppText size={13} color={SV.muted}>Hold trigger near tags…</AppText>
        )}

        {/* Smart location prompt */}
        {topLocation ? (
          <View style={styles.promptBox}>
            <AppText size={13} weight={800} color={SV.ink}>
              {topLocation.count} {topLocation.count === 1 ? 'tag' : 'tags'} of {topLocation.locationName}
              {unknownCount > 0 ? ` · ${unknownCount} unknown` : ''}
              {otherLocCount > 0 ? ` · +${otherLocCount} other` : ''}
            </AppText>
            <AppText size={12} color={SV.muted}>
              Do you want to open Audit for {topLocation.locationName}?
            </AppText>
            <View style={styles.btnRow}>
              <Pressable
                onPress={() => void handleOpenAudit()}
                style={({ pressed }) => [styles.primaryBtn, pressed && { opacity: 0.85 }]}
              >
                <AppText size={14} weight={800} color="#FFFFFF">Yes, start Audit</AppText>
              </Pressable>
              <Pressable
                onPress={() => void handleOpenAssign()}
                style={({ pressed }) => [styles.secondaryBtn, pressed && { opacity: 0.85 }]}
              >
                <AppText size={13} weight={800} color={SV.assignPurple}>Assign</AppText>
              </Pressable>
            </View>
          </View>
        ) : unknownCount > 0 ? (
          <View style={styles.promptBox}>
            <AppText size={13} weight={800} color={SV.ink}>
              {unknownCount} unknown {unknownCount === 1 ? 'tag' : 'tags'} read
            </AppText>
            <View style={styles.btnRow}>
              <Pressable
                onPress={() => void releaseAndNavigate('SV-02', { mode: 'audit' })}
                style={({ pressed }) => [styles.primaryBtn, pressed && { opacity: 0.85 }]}
              >
                <AppText size={14} weight={800} color="#FFFFFF">Audit a location</AppText>
              </Pressable>
              <Pressable
                onPress={() => void releaseAndNavigate('SV-02', { mode: 'assign' })}
                style={({ pressed }) => [styles.secondaryBtn, pressed && { opacity: 0.85 }]}
              >
                <AppText size={13} weight={800} color={SV.assignPurple}>Assign tags</AppText>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 12,
    right: 12,
    zIndex: 999,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 12,
    gap: 10,
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.18,
    shadowRadius: 14,
    elevation: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  nearestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 8,
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  promptBox: {
    gap: 6,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  btnRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  primaryBtn: {
    flex: 1.4,
    height: 40,
    borderRadius: 10,
    backgroundColor: SV.auditGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtn: {
    flex: 0.8,
    height: 40,
    borderRadius: 10,
    backgroundColor: SV.assignPurpleSoft,
    borderWidth: 1,
    borderColor: SV.assignPurpleBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
