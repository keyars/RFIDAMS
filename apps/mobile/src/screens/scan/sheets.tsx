import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, TextInput, View } from 'react-native';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { tokens } from '../../theme/tokens';
import { useSync } from '../../sync/syncStore';
import { useLocal } from '../../inventory/hooks';
import { readLocations } from '../../inventory/tree';
import { openDb } from '../../data/db/open';
import type { AuditSession } from '../../scan/audit';
import type { ItemView } from '../../scan/items';
import { departmentOptions, type DeptOption } from '../../scan/departments';
import { candidatesForLink, type Candidate } from '../../scan/candidates';
import { filterPlaces } from '../../scan/places';
import { dateInZone, formatDate } from '../../dashboard/dates';
import type { AuditAction, NewAsset } from '../../scan/types';
import { KIND_COLOR } from './kinds';
import { usePlaces } from './usePlaces';

export type Decide = (key: string, action: AuditAction, extra?: { linkedAssetId?: string | null; locationId?: string | null; newAsset?: NewAsset | null; note?: string | null }) => Promise<string | null>;
type Common = { visible: boolean; onClose: () => void; session: AuditSession; item: ItemView | null; decide: Decide };

/** The frame every decision sheet shares: a coloured word, the item, a close button, scrolling content and one big button. */
function SheetShell({ visible, onClose, word, color, title, sub, children, footer }: { visible: boolean; onClose: () => void; word: string; color: string; title: string; sub?: string | null; children: ReactNode; footer: ReactNode }) {
  const { c } = useTheme();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close" onPress={onClose} style={{ flex: 1, backgroundColor: c.overlay }} />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View accessibilityViewIsModal accessibilityLabel={word} style={{ backgroundColor: c.card, borderTopLeftRadius: tokens.radius.sheet_top, borderTopRightRadius: tokens.radius.sheet_top, padding: 16, paddingTop: 10, gap: 10, maxHeight: '88%' }}>
          <View style={{ alignSelf: 'center', width: 44, height: 5, borderRadius: 3, backgroundColor: c.inputBorder }} />
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <AppText size={13} weight={800} color={color} style={{ letterSpacing: 0.6 }}>{word}</AppText>
              <AppText head weight={800} size={21} numberOfLines={2}>{title}</AppText>
              {sub ? <AppText size={14} color={c.muted} numberOfLines={2}>{sub}</AppText> : null}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={8} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.line, alignItems: 'center', justifyContent: 'center' }}><Icon name="close" size={18} color={c.text} /></Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 10, paddingBottom: 4 }}>{children}</ScrollView>
          {footer}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function Label({ children }: { children: string }) {
  const { c } = useTheme();
  return <AppText size={13} weight={800} color={c.textSecondary} style={{ letterSpacing: 0.6, marginTop: 4 }}>{children}</AppText>;
}

/** A radio card, as in the designs: title, small line, and a coloured border when chosen. */
export function Option({ title, sub, selected, color, tint, onPress, disabled }: { title: string; sub?: string | null; selected: boolean; color: string; tint: string; onPress: () => void; disabled?: boolean }) {
  const { c } = useTheme();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ selected, disabled: !!disabled }} accessibilityLabel={`${title}${sub ? `, ${sub}` : ''}`} disabled={disabled} onPress={onPress}
      style={{ minHeight: 56, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 14, backgroundColor: selected ? tint : c.card, borderWidth: 2, borderColor: selected ? color : c.cardBorder, flexDirection: 'row', alignItems: 'center', gap: 12, opacity: disabled ? 0.5 : 1 }}>
      <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: selected ? color : c.inputBorder, alignItems: 'center', justifyContent: 'center' }}>{selected ? <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: color }} /> : null}</View>
      <View style={{ flex: 1 }}>
        <AppText weight={800} size={16} numberOfLines={2}>{title}</AppText>
        {sub ? <AppText size={13} color={c.muted} numberOfLines={1}>{sub}</AppText> : null}
      </View>
    </Pressable>
  );
}

export function BigButton({ label, color, onPress, disabled, busy }: { label: string; color: string; onPress: () => void; disabled?: boolean; busy?: boolean }) {
  const { c } = useTheme();
  const off = disabled || busy;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!off }} disabled={off} onPress={onPress} style={{ minHeight: 56, borderRadius: 16, backgroundColor: off ? '#D5DCE8' : color, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, paddingHorizontal: 12 }}>
      {busy ? <ActivityIndicator color="#FFFFFF" /> : null}
      <AppText head weight={800} size={17} color={off ? c.muted : '#FFFFFF'} numberOfLines={2} style={{ textAlign: 'center' }}>{label}</AppText>
    </Pressable>
  );
}

const Error = ({ text }: { text: string | null }) => { const { c } = useTheme(); return text ? <AppText size={14} weight={700} color={c.dangerText}>{text}</AppText> : null; };

/** The "department" list used by three sheets: the offered places, and "Choose another place". */
function DepartmentList({ session, homeId, value, onChange, color, tint, hints }: { session: AuditSession; homeId?: string | null; value: string | null; onChange: (id: string) => void; color: string; tint: string; hints?: { here?: string; home?: string } }) {
  const { c } = useTheme();
  const locs = useLocal(readLocations, []);
  const [picker, setPicker] = useState(false);
  const base = useMemo(() => (locs.data ? departmentOptions({ locations: locs.data, hereId: session.locationId, homeId, hints }) : []), [locs.data, session.locationId, homeId, hints?.here, hints?.home]);
  const extra = value && !base.some((o) => o.id === value) ? (locs.data?.find((l) => l.id === value) ?? null) : null;
  const list: DeptOption[] = extra ? [...base, { id: extra.id, name: extra.name?.trim() || 'Unnamed location', hint: null }] : base;
  return (
    <View style={{ gap: 8 }}>
      {locs.loading && !list.length ? <ActivityIndicator color={color} /> : null}
      {list.map((o) => <Option key={o.id} title={o.name} sub={o.hint} selected={value === o.id} color={color} tint={tint} onPress={() => onChange(o.id)} />)}
      <Pressable accessibilityRole="button" onPress={() => setPicker(true)} style={{ minHeight: 48, borderRadius: 14, borderWidth: 2, borderStyle: 'dashed', borderColor: c.inputBorder, alignItems: 'center', justifyContent: 'center' }}><AppText weight={800} size={15} color={color}>Choose another place</AppText></Pressable>
      <PlacePicker visible={picker} onClose={() => setPicker(false)} onPick={(id) => { onChange(id); setPicker(false); }} />
    </View>
  );
}

/** Search every place on this handheld and pick one. */
export function PlacePicker({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (id: string) => void }) {
  const { c } = useTheme();
  const places = usePlaces();
  const [q, setQ] = useState('');
  useEffect(() => { if (!visible) setQ(''); }, [visible]);
  const results = useMemo(() => (q.trim() ? filterPlaces(places.tree, q, 40) : []), [q, places.tree]);
  const idle = useMemo(() => [...places.tasks, ...places.recent].map((p) => ({ id: p.id, name: p.name })), [places.tasks, places.recent]);
  const rows = q.trim() ? results.map((n) => ({ id: n.id, name: n.name })) : idle;
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close" onPress={onClose} style={{ flex: 1, backgroundColor: c.overlay }} />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={{ backgroundColor: c.card, borderTopLeftRadius: tokens.radius.sheet_top, borderTopRightRadius: tokens.radius.sheet_top, padding: 16, gap: 10, height: 460 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <AppText head weight={800} size={19} style={{ flex: 1 }}>Choose a place</AppText>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={8} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.line, alignItems: 'center', justifyContent: 'center' }}><Icon name="close" size={18} color={c.text} /></Pressable>
          </View>
          <View style={{ minHeight: 48, borderRadius: 14, borderWidth: 2, borderColor: c.cardBorder, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 }}>
            <Icon name="search" size={18} color={c.muted} />
            <TextInput value={q} onChangeText={setQ} placeholder="Room, floor, department…" placeholderTextColor={c.faint} autoCorrect={false} accessibilityLabel="Search places" style={{ flex: 1, fontSize: 16, color: c.text, paddingVertical: 8 }} />
          </View>
          <FlatList data={rows} keyExtractor={(r) => r.id} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8 }}
            ListEmptyComponent={<AppText color={c.muted} style={{ padding: 8 }}>{q.trim() ? `No place is called “${q.trim()}”.` : 'Type to search all places.'}</AppText>}
            renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => onPick(item.id)} style={{ minHeight: 52, paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, borderColor: c.cardBorder, justifyContent: 'center' }}><AppText weight={800} size={16} numberOfLines={1}>{item.name}</AppText></Pressable>} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const useCategories = () => useLocal(async (db) => ({
  cats: await db.all<{ id: string; name: string | null }>('SELECT id, name FROM categories ORDER BY sort_order, name COLLATE NOCASE'),
  subs: await db.all<{ id: string; category_id: string | null; name: string | null }>('SELECT id, category_id, name FROM sub_categories ORDER BY name COLLATE NOCASE'),
}), []);

const placeName = (locs: Array<{ id: string; name: string | null }> | null, id: string | null) => (id ? locs?.find((l) => l.id === id)?.name?.trim() ?? null : null);

/** SC-03b and SC-03c: an unknown tag is given to an existing untagged asset, or to a new asset. Also Report and Ignore. */
export function UnknownSheet({ visible, onClose, session, item, decide }: Common) {
  const { c } = useTheme();
  const perms = useSync((s) => s.settings?.permissions ?? []);
  const canLink = perms.includes('tag.bind_handheld');
  const canCreate = perms.includes('asset.create') && perms.includes('tag.bind_handheld');
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [list, setList] = useState<Candidate[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState('');
  const [cat, setCat] = useState<string | null>(null);
  const [sub, setSub] = useState<string | null>(null);
  const [dept, setDept] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState<null | 'report'>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showAllCats, setShowAllCats] = useState(false);
  const cats = useCategories();
  const key = item?.key ?? '';
  const taken = session.allDecisions().filter((d) => d.action === 'linked_existing_asset' && d.key !== key).map((d) => d.linkedAssetId!).filter(Boolean);

  // Start from what was decided before (changing a decision), else from the defaults.
  useEffect(() => {
    if (!visible || !item) return;
    const d = session.decisionFor(item.key);
    setErr(null); setBusy(false); setAsking(null); setNote(d?.action === 'reported' ? d.note ?? '' : '');
    setMode(d?.action === 'created_new_asset' || (!canLink && canCreate) ? 'new' : 'existing');
    setPicked(d?.linkedAssetId ?? null); setQuery('');
    setName(d?.newAsset?.name ?? ''); setCat(d?.newAsset?.categoryId ?? null); setSub(null); setDept(d?.newAsset?.locationId ?? session.locationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, item?.key]);

  useEffect(() => {
    if (!visible || mode !== 'existing' || !canLink) return;
    let off = false;
    setLoading(true);
    const t = setTimeout(async () => {
      try { const rows = await candidatesForLink(await openDb(), { herePath: session.locationPath, query, taken, limit: 51 }); if (!off) { setMore(rows.length > 50); setList(rows.slice(0, 50)); } }
      catch { if (!off) setList([]); } finally { if (!off) setLoading(false); }
    }, query ? 200 : 0);
    return () => { off = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, mode, query, canLink, session.locationPath]);

  if (!item) return null;
  const col = KIND_COLOR.unknown;
  const catList = cats.data?.cats ?? [];
  const subs = (cats.data?.subs ?? []).filter((s) => s.category_id === cat);
  const shownCats = showAllCats ? catList : catList.slice(0, 6);
  const run = async (action: AuditAction, extra: Parameters<Decide>[2] = {}) => { setBusy(true); const e = await decide(item.key, action, extra); setBusy(false); if (e) setErr(e); else onClose(); };
  const nameOk = name.trim().length > 0 && name.trim().length <= 200;

  return (
    <SheetShell visible={visible} onClose={onClose} word="UNKNOWN TAG" color={col.text} title={`New tag · ${item.shortEpc ?? '—'}`} sub="Not linked to any asset in the register"
      footer={(
        <View style={{ gap: 8 }}>
          {asking === 'report' ? (
            <View style={{ gap: 8 }}>
              <TextInput value={note} onChangeText={setNote} placeholder="Where did you find it? (optional)" placeholderTextColor={c.faint} maxLength={500} multiline accessibilityLabel="Note for the office" style={{ minHeight: 56, borderRadius: 12, borderWidth: 2, borderColor: c.inputBorder, padding: 12, fontSize: 16, color: c.text }} />
              <BigButton label="Report to office" color={col.fg} busy={busy} onPress={() => void run('reported', { note })} />
            </View>
          ) : mode === 'existing' ? (
            canLink ? <BigButton label="Assign tag" color={col.fg} disabled={!picked} busy={busy} onPress={() => void run('linked_existing_asset', { linkedAssetId: picked })} /> : null
          ) : (
            <BigButton label="Create asset and assign tag" color={col.fg} disabled={!nameOk || !cat || !dept} busy={busy} onPress={() => void run('created_new_asset', { newAsset: { name: name.trim(), categoryId: cat!, locationId: dept! } })} />
          )}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Pressable accessibilityRole="button" onPress={() => setAsking(asking ? null : 'report')} style={{ flex: 1, minHeight: 44, borderRadius: 12, borderWidth: 2, borderColor: c.inputBorder, alignItems: 'center', justifyContent: 'center' }}><AppText weight={800} size={14}>{asking ? 'Back' : 'Report to office'}</AppText></Pressable>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void run('ignored')} style={{ flex: 1, minHeight: 44, borderRadius: 12, borderWidth: 2, borderColor: c.inputBorder, alignItems: 'center', justifyContent: 'center' }}><AppText weight={800} size={14}>Ignore this tag</AppText></Pressable>
          </View>
        </View>
      )}>
      <Error text={err} />
      <Label>ASSIGN THIS TAG TO</Label>
      <Option title="An existing asset" sub={canLink ? 'Known asset that has no tag yet' : 'Your role cannot link tags on a handheld'} selected={mode === 'existing'} color={col.fg} tint={col.tint} disabled={!canLink} onPress={() => setMode('existing')} />
      <Option title="A new asset" sub={canCreate ? 'Register it now and link this tag' : 'Your role cannot create assets on a handheld'} selected={mode === 'new'} color={col.fg} tint={col.tint} disabled={!canCreate} onPress={() => setMode('new')} />

      {mode === 'existing' && canLink ? (
        <>
          <Label>PICK THE ASSET</Label>
          <View style={{ minHeight: 48, borderRadius: 14, borderWidth: 2, borderColor: c.cardBorder, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 }}>
            <Icon name="search" size={18} color={c.muted} />
            <TextInput value={query} onChangeText={setQuery} placeholder="Name, code or serial" placeholderTextColor={c.faint} autoCorrect={false} accessibilityLabel="Search untagged assets" style={{ flex: 1, fontSize: 16, color: c.text, paddingVertical: 8 }} />
          </View>
          {loading && !list.length ? <ActivityIndicator color={col.fg} /> : null}
          {list.map((a) => <Option key={a.id} title={`Link to ${a.code ?? 'asset'} · ${a.name}`} sub={`Untagged${a.locationName ? ` · ${a.locationName}` : ''}`} selected={picked === a.id} color={col.fg} tint={col.tint} onPress={() => setPicked(a.id)} />)}
          {more ? <AppText size={13} color={c.muted}>Showing the first 50. Type to narrow the list.</AppText> : null}
          {!loading && !list.length ? <AppText color={c.muted}>{query.trim() ? `No untagged asset matches “${query.trim()}”.` : 'No untagged assets on this handheld. Download the place, or choose “A new asset”.'}</AppText> : null}
        </>
      ) : null}

      {mode === 'new' && canCreate ? (
        <>
          <Label>ASSET NAME</Label>
          <TextInput value={name} onChangeText={setName} maxLength={200} placeholder="For example HP EliteBook 840 G10" placeholderTextColor={c.faint} accessibilityLabel="Asset name" style={{ minHeight: 52, borderRadius: 14, borderWidth: 2, borderColor: name.trim() ? col.fg : c.cardBorder, paddingHorizontal: 14, fontSize: 17, fontWeight: '700', color: c.text }} />
          {!name.trim() && err === null ? <AppText size={13} color={c.muted}>Give the asset a name</AppText> : null}
          <Label>CATEGORY</Label>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {shownCats.map((k) => <Pressable key={k.id} accessibilityRole="radio" accessibilityState={{ selected: cat === k.id }} onPress={() => { setCat(k.id); setSub(null); }} style={{ minHeight: 40, paddingHorizontal: 16, borderRadius: 999, borderWidth: 2, borderColor: cat === k.id ? col.fg : c.cardBorder, backgroundColor: cat === k.id ? col.tint : c.card, justifyContent: 'center' }}><AppText weight={800} size={15} color={cat === k.id ? col.text : c.text}>{k.name?.trim() || 'Unnamed'}</AppText></Pressable>)}
            {catList.length > 6 && !showAllCats ? <Pressable accessibilityRole="button" onPress={() => setShowAllCats(true)} style={{ minHeight: 40, paddingHorizontal: 16, borderRadius: 999, borderWidth: 2, borderStyle: 'dashed', borderColor: c.inputBorder, justifyContent: 'center' }}><AppText weight={800} size={15} color={col.text}>More</AppText></Pressable> : null}
          </View>
          {!catList.length && !cats.loading ? <AppText color={c.dangerText}>No categories are on this handheld yet. Sync, then try again.</AppText> : null}
          {subs.length ? (<><Label>SUB-CATEGORY</Label><View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{subs.map((k) => <Pressable key={k.id} accessibilityRole="radio" accessibilityState={{ selected: sub === k.id }} onPress={() => setSub(sub === k.id ? null : k.id)} style={{ minHeight: 40, paddingHorizontal: 16, borderRadius: 999, borderWidth: 2, borderColor: sub === k.id ? col.fg : c.cardBorder, backgroundColor: sub === k.id ? col.tint : c.card, justifyContent: 'center' }}><AppText weight={800} size={15}>{k.name?.trim() || 'Unnamed'}</AppText></Pressable>)}</View></>) : null}
          <AppText size={13} color={c.muted}>Gets the next asset ID. Other details can be completed on the web admin.</AppText>
          <Label>DEPARTMENT</Label>
          <DepartmentList session={session} value={dept} onChange={setDept} color={col.fg} tint={col.tint} />
        </>
      ) : null}
    </SheetShell>
  );
}

/** SC-03d: an asset that was lost has been read here. Found or misplaced, and where it belongs now. */
export function LostSheet({ visible, onClose, session, item, decide }: Common) {
  const col = KIND_COLOR.found_from_lost;
  const settings = useSync((x) => x.settings);
  const [as, setAs] = useState<'found' | 'misplaced'>('found');
  const [dept, setDept] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locs = useLocal(readLocations, []);
  useEffect(() => {
    if (!visible || !item) return;
    const d = session.decisionFor(item.key);
    setErr(null); setBusy(false); setAs(d?.action === 'marked_misplaced' ? 'misplaced' : 'found'); setDept(d?.locationId ?? session.locationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, item?.key]);
  if (!item) return null;
  const name = placeName(locs.data, dept) ?? 'this place';
  const since = item.lostSince ? `Lost since ${formatDate(dateInZone(item.lostSince, settings?.company.timeZone ?? 'UTC'), settings?.company.dateFormat ?? 'DD MMM YYYY', false)}` : 'Lost';
  const go = async () => { setBusy(true); const e = await decide(item.key, as === 'found' ? 'marked_found' : 'marked_misplaced', { locationId: dept }); setBusy(false); if (e) setErr(e); else onClose(); };
  return (
    <SheetShell visible={visible} onClose={onClose} word="FOUND FROM LOST" color={col.fg} title={`${item.name}${item.code ? ` · ${item.code}` : ''}`} sub={`${since}${item.homeName ? ` · home ${item.homeName}` : ''}`}
      footer={<BigButton label={`${as === 'found' ? 'Mark found' : 'Mark misplaced'} · ${name}`} color={col.fg} disabled={!dept || item.gone} busy={busy} onPress={() => void go()} />}>
      <Error text={err ?? (item.gone ? 'This asset is no longer on this handheld. Sync, then try again.' : null)} />
      <Label>MARK IT AS</Label>
      <Option title="Found" sub="It belongs here now" selected={as === 'found'} color={col.fg} tint={col.tint} onPress={() => setAs('found')} />
      <Option title="Misplaced" sub="Recovered, but it belongs somewhere else" selected={as === 'misplaced'} color={col.fg} tint={col.tint} onPress={() => setAs('misplaced')} />
      <Label>SET ITS DEPARTMENT TO</Label>
      <DepartmentList session={session} homeId={item.homeLocationId} value={dept} onChange={setDept} color={col.fg} tint={col.tint} />
    </SheetShell>
  );
}

const MISPLACED_HINTS = { here: 'Scanning now · move it here', home: 'Its home · keep and flag to return' };

/** SC-03e: an asset from another place was read here. Move it here, or keep its home and flag it. */
export function MisplacedSheet({ visible, onClose, session, item, decide }: Common) {
  const col = KIND_COLOR.misplaced;
  const rule = useSync((s) => s.settings?.rules.misplacedAction ?? null);
  const [dept, setDept] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locs = useLocal(readLocations, []);
  useEffect(() => {
    if (!visible || !item) return;
    const d = session.decisionFor(item.key);
    setErr(null); setBusy(false); setDept(d ? (d.action === 'flagged_to_return' ? item.homeLocationId : d.locationId ?? session.locationId) : session.locationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, item?.key]);
  if (!item) return null;
  const keep = !!dept && dept === item.homeLocationId;
  const name = placeName(locs.data, dept) ?? 'this place';
  const go = async () => { setBusy(true); const e = keep ? await decide(item.key, 'flagged_to_return') : await decide(item.key, 'department_changed', { locationId: dept }); setBusy(false); if (e) setErr(e); else onClose(); };
  const hint = rule === 'move_automatically' ? 'Your company moves misplaced assets here automatically after approval.' : rule === 'ignore' ? 'Your company does not move assets from audits. The choice is recorded for the reviewer.' : null;
  return (
    <SheetShell visible={visible} onClose={onClose} word="MISPLACED" color={col.fg} title={`${item.name}${item.code ? ` · ${item.code}` : ''}`} sub={item.homeName ? `Home: ${item.homeName}` : null}
      footer={<BigButton label={keep ? `Keep in ${name} and flag to return` : `Change department to ${name}`} color={col.fg} disabled={!dept || item.gone} busy={busy} onPress={() => void go()} />}>
      <Error text={err ?? (item.gone ? 'This asset is no longer on this handheld. Sync, then try again.' : null)} />
      <Label>DEPARTMENT</Label>
      <DepartmentList session={session} homeId={item.homeLocationId} value={dept} onChange={setDept} color={col.fg} tint={col.tint} hints={MISPLACED_HINTS} />
      {hint ? <AppText size={13} color="#8A4B00">{hint}</AppText> : null}
    </SheetShell>
  );
}
