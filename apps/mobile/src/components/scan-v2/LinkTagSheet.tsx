import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { openDb } from '../../data/db/open';
import { reader } from '../../reader';
import type { InventorySnapshot } from '../../reader/types';
import { matchImagerCode } from '../../reader/imagerMatch';
import {
  checkBeforeLink,
  executeTagLinkV2,
  searchAssetsForLink,
  type LinkableAsset,
  type LinkCheckResult,
  type ReplaceReason,
} from '../../scan-v2/linkChecks';
import { ActionSheet, formatEpcGrouped, formatEpcShort, SV } from './index';
import { SignalBoard } from '../../ops/finder';
import { LEVEL_COLOR, LEVEL_WORD, levelOf, signalPercent } from '../../ops/rules';

export type LinkSheetMode = 'asset-first' | 'tag-first' | 'change';

export type LinkTagSheetProps = {
  visible: boolean;
  onClose: () => void;
  mode: LinkSheetMode;
  /** Required for asset-first and change modes. */
  asset?: {
    id: string;
    name: string;
    code: string;
    subtitle?: string;
    currentEpc?: string | null;
  };
  /** Required for tag-first mode. */
  initialEpc?: string;
  /** Optional initial nearest-tag signal % (0-100) from a Find Nearest scan. */
  initialNearestPct?: number | null;
  /** Optional list of already-read unknown tags shown under "OR PICK A TAG ALREADY READ". */
  nearbyTags?: Array<{ epc: string; subtitle: string }>;
  /** Location path used to prioritize untagged assets in tag-first mode. */
  locationPath?: string | null;
  /** Audit session id when opened from SV-03. */
  sessionId?: string | null;
  /** Called when a link / replace / move succeeds. */
  onLinked?: (result: { assetId: string; epc: string; clientId: string }) => void;
  /** Optional "Next untagged asset" handler shown on the Done step. */
  onNextUntagged?: () => void;
  /** Optional Locate button callback (e.g. navigate to SC-08). */
  onLocate?: (epc: string) => void;
};

type CandidateTag = {
  epc: string;
  labelCode?: string;
  source: 'rfid' | 'label_code';
  clear: boolean;
  confidenceLabel: string;
};

const REASONS: Array<{ key: ReplaceReason; label: string }> = [
  { key: 'damaged', label: 'Damaged' },
  { key: 'lost', label: 'Fell off or lost' },
  { key: 'wrong_tag', label: 'Wrong tag' },
  { key: 'other', label: 'Other' },
];

/**
 * SV-06: Unified Link Tag Bottom Sheet with all 4 modes (Asset-first, Tag-first, Change tag, Blocked)
 * matching SV06-Link-*.png screenshots and §6/§9 rules.
 */
export function LinkTagSheet({
  visible,
  onClose,
  mode,
  asset,
  initialEpc,
  initialNearestPct,
  nearbyTags = [],
  locationPath,
  sessionId,
  onLinked,
  onNextUntagged,
  onLocate,
}: LinkTagSheetProps) {
  const [effectiveMode, setEffectiveMode] = useState<LinkSheetMode | 'blocked' | 'done'>(mode);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [candidate, setCandidate] = useState<CandidateTag | null>(
    initialEpc
      ? { epc: initialEpc.toUpperCase(), source: 'rfid', clear: true, confidenceLabel: 'Read near you · not assigned to any asset' }
      : null,
  );
  const [blockedInfo, setBlockedInfo] = useState<Extract<LinkCheckResult, { status: 'blocked_on_other' }> | null>(null);
  const [confirmMove, setConfirmMove] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Tag-first asset picker state
  const [assetQuery, setAssetQuery] = useState('');
  const [untaggedList, setUntaggedList] = useState<LinkableAsset[]>([]);
  const [taggedList, setTaggedList] = useState<LinkableAsset[]>([]);
  const [pickedAsset, setPickedAsset] = useState<LinkableAsset | null>(null);

  // Change tag state
  const [reason, setReason] = useState<ReplaceReason>('damaged');
  const [doneSummary, setDoneSummary] = useState<{ assetName: string; epc: string } | null>(null);

  // Live Verify % meter state (low-power close-range check to confirm nearest tag before assigning)
  const [verifying, setVerifying] = useState(false);
  const [verifyPct, setVerifyPct] = useState<number | null>(initialNearestPct ?? null);
  const [verifyDbm, setVerifyDbm] = useState<number | null>(null);
  const [nextClosestPct, setNextClosestPct] = useState<number | null>(null);
  const verifyBoardRef = useRef(new SignalBoard());
  const verifyUnsubRef = useRef<(() => void) | null>(null);
  const verifyTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const verifyOtherRef = useRef<Map<string, { pct: number; at: number }>>(new Map());
  const verifyingRef = useRef(false);
  const claimedBySheetRef = useRef(false);

  const snapshotRef = useRef<InventorySnapshot | null>(null);

  const ensureClaimed = useCallback(async () => {
    const ok = await reader.claim('SV-06-LINK');
    if (ok) claimedBySheetRef.current = true;
  }, []);

  const stopVerify = useCallback(async () => {
    const wasVerifying = verifyingRef.current;
    verifyingRef.current = false;
    verifyUnsubRef.current?.();
    verifyUnsubRef.current = null;
    if (verifyTimerRef.current) {
      clearInterval(verifyTimerRef.current);
      verifyTimerRef.current = null;
    }
    setVerifying(false);
    if (wasVerifying) {
      await reader.stopInventory().catch(() => {});
    }
  }, []);

  const startVerify = useCallback(
    async (targetEpc: string) => {
      if (!targetEpc) return;
      await stopVerify();
      setErrorMsg(null);
      const target = targetEpc.toUpperCase();
      verifyBoardRef.current = new SignalBoard();
      verifyOtherRef.current.clear();
      verifyingRef.current = true;
      setVerifying(true);
      try {
        await ensureClaimed();
        await reader.setPower(18).catch(() => {});
        verifyUnsubRef.current = reader.onTags((reads) => {
          const now = Date.now();
          for (const r of reads) {
            const epc = r.epc.trim().toUpperCase();
            if (!epc) continue;
            if (epc === target) {
              verifyBoardRef.current.read(epc, r.rssi, now);
              if (r.rssi !== null) setVerifyDbm(Math.round(r.rssi));
            } else if (r.rssi !== null) {
              verifyOtherRef.current.set(epc, { pct: signalPercent(r.rssi), at: now });
            }
          }
        });
        try {
          await reader.startInventory();
        } catch {
          await reader.reconnect?.().catch(() => {});
          await ensureClaimed();
          await reader.setPower(18).catch(() => {});
          await reader.startInventory();
        }
        verifyTimerRef.current = setInterval(() => {
          const now = Date.now();
          const p = verifyBoardRef.current.percent(target, now);
          setVerifyPct(p);
          let bestOther = 0;
          for (const [k, v] of verifyOtherRef.current) {
            if (now - v.at > 2000) verifyOtherRef.current.delete(k);
            else if (v.pct > bestOther) bestOther = v.pct;
          }
          setNextClosestPct(bestOther > 0 ? bestOther : null);
        }, 200);
      } catch (e) {
        setErrorMsg(e instanceof Error ? e.message : 'Could not start signal verify.');
        await stopVerify();
      }
    },
    [ensureClaimed, stopVerify],
  );

  // Reset internal state whenever sheet opens
  useEffect(() => {
    if (!visible) return;
    setEffectiveMode(mode);
    setBlockedInfo(null);
    setConfirmMove(false);
    setErrorMsg(null);
    setDoneSummary(null);
    setPickedAsset(null);
    setAssetQuery('');
    setReason('damaged');
    setVerifyPct(initialNearestPct ?? null);
    setVerifyDbm(null);
    setNextClosestPct(null);
    setCandidate(
      initialEpc
        ? { epc: initialEpc.toUpperCase(), source: 'rfid', clear: true, confidenceLabel: 'Read near you · not assigned to any asset' }
        : null,
    );
  }, [visible, mode, initialEpc, initialNearestPct, asset?.id]);

  // §6: Pause continuous inventory when opening link sheet, restore power on close
  useEffect(() => {
    if (!visible) return;
    let active = true;
    void reader.pauseForSheet().then((snap) => {
      if (active) snapshotRef.current = snap;
    });
    return () => {
      active = false;
      void stopVerify().then(() => {
        const snap = snapshotRef.current;
        snapshotRef.current = null;
        if (snap) void reader.resumeFromSheet(snap);
        if (claimedBySheetRef.current) {
          claimedBySheetRef.current = false;
          void reader.release('SV-06-LINK').catch(() => {});
        }
      });
    };
  }, [visible, stopVerify]);

  // Load candidate assets for tag-first mode
  useEffect(() => {
    if (!visible || effectiveMode !== 'tag-first') return;
    let alive = true;
    void (async () => {
      const db = await openDb();
      const res = await searchAssetsForLink(db, { locationPath, query: assetQuery });
      if (!alive) return;
      setUntaggedList(res.untagged);
      setTaggedList(res.tagged);
    })();
    return () => { alive = false; };
  }, [visible, effectiveMode, locationPath, assetQuery]);

  const evaluateCandidate = useCallback(
    async (tag: CandidateTag, targetAssetId?: string) => {
      setCandidate(tag);
      setErrorMsg(null);
      if (!targetAssetId) return;
      const db = await openDb();
      const check = await checkBeforeLink(db, {
        assetId: targetAssetId,
        epc: tag.epc,
        allowReplace: effectiveMode === 'change',
      });
      if (check.status === 'blocked_on_other') {
        setBlockedInfo(check);
        setConfirmMove(false);
        setEffectiveMode('blocked');
      } else if (check.status === 'already_same') {
        setErrorMsg('This tag is already linked to this asset.');
      } else if (check.status === 'old_replaced_tag') {
        setErrorMsg(`Warning: this is an old replaced tag (previously on ${check.prevAssetName}).`);
      }
    },
    [effectiveMode],
  );

  const handleReadNearest = useCallback(async () => {
    if (reading) return;
    setReading(true);
    setErrorMsg(null);
    try {
      await ensureClaimed();
      await reader.setTriggerMode('rfid-nearest');
      const res = await reader.readNearest({ powerDbm: 15, windowMs: 650, marginDb: 6 });
      if (!res.best) {
        setErrorMsg('No tag read nearby. Hold the handheld closer and try again.');
        return;
      }
      setVerifyPct(signalPercent(res.best.rssi));
      setVerifyDbm(res.best.rssi !== null ? Math.round(res.best.rssi) : null);
      await evaluateCandidate(
        {
          epc: res.best.epc.toUpperCase(),
          source: 'rfid',
          clear: res.clear,
          confidenceLabel: res.clear
            ? 'Much stronger than any other tag nearby'
            : `${res.candidates.length} tags read close together · verify the last 6 digits`,
        },
        asset?.id ?? pickedAsset?.id,
      );
    } catch {
      setErrorMsg('Could not read tag. Check scanner connection.');
    } finally {
      setReading(false);
    }
  }, [reading, ensureClaimed, evaluateCandidate, asset?.id, pickedAsset?.id]);

  const handleScanLabelCode = useCallback(async () => {
    if (reading) return;
    setReading(true);
    setErrorMsg(null);
    try {
      await reader.setTriggerMode('imager');
      const res = await reader.scanImager(8000);
      if (!res) {
        setErrorMsg('No QR or barcode read. Point at the tag label and try again.');
        return;
      }
      const db = await openDb();
      const match = await matchImagerCode(db, res.value);
      const epc =
        match.kind === 'tag_label' || match.kind === 'tag_epc' || match.kind === 'old_tag' || match.kind === 'print_label' || match.kind === 'unassigned_epc'
          ? match.epc
          : res.value.trim().toUpperCase();
      await evaluateCandidate(
        {
          epc,
          labelCode: res.value,
          source: 'label_code',
          clear: true,
          confidenceLabel: "Exact match from the label's own code",
        },
        asset?.id ?? pickedAsset?.id,
      );
    } finally {
      setReading(false);
      await reader.setTriggerMode('rfid-nearest');
    }
  }, [reading, evaluateCandidate, asset?.id, pickedAsset?.id]);

  // Physical trigger inside LinkTagSheet:
  // - asset-first / change: triggers readNearest
  // - tag-first with candidate: holds live Verify % meter
  useEffect(() => {
    if (!visible) return;
    const unsub = reader.onTrigger((e) => {
      if (effectiveMode === 'tag-first' && candidate) {
        if (e.pressed && !verifying) void startVerify(candidate.epc);
        else if (!e.pressed && verifying) void stopVerify();
      } else if (e.pressed && (effectiveMode === 'asset-first' || effectiveMode === 'change') && !reading) {
        void handleReadNearest();
      }
    });
    return unsub;
  }, [visible, effectiveMode, candidate, verifying, reading, handleReadNearest, startVerify, stopVerify]);

  const commitLink = async (opts: { targetId: string; targetName: string; replaceReason?: ReplaceReason; moveFromAssetId?: string }) => {
    if (!candidate || saving) return;
    if (verifying) await stopVerify();
    setSaving(true);
    try {
      const db = await openDb();
      const { clientId } = await executeTagLinkV2(db, {
        assetId: opts.targetId,
        epc: candidate.epc,
        labelCode: candidate.labelCode,
        method: candidate.source === 'label_code' ? 'label_code_scan' : 'scan_to_bind',
        source: candidate.source,
        sessionId,
        replaceReason: opts.replaceReason,
        moveFromAssetId: opts.moveFromAssetId,
      });
      onLinked?.({ assetId: opts.targetId, epc: candidate.epc, clientId });
      setDoneSummary({ assetName: opts.targetName, epc: candidate.epc });
      setEffectiveMode('done');
    } finally {
      setSaving(false);
    }
  };

  const targetAssetName = asset?.name ?? pickedAsset?.name ?? 'Asset';
  const targetAssetCode = asset?.code ?? pickedAsset?.assetCode ?? '';
  const targetCurrentEpc = asset?.currentEpc ?? pickedAsset?.currentEpc ?? null;

  const sheetTitle =
    effectiveMode === 'done'
      ? 'Tag linked'
      : effectiveMode === 'blocked'
        ? 'This tag is already on another asset'
        : effectiveMode === 'change'
          ? `Change tag on ${targetAssetName}`
          : effectiveMode === 'tag-first'
            ? `Assign tag ${candidate ? formatEpcShort(candidate.epc) : ''}`
            : `Assign a tag to ${targetAssetName}`;

  const sheetSubtitle =
    effectiveMode === 'done'
      ? `${doneSummary?.assetName ?? ''} · ${doneSummary ? formatEpcShort(doneSummary.epc) : ''}`
      : effectiveMode === 'blocked'
        ? `While assigning a tag to ${targetAssetName}`
        : effectiveMode === 'change'
          ? `${targetAssetCode}${targetCurrentEpc ? ` · current tag ${formatEpcShort(targetCurrentEpc)}` : ''}`
          : effectiveMode === 'tag-first'
            ? 'Read near you · not assigned to any asset'
            : asset?.subtitle ?? `${targetAssetCode} · no tag`;

  const badgeIcon =
    effectiveMode === 'blocked' ? (
      <AppText size={20} weight={800} color={SV.red}>⚠</AppText>
    ) : effectiveMode === 'done' ? (
      <AppText size={20} weight={800} color={SV.auditGreen}>✓</AppText>
    ) : (
      <Icon name="tag" size={22} color={effectiveMode === 'change' ? SV.amberDark : SV.assignPurple} />
    );

  // Pinned footer per mode (§9/§10)
  const renderFooter = () => {
    if (effectiveMode === 'done') {
      return (
        <View style={styles.btnRow}>
          <Pressable onPress={onClose} style={[styles.halfBtn, styles.outlineBtn]}>
            <AppText size={15} weight={800} color={SV.ink}>Close</AppText>
          </Pressable>
          {onNextUntagged ? (
            <Pressable
              onPress={() => { onClose(); onNextUntagged(); }}
              style={[styles.halfBtn, { backgroundColor: SV.assignPurple }]}
            >
              <AppText size={15} weight={800} color="#FFFFFF">Next untagged asset</AppText>
            </Pressable>
          ) : null}
        </View>
      );
    }

    if (effectiveMode === 'blocked' && blockedInfo) {
      if (confirmMove) {
        return (
          <View style={{ gap: 8 }}>
            <AppText size={13} weight={700} color={SV.redDark} style={{ textAlign: 'center' }}>
              Confirm: remove {formatEpcShort(blockedInfo.epc)} from {blockedInfo.otherAssetName} and move it to {targetAssetName}?
            </AppText>
            <View style={styles.btnRow}>
              <Pressable onPress={() => setConfirmMove(false)} style={[styles.halfBtn, styles.outlineBtn]}>
                <AppText size={15} weight={800} color={SV.ink}>Cancel</AppText>
              </Pressable>
              <Pressable
                disabled={saving}
                onPress={() =>
                  void commitLink({
                    targetId: asset?.id ?? pickedAsset?.id ?? '',
                    targetName: targetAssetName,
                    moveFromAssetId: blockedInfo.otherAssetId,
                  })
                }
                style={[styles.halfBtn, { backgroundColor: SV.red }]}
              >
                <AppText size={15} weight={800} color="#FFFFFF">Confirm move</AppText>
              </Pressable>
            </View>
          </View>
        );
      }
      return (
        <View style={styles.btnRow}>
          <Pressable onPress={() => setConfirmMove(true)} style={[styles.halfBtn, styles.dangerOutlineBtn]}>
            <AppText size={15} weight={800} color={SV.redDark}>Move tag here</AppText>
          </Pressable>
          <Pressable
            onPress={() => {
              setBlockedInfo(null);
              setCandidate(null);
              setEffectiveMode(mode);
            }}
            style={[styles.halfBtn, { backgroundColor: SV.assignPurple }]}
          >
            <AppText size={15} weight={800} color="#FFFFFF">Use another tag</AppText>
          </Pressable>
        </View>
      );
    }

    if (effectiveMode === 'change') {
      return (
        <View style={styles.btnRow}>
          <Pressable onPress={onClose} style={[styles.halfBtn, styles.outlineBtn]}>
            <AppText size={15} weight={800} color={SV.ink}>Cancel</AppText>
          </Pressable>
          <Pressable
            disabled={!candidate || saving}
            onPress={() =>
              void commitLink({
                targetId: asset?.id ?? pickedAsset?.id ?? '',
                targetName: targetAssetName,
                replaceReason: reason,
              })
            }
            style={[styles.halfBtn, { backgroundColor: SV.amber }, (!candidate || saving) && { opacity: 0.45 }]}
          >
            <AppText size={15} weight={800} color="#FFFFFF">Replace tag</AppText>
          </Pressable>
        </View>
      );
    }

    if (effectiveMode === 'tag-first') {
      const needsReplace = !!(pickedAsset && (pickedAsset.tagState === 'tagged' || pickedAsset.currentEpc));
      return (
        <View style={styles.btnRow}>
          <Pressable onPress={onClose} style={[styles.halfBtn, styles.outlineBtn]}>
            <AppText size={15} weight={800} color={SV.ink}>Cancel</AppText>
          </Pressable>
          <Pressable
            disabled={!pickedAsset || !candidate || saving}
            onPress={() => {
              if (!pickedAsset) return;
              if (needsReplace) {
                setEffectiveMode('change');
              } else {
                void commitLink({ targetId: pickedAsset.id, targetName: pickedAsset.name });
              }
            }}
            style={[
              styles.halfBtn,
              { backgroundColor: needsReplace ? SV.amber : SV.assignPurple },
              (!pickedAsset || !candidate || saving) && { opacity: 0.45 },
            ]}
          >
            <AppText size={14} weight={800} color="#FFFFFF" numberOfLines={1}>
              {pickedAsset ? (needsReplace ? `Replace on ${pickedAsset.name}` : `Assign to ${pickedAsset.name}`) : 'Choose an asset'}
            </AppText>
          </Pressable>
        </View>
      );
    }

    // Asset-first: before reading vs after reading
    if (!candidate) {
      return (
        <View style={styles.btnRow}>
          <Pressable onPress={onClose} style={[styles.halfBtn, styles.outlineBtn]}>
            <AppText size={15} weight={800} color={SV.ink}>Cancel</AppText>
          </Pressable>
          <Pressable
            disabled={reading}
            onPress={() => void handleReadNearest()}
            style={[styles.halfBtn, { backgroundColor: SV.triggerYellow }]}
          >
            {reading ? <ActivityIndicator size="small" color={SV.ink} /> : <AppText size={15} weight={800} color={SV.ink}>Pull the trigger</AppText>}
          </Pressable>
        </View>
      );
    }

    return (
      <View style={styles.btnRow}>
        <Pressable onPress={() => void handleReadNearest()} style={[styles.halfBtn, styles.outlineBtn]}>
          <AppText size={15} weight={800} color={SV.ink}>Read again</AppText>
        </Pressable>
        <Pressable
          disabled={saving}
          onPress={() =>
            void commitLink({
              targetId: asset?.id ?? '',
              targetName: targetAssetName,
            })
          }
          style={[styles.halfBtn, { backgroundColor: SV.assignPurple }]}
        >
          <AppText size={15} weight={800} color="#FFFFFF">Assign tag {formatEpcShort(candidate.epc)}</AppText>
        </Pressable>
      </View>
    );
  };

  return (
    <ActionSheet
      visible={visible}
      onClose={onClose}
      title={sheetTitle}
      subtitle={sheetSubtitle}
      headerBadge={badgeIcon}
      footer={renderFooter()}
    >
      {errorMsg ? (
        <View style={styles.errorBanner}>
          <AppText size={13} weight={700} color={SV.redDark}>{errorMsg}</AppText>
        </View>
      ) : null}

      {/* DONE STATE */}
      {effectiveMode === 'done' && doneSummary ? (
        <View style={styles.greenCard}>
          <AppText size={15} weight={800} color={SV.auditGreenDark}>
            ✓ {formatEpcShort(doneSummary.epc)} is now linked to {doneSummary.assetName}
          </AppText>
          <AppText size={13} color={SV.muted} style={{ marginTop: 4 }}>
            Saved locally and queued to sync.
          </AppText>
        </View>
      ) : null}

      {/* BLOCKED STATE (SV06-Link-Blocked.png) */}
      {effectiveMode === 'blocked' && blockedInfo ? (
        <>
          <View style={styles.redCard}>
            <View style={styles.tagHeaderRow}>
              <View style={{ flex: 1 }}>
                <AppText size={11} weight={800} color={SV.muted}>TAG READ</AppText>
                <AppText size={24} weight={800} color={SV.ink}>{formatEpcShort(blockedInfo.epc)}</AppText>
                <AppText size={12} color={SV.muted}>{formatEpcGrouped(blockedInfo.epc)}</AppText>
              </View>
              {onLocate ? (
                <Pressable onPress={() => onLocate(blockedInfo.epc)} style={styles.locateBtn}>
                  <AppText size={13} weight={800} color={SV.assignPurple}>Locate</AppText>
                </Pressable>
              ) : null}
            </View>
            <AppText size={13} weight={800} color={SV.redDark} style={{ marginTop: 8 }}>
              Belongs to {blockedInfo.otherAssetName} · {blockedInfo.otherAssetCode}
              {blockedInfo.otherLocationName ? ` · ${blockedInfo.otherLocationName}` : ''}
            </AppText>
          </View>
          <View style={styles.neutralCard}>
            <AppText size={14} weight={800} color={SV.ink}>Most likely the wrong label</AppText>
            <AppText size={13} color={SV.muted} style={{ marginTop: 3, lineHeight: 18 }}>
              Labels stuck on nearby assets can be read first. Use another tag, or move this tag only if it was stuck on the wrong asset.
            </AppText>
          </View>
        </>
      ) : null}

      {/* ASSET-FIRST: READ STEP (SV06-Link-AssetFirst-Read.png) */}
      {(effectiveMode === 'asset-first' || effectiveMode === 'change') && !candidate ? (
        <>
          <View style={styles.neutralCard}>
            <AppText size={15} weight={800} color={SV.ink}>Hold the handheld close to the new tag and pull the trigger</AppText>
            <AppText size={13} color={SV.muted} style={{ marginTop: 3 }}>
              Short range: only the nearest tag is read.
            </AppText>
          </View>
          <Pressable
            onPress={() => void handleScanLabelCode()}
            disabled={reading}
            style={({ pressed }) => [styles.qrOutlineBtn, pressed && { opacity: 0.82 }]}
          >
            <AppText size={14} weight={800} color={SV.assignPurple}>
              Or scan the QR or barcode printed on the tag
            </AppText>
          </Pressable>
          <AppText size={12} color={SV.muted} style={{ textAlign: 'center' }}>
            The tag’s own code is an exact match: a neighbour’s tag can’t be picked up.
          </AppText>
        </>
      ) : null}

      {/* ASSET-FIRST / CHANGE: RESULT CARD (SV06-Link-AssetFirst.png / SV06-Link-ChangeTag.png) */}
      {(effectiveMode === 'asset-first' || effectiveMode === 'change') && candidate ? (
        <View style={[styles.greenCard, !candidate.clear && { backgroundColor: SV.amberSoft, borderColor: SV.amberBorder }]}>
          <View style={styles.tagHeaderRow}>
            <View style={{ flex: 1 }}>
              <AppText size={11} weight={800} color={candidate.clear ? SV.auditGreenDark : SV.amberDark}>
                {effectiveMode === 'change' ? 'NEW TAG' : 'TAG'} · {candidate.source === 'label_code' ? 'FROM ITS QR CODE' : 'NEAREST'}
              </AppText>
              <AppText size={24} weight={800} color={SV.ink}>{formatEpcShort(candidate.epc)}</AppText>
              <AppText size={12} color={SV.muted}>{formatEpcGrouped(candidate.epc)}</AppText>
            </View>
            <Pressable
              onPress={() => (verifying ? void stopVerify() : void startVerify(candidate.epc))}
              style={[
                styles.locateBtn,
                verifying && { backgroundColor: SV.auditGreen, borderColor: SV.auditGreen },
              ]}
            >
              <AppText size={13} weight={800} color={verifying ? '#FFFFFF' : SV.assignPurple}>
                {verifying ? 'Stop %' : 'Verify %'}
              </AppText>
            </Pressable>
          </View>
          <AppText size={13} weight={700} color={candidate.clear ? SV.auditGreenDark : SV.amberDark} style={{ marginTop: 8 }}>
            {candidate.clear ? '✓ ' : '⚠ '}
            {candidate.confidenceLabel}
          </AppText>
          <View style={styles.verifyBox}>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
              <AppText
                size={14}
                weight={800}
                color={verifyPct !== null ? LEVEL_COLOR[levelOf(verifyPct)] : SV.muted}
              >
                {verifyPct !== null
                  ? `${verifyPct}% · ${verifyPct >= 95 ? 'Nearest tag confirmed' : LEVEL_WORD[levelOf(verifyPct)]}`
                  : verifying
                    ? 'Hold close to tag…'
                    : 'Tap Verify % to confirm signal'}
              </AppText>
              {verifyDbm !== null ? (
                <AppText size={12} weight={700} color={SV.muted}>{verifyDbm} dBm</AppText>
              ) : null}
            </View>
            <View style={styles.verifyTrack}>
              <View
                style={[
                  styles.verifyFill,
                  {
                    width: `${Math.max(0, Math.min(100, verifyPct ?? 0))}%`,
                    backgroundColor: verifyPct !== null ? LEVEL_COLOR[levelOf(verifyPct)] : SV.mutedLight,
                  },
                ]}
              />
            </View>
            {nextClosestPct !== null ? (
              <AppText size={11} weight={700} color={SV.muted}>
                Next closest tag nearby: {nextClosestPct}%
              </AppText>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* NEARBY ALREADY-READ TAGS (Asset-first) */}
      {effectiveMode === 'asset-first' && nearbyTags.length > 0 ? (
        <View style={{ gap: 6, marginTop: 4 }}>
          <AppText size={11} weight={800} color={SV.muted}>OR PICK A TAG ALREADY READ</AppText>
          {nearbyTags.slice(0, 4).map((t) => (
            <Pressable
              key={t.epc}
              onPress={() =>
                void evaluateCandidate(
                  { epc: t.epc.toUpperCase(), source: 'rfid', clear: true, confidenceLabel: 'Picked from tags read in this session' },
                  asset?.id,
                )
              }
              style={styles.nearbyRow}
            >
              <View style={{ flex: 1 }}>
                <AppText size={14} weight={800} color={SV.ink}>{formatEpcShort(t.epc)}</AppText>
                <AppText size={12} color={SV.muted}>{t.subtitle}</AppText>
              </View>
              <AppText size={13} weight={800} color={SV.assignPurple}>Use ›</AppText>
            </Pressable>
          ))}
        </View>
      ) : null}

      {/* CHANGE TAG: REASON CHIPS + AMBER WARNING (SV06-Link-ChangeTag.png) */}
      {effectiveMode === 'change' ? (
        <>
          <AppText size={11} weight={800} color={SV.muted} style={{ marginTop: 4 }}>WHY CHANGE IT?</AppText>
          <View style={styles.reasonGrid}>
            {REASONS.map((r) => {
              const active = reason === r.key;
              return (
                <Pressable
                  key={r.key}
                  onPress={() => setReason(r.key)}
                  style={[
                    styles.reasonChip,
                    active && { backgroundColor: SV.amberSoft, borderColor: SV.amberBorder, borderWidth: 1.5 },
                  ]}
                >
                  <AppText size={14} weight={800} color={active ? SV.amberDark : SV.ink}>{r.label}</AppText>
                </Pressable>
              );
            })}
          </View>
          <View style={styles.amberWarn}>
            <AppText size={13} weight={800} color={SV.amberDark}>
              The old tag {targetCurrentEpc ? formatEpcShort(targetCurrentEpc) : ''} stops working
            </AppText>
            <AppText size={12} color={SV.inkSoft} style={{ marginTop: 3, lineHeight: 17 }}>
              It stays in the asset’s history. Peel the old label off so it isn’t read again; if it is, it shows as “Old tag” and isn’t counted.
            </AppText>
          </View>
        </>
      ) : null}

      {/* TAG-FIRST: TAG CARD + ASSET SEARCH & PICKER (SV06-Link-TagFirst.png) */}
      {effectiveMode === 'tag-first' && candidate ? (
        <>
          <View style={styles.neutralCard}>
            <View style={styles.tagHeaderRow}>
              <View style={{ flex: 1 }}>
                <AppText size={11} weight={800} color={SV.muted}>THE TAG · AS PRINTED ON ITS LABEL</AppText>
                <AppText size={24} weight={800} color={SV.ink}>{formatEpcShort(candidate.epc)}</AppText>
                <AppText size={12} color={SV.muted}>{formatEpcGrouped(candidate.epc)}</AppText>
              </View>
              <Pressable
                onPress={() => (verifying ? void stopVerify() : void startVerify(candidate.epc))}
                style={[
                  styles.locateBtn,
                  verifying && { backgroundColor: SV.auditGreen, borderColor: SV.auditGreen },
                ]}
              >
                <AppText size={13} weight={800} color={verifying ? '#FFFFFF' : SV.assignPurple}>
                  {verifying ? 'Stop %' : 'Verify %'}
                </AppText>
              </Pressable>
            </View>

            {/* Live Nearest % Verification Bar */}
            <View style={styles.verifyBox}>
              <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <AppText
                  size={15}
                  weight={800}
                  color={verifyPct !== null ? LEVEL_COLOR[levelOf(verifyPct)] : SV.muted}
                >
                  {verifyPct !== null
                    ? `${verifyPct}% · ${verifyPct >= 95 ? 'Nearest tag confirmed' : LEVEL_WORD[levelOf(verifyPct)]}`
                    : verifying
                      ? 'Hold close to tag…'
                      : 'Tap Verify % or hold trigger to confirm'}
                </AppText>
                {verifyDbm !== null ? (
                  <AppText size={12} weight={700} color={SV.muted}>{verifyDbm} dBm</AppText>
                ) : null}
              </View>
              <View style={styles.verifyTrack}>
                <View
                  style={[
                    styles.verifyFill,
                    {
                      width: `${Math.max(0, Math.min(100, verifyPct ?? 0))}%`,
                      backgroundColor: verifyPct !== null ? LEVEL_COLOR[levelOf(verifyPct)] : SV.mutedLight,
                    },
                  ]}
                />
              </View>
              {nextClosestPct !== null ? (
                <AppText size={11} weight={700} color={SV.muted}>
                  Next closest tag nearby: {nextClosestPct}%
                </AppText>
              ) : null}
            </View>
          </View>

          <AppText size={11} weight={800} color={SV.muted} style={{ marginTop: 4 }}>CHOOSE THE ASSET THIS TAG IS ON</AppText>
          <View style={styles.searchBox}>
            <Icon name="search" size={16} color={SV.muted} />
            <TextInput
              value={assetQuery}
              onChangeText={setAssetQuery}
              placeholder="Search any asset by name or code"
              placeholderTextColor={SV.mutedLight}
              style={styles.searchInput}
            />
          </View>

          {untaggedList.length > 0 ? (
            <View style={{ gap: 6 }}>
              <AppText size={11} weight={800} color={SV.muted}>NO TAG YET</AppText>
              {untaggedList.slice(0, 12).map((a) => {
                const sel = pickedAsset?.id === a.id;
                return (
                  <Pressable
                    key={a.id}
                    onPress={() => setPickedAsset(a)}
                    style={[styles.assetPickRow, styles.assetPickGrey, sel && styles.assetPickSelected]}
                  >
                    <View style={[styles.radio, sel && { borderColor: SV.assignPurple }]}>
                      {sel ? <View style={styles.radioDot} /> : null}
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <AppText size={14} weight={800} color={SV.inkSoft} numberOfLines={1}>{a.name}</AppText>
                      <AppText size={12} color={SV.muted} numberOfLines={1}>
                        {a.assetCode}{a.categoryName ? ` · ${a.categoryName}` : ''}
                      </AppText>
                    </View>
                    <View style={styles.noTagPill}><AppText size={11} weight={700} color={SV.inkSoft}>No tag</AppText></View>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {taggedList.length > 0 ? (
            <View style={{ gap: 6, marginTop: 4 }}>
              <AppText size={11} weight={800} color={SV.amberDark}>HAS A TAG · WILL BE REPLACED</AppText>
              {taggedList.slice(0, 8).map((a) => {
                const sel = pickedAsset?.id === a.id;
                return (
                  <Pressable
                    key={a.id}
                    onPress={() => setPickedAsset(a)}
                    style={[styles.assetPickRow, sel && styles.assetPickSelected]}
                  >
                    <View style={[styles.radio, sel && { borderColor: SV.assignPurple }]}>
                      {sel ? <View style={styles.radioDot} /> : null}
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <AppText size={14} weight={800} color={SV.ink} numberOfLines={1}>{a.name}</AppText>
                      <AppText size={12} color={SV.muted} numberOfLines={1}>
                        {a.assetCode}{a.currentEpc ? ` · tag ${formatEpcShort(a.currentEpc)}` : ''}
                      </AppText>
                    </View>
                    <View style={styles.replacePill}><AppText size={11} weight={700} color={SV.amberDark}>Will be replaced</AppText></View>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </>
      ) : null}
    </ActionSheet>
  );
}

const styles = StyleSheet.create({
  btnRow: { flexDirection: 'row', gap: 10 },
  halfBtn: {
    flex: 1,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  outlineBtn: { borderWidth: 1.5, borderColor: SV.borderStrong, backgroundColor: SV.card },
  dangerOutlineBtn: { borderWidth: 1.5, borderColor: SV.redBorder, backgroundColor: SV.card },
  errorBanner: { backgroundColor: SV.redSoft, borderRadius: 12, padding: 10, borderWidth: 1, borderColor: SV.redBorder },
  greenCard: { backgroundColor: SV.auditGreenSoft, borderRadius: 14, padding: 14, borderWidth: 1.5, borderColor: SV.auditGreenBorder },
  redCard: { backgroundColor: SV.redSoft, borderRadius: 14, padding: 14, borderWidth: 1.5, borderColor: SV.redBorder },
  neutralCard: { backgroundColor: SV.bg, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: SV.border },
  tagHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  locateBtn: {
    borderWidth: 1.5,
    borderColor: SV.assignPurpleBorder,
    backgroundColor: SV.card,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  qrOutlineBtn: {
    borderWidth: 1.5,
    borderColor: SV.assignPurpleBorder,
    borderRadius: 14,
    paddingVertical: 13,
    paddingHorizontal: 14,
    alignItems: 'center',
    backgroundColor: SV.card,
  },
  nearbyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: SV.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  reasonGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 8 },
  reasonChip: {
    width: '48.5%',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: SV.borderStrong,
    backgroundColor: SV.card,
    paddingVertical: 12,
    alignItems: 'center',
  },
  amberWarn: {
    backgroundColor: SV.amberSoft,
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: SV.borderStrong,
    borderRadius: 12,
    paddingHorizontal: 10,
    height: 42,
    gap: 8,
    backgroundColor: SV.card,
  },
  searchInput: { flex: 1, fontSize: 14, color: SV.ink, paddingVertical: 0 },
  assetPickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
    backgroundColor: SV.card,
  },
  assetPickGrey: { backgroundColor: SV.greyRow },
  assetPickSelected: { backgroundColor: SV.assignPurpleSoft, borderColor: SV.assignPurpleBorder, borderWidth: 1.5 },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: SV.mutedLight, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: SV.assignPurple },
  noTagPill: { backgroundColor: '#FFF', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, borderWidth: 1, borderColor: SV.borderStrong },
  replacePill: { backgroundColor: SV.amberSoft, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  verifyBox: {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: SV.border,
    gap: 6,
  },
  verifyTrack: {
    height: 8,
    borderRadius: 999,
    backgroundColor: '#E2E8F0',
    overflow: 'hidden',
  },
  verifyFill: {
    height: '100%',
    borderRadius: 999,
  },
});
