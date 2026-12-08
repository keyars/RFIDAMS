import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Chip } from '../../ui/Chip';
import { useTheme } from '../../theme/ThemeProvider';
import { useSync } from '../../sync/syncStore';
import { openDb } from '../../data/db/open';
import { useLocal } from '../../inventory/hooks';
import { dateInZone, formatDate } from '../../dashboard/dates';
import { checkOutVerdict, defaultDueChip, dueChips, dueDateFor, type AssetLite } from '../../ops/rules';
import { findAssets, openCheckouts, readAssetLite, type Employee } from '../../ops/store';
import { hasInk, signatureBase64, type Stroke } from '../../ops/signature';
import { submitCheckOut } from '../../ops/submit';
import { ActionButton, AssetAdder, AssetLine, Avatar, DoneCard, PersonPicker, ScanButton, SignaturePad, Step } from './parts';
import { useTagReads } from './useTagReads';

const AMBER = '#CA8A04';

/** CO-01: hand assets to a person, with their signature. */
export function CO01CheckOut() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { assetId } = (useRoute().params ?? {}) as { assetId?: string };
  const settings = useSync((s) => s.settings);
  const today = settings?.today ?? dateInZone(Date.now(), settings?.company.timeZone ?? 'UTC');
  const fmt = settings?.company.dateFormat ?? 'DD MMM YYYY';
  const defaultDays = settings?.rules.defaultCheckoutDays ?? 14;
  const chips = useMemo(() => dueChips(defaultDays), [defaultDays]);
  const [chipId, setChipId] = useState<string>(() => defaultDueChip(chips, defaultDays).id);
  const [person, setPerson] = useState<Employee | null>(null);
  const [assets, setAssets] = useState<AssetLite[]>([]);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [pad, setPad] = useState({ w: 300, h: 140 });
  const [pickPerson, setPickPerson] = useState(false);
  const [adder, setAdder] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(!assetId);
  const out = useLocal(async (db) => new Set((await openCheckouts(db)).map((x) => x.assetId)), []);
  const held = out.data ?? new Set<string>();
  const chip = chips.find((x) => x.id === chipId) ?? chips[0]!;
  const dueDate = dueDateFor(chip, today);

  useEffect(() => { if (!assetId) return; let off = false; void openDb().then((db) => readAssetLite(db, assetId)).then((a) => { if (!off) { if (a) setAssets([a]); setLoaded(true); } }).catch(() => setLoaded(true)); return () => { off = true; }; }, [assetId]);
  useEffect(() => { setChipId(defaultDueChip(chips, defaultDays).id); }, [chips, defaultDays]);

  const add = (a: AssetLite) => {
    const v = checkOutVerdict(a, held);
    if (!v.ok) { setMsg(v.why); return; }
    setAssets((cur) => (cur.some((x) => x.id === a.id) ? cur : [...cur, a])); setMsg(null);
  };
  const tags = useTagReads('checkout-assets', (epc) => { void openDb().then((db) => findAssets(db, epc, 1)).then((r) => { const a = r[0]; if (!a) setMsg('That tag is not an asset on this handheld.'); else add(a); }); });
  const badge = useTagReads('checkout-badge', () => setMsg('Badge reading needs the scanner’s badge mode. Pick the person instead.'), { once: true, trigger: false });

  const signed = hasInk(strokes);
  const ready = !!person && assets.length > 0 && signed;
  const first = person?.name.split(' ')[0] ?? 'The person';

  const submit = async () => {
    if (busy) return;
    if (!person) { setMsg('Choose who is taking it.'); return; }
    if (assets.length === 0) { setMsg('Add at least one asset.'); return; }
    if (!signed) { setMsg(`${first} must sign for the assets.`); return; }
    const bad = assets.map((a) => checkOutVerdict(a, held)).find((v) => !v.ok);
    if (bad && !bad.ok) { setMsg(bad.why); return; }
    setBusy(true); setMsg(null);
    try {
      await submitCheckOut(await openDb(), { assetIds: assets.map((a) => a.id), employeeId: person.id, employeeCode: person.code, employeeName: person.name, dueDate, signature: signatureBase64(strokes, pad.w, pad.h) });
      setDone(`${assets.length} asset${assets.length === 1 ? '' : 's'} checked out to ${person.name}, due back ${formatDate(dueDate, fmt)}. Saved here; syncs at the next upload.`);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not save the check-out.'); } finally { setBusy(false); }
  };
  const leave = () => (assetId ? nav.navigate('I-08', { id: assetId }) : nav.navigate('Main', { screen: 'D-01' }));

  if (!loaded) return <ScreenFrame routeId="CO-01" frame="inner" title="Check out" sub="Hand assets to a person"><View style={{ padding: 32, alignItems: 'center' }}><ActivityIndicator color={c.primary} /></View></ScreenFrame>;
  return (
    <ScreenFrame routeId="CO-01" frame="inner" title="Check out" sub="Hand assets to a person">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled" scrollEnabled={!busy}>
        {done ? <DoneCard title="Checked out" text={done} tone="success" /> : (
          <>
            <Step n={1} done={!!person} color={AMBER}>Who is taking it</Step>
            {person ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 14, backgroundColor: c.card, borderWidth: 2, borderColor: AMBER }}>
                <Avatar name={person.name} />
                <View style={{ flex: 1 }}><AppText weight={800} size={16} numberOfLines={1}>{person.name} · {person.code}</AppText><AppText size={13} color={c.muted} numberOfLines={1}>{[person.title, person.out ? `${person.out} item${person.out === 1 ? '' : 's'} already out` : null].filter(Boolean).join(' · ') || 'Nothing out yet'}</AppText></View>
                <Pressable accessibilityRole="button" onPress={() => setPickPerson(true)} style={{ minHeight: 44, justifyContent: 'center' }}><AppText weight={800} color={c.primary}>Change</AppText></Pressable>
              </View>
            ) : (
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <View style={{ flex: 1 }}><ScanButton label="Scan badge" onPress={() => void badge.start()} /></View>
                <Pressable accessibilityRole="button" onPress={() => setPickPerson(true)} style={{ flex: 1.1, minHeight: 56, borderRadius: 16, borderWidth: 2, borderColor: c.cardBorder, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}><AppText head weight={800} size={16}>Pick a person</AppText></Pressable>
              </View>
            )}

            <Step n={2} done={assets.length > 0} color={AMBER}>What is going out</Step>
            <View style={{ gap: 8 }}>
              {assets.map((a) => <AssetLine key={a.id} title={`${a.name} · ${a.asset_code}`} sub={[a.status ? a.status.replace(/_/g, ' ') : null].filter(Boolean).join(' · ') || '—'} onRemove={() => setAssets((cur) => cur.filter((x) => x.id !== a.id))} />)}
              <ScanButton label={tags.on ? 'Stop scanning' : assets.length ? 'Scan another asset' : 'Scan assets'} onPress={() => void tags.toggle()} />
              <Pressable accessibilityRole="button" onPress={() => setAdder(true)} style={{ minHeight: 48, borderRadius: 14, borderWidth: 2, borderColor: c.cardBorder, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}><AppText weight={800}>Find an asset by name or code</AppText></Pressable>
            </View>

            <Step n={3} done color={AMBER}>Due back</Step>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {chips.map((x) => <Chip key={x.id} label={x.label} tone="warning" selected={chipId === x.id} onPress={() => setChipId(x.id)} />)}
            </View>
            <AppText size={13} color={c.muted}>Due back {formatDate(dueDate, fmt)}</AppText>

            <Step n={4} done={signed} color={AMBER}>Signature</Step>
            <View onLayout={(e) => setPad({ w: e.nativeEvent.layout.width, h: 140 })}>
              <SignaturePad strokes={strokes} onChange={setStrokes} hint={`${first} signs here`} accent="#0B1B3F" />
            </View>
            {msg ? <AppText accessibilityRole="alert" weight={800} color={c.dangerText}>{msg}</AppText> : null}
          </>
        )}
      </ScrollView>
      <View style={{ padding: 16, paddingTop: 10, backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: c.cardBorder }}>
        {done ? <Button label={assetId ? 'Back to the asset' : 'Done'} onPress={leave} /> : <ActionButton label={`Check out ${assets.length} asset${assets.length === 1 ? '' : 's'}`} color={AMBER} disabled={!ready} busy={busy} onPress={() => void submit()} />}
      </View>
      <PersonPicker visible={pickPerson} onClose={() => setPickPerson(false)} onPick={(e) => { setPerson(e); setPickPerson(false); setMsg(null) }} />
      <AssetAdder visible={adder} onClose={() => setAdder(false)} onAdd={add} check={(a) => checkOutVerdict(a, held)} added={new Set(assets.map((a) => a.id))} />
    </ScreenFrame>
  );
}
