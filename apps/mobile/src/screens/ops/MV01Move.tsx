import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Chip } from '../../ui/Chip';
import { useTheme } from '../../theme/ThemeProvider';
import { openDb } from '../../data/db/open';
import { useLocal } from '../../inventory/hooks';
import { placeNames } from '../../inventory/asset';
import { readLocations } from '../../inventory/tree';
import { sqlLookup } from '../../scan/lookup';
import { reader, requireScanner } from '../../reader';
import { scanLocationTag } from '../../scan/locationTag';
import { moveVerdict, type AssetLite } from '../../ops/rules';
import { findAssets, moveReasons, readAssetLite } from '../../ops/store';
import { submitMove } from '../../ops/submit';
import { PlacePicker } from '../scan/sheets';
import { ActionButton, AssetAdder, AssetLine, DoneCard, ScanButton, Step } from './parts';
import { useTagReads } from './useTagReads';
import { Button } from '../../ui/Button';

const TEAL = '#0D9488';

/** MV-01: move assets to another place in this branch. Everything but the physical read works on any phone. */
export function MV01Move() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { assetId } = (useRoute().params ?? {}) as { assetId?: string };
  const [dest, setDest] = useState<{ id: string; name: string; trail: string } | null>(null);
  const [assets, setAssets] = useState<AssetLite[]>([]);
  const [reason, setReason] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [adder, setAdder] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(!assetId);
  const places = useLocal(async (db) => { const l = await readLocations(db); return new Map(l.map((x) => [x.id, x.name?.trim() || '—'])); }, []);
  const reasons = useLocal(moveReasons, []);

  // The asset the person came from is already in the list
  useEffect(() => { if (!assetId) return; let off = false; void openDb().then((db) => readAssetLite(db, assetId)).then((a) => { if (!off) { if (a) setAssets([a]); setLoaded(true); } }).catch(() => setLoaded(true)); return () => { off = true; }; }, [assetId]);

  const choose = useCallback(async (id: string) => {
    const db = await openDb();
    const loc = (await db.all<{ name: string | null; path: string | null }>('SELECT name, path FROM locations WHERE id = ?', [id]))[0];
    if (!loc) { setMsg('That place is not on this handheld.'); return; }
    const names = await placeNames(db, loc.path);
    setDest({ id, name: loc.name?.trim() || 'this place', trail: names.slice(0, -1).join(' · ') });
    setMsg(null);
  }, []);

  const tags = useTagReads('move-assets', (epc) => { void openDb().then((db) => findAssets(db, epc, 1)).then((r) => { const a = r[0]; if (!a) { setMsg('That tag is not an asset on this handheld.'); return; } add(a); }); });
  const add = (a: AssetLite) => {
    const v = moveVerdict(a, dest?.id ?? null);
    if (!v.ok) { setMsg(v.why); return; }
    setAssets((cur) => (cur.some((x) => x.id === a.id) ? cur : [...cur, a]));
    setMsg(null);
  };
  const scanPlace = async () => {
    if (!requireScanner()) return;
    const r = await scanLocationTag(reader, await sqlLookup(await openDb()));
    if ('locationId' in r) void choose(r.locationId); else setMsg(r.error === 'timeout' ? 'No location tag was read. Hold the reader on it and try again.' : r.error === 'busy' ? 'The scanner is busy.' : 'The scanner could not read.');
  };

  const movable = useMemo(() => assets.filter((a) => moveVerdict(a, dest?.id ?? null).ok), [assets, dest]);
  const already = assets.filter((a) => !moveVerdict(a, dest?.id ?? null).ok);
  const ready = !!dest && movable.length > 0;

  const submit = async () => {
    if (!dest || busy) return;
    if (movable.length === 0) { setMsg('Every asset is already there.'); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await submitMove(await openDb(), { assetIds: movable.map((a) => a.id), toLocationId: dest.id, placeName: dest.name, reasonCode: reason });
      const why = reasons.data?.find((r) => r.code === reason)?.label;
      setDone(`${movable.length} asset${movable.length === 1 ? '' : 's'} now belong${movable.length === 1 ? 's' : ''} to ${dest.name}${why ? ` (${why.toLowerCase()})` : ''}. ${res.synced ? 'Synced to cloud.' : 'Saved offline; will sync automatically when reconnected.'}`);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not save the move.'); } finally { setBusy(false); }
  };
  const leave = () => (assetId ? nav.navigate('I-08', { id: assetId }) : nav.navigate('Main', { screen: 'D-01' }));

  if (!loaded) return <ScreenFrame routeId="MV-01" frame="inner" title="Move location" sub="Change where assets live"><View style={{ padding: 32, alignItems: 'center' }}><ActivityIndicator color={c.primary} /></View></ScreenFrame>;

  return (
    <ScreenFrame routeId="MV-01" frame="inner" title="Move location" sub="Change where assets live">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
        {done ? <DoneCard title="Moved" text={done} /> : (
          <>
            <Step n={1} done={!!dest} color={TEAL}>Move to</Step>
            {dest ? (
              <View style={{ padding: 14, borderRadius: 14, backgroundColor: c.card, borderWidth: 2, borderColor: TEAL, gap: 2 }}>
                <AppText head weight={800} size={16}>{[dest.trail, dest.name].filter(Boolean).join(' · ')}</AppText>
                <Pressable accessibilityRole="button" onPress={() => setPicker(true)} style={{ minHeight: 44, justifyContent: 'center' }}><AppText weight={800} color={c.primary}>Change place</AppText></Pressable>
              </View>
            ) : (
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <View style={{ flex: 1.3 }}><ScanButton label="Scan location tag" onPress={() => void scanPlace()} /></View>
                <Pressable accessibilityRole="button" onPress={() => setPicker(true)} style={{ flex: 1, minHeight: 56, borderRadius: 16, borderWidth: 2, borderColor: c.cardBorder, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}><AppText head weight={800} size={17}>Pick</AppText></Pressable>
              </View>
            )}

            <Step n={2} done={movable.length > 0} color={TEAL}>Assets to move</Step>
            <View style={{ gap: 8 }}>
              {assets.map((a) => {
                const v = moveVerdict(a, dest?.id ?? null);
                const from = a.location_id ? places.data?.get(a.location_id) ?? '—' : '—';
                return <AssetLine key={a.id} title={`${a.name} · ${a.asset_code}`} sub={v.ok ? `${from}${dest ? ` → ${dest.name}` : ''}` : v.why} tag={v.ok ? undefined : 'Skipped'} tagColor={c.warningText} onRemove={() => setAssets((cur) => cur.filter((x) => x.id !== a.id))} />;
              })}
              <ScanButton label={tags.on ? 'Stop scanning' : assets.length ? `Scan another asset (${assets.length})` : 'Scan assets'} onPress={() => void tags.toggle()} />
              <Pressable accessibilityRole="button" onPress={() => setAdder(true)} style={{ minHeight: 48, borderRadius: 14, borderWidth: 2, borderColor: c.cardBorder, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}><AppText weight={800}>Find an asset by name or code</AppText></Pressable>
              {tags.problem ? <AppText size={13} weight={700} color={c.dangerText}>{tags.problem}</AppText> : null}
            </View>

            {(reasons.data?.length ?? 0) > 0 ? (
              <>
                <Step n={3} done color={TEAL}>Reason</Step>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {reasons.data!.map((r) => <Chip key={r.code} label={r.label} tone="success" selected={reason === r.code} onPress={() => setReason(reason === r.code ? null : r.code)} />)}
                </View>
              </>
            ) : null}
            {msg ? <AppText accessibilityRole="alert" weight={800} color={c.dangerText}>{msg}</AppText> : null}
            {already.length > 0 && dest ? <AppText size={13} color={c.muted}>{already.length} already there or not movable, left out.</AppText> : null}
          </>
        )}
      </ScrollView>
      <View style={{ padding: 16, paddingTop: 10, gap: 10, backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: c.cardBorder }}>
        {done ? <Button label={assetId ? 'Back to the asset' : 'Done'} onPress={leave} /> : <ActionButton label={`Move ${movable.length} asset${movable.length === 1 ? '' : 's'}${dest ? ` to ${dest.name}` : ''}`} color={TEAL} disabled={!ready} busy={busy} onPress={() => void submit()} />}
      </View>
      <PlacePicker visible={picker} onClose={() => setPicker(false)} onPick={(id) => { setPicker(false); void choose(id); }} />
      <AssetAdder visible={adder} onClose={() => setAdder(false)} onAdd={add} check={(a) => moveVerdict(a, dest?.id ?? null)} added={new Set(assets.map((a) => a.id))} />
    </ScreenFrame>
  );
}
