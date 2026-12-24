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
import { reader } from '../../reader';
import { useReaderStatus } from '../../reader/useReaderStatus';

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

/** Builds silky-smooth quadratic Bézier SVG path strings from raw touch points. */
function smoothSvgPath(strokes: Stroke[]): string {
  return strokes
    .map((pts) => {
      if (pts.length === 0) return '';
      if (pts.length === 1) {
        const p = pts[0]!;
        return `M${p.x.toFixed(1)} ${p.y.toFixed(1)} L${(p.x + 0.5).toFixed(1)} ${(p.y + 0.5).toFixed(1)}`;
      }
      let d = `M${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)}`;
      for (let i = 1; i < pts.length - 1; i++) {
        const p = pts[i]!;
        const next = pts[i + 1]!;
        const mx = (p.x + next.x) / 2;
        const my = (p.y + next.y) / 2;
        d += ` Q${p.x.toFixed(1)} ${p.y.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
      }
      const last = pts[pts.length - 1]!;
      d += ` L${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
      return d;
    })
    .filter(Boolean)
    .join(' ');
}

/**
 * Full-screen smooth Signature Pad.
 * Shows a compact preview card inline (no scroll conflict), and opens a generous
 * full-screen drawing canvas with quadratic Bézier smoothing when tapped.
 */
export function SignaturePad({
  strokes,
  onChange,
  onCanvasSize,
  hint,
  accent,
}: {
  strokes: Stroke[];
  onChange: (s: Stroke[]) => void;
  onCanvasSize?: (size: { w: number; h: number }) => void;
  hint: string;
  accent: string;
}) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Stroke[]>(strokes);
  const [canvasSize, setCanvasSize] = useState({ w: 360, h: 420 });
  const live = useRef<Stroke[]>(draft);
  live.current = draft;
  const cur = useRef<Stroke | null>(null);

  const openModal = () => {
    setDraft(strokes);
    setOpen(true);
  };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onStartShouldSetPanResponderCapture: () => true,
        onMoveShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponderCapture: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const p = { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY };
          cur.current = [p];
          const next = [...live.current, cur.current];
          live.current = next;
          setDraft(next);
        },
        onPanResponderMove: (e) => {
          if (!cur.current) return;
          const x = e.nativeEvent.locationX;
          const y = e.nativeEvent.locationY;
          const prev = cur.current[cur.current.length - 1];
          if (prev && Math.hypot(x - prev.x, y - prev.y) < 2.2) return;
          cur.current = [...cur.current, { x, y }];
          const next = [...live.current.slice(0, -1), cur.current];
          live.current = next;
          setDraft(next);
        },
        onPanResponderRelease: () => { cur.current = null; },
        onPanResponderTerminate: () => { cur.current = null; },
      }),
    [],
  );

  const signed = hasInk(strokes);
  const previewPath = useMemo(() => smoothSvgPath(strokes), [strokes]);
  const draftPath = useMemo(() => smoothSvgPath(draft), [draft]);

  return (
    <View style={{ gap: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={signed ? 'Edit signature full screen' : 'Tap to sign full screen'}
        onPress={openModal}
        style={({ pressed }) => ({
          height: 120,
          borderRadius: 16,
          borderWidth: 2,
          borderStyle: signed ? 'solid' : 'dashed',
          borderColor: signed ? c.success : c.inputBorder,
          backgroundColor: c.card,
          overflow: 'hidden',
          justifyContent: 'center',
          alignItems: 'center',
          opacity: pressed ? 0.85 : 1,
        })}
      >
        {signed ? (
          <Svg width="100%" height="100%" viewBox={`0 0 ${canvasSize.w} ${canvasSize.h}`} preserveAspectRatio="xMidYMid meet">
            <Path d={previewPath} stroke={accent} strokeWidth={3.5} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </Svg>
        ) : (
          <View style={{ alignItems: 'center', gap: 4, paddingHorizontal: 16 }}>
            <AppText size={16} weight={800} color={c.primary}>Tap to Sign Full Screen</AppText>
            <AppText size={13} color={c.muted}>{hint}</AppText>
          </View>
        )}
      </Pressable>

      {signed ? (
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 16 }}>
          <Pressable accessibilityRole="button" onPress={openModal} style={{ minHeight: 40, justifyContent: 'center', paddingHorizontal: 6 }}>
            <AppText weight={800} color={c.primary}>Re-sign</AppText>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => onChange([])} style={{ minHeight: 40, justifyContent: 'center', paddingHorizontal: 6 }}>
            <AppText weight={800} color={c.dangerText}>Remove</AppText>
          </Pressable>
        </View>
      ) : null}

      <Modal visible={open} animationType="slide" presentationStyle="fullScreen" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, backgroundColor: '#F8FAFC', paddingTop: 54, paddingBottom: 32, paddingHorizontal: 18, gap: 14 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View>
              <AppText head weight={800} size={20} color="#0F172A">Sign Here</AppText>
              <AppText size={13} color="#64748B">{hint}</AppText>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => setOpen(false)}
              style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: '#E2E8F0' }}
            >
              <AppText weight={800} color="#334155">Cancel</AppText>
            </Pressable>
          </View>

          <View
            {...pan.panHandlers}
            onLayout={(e) => {
              const s = { w: Math.max(200, Math.round(e.nativeEvent.layout.width)), h: Math.max(240, Math.round(e.nativeEvent.layout.height)) };
              setCanvasSize(s);
              onCanvasSize?.(s);
            }}
            style={{
              flex: 1,
              borderRadius: 20,
              borderWidth: 2,
              borderColor: '#CBD5E1',
              backgroundColor: '#FFFFFF',
              overflow: 'hidden',
            }}
          >
            {/* Subtle signature guide line */}
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                left: 24,
                right: 24,
                bottom: '28%',
                borderBottomWidth: 1.5,
                borderStyle: 'dashed',
                borderColor: '#CBD5E1',
                paddingBottom: 6,
              }}
            >
              {draft.length === 0 ? (
                <AppText size={14} color="#94A3B8" style={{ textAlign: 'center' }}>
                  Draw your signature smoothly above this line
                </AppText>
              ) : null}
            </View>
            <Svg width={canvasSize.w} height={canvasSize.h} style={{ position: 'absolute', top: 0, left: 0 }} pointerEvents="none">
              <Path d={draftPath} stroke={accent} strokeWidth={3.5} fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </Svg>
          </View>

          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Pressable
              accessibilityRole="button"
              disabled={draft.length === 0}
              onPress={() => setDraft((d) => d.slice(0, -1))}
              style={{ flex: 1, minHeight: 52, borderRadius: 14, borderWidth: 1.5, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', opacity: draft.length ? 1 : 0.45 }}
            >
              <AppText weight={800} color="#334155">Undo</AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={draft.length === 0}
              onPress={() => setDraft([])}
              style={{ flex: 1, minHeight: 52, borderRadius: 14, borderWidth: 1.5, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', opacity: draft.length ? 1 : 0.45 }}
            >
              <AppText weight={800} color="#B91C1C">Clear</AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                onCanvasSize?.(canvasSize);
                onChange(draft);
                setOpen(false);
              }}
              style={{ flex: 1.6, minHeight: 52, borderRadius: 14, backgroundColor: '#0F766E', alignItems: 'center', justifyContent: 'center' }}
            >
              <AppText weight={800} color="#FFFFFF">{hasInk(draft) ? 'Save Signature' : 'Done'}</AppText>
            </Pressable>
          </View>
        </View>
      </Modal>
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

/** The RFID scan button: completely inactive/disabled when no scanner is connected, fully active when connected. */
export function ScanButton({ label, onPress }: { label: string; onPress: () => void }) {
  const status = useReaderStatus();
  const ready = reader.integrated && status.connected;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !ready }}
      disabled={!ready}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 56,
        borderRadius: 16,
        backgroundColor: ready ? '#FACC15' : '#E2E8F0',
        opacity: ready ? (pressed ? 0.8 : 1) : 0.55,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 10,
        paddingHorizontal: 14,
      })}
    >
      <Icon name="reader" size={20} color={ready ? '#0B1B3F' : '#64748B'} />
      <AppText head weight={800} size={16} color={ready ? '#0B1B3F' : '#64748B'}>
        {ready ? label : `${label} (Scanner off)`}
      </AppText>
    </Pressable>
  );
}
