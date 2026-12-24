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
import { dueWords, isOverdue } from '../../ops/rules';
import { findAssets, openCheckouts, readEmployee, type Employee, type OpenCheckout } from '../../ops/store';
import { submitCheckIn } from '../../ops/submit';
import { PlacePicker } from '../scan/sheets';
import { ActionButton, AssetLine, Avatar, DoneCard, PersonPicker, ScanButton } from './parts';
import { useTagReads } from './useTagReads';

const AMBER = '#CA8A04';
type Cond = 'good' | 'fair' | 'damaged';

/** CO-02: take assets back from a person. Tap a row or scan the asset to mark it returned. */
export function CO02CheckIn() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { assetId, employeeId } = (useRoute().params ?? {}) as { assetId?: string; employeeId?: string };
  const settings = useSync((s) => s.settings);
  const tz = settings?.company.timeZone ?? 'UTC';
  const today = settings?.today ?? dateInZone(Date.now(), tz);
  const fmt = settings?.company.dateFormat ?? 'DD MMM YYYY';
  const [who, setWho] = useState<string | null>(employeeId ?? null);
  const [returned, setReturned] = useState<Record<string, Cond>>({});
  const [placeId, setPlaceId] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [pickPerson, setPickPerson] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const data = useLocal(async (db) => {
    const all = await openCheckouts(db);
    let emp = who;
    if (!emp && assetId) emp = all.find((x) => x.assetId === assetId)?.employeeId ?? null;
    const person = emp ? await readEmployee(db, emp) : null;
    const mine = emp ? all.filter((x) => x.employeeId === emp) : [];
    const place = placeId ? (await db.all<{ name: string | null }>('SELECT name FROM locations WHERE id = ?', [placeId]))[0]?.name ?? null : null;
    const where = new Map((await db.all<{ id: string; ln: string | null }>(`SELECT a.id, l.name AS ln FROM assets a LEFT JOIN locations l ON l.id = a.location_id WHERE a.id IN (${mine.map(() => '?').join(',') || "''"})`, mine.map((m) => m.assetId))).map((r) => [r.id, r.ln]));
    return { person, mine, place, where, emp };
  }, [who, assetId, placeId]);
  const person: Employee | null = data.data?.person ?? null;
  const mine: OpenCheckout[] = data.data?.mine ?? [];

  // Opened from an asset: that asset starts as returned
  useEffect(() => { if (assetId && mine.some((m) => m.assetId === assetId) && Object.keys(returned).length === 0) setReturned({ [assetId]: 'good' }); }, [assetId, mine]); // eslint-disable-line react-hooks/exhaustive-deps

  const mark = (id: string) => setReturned((cur) => { const n = { ...cur }; if (n[id]) delete n[id]; else n[id] = 'good'; return n; });
  const tags = useTagReads('checkin-assets', (epc) => {
    void openDb().then((db) => findAssets(db, epc, 1)).then(async (r) => {
      const a = r[0];
      if (!a) { setMsg('That tag is not an asset on this handheld.'); return; }
      const open = (await openCheckouts(await openDb(), { assetId: a.id }))[0];
      if (!open) { setMsg(`${a.asset_code} is not checked out.`); return; }
      if (!who && !person) setWho(open.employeeId);
      else if (open.employeeId !== (who ?? person?.id)) { setMsg(`${a.asset_code} is checked out to someone else.`); return; }
      setReturned((cur) => ({ ...cur, [a.id]: cur[a.id] ?? 'good' })); setMsg(null);
    });
  });

  const ids = Object.keys(returned);
  const damaged = ids.filter((i) => returned[i] === 'damaged');
  const left = mine.length - ids.length;
  const dueToday = useMemo(() => mine.filter((m) => m.dueAt && dateInZone(m.dueAt, tz) === today).length, [mine, tz, today]);

  const submit = async () => {
    if (busy || ids.length === 0 || !person) return;
    setBusy(true); setMsg(null);
    try {
      const res = await submitCheckIn(await openDb(), { assetIds: ids, damagedIds: damaged, toLocationId: placeId, personName: person.name });
      const wh = data.data?.place ?? data.data?.where.get(ids[0]!) ?? null;
      setDone(`${ids.length} returned by ${person.name}${wh ? ` to ${wh}` : ''}.${damaged.length ? ` ${damaged.length} marked damaged, an issue was raised.` : ''}${left > 0 ? ` ${left} still out.` : ''} ${res.synced ? 'Synced to cloud.' : 'Saved offline; will sync automatically when reconnected.'}`);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not save the check-in.'); } finally { setBusy(false); }
  };
  const leave = () => (assetId ? nav.navigate('I-08', { id: assetId }) : nav.navigate('Main', { screen: 'D-01' }));

  return (
    <ScreenFrame routeId="CO-02" frame="inner" title="Check in" sub="Return assets">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
        {data.loading ? <ActivityIndicator color={c.primary} /> : done ? <DoneCard title="Checked in" text={done} /> : (
          <>
            {person ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 14, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder }}>
                <Avatar name={person.name} size={44} />
                <View style={{ flex: 1 }}><AppText head weight={800} size={16} numberOfLines={1}>{person.name} · {person.code}</AppText><AppText size={13} color={c.muted}>{mine.length} asset{mine.length === 1 ? '' : 's'} out{dueToday ? ` · ${dueToday} due today` : ''}</AppText></View>
                {!employeeId && !assetId ? <Pressable accessibilityRole="button" onPress={() => setPickPerson(true)} style={{ minHeight: 44, justifyContent: 'center' }}><AppText weight={800} color={c.primary}>Change</AppText></Pressable> : null}
              </View>
            ) : (
              <Pressable accessibilityRole="button" onPress={() => setPickPerson(true)} style={{ minHeight: 56, borderRadius: 16, borderWidth: 2, borderColor: c.cardBorder, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}><AppText head weight={800} size={16}>Pick the person returning assets</AppText></Pressable>
            )}
            <ScanButton label={tags.on ? 'Stop scanning' : left === 0 && mine.length > 0 ? 'All returned' : 'Scan a returned asset'} onPress={() => void tags.toggle()} />
            {person && mine.length === 0 ? <AppText color={c.muted} style={{ textAlign: 'center', padding: 12 }}>{person.name} has nothing checked out.</AppText> : null}
            {mine.length > 0 ? <AppText size={13} weight={800} color={c.textSecondary} style={{ letterSpacing: 0.6 }}>{`CHECKED OUT TO ${person?.name.split(' ')[0]?.toUpperCase() ?? ''}`}</AppText> : null}
            {mine.map((m) => {
              const back = returned[m.assetId];
              const late = isOverdue(m.dueAt, today, tz);
              const out = m.outAt ? `Out since ${formatDate(dateInZone(m.outAt, tz), fmt, false)}` : 'Out';
              return (
                <View key={m.id} style={{ gap: 6 }}>
                  <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: !!back }} accessibilityLabel={`${m.assetName}, ${m.assetCode}. ${back ? 'Returned' : 'Still out'}`} onPress={() => mark(m.assetId)}>
                    <AssetLine title={`${m.assetName} · ${m.assetCode}`} sub={`${out} · ${dueWords(m.dueAt, today, tz)}`} tag={back ? 'Returned ✓' : late ? 'Overdue' : 'Still out'} tagColor={back ? c.successText : late ? c.dangerText : AMBER} />
                  </Pressable>
                  {back ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <AppText size={12} weight={800} color={c.textSecondary}>CONDITION</AppText>
                      {(['good', 'fair', 'damaged'] as const).map((k) => <Chip key={k} label={k[0]!.toUpperCase() + k.slice(1)} tone={k === 'damaged' ? 'danger' : 'success'} selected={back === k} onPress={() => setReturned((cur) => ({ ...cur, [m.assetId]: k }))} />)}
                    </View>
                  ) : null}
                </View>
              );
            })}
            {ids.length > 0 ? (
              <Pressable accessibilityRole="button" onPress={() => setPicker(true)} style={{ minHeight: 48, borderRadius: 14, borderWidth: 2, borderColor: c.cardBorder, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}>
                <AppText weight={800}>{data.data?.place ? `Put back in ${data.data.place}` : 'Put back in a different place (optional)'}</AppText>
              </Pressable>
            ) : null}
            {msg ? <AppText accessibilityRole="alert" weight={800} color={c.dangerText}>{msg}</AppText> : null}
          </>
        )}
      </ScrollView>
      <View style={{ padding: 16, paddingTop: 10, backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: c.cardBorder }}>
        {done ? <Button label={assetId ? 'Back to the asset' : 'Done'} onPress={leave} /> : <ActionButton label={`Check in ${ids.length} asset${ids.length === 1 ? '' : 's'}`} color={AMBER} disabled={ids.length === 0 || !person} busy={busy} onPress={() => void submit()} />}
      </View>
      <PlacePicker visible={picker} onClose={() => setPicker(false)} onPick={(id) => { setPlaceId(id); setPicker(false); }} />
      <PersonPicker visible={pickPerson} onClose={() => setPickPerson(false)} onPick={(e) => { setWho(e.id); setReturned({}); setPickPerson(false); }} />
    </ScreenFrame>
  );
}
