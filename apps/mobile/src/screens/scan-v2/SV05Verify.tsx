import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { openDb } from '../../data/db/open';
import { reader } from '../../reader';
import { matchImagerCode } from '../../reader/imagerMatch';
import { useDevice } from '../../device/deviceStore';
import {
  formatEpcGrouped,
  formatEpcShort,
  LinkTagSheet,
  signalBars,
  SV,
} from '../../components/scan-v2';
import {
  loadVerifiedToday,
  recordAssetVerifiedV2,
  resolveVerifyTarget,
  type VerifiedTodayRow,
  type VerifyResolution,
  type VerifyRoom,
} from '../../scan-v2/verifyEngine';

const OWNER = 'SV-05';

type SeveralCandidate = {
  epc: string;
  rssi: number | null;
  assetName: string;
  assetCode: string;
};

type VerifyViewState =
  | { kind: 'ready' }
  | { kind: 'several'; candidates: SeveralCandidate[] }
  | { kind: 'resolved'; resolution: VerifyResolution; source: 'rfid' | 'label_code' | 'asset_code'; answered?: string };

/** SV-05: Verify an asset (all 5 boards: Ready, Verified, Elsewhere, Not assigned, Several). */
export function SV05Verify() {
  const nav = useNavigation<any>();
  const workingBranchId = useDevice((s) => s.workingBranch?.id ?? null);

  const [room, setRoom] = useState<VerifyRoom | null>(null);
  const [view, setView] = useState<VerifyViewState>({ kind: 'ready' });
  const [busy, setBusy] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [verifiedToday, setVerifiedToday] = useState<VerifiedTodayRow[]>([]);
  const [assignEpc, setAssignEpc] = useState<string | null>(null);

  const refreshToday = useCallback(async () => {
    const db = await openDb();
    setVerifiedToday(await loadVerifiedToday(db));
  }, []);

  useFocusEffect(useCallback(() => { void refreshToday(); }, [refreshToday]));

  const finishResolve = useCallback(
    async (input: { epc?: string; assetId?: string }, source: 'rfid' | 'label_code' | 'asset_code') => {
      const db = await openDb();
      const res = await resolveVerifyTarget(db, input, room);
      setView({ kind: 'resolved', resolution: res, source });
      // When room IS set and asset matches, auto-record verified immediately!
      if (res.kind === 'verified' && !res.needsLocationQuestion && room) {
        await recordAssetVerifiedV2(db, { assetId: res.asset.id, locationId: room.id, source });
        await refreshToday();
      }
    },
    [room, refreshToday],
  );

  const handleScanRoomQr = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setStatusNote(null);
    try {
      const ok = await reader.claim(OWNER);
      if (!ok) { setStatusNote('Scanner not available.'); return; }
      await reader.setTriggerMode('imager');
      const res = await reader.scanImager(8000);
      if (!res) { setStatusNote('No room QR read.'); return; }
      const db = await openDb();
      const match = await matchImagerCode(db, res.value, workingBranchId);
      if (match.kind === 'location_qr' && !match.wrongBranch) {
        setRoom({ id: match.locationId, name: match.name, path: match.path });
        setStatusNote(null);
      } else {
        setStatusNote('That code is not a valid room QR in your branch.');
      }
    } finally {
      setBusy(false);
      await reader.release(OWNER);
    }
  }, [busy, workingBranchId]);

  const handleReadNearest = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setStatusNote(null);
    try {
      const ok = await reader.claim(OWNER);
      if (!ok) { setStatusNote('Scanner not available.'); return; }
      await reader.setTriggerMode('rfid-nearest');
      const res = await reader.readNearest({ powerDbm: 12, windowMs: 650, marginDb: 6 });
      if (!res.best) {
        setStatusNote('No tag read nearby. Hold the handheld closer and pull again.');
        return;
      }
      if (!res.clear && res.candidates.length >= 2) {
        const db = await openDb();
        const items: SeveralCandidate[] = [];
        for (const c of res.candidates.slice(0, 6)) {
          const r = await resolveVerifyTarget(db, { epc: c.epc }, room);
          items.push({
            epc: c.epc.toUpperCase(),
            rssi: c.rssi,
            assetName:
              r.kind === 'verified' || r.kind === 'elsewhere'
                ? r.asset.name
                : r.kind === 'old_tag'
                  ? `Old tag (${r.assetName})`
                  : formatEpcShort(c.epc),
            assetCode:
              r.kind === 'verified' || r.kind === 'elsewhere'
                ? `${r.asset.assetCode} · ${formatEpcShort(c.epc)}`
                : 'Not assigned',
          });
        }
        setView({ kind: 'several', candidates: items });
        return;
      }
      await finishResolve({ epc: res.best.epc }, 'rfid');
    } finally {
      setBusy(false);
      await reader.release(OWNER);
    }
  }, [busy, room, finishResolve]);

  const handleScanLabelInstead = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setStatusNote(null);
    try {
      const ok = await reader.claim(OWNER);
      if (!ok) { setStatusNote('Scanner not available.'); return; }
      await reader.setTriggerMode('imager');
      const res = await reader.scanImager(8000);
      if (!res) { setStatusNote('No QR or barcode read.'); return; }
      const db = await openDb();
      const match = await matchImagerCode(db, res.value, workingBranchId);
      if (match.kind === 'asset_label') {
        await finishResolve({ assetId: match.assetId }, 'asset_code');
      } else if (match.kind === 'tag_label' || match.kind === 'tag_epc' || match.kind === 'old_tag') {
        await finishResolve({ epc: match.epc }, 'label_code');
      } else if (match.kind === 'location_qr' && !match.wrongBranch) {
        setRoom({ id: match.locationId, name: match.name, path: match.path });
      } else {
        await finishResolve({ epc: res.value.trim().toUpperCase() }, 'label_code');
      }
    } finally {
      setBusy(false);
      await reader.release(OWNER);
    }
  }, [busy, workingBranchId, finishResolve]);

  // §6: Trigger on SV-05 drives rfid-nearest ONLY while focused
  useFocusEffect(
    useCallback(() => {
      const unsub = reader.onTrigger((e) => {
        if (e.pressed && !busy && !assignEpc) void handleReadNearest();
      });
      return unsub;
    }, [busy, assignEpc, handleReadNearest]),
  );

  const confirmHere = async (assetId: string, locationId: string | null, source: 'rfid' | 'label_code' | 'asset_code', label: string) => {
    const db = await openDb();
    await recordAssetVerifiedV2(db, { assetId, locationId, source });
    await refreshToday();
    setView((prev) => (prev.kind === 'resolved' ? { ...prev, answered: label } : prev));
  };

  const renderAssetCard = (asset: {
    name: string;
    assetCode: string;
    categoryName: string | null;
    homeLocationName: string | null;
    custodianName: string | null;
    status: string;
    lastSeenAt: string | null;
  }) => (
    <View style={styles.assetCard}>
      <View style={styles.assetHead}>
        <View style={styles.assetIcon}><Icon name="inventory" size={22} color={SV.inkSoft} /></View>
        <View style={{ flex: 1 }}>
          <AppText size={17} weight={800} color={SV.ink}>{asset.name}</AppText>
          <AppText size={13} color={SV.muted}>
            {asset.assetCode}{asset.categoryName ? ` · ${asset.categoryName}` : ''}
          </AppText>
        </View>
      </View>
      {[
        ['Home location', asset.homeLocationName ?? '—'],
        ['Custodian', asset.custodianName ?? '—'],
        ['Status', asset.status],
        ['Last seen', asset.lastSeenAt ? asset.lastSeenAt.slice(0, 10) : '—'],
      ].map(([k, v]) => (
        <View key={k} style={styles.kvRow}>
          <AppText size={13} color={SV.muted}>{k}</AppText>
          <AppText size={13} weight={800} color={SV.ink}>{v}</AppText>
        </View>
      ))}
    </View>
  );

  return (
    <ScreenFrame
      routeId="SV-05"
      frame="inner"
      title="Verify an asset"
      sub="Nearest tag only · no location needed"
    >
      <ScrollView style={styles.root} contentContainerStyle={styles.body}>
        {/* WHERE YOU ARE bar */}
        <View style={styles.roomBar}>
          <View style={{ flex: 1 }}>
            <AppText size={11} weight={800} color={SV.muted}>WHERE YOU ARE</AppText>
            <AppText size={15} weight={800} color={SV.ink}>
              {room ? `${room.name} · from its QR` : 'Not set'}
            </AppText>
          </View>
          {room ? (
            <Pressable onPress={() => setRoom(null)} style={styles.roomBtn}>
              <AppText size={13} weight={800} color={SV.verifyBlue}>Clear</AppText>
            </Pressable>
          ) : (
            <Pressable onPress={() => void handleScanRoomQr()} style={styles.roomBtn}>
              <AppText size={13} weight={800} color={SV.verifyBlue}>Scan room QR</AppText>
            </Pressable>
          )}
        </View>

        {statusNote ? (
          <View style={styles.noteBanner}>
            <AppText size={13} weight={700} color={SV.amberDark}>{statusNote}</AppText>
          </View>
        ) : null}

        {/* BOARD 1: READY */}
        {view.kind === 'ready' ? (
          <>
            <View style={styles.readyCard}>
              <View style={styles.readyIcon}>
                <Icon name="scan" size={38} color={SV.verifyBlue} />
              </View>
              <AppText size={19} weight={800} color={SV.ink} style={{ textAlign: 'center', marginTop: 12 }}>
                Point at the asset’s tag and pull the trigger
              </AppText>
              <AppText size={13} color={SV.muted} style={{ textAlign: 'center', marginTop: 6, lineHeight: 19 }}>
                Short range: only the nearest tag is read. No location or session needed.
              </AppText>
            </View>

            <Pressable disabled={busy} onPress={() => void handleReadNearest()} style={styles.yellowBtn}>
              {busy ? <ActivityIndicator color={SV.ink} /> : <AppText size={16} weight={800} color={SV.ink}>Read nearest tag</AppText>}
            </Pressable>

            <Pressable disabled={busy} onPress={() => void handleScanLabelInstead()} style={styles.outlineBtn}>
              <AppText size={15} weight={800} color={SV.ink}>Scan QR or barcode label instead</AppText>
            </Pressable>
          </>
        ) : null}

        {/* BOARD 5: SEVERAL TAGS */}
        {view.kind === 'several' ? (
          <>
            <View style={styles.blueBanner}>
              <View style={styles.countCircle}>
                <AppText size={16} weight={800} color="#FFFFFF">{view.candidates.length}</AppText>
              </View>
              <View style={{ flex: 1 }}>
                <AppText size={16} weight={800} color={SV.verifyBlue}>
                  {view.candidates.length} tags are about as close
                </AppText>
                <AppText size={13} color={SV.inkSoft}>Pick the one on the asset in front of you</AppText>
              </View>
            </View>

            {view.candidates.map((c) => {
              const bars = signalBars(c.rssi);
              return (
                <Pressable
                  key={c.epc}
                  onPress={() => void finishResolve({ epc: c.epc }, 'rfid')}
                  style={styles.severalRow}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <AppText size={15} weight={800} color={SV.ink} numberOfLines={1}>{c.assetName}</AppText>
                    <AppText size={12} color={SV.muted} numberOfLines={1}>{c.assetCode}</AppText>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 2 }}>
                    {[6, 10, 14, 18].map((h, i) => (
                      <View key={h} style={{ width: 4, height: h, borderRadius: 1.5, backgroundColor: i < bars ? SV.verifyBlue : '#E2E8F0' }} />
                    ))}
                  </View>
                  <AppText size={13} weight={800} color={SV.verifyBlue} style={{ marginLeft: 6 }}>This one ›</AppText>
                </Pressable>
              );
            })}

            <AppText size={12} color={SV.muted}>
              Not sure? Hold the handheld closer to one label and pull the trigger again.
            </AppText>

            <Pressable disabled={busy} onPress={() => void handleReadNearest()} style={styles.yellowBtn}>
              <AppText size={16} weight={800} color={SV.ink}>Verify next · pull the trigger</AppText>
            </Pressable>
          </>
        ) : null}

        {/* BOARD 2: VERIFIED */}
        {view.kind === 'resolved' && view.resolution.kind === 'verified' ? (
          <>
            <View style={styles.greenBanner}>
              <View style={[styles.countCircle, { backgroundColor: SV.auditGreen }]}>
                <AppText size={16} weight={800} color="#FFFFFF">✓</AppText>
              </View>
              <View style={{ flex: 1 }}>
                <AppText size={16} weight={800} color={SV.auditGreenDark}>Verified</AppText>
                <AppText size={13} color={SV.inkSoft}>
                  {view.answered ?? 'This is the asset on record'}
                </AppText>
              </View>
            </View>

            {renderAssetCard(view.resolution.asset)}

            {view.resolution.needsLocationQuestion && !view.answered ? (
              <View style={styles.questionCard}>
                <AppText size={16} weight={800} color={SV.ink}>
                  Is it in {view.resolution.asset.homeLocationName ?? 'its home location'}?
                </AppText>
                <AppText size={12} color={SV.muted} style={{ marginTop: 3, lineHeight: 17 }}>
                  The handheld doesn’t know where you are. Tip: scan the room QR once to skip this question.
                </AppText>
                <View style={styles.qBtnRow}>
                  <Pressable
                    onPress={() =>
                      void confirmHere(
                        view.resolution.kind === 'verified' ? view.resolution.asset.id : '',
                        view.resolution.kind === 'verified' ? view.resolution.asset.homeLocationId : null,
                        view.source,
                        'Confirmed in its home location',
                      )
                    }
                    style={[styles.qBtn, { backgroundColor: SV.verifyBlue }]}
                  >
                    <AppText size={14} weight={800} color="#FFFFFF">Yes, it’s here</AppText>
                  </Pressable>
                  <Pressable
                    onPress={() =>
                      void confirmHere(
                        view.resolution.kind === 'verified' ? view.resolution.asset.id : '',
                        null,
                        view.source,
                        'Recorded as seen elsewhere',
                      )
                    }
                    style={[styles.qBtn, styles.qBtnOutline]}
                  >
                    <AppText size={14} weight={800} color={SV.verifyBlue}>No, somewhere else</AppText>
                  </Pressable>
                </View>
              </View>
            ) : null}

            <Pressable disabled={busy} onPress={() => void handleReadNearest()} style={styles.yellowBtn}>
              <AppText size={16} weight={800} color={SV.ink}>Verify next · pull the trigger</AppText>
            </Pressable>
          </>
        ) : null}

        {/* BOARD 3: BELONGS ELSEWHERE */}
        {view.kind === 'resolved' && view.resolution.kind === 'elsewhere' ? (
          <>
            <View style={styles.amberBanner}>
              <View style={[styles.countCircle, { backgroundColor: SV.amber }]}>
                <AppText size={16} weight={800} color="#FFFFFF">!</AppText>
              </View>
              <View style={{ flex: 1 }}>
                <AppText size={16} weight={800} color={SV.amberDark}>
                  Belongs to {view.resolution.asset.homeLocationName ?? 'another location'}
                </AppText>
                <AppText size={13} color={SV.inkSoft}>
                  {view.answered ?? `You are in ${view.resolution.currentRoom.name}`}
                </AppText>
              </View>
            </View>

            {renderAssetCard(view.resolution.asset)}

            {!view.answered ? (
              <>
                <Pressable
                  onPress={() =>
                    void confirmHere(
                      view.resolution.kind === 'elsewhere' ? view.resolution.asset.id : '',
                      view.resolution.kind === 'elsewhere' ? view.resolution.currentRoom.id : null,
                      view.source,
                      `Moved to ${view.resolution.kind === 'elsewhere' ? view.resolution.currentRoom.name : 'here'}`,
                    )
                  }
                  style={styles.blueBtn}
                >
                  <AppText size={15} weight={800} color="#FFFFFF">
                    Move it to {view.resolution.currentRoom.name}
                  </AppText>
                </Pressable>
                <Pressable
                  onPress={() =>
                    void confirmHere(
                      view.resolution.kind === 'elsewhere' ? view.resolution.asset.id : '',
                      null,
                      view.source,
                      'Flagged to return to its home location',
                    )
                  }
                  style={styles.amberOutlineBtn}
                >
                  <AppText size={15} weight={800} color={SV.amberDark}>Flag to return to its room</AppText>
                </Pressable>
              </>
            ) : null}

            <Pressable disabled={busy} onPress={() => void handleReadNearest()} style={styles.yellowBtn}>
              <AppText size={16} weight={800} color={SV.ink}>Verify next · pull the trigger</AppText>
            </Pressable>
          </>
        ) : null}

        {/* BOARD 4: TAG NOT ASSIGNED / OLD TAG */}
        {view.kind === 'resolved' && (view.resolution.kind === 'not_assigned' || view.resolution.kind === 'old_tag') ? (
          <>
            <View style={styles.greyBanner}>
              <View style={[styles.countCircle, { backgroundColor: SV.muted }]}>
                <AppText size={16} weight={800} color="#FFFFFF">?</AppText>
              </View>
              <View style={{ flex: 1 }}>
                <AppText size={16} weight={800} color={SV.ink}>
                  {view.resolution.kind === 'old_tag' ? 'Old replaced tag' : 'Tag not assigned'}
                </AppText>
                <AppText size={13} color={SV.muted}>
                  {view.resolution.kind === 'old_tag'
                    ? `Previously on ${view.resolution.assetName}${view.resolution.replaceReason ? ` (${view.resolution.replaceReason})` : ''}`
                    : 'No asset has this tag yet'}
                </AppText>
              </View>
            </View>

            <View style={styles.assetCard}>
              <AppText size={11} weight={800} color={SV.muted}>TAG READ</AppText>
              <AppText size={24} weight={800} color={SV.ink} style={{ marginTop: 2 }}>
                {formatEpcShort(view.resolution.epc)}
              </AppText>
              <AppText size={12} color={SV.muted}>{formatEpcGrouped(view.resolution.epc)}</AppText>
            </View>

            {view.resolution.kind === 'not_assigned' ? (
              <>
                <Pressable
                  onPress={() => setAssignEpc(view.resolution.kind === 'not_assigned' ? view.resolution.epc : null)}
                  style={styles.purpleBtn}
                >
                  <AppText size={15} weight={800} color="#FFFFFF">Assign to an asset</AppText>
                </Pressable>
                <Pressable onPress={() => setView({ kind: 'ready' })} style={styles.outlineBtn}>
                  <AppText size={15} weight={800} color={SV.ink}>Ignore</AppText>
                </Pressable>
              </>
            ) : null}

            <Pressable disabled={busy} onPress={() => void handleReadNearest()} style={styles.yellowBtn}>
              <AppText size={16} weight={800} color={SV.ink}>Verify next · pull the trigger</AppText>
            </Pressable>
          </>
        ) : null}

        {/* VERIFIED TODAY */}
        {verifiedToday.length > 0 ? (
          <View style={{ gap: 6, marginTop: 6 }}>
            <AppText size={12} weight={800} color={SV.muted}>VERIFIED TODAY</AppText>
            <View style={styles.todayCard}>
              {verifiedToday.slice(0, 8).map((row) => (
                <View key={row.id} style={styles.todayRow}>
                  <AppText size={16} weight={800} color={SV.auditGreen}>✓</AppText>
                  <View style={{ flex: 1 }}>
                    <AppText size={14} weight={800} color={SV.ink}>{row.assetName}</AppText>
                    <AppText size={12} color={SV.muted}>
                      {row.assetCode}{row.locationName ? ` · ${row.locationName}` : ''} · {new Date(row.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </AppText>
                  </View>
                </View>
              ))}
            </View>
          </View>
        ) : null}
      </ScrollView>

      <LinkTagSheet
        visible={!!assignEpc}
        onClose={() => setAssignEpc(null)}
        mode="tag-first"
        initialEpc={assignEpc ?? undefined}
        locationPath={room?.path}
        onLinked={({ epc }) => {
          setAssignEpc(null);
          void finishResolve({ epc }, 'rfid');
        }}
        onLocate={(epc) => {
          setAssignEpc(null);
          nav.navigate('SC-08', { epc, name: epc });
        }}
      />
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: SV.bg },
  body: { padding: 14, gap: 10, paddingBottom: 32 },
  roomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 10,
  },
  roomBtn: {
    backgroundColor: SV.verifyBlueSoft,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#BFDBFE',
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  noteBanner: { backgroundColor: SV.amberSoft, borderRadius: 12, padding: 10 },
  readyCard: {
    backgroundColor: SV.card,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: SV.border,
    padding: 24,
    alignItems: 'center',
  },
  readyIcon: {
    width: 72,
    height: 72,
    borderRadius: 20,
    backgroundColor: SV.verifyBlueSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  yellowBtn: {
    height: 52,
    borderRadius: 14,
    backgroundColor: SV.triggerYellow,
    alignItems: 'center',
    justifyContent: 'center',
  },
  outlineBtn: {
    height: 48,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: SV.borderStrong,
    backgroundColor: SV.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  blueBtn: {
    height: 50,
    borderRadius: 14,
    backgroundColor: SV.verifyBlue,
    alignItems: 'center',
    justifyContent: 'center',
  },
  purpleBtn: {
    height: 50,
    borderRadius: 14,
    backgroundColor: SV.assignPurple,
    alignItems: 'center',
    justifyContent: 'center',
  },
  amberOutlineBtn: {
    height: 48,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: '#FDE68A',
    backgroundColor: SV.amberSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  greenBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.auditGreenSoft,
    borderWidth: 1,
    borderColor: SV.auditGreenBorder,
    borderRadius: 14,
    padding: 12,
    gap: 12,
  },
  amberBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.amberSoft,
    borderWidth: 1,
    borderColor: SV.amberBorder,
    borderRadius: 14,
    padding: 12,
    gap: 12,
  },
  blueBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.verifyBlueSoft,
    borderWidth: 1,
    borderColor: SV.verifyBlueBorder,
    borderRadius: 14,
    padding: 12,
    gap: 12,
  },
  greyBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.greyRow,
    borderWidth: 1,
    borderColor: SV.borderStrong,
    borderRadius: 14,
    padding: 12,
    gap: 12,
  },
  countCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: SV.verifyBlue,
    alignItems: 'center',
    justifyContent: 'center',
  },
  assetCard: {
    backgroundColor: SV.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: SV.border,
    padding: 14,
  },
  assetHead: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 10 },
  assetIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: SV.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kvRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: SV.border,
  },
  questionCard: {
    backgroundColor: SV.verifyBlueSoft,
    borderRadius: 16,
    padding: 14,
  },
  qBtnRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  qBtn: { flex: 1, height: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  qBtnOutline: { backgroundColor: SV.card, borderWidth: 1, borderColor: '#BFDBFE' },
  severalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: SV.border,
    padding: 12,
    gap: 10,
  },
  todayCard: {
    backgroundColor: SV.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: SV.border,
    overflow: 'hidden',
  },
  todayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: SV.border,
  },
});
