import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Chip } from '../../ui/Chip';
import { useTheme } from '../../theme/ThemeProvider';
import { openDb } from '../../data/db/open';
import { cleanEpc } from '../../scan/epc';
import { type AssetLite } from '../../ops/rules';
import { findAssets, readAssetLite } from '../../ops/store';
import { submitReplaceTag } from '../../ops/submit';
import { ActionButton, AssetAdder, DoneCard, ScanButton } from './parts';
import { useTagReads } from './useTagReads';

const PURPLE = '#7C3AED';
export const REPLACE_REASONS = ['Damaged', 'Peeling', 'Can’t be read', 'Missing'];
const tail = (e: string | null) => (e ? `…${e.slice(-4)}` : '—');

/** TA-06: put a new tag on an asset whose tag is damaged. The old tag stays on file as an alias. */
export function TA06ReplaceTag() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { assetId } = (useRoute().params ?? {}) as { assetId?: string };
  const [asset, setAsset] = useState<AssetLite | null>(null);
  const [step, setStep] = useState(0);
  const [reason, setReason] = useState(0);
  const [adder, setAdder] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ newEpc: string; oldEpc: string | null } | null>(null);
  const [loaded, setLoaded] = useState(!assetId);

  useEffect(() => { if (!assetId) return; let off = false; void openDb().then((db) => readAssetLite(db, assetId)).then((a) => { if (!off) { if (a) { setAsset(a); setStep(1); } setLoaded(true); } }).catch(() => setLoaded(true)); return () => { off = true; }; }, [assetId]);

  const accept = async (raw: string) => {
    if (!asset || busy) return;
    const epc = cleanEpc(raw);
    if (!epc) { setMsg('That is not a valid tag. Try again.'); return; }
    if (epc === asset.current_epc) { setMsg('That is the tag already on this asset. Read the NEW tag.'); return; }
    const db = await openDb();
    const owner = (await db.all<{ asset_id: string; asset_code: string | null }>("SELECT t.asset_id, a.asset_code FROM asset_tags t LEFT JOIN assets a ON a.id = t.asset_id WHERE upper(t.epc) = ? AND t.state = 'active' AND t.asset_id <> ?", [epc, asset.id]))[0];
    if (owner) { setMsg(`That tag already belongs to ${owner.asset_code ?? 'another asset'}.`); return; }
    setBusy(true); setMsg(null);
    try {
      await submitReplaceTag(db, { assetId: asset.id, assetCode: asset.asset_code, newEpc: epc, reason: REPLACE_REASONS[reason]! });
      setResult({ newEpc: epc, oldEpc: asset.current_epc });
      setStep(3);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not save the new tag.'); } finally { setBusy(false); }
  };
  const tags = useTagReads('replace-tag', (epc) => { void accept(epc); }, { once: true });

  const scanAsset = useTagReads('replace-find', (epc) => { void openDb().then((db) => findAssets(db, epc, 1)).then((r) => { const a = r[0]; if (!a) setMsg('That tag is not an asset on this handheld.'); else pick(a); }); }, { once: true, trigger: false });
  const pick = (a: AssetLite) => { if (!a.current_epc) { setMsg(`${a.asset_code} has no tag to replace. Attach a tag instead.`); return; } setAsset(a); setStep(1); setMsg(null); };

  const steps: Array<{ t: string; s: string }> = [
    { t: 'Find the asset', s: asset ? `${asset.name} · ${asset.asset_code} · current tag ${tail(asset.current_epc)}` : 'Scan its barcode or QR, or read the old tag if it still answers' },
    { t: 'Why is it being replaced?', s: step > 1 ? REPLACE_REASONS[reason]! : 'Pick a reason' },
    { t: 'Put on the new tag', s: step > 2 ? `New tag ${tail(result?.newEpc ?? null)} bound` : 'Stick the new tag on, hold the reader on it and pull the trigger' },
  ];
  const leave = () => (asset ? nav.navigate('I-08', { id: asset.id }) : nav.goBack());
  const main = step === 0 ? { label: 'Scan the asset', go: () => void scanAsset.start() } : step === 1 ? { label: 'Continue', go: () => setStep(2) } : { label: tags.on ? 'Reading… pull the trigger' : 'Read and bind new tag', go: () => void tags.start() };

  if (!loaded) return <ScreenFrame routeId="TA-06" frame="inner" title="Replace damaged tag" sub="Old tag stays as an alias"><View style={{ padding: 32, alignItems: 'center' }}><ActivityIndicator color={c.primary} /></View></ScreenFrame>;
  return (
    <ScreenFrame routeId="TA-06" frame="inner" title="Replace damaged tag" sub="Old tag stays as an alias">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 10 }} keyboardShouldPersistTaps="handled">
        {steps.map((x, i) => {
          const finished = step > i, cur = step === i;
          return (
            <View key={x.t} style={{ padding: 14, borderRadius: 16, backgroundColor: cur ? '#FAF7FF' : c.card, borderWidth: 2, borderColor: cur ? PURPLE : c.cardBorder, gap: 10 }}>
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: finished ? c.success : cur ? PURPLE : '#E3E8F0', alignItems: 'center', justifyContent: 'center' }}><AppText weight={800} color={finished || cur ? '#FFFFFF' : '#4A5A78'}>{finished ? '✓' : i + 1}</AppText></View>
                <View style={{ flex: 1 }}><AppText head weight={800} size={16}>{x.t}</AppText><AppText size={13} color={c.muted}>{x.s}</AppText></View>
              </View>
              {i === 1 && cur ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{REPLACE_REASONS.map((r, k) => <Chip key={r} label={r} tone="primary" selected={reason === k} onPress={() => setReason(k)} />)}</View> : null}
              {i === 0 && cur ? <Pressable accessibilityRole="button" onPress={() => setAdder(true)} style={{ minHeight: 48, borderRadius: 12, borderWidth: 2, borderColor: c.cardBorder, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}><AppText weight={800}>Find the asset by name or code</AppText></Pressable> : null}
            </View>
          );
        })}
        {result ? <DoneCard title="Tag replaced" text={`New tag ${tail(result.newEpc)} is active. The old tag ${tail(result.oldEpc)} is kept as an alias, so if it is ever read it still points to this asset. Saved here; syncs at the next upload.`} /> : null}
        {msg || tags.problem || scanAsset.problem ? <AppText accessibilityRole="alert" weight={800} color={c.dangerText}>{msg ?? tags.problem ?? scanAsset.problem}</AppText> : null}
      </ScrollView>
      <View style={{ padding: 16, paddingTop: 10, gap: 10, backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: c.cardBorder }}>
        {result ? <><Button label="Open asset" onPress={leave} /><Button label="Done" kind="secondary" onPress={() => nav.navigate('Main', { screen: 'D-01' })} /></> : step === 1 ? <ActionButton label={main.label} color={PURPLE} onPress={main.go} /> : <ScanButton label={busy ? 'Saving…' : main.label} onPress={main.go} />}
      </View>
      <AssetAdder visible={adder} onClose={() => setAdder(false)} onAdd={pick} check={(a) => (a.current_epc ? { ok: true } : { ok: false, why: 'no tag to replace' })} added={new Set()} title="Find the asset" />
    </ScreenFrame>
  );
}
