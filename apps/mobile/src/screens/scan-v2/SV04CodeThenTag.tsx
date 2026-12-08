import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { openDb } from '../../data/db/open';
import { reader } from '../../reader';
import { matchImagerCode } from '../../reader/imagerMatch';
import {
  formatEpcShort,
  KeypadSheet,
  ProgressStrip,
  SV,
  type KeypadMatchItem,
} from '../../components/scan-v2';
import { loadAssignListSnapshot, searchByCodeSuffix } from '../../scan-v2/assignEngine';
import { checkBeforeLink, executeTagLinkV2, undoTagLinkV2 } from '../../scan-v2/linkChecks';

const OWNER = 'SV-04-CODE-TAG';

type SelectedAsset = { id: string; name: string; code: string; subline: string };
type LinkedItem = { assetId: string; assetName: string; assetCode: string; epc: string; clientId: string };

/** SV-04 Code-then-Tag: 2-pull exact link (SV04-Assign-Barcode.png + KeypadSheet). */
export function SV04CodeThenTag() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const locationId: string = route.params?.locationId ?? '';
  const locationName: string = route.params?.locationName ?? 'Location';
  const locationPath: string = route.params?.locationPath ?? locationId;

  const [total, setTotal] = useState(0);
  const [taggedCount, setTaggedCount] = useState(0);
  const [startTaggedCount, setStartTaggedCount] = useState<number | null>(null);
  const [currentAsset, setCurrentAsset] = useState<SelectedAsset | null>(null);
  const [step2Mode, setStep2Mode] = useState<'label_code' | 'rfid'>('label_code');
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ text: string; undo?: LinkedItem; isError?: boolean } | null>(null);
  const [justLinked, setJustLinked] = useState<LinkedItem[]>([]);

  // Keypad sheet state
  const [keypadOpen, setKeypadOpen] = useState(false);
  const [digits, setDigits] = useState('');
  const [keypadMatches, setKeypadMatches] = useState<KeypadMatchItem[]>([]);

  const reloadCounts = useCallback(async () => {
    const db = await openDb();
    const s = await loadAssignListSnapshot(db, locationPath);
    setTotal(s.total);
    setTaggedCount(s.taggedCount);
    setStartTaggedCount((prev) => (prev === null ? s.taggedCount : prev));
  }, [locationPath]);

  useFocusEffect(useCallback(() => { void reloadCounts(); }, [reloadCounts]));

  useEffect(() => {
    if (!keypadOpen) return;
    let alive = true;
    void (async () => {
      const db = await openDb();
      const rows = await searchByCodeSuffix(db, digits, locationPath);
      if (alive) setKeypadMatches(rows);
    })();
    return () => { alive = false; };
  }, [keypadOpen, digits, locationPath]);

  const scanStep1Asset = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setBanner(null);
    try {
      const ok = await reader.claim(OWNER);
      if (!ok) { setBanner({ text: 'Scanner not available.', isError: true }); return; }
      await reader.setTriggerMode('imager');
      const res = await reader.scanImager(8000);
      if (!res) { setBanner({ text: 'No asset barcode or QR read.', isError: true }); return; }
      const db = await openDb();
      const m = await matchImagerCode(db, res.value);
      if (m.kind === 'asset_label') {
        setCurrentAsset({
          id: m.assetId,
          name: m.assetName,
          code: m.assetCode,
          subline: m.locationName ?? locationName,
        });
      } else {
        setBanner({ text: `Code "${res.value}" is not an asset barcode.`, isError: true });
      }
    } finally {
      setBusy(false);
      await reader.release(OWNER);
    }
  }, [busy, locationName]);

  const scanStep2Tag = useCallback(async () => {
    if (busy || !currentAsset) return;
    setBusy(true);
    setBanner(null);
    try {
      const ok = await reader.claim(OWNER);
      if (!ok) { setBanner({ text: 'Scanner not available.', isError: true }); return; }
      const db = await openDb();
      let epc = '';
      let labelCode: string | undefined;

      if (step2Mode === 'label_code') {
        await reader.setTriggerMode('imager');
        const res = await reader.scanImager(8000);
        if (!res) { setBanner({ text: 'No tag QR or barcode read.', isError: true }); return; }
        const m = await matchImagerCode(db, res.value);
        epc =
          m.kind === 'tag_label' || m.kind === 'tag_epc' || m.kind === 'print_label' || m.kind === 'unassigned_epc'
            ? m.epc
            : res.value.trim().toUpperCase();
        labelCode = res.value;
      } else {
        await reader.setTriggerMode('rfid-nearest');
        const res = await reader.readNearest({ powerDbm: 12, windowMs: 650, marginDb: 6 });
        if (!res.best) { setBanner({ text: 'No tag read nearby.', isError: true }); return; }
        if (!res.clear) { setBanner({ text: 'Multiple tags read close together. Use Tag’s code instead.', isError: true }); return; }
        epc = res.best.epc.toUpperCase();
      }

      const check = await checkBeforeLink(db, { assetId: currentAsset.id, epc });
      if (check.status === 'blocked_on_other') {
        setBanner({ text: `Blocked: ${formatEpcShort(epc)} is already on ${check.otherAssetName}.`, isError: true });
        return;
      }
      if (check.status === 'asset_has_tag') {
        setBanner({ text: `${currentAsset.name} already has tag ${formatEpcShort(check.currentEpc)}.`, isError: true });
        return;
      }

      const { clientId } = await executeTagLinkV2(db, {
        assetId: currentAsset.id,
        epc,
        labelCode,
        method: 'code_then_tag',
        source: step2Mode === 'label_code' ? 'label_code' : 'rfid',
      });
      const linked: LinkedItem = {
        assetId: currentAsset.id,
        assetName: currentAsset.name,
        assetCode: currentAsset.code,
        epc,
        clientId,
      };
      setJustLinked((prev) => [linked, ...prev].slice(0, 50));
      setBanner({ text: `Linked ${currentAsset.name} → ${formatEpcShort(epc)}`, undo: linked });
      setCurrentAsset(null);
      await reloadCounts();
    } finally {
      setBusy(false);
      await reader.release(OWNER);
    }
  }, [busy, currentAsset, step2Mode, reloadCounts]);

  useFocusEffect(
    useCallback(() => {
      const unsub = reader.onTrigger((e) => {
        if (!e.pressed || keypadOpen || busy) return;
        if (!currentAsset) void scanStep1Asset();
        else void scanStep2Tag();
      });
      return unsub;
    }, [keypadOpen, busy, currentAsset, scanStep1Asset, scanStep2Tag]),
  );

  const handleUndo = async (item: LinkedItem) => {
    const db = await openDb();
    await undoTagLinkV2(db, { tagLinkClientId: item.clientId, assetId: item.assetId, epc: item.epc });
    setJustLinked((prev) => prev.filter((x) => x.clientId !== item.clientId));
    setBanner({ text: `Undid link for ${item.assetName}` });
    await reloadCounts();
  };

  return (
    <ScreenFrame
      routeId="SV-04-CODE-THEN-TAG"
      frame="inner"
      title="Asset code, then tag code"
      sub={`${locationName} · ${total.toLocaleString()} assets`}
    >
      <View style={styles.root}>
        <ScrollView contentContainerStyle={styles.body}>
          <ProgressStrip
            tone="purple"
            progress={total > 0 ? taggedCount / total : 0}
            state="ready"
            title={`${taggedCount.toLocaleString()} of ${total.toLocaleString()} tagged`}
            subtitle="Two pulls per asset · no searching"
          />

          {banner ? (
            <View style={[styles.banner, banner.isError && styles.bannerError]}>
              <AppText size={13} weight={800} color={banner.isError ? SV.redDark : SV.auditGreenDark} style={{ flex: 1 }}>
                {banner.text}
              </AppText>
              {banner.undo ? (
                <Pressable onPress={() => void handleUndo(banner.undo!)}>
                  <AppText size={13} weight={800} color={SV.assignPurple}>Undo</AppText>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {/* Step 1 card */}
          <View style={[styles.stepCard, !currentAsset && styles.stepActive]}>
            <View style={styles.stepHeader}>
              <View style={[styles.stepNum, { backgroundColor: currentAsset ? SV.auditGreen : SV.verifyBlue }]}>
                <AppText size={14} weight={800} color="#FFFFFF">1</AppText>
              </View>
              <View style={{ flex: 1 }}>
                <AppText size={15} weight={800} color={SV.ink}>Scan the asset’s barcode or QR</AppText>
                {currentAsset ? (
                  <>
                    <AppText size={16} weight={800} color={SV.ink} style={{ marginTop: 4 }}>{currentAsset.name}</AppText>
                    <AppText size={12} color={SV.muted}>{currentAsset.code} · {currentAsset.subline}</AppText>
                  </>
                ) : (
                  <AppText size={13} color={SV.muted} style={{ marginTop: 2 }}>Point at the asset’s label and pull the trigger.</AppText>
                )}
                <Pressable onPress={() => { setDigits(''); setKeypadOpen(true); }} style={{ marginTop: 8 }}>
                  <AppText size={13} weight={800} color={SV.verifyBlue}>No barcode? Type its number</AppText>
                </Pressable>
              </View>
            </View>
          </View>

          {/* Step 2 card */}
          <View style={[styles.stepCard, !!currentAsset && styles.stepActivePurple]}>
            <View style={styles.stepHeader}>
              <View style={[styles.stepNum, { backgroundColor: SV.assignPurple }]}>
                <AppText size={14} weight={800} color="#FFFFFF">2</AppText>
              </View>
              <View style={{ flex: 1 }}>
                <AppText size={15} weight={800} color={SV.ink}>Stick the new tag on it and scan the tag’s QR or barcode</AppText>
                <AppText size={12} color={SV.muted} style={{ marginTop: 2 }}>
                  Exact: only that label is read, then linked at once.
                </AppText>
                <View style={styles.chipRow}>
                  <Pressable
                    onPress={() => setStep2Mode('label_code')}
                    style={[styles.modeChip, step2Mode === 'label_code' && styles.modeChipActive]}
                  >
                    <AppText size={13} weight={800} color={step2Mode === 'label_code' ? SV.assignPurple : SV.inkSoft}>
                      Tag’s code
                    </AppText>
                  </Pressable>
                  <Pressable
                    onPress={() => setStep2Mode('rfid')}
                    style={[styles.modeChip, step2Mode === 'rfid' && styles.modeChipActive]}
                  >
                    <AppText size={13} weight={800} color={step2Mode === 'rfid' ? SV.assignPurple : SV.inkSoft}>
                      RFID nearest
                    </AppText>
                  </Pressable>
                </View>
                <AppText size={11} color={SV.muted} style={{ marginTop: 6 }}>
                  Use RFID only if the label’s code is damaged.
                </AppText>
              </View>
            </View>
          </View>

          {/* Yellow main pull-trigger button */}
          <Pressable
            disabled={busy}
            onPress={() => (!currentAsset ? void scanStep1Asset() : void scanStep2Tag())}
            style={({ pressed }) => [styles.yellowBtn, pressed && { opacity: 0.85 }]}
          >
            {busy ? (
              <ActivityIndicator color={SV.ink} />
            ) : (
              <AppText size={16} weight={800} color={SV.ink}>
                {!currentAsset
                  ? 'Pull the trigger on the asset’s code'
                  : step2Mode === 'label_code'
                    ? 'Pull the trigger on the tag’s QR'
                    : 'Pull the trigger near the tag (RFID)'}
              </AppText>
            )}
          </Pressable>

          {/* JUST LINKED list */}
          {justLinked.length > 0 ? (
            <View style={{ gap: 6, marginTop: 4 }}>
              <AppText size={12} weight={800} color={SV.muted}>JUST LINKED</AppText>
              {justLinked.slice(0, 10).map((it) => (
                <View key={it.clientId} style={styles.linkedRow}>
                  <AppText size={16} weight={800} color={SV.assignPurple}>✓</AppText>
                  <View style={{ flex: 1 }}>
                    <AppText size={14} weight={800} color={SV.ink}>{it.assetName}</AppText>
                    <AppText size={12} color={SV.muted}>{it.assetCode} · tag {formatEpcShort(it.epc)}</AppText>
                  </View>
                </View>
              ))}
            </View>
          ) : null}
        </ScrollView>

        <View style={[styles.footer, { paddingBottom: Math.max(12, insets.bottom + 4) }]}>
          <AppText size={12} color={SV.muted} style={{ flex: 1 }}>
            Assets without a barcode stay in Not tagged.
          </AppText>
          <Pressable
            onPress={() =>
              nav.navigate('SV-08', {
                locationName,
                total,
                taggedCount,
                startTaggedCount: startTaggedCount ?? taggedCount,
                assigned: justLinked,
                changedCount: 0,
                blockedCount: 0,
              })
            }
            style={styles.finishBtn}
          >
            <AppText size={16} weight={800} color="#FFFFFF">Finish</AppText>
          </Pressable>
        </View>

        <KeypadSheet
          visible={keypadOpen}
          onClose={() => setKeypadOpen(false)}
          value={digits}
          onChangeValue={setDigits}
          matches={keypadMatches}
          onPickMatch={(m) => {
            setCurrentAsset({ id: m.id, name: m.name, code: m.code, subline: m.subline });
            setKeypadOpen(false);
          }}
        />
      </View>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: SV.bg },
  body: { padding: 14, gap: 10, paddingBottom: 24 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.auditGreenSoft,
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  bannerError: { backgroundColor: SV.redSoft },
  stepCard: {
    backgroundColor: SV.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: SV.border,
    padding: 14,
  },
  stepActive: { borderColor: SV.verifyBlueBorder, borderWidth: 1.5 },
  stepActivePurple: { borderColor: SV.assignPurpleBorder, borderWidth: 1.5 },
  stepHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  stepNum: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
  modeChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: SV.borderStrong,
    backgroundColor: SV.card,
  },
  modeChipActive: {
    backgroundColor: SV.assignPurpleSoft,
    borderColor: SV.assignPurpleBorder,
    borderWidth: 1.5,
  },
  yellowBtn: {
    height: 52,
    borderRadius: 14,
    backgroundColor: SV.triggerYellow,
    alignItems: 'center',
    justifyContent: 'center',
  },
  linkedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
  },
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
    backgroundColor: SV.assignPurple,
    paddingHorizontal: 24,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
