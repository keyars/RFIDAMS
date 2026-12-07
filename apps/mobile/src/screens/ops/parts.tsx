import { useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, TextInput, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { tokens } from '../../theme/tokens';
import { openDb } from '../../data/db/open';
import { findAssets, readEmployees, type Employee } from '../../ops/store';
import type { AssetLite, Verdict } from '../../ops/rules';
import { hasInk, type Stroke } from '../../ops/signature';

/** The numbered title of a step; the number becomes a green tick when the step is done. */
export function Step({ n, done, color, children }: { n: number; done: boolean; color: string; children: string }) {
  const { c } = useTheme();
  return (
    <View accessibilityRole="header" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: done ? c.success : color, alignItems: 'center', justifyContent: 'center' }}>
        {done ? <Icon name="check" size={16} color="#FFFFFF" /> : <AppText weight={800} size={14} color="#FFFFFF">{n}</AppText>}
      </View>
      <AppText weight={800} size={13} color={c.textSecondary} style={{ letterSpacing: 0.6 }}>{children.toUpperCase()}</AppText>
    </View>
  );
}

export function SheetFrame({ visible, onClose, title, children }: { visible: boolean; onClose: () => void; title: string; children: React.ReactNode }) {
  const { c } = useTheme();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close" onPress={onClose} style={{ flex: 1, backgroundColor: c.overlay }} />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={{ backgroundColor: c.card, borderTopLeftRadius: tokens.radius.sheet_top, borderTopRightRadius: tokens.radius.sheet_top, padding: 16, gap: 10, height: 480 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <AppText head weight={800} size={19} style={{ flex: 1 }}>{title}</AppText>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={8} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: c.line, alignItems: 'center', justifyContent: 'center' }}><Icon name="close" size={18} color={c.text} /></Pressable>
          </View>
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (t: string) => void; placeholder: string }) {
  const { c } = useTheme();
  return (
    <View style={{ minHeight: 48, borderRadius: 14, borderWidth: 2, borderColor: c.cardBorder, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 }}>
      <Icon name="search" size={18} color={c.muted} />
      <TextInput value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={c.faint} autoCorrect={false} autoCapitalize="none" accessibilityLabel={placeholder} style={{ flex: 1, fontSize: 17, color: c.text, paddingVertical: 10 }} />
    </View>
  );
}

/** Choose a person from the people on this handheld (name or employee code). */
export function PersonPicker({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (e: Employee) => void }) {
  const { c } = useTheme();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Employee[] | null>(null);
  useEffect(() => { if (!visible) { setQ(''); return; } let off = false; const t = setTimeout(() => { void openDb().then((db) => readEmployees(db, q)).then((r) => { if (!off) setRows(r); }).catch(() => { if (!off) setRows([]); }); }, 120); return () => { off = true; clearTimeout(t); }; }, [visible, q]);
  return (
    <SheetFrame visible={visible} onClose={onClose} title="Choose a person">
      <SearchBox value={q} onChange={setQ} placeholder="Name or employee code" />
      <FlatList data={rows ?? []} keyExtractor={(r) => r.id} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8 }}
        ListEmptyComponent={<AppText color={c.muted} style={{ padding: 8 }}>{rows === null ? 'Loading…' : q.trim() ? `Nobody matches “${q.trim()}”.` : 'No people are saved on this handheld yet. Sync, then try again.'}</AppText>}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button" accessibilityLabel={`${item.name}, ${item.code}${item.out ? `, ${item.out} items out` : ''}`} onPress={() => onPick(item)} style={{ minHeight: 56, paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, borderColor: c.cardBorder, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Avatar name={item.name} size={36} />
            <View style={{ flex: 1 }}><AppText weight={800} numberOfLines={1}>{item.name}</AppText><AppText size={13} color={c.muted} numberOfLines={1}>{[item.code, item.title].filter(Boolean).join(' · ')}</AppText></View>
            {item.out ? <AppText size={13} weight={700} color={c.warningText}>{item.out} out</AppText> : null}
          </Pressable>
        )} />
    </SheetFrame>
  );
}

export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
export function Avatar({ name, size = 40, color = '#CA8A04' }: { name: string; size?: number; color?: string }) {
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, alignItems: 'center', justifyContent: 'center' }}><AppText weight={800} size={size * 0.4} color="#FFFFFF">{initials(name)}</AppText></View>;
}

/** Find an asset by code, name, serial, barcode or tag and add it. `check` says which ones may be added and why not. */
export function AssetAdder({ visible, onClose, onAdd, check, added, title = 'Add an asset' }: { visible: boolean; onClose: () => void; onAdd: (a: AssetLite) => void; check: (a: AssetLite) => Verdict; added: Set<string>; title?: string }) {
  const { c } = useTheme();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<AssetLite[]>([]);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { if (!visible) { setQ(''); setNote(null); setRows([]); return; } let off = false; const t = setTimeout(() => { void openDb().then((db) => findAssets(db, q)).then((r) => { if (!off) setRows(r); }).catch(() => { if (!off) setRows([]); }); }, 120); return () => { off = true; clearTimeout(t); }; }, [visible, q]);
  return (
    <SheetFrame visible={visible} onClose={onClose} title={title}>
      <SearchBox value={q} onChange={(t) => { setQ(t); setNote(null); }} placeholder="Code, name, serial or tag" />
      {note ? <AppText size={13} weight={700} color={c.dangerText} accessibilityRole="alert">{note}</AppText> : null}
      <FlatList data={rows} keyExtractor={(r) => r.id} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8 }}
        ListEmptyComponent={<AppText color={c.muted} style={{ padding: 8 }}>{q.trim() ? `Nothing on this handheld matches “${q.trim()}”.` : 'Type a code, name, serial or tag.'}</AppText>}
        renderItem={({ item }) => {
          const v = check(item); const already = added.has(item.id);
          const off = already || !v.ok;
          return (
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: off }} accessibilityLabel={`${item.name}, ${item.asset_code}${already ? ', already added' : !v.ok ? `, ${v.why}` : ''}`}
              onPress={() => { if (already) { setNote('Already added.'); return; } if (!v.ok) { setNote(v.why); return; } onAdd(item); onClose(); }}
              style={{ minHeight: 56, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 14, borderWidth: 1, borderColor: c.cardBorder, opacity: off ? 0.5 : 1 }}>
              <AppText weight={800} numberOfLines={1}>{item.name}</AppText>
              <AppText size={13} color={c.muted} numberOfLines={1}>{item.asset_code}{already ? ' · already added' : !v.ok ? ` · ${v.why}` : ''}</AppText>
            </Pressable>
          );
        }} />
    </SheetFrame>
  );
}

/** A row in an "assets" list, with a remove button. */
export function AssetLine({ title, sub, tag, tagColor, onRemove, right }: { title: string; sub: string; tag?: string; tagColor?: string; onRemove?: () => void; right?: React.ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={{ minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 14, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder }}>
      <View style={{ flex: 1 }}>
        <AppText weight={800} size={15} numberOfLines={1}>{title}</AppText>
        <AppText size={13} color={c.muted} numberOfLines={2}>{sub}</AppText>
      </View>
      {tag ? <AppText size={12} weight={800} color={tagColor ?? c.successText}>{tag}</AppText> : null}
      {right}
      {onRemove ? <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${title}`} onPress={onRemove} hitSlop={8} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}><Icon name="close" size={18} color={c.muted} /></Pressable> : null}
    </View>
  );
}

/** Sign with a finger. Reports the strokes; the parent turns them into the PNG. */
export function SignaturePad({ strokes, onChange, hint, accent }: { strokes: Stroke[]; onChange: (s: Stroke[]) => void; hint: string; accent: string }) {
  const { c } = useTheme();
  const [size, setSize] = useState({ w: 300, h: 140 });
  const live = useRef<Stroke[]>(strokes);
  live.current = strokes;
  const cur = useRef<Stroke | null>(null);
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true, onMoveShouldSetPanResponder: () => true, onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => { cur.current = [{ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY }]; onChange([...live.current, cur.current]); },
    onPanResponderMove: (e) => { if (!cur.current) return; cur.current = [...cur.current, { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY }]; onChange([...live.current.slice(0, -1), cur.current]); },
    onPanResponderRelease: () => { cur.current = null; }, onPanResponderTerminate: () => { cur.current = null; },
  }), [onChange]);
  const signed = hasInk(strokes);
  const d = strokes.map((s) => s.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ') + (s.length === 1 ? ` L${(s[0]!.x + 0.1).toFixed(1)} ${s[0]!.y.toFixed(1)}` : '')).join(' ');
  return (
    <View style={{ gap: 6 }}>
      <View {...pan.panHandlers} accessibilityLabel="Signature area" onLayout={(e) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
        style={{ height: 140, borderRadius: 14, borderWidth: 2, borderStyle: signed ? 'solid' : 'dashed', borderColor: signed ? c.success : c.inputBorder, backgroundColor: c.card, overflow: 'hidden', justifyContent: 'center' }}>
        {!signed ? <AppText color={c.faint} weight={700} style={{ textAlign: 'center' }} pointerEvents="none">{hint}</AppText> : null}
        <Svg width={size.w} height={size.h} style={{ position: 'absolute', left: 0, top: 0 }} pointerEvents="none"><Path d={d} stroke={accent} strokeWidth={2.5} fill="none" strokeLinecap="round" strokeLinejoin="round" /></Svg>
      </View>
      {strokes.length ? <Pressable accessibilityRole="button" onPress={() => onChange([])} style={{ alignSelf: 'flex-end', minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}><AppText weight={800} color={c.primary}>Clear</AppText></Pressable> : null}
    </View>
  );
}

/** The green "done" card at the end of an action. */
export function DoneCard({ title, text, tone = 'success' }: { title: string; text: string; tone?: 'success' | 'warning' }) {
  const { c } = useTheme();
  const bg = tone === 'success' ? c.successTint : c.warningTint, fg = tone === 'success' ? c.successText : c.warningText;
  return (
    <View accessibilityRole="alert" style={{ padding: 16, borderRadius: 16, backgroundColor: bg, gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><Icon name="check" size={22} color={fg} /><AppText head weight={800} size={18} color={fg}>{title}</AppText></View>
      <AppText size={15} color={fg}>{text}</AppText>
    </View>
  );
}

/** The wide bottom button used by every action screen. */
export function ActionButton({ label, color, disabled, busy, onPress }: { label: string; color: string; disabled?: boolean; busy?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!disabled || !!busy }} disabled={disabled || busy} onPress={onPress}
      style={{ minHeight: 56, borderRadius: 16, backgroundColor: color, opacity: disabled ? 0.45 : 1, alignItems: 'center', justifyContent: 'center' }}>
      <AppText head weight={800} size={17} color="#FFFFFF">{busy ? 'Saving…' : label}</AppText>
    </Pressable>
  );
}

/** The big yellow scan button. Without a scanner it explains instead of pretending. */
export function ScanButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={{ minHeight: 56, borderRadius: 16, backgroundColor: '#FACC15', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
      <Icon name="reader" size={20} color="#0B1B3F" /><AppText head weight={800} size={17} color="#0B1B3F">{label}</AppText>
    </Pressable>
  );
}
