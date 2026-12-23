import { useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, TextInput, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import { CameraQrScannerModal } from '../../ui/CameraQrScannerModal';
import { reader, requireScanner } from '../../reader';
import { useTheme } from '../../theme/ThemeProvider';
import { ApiError, enc, handheldCall } from '../../api/client';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { useShell } from '../../state/shellStore';
import { serverNow } from '../../sync/syncStore';
import { dateInZone } from '../../dashboard/dates';
import { assetBadge } from '../../inventory/badges';
import { useClock } from '../../inventory/hooks';
import { addRecentSearch, clearRecentSearches, recentSearches, searchLocal, type SearchHit } from '../../inventory/queries';
import { fold } from '../../inventory/text';
import { InfoStrip } from './parts';

type Remote = { id: string; asset_code: string; name: string; status: string | null; location_id: string | null; location_name: string | null; last_seen_at: string | null; missing_since: string | null; matched: string };
type Row = { id: string; code: string; name: string; where: string; note: string; badge: ReturnType<typeof assetBadge>; remote: boolean };

/** I-06: type or scan; answers come from the handheld at once and, when online, from the rest of the branch. */
export function I06Search() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const params = (useRoute().params ?? {}) as { scan?: boolean; initialQuery?: string };
  const clock = useClock();
  const online = useShell((s) => s.online);
  const [text, setText] = useState(params.initialQuery ?? '');
  const [qrOpen, setQrOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remoteFailed, setRemoteFailed] = useState(false);
  const run = useRef(0);
  const input = useRef<TextInput>(null);
  const q = fold(text);

  useEffect(() => { void openDb().then(recentSearches).then(setRecent).catch(() => setRecent([])); }, []);
  useEffect(() => {
    if (params.initialQuery) setText(params.initialQuery);
  }, [params.initialQuery]);
  useEffect(() => {
    if (params.scan) {
      if (reader.integrated) requireScanner();
      else setQrOpen(true);
    }
  }, [params.scan]);

  useEffect(() => {
    if (!clock) return;
    if (!q) { setRows([]); setError(null); setSearching(false); setRemoteFailed(false); return; }
    const mine = ++run.current;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const db = await openDb();
        const hits = await searchLocal(db, text);
        if (mine !== run.current) return;
        const ctx = { today: clock.today, timeZone: clock.timeZone, nowMs: serverNow() };
        const local: Row[] = hits.map((h: SearchHit) => ({ id: h.id, code: h.asset_code, name: h.name, where: h.location_name ?? '—', note: h.matched, badge: assetBadge(h, ctx), remote: false }));
        setRows(local); setError(null); setSearching(false);
        const d = useDevice.getState();
        if (online && d.server && d.deviceId && d.token && d.workingBranch && text.trim().length >= 2) {
          try {
            const res = await handheldCall<{ rows: Remote[] }>('GET', `assets/search?branch=${d.workingBranch.id}&limit=50&q=${enc(text.trim())}`, { server: d.server, deviceId: d.deviceId, token: d.token });
            if (mine !== run.current) return;
            const have = new Set(local.map((r) => r.id));
            const extra: Row[] = res.rows.filter((r) => !have.has(r.id)).map((r) => ({
              id: r.id, code: r.asset_code, name: r.name, where: r.location_name ?? '—', note: `not on this handheld · ${r.matched}`,
              badge: assetBadge({ last_audited_at: null, last_seen_at: r.last_seen_at, missing_since: r.missing_since, location_id: r.location_id, last_seen_location_id: null }, ctx), remote: true,
            }));
            setRows([...local, ...extra]); setRemoteFailed(false);
          } catch (e) { if (mine === run.current) setRemoteFailed(!(e instanceof ApiError && e.status === 400)); }
        }
      } catch (e) { if (mine === run.current) { setError(e instanceof Error ? e.message : 'Could not search the saved assets.'); setSearching(false); } }
    }, 150);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, clock?.today, online]);

  const open = async (r: Row) => {
    try { const db = await openDb(); await addRecentSearch(db, text, Date.now()); } catch { /* the list of recent searches is a convenience only */ }
    nav.navigate('I-08', { id: r.id, remote: r.remote });
  };
  const tone = (t: string) => (t === 'good' ? c.successText : t === 'warn' ? c.warningText : t === 'bad' ? c.dangerText : c.textSecondary);
  const capped = rows.length >= 100;

  return (
    <ScreenFrame routeId="I-06" frame="inner" title="Search assets" sub="ID, name, serial, custodian or tag">
      <View style={{ flexDirection: 'row', gap: 10, padding: 16, paddingBottom: 8 }}>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, paddingHorizontal: 14, borderRadius: 16, backgroundColor: c.card, borderColor: '#0284C7', borderWidth: 2 }}>
          <Icon name="search" size={20} color={c.muted} />
          <TextInput
            ref={input} value={text} onChangeText={setText} autoFocus autoCorrect={false} autoCapitalize="none" returnKeyType="search" maxLength={100} accessibilityLabel="Search assets"
            placeholder="Code, name, serial or EPC" placeholderTextColor={c.faint} style={{ flex: 1, fontSize: 17, color: c.text, paddingVertical: 10 }}
          />
          {text ? <Pressable accessibilityRole="button" accessibilityLabel="Clear" onPress={() => { setText(''); input.current?.focus(); }} style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: c.line, alignItems: 'center', justifyContent: 'center' }}><Icon name="close" size={16} /></Pressable> : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={reader.integrated ? 'Scan to search' : 'Scan QR code to search'}
          onPress={() => { if (reader.integrated) requireScanner(); else setQrOpen(true); }}
          style={{ minWidth: 76, borderRadius: 16, backgroundColor: reader.integrated ? '#FACC15' : c.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 }}
        >
          <AppText size={16} weight={800} color={reader.integrated ? '#0B1B3F' : '#FFFFFF'}>{reader.integrated ? 'Scan' : 'QR'}</AppText>
        </Pressable>
      </View>

      <FlatList
        data={q ? rows : []} keyExtractor={(r) => r.id} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 10, flexGrow: 1 }}
        ListHeaderComponent={q ? <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><AppText size={14} color={c.muted}>{searching ? 'Searching…' : `${rows.length}${capped ? '+' : ''} ${rows.length === 1 ? 'result' : 'results'}`}</AppText><AppText size={14} color={c.muted}>{online ? (remoteFailed ? 'Offline data' : 'Offline and online') : 'Offline data'}</AppText></View> : null}
        ListEmptyComponent={q
          ? (error ? <EmptyState title="Could not search" hint={error} /> : searching ? null : <EmptyState title={`No asset matches “${text.trim()}”`} hint="Check the spelling, or try a shorter part of the code, name or serial." />)
          : (
            <View style={{ gap: 10 }}>
              {recent.length > 0 ? (
                <>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <AppText head weight={800} size={16}>Recent searches</AppText>
                    <Pressable accessibilityRole="button" hitSlop={8} onPress={async () => { await clearRecentSearches(await openDb()); setRecent([]); }}><AppText size={14} weight={700} color={c.primary}>Clear</AppText></Pressable>
                  </View>
                  {recent.map((r) => (
                    <Pressable key={r} accessibilityRole="button" onPress={() => setText(r)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 14, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth }}>
                      <Icon name="clock" size={18} color={c.muted} /><AppText size={16}>{r}</AppText>
                    </Pressable>
                  ))}
                </>
              ) : <EmptyState title="Search your assets" hint="Type part of a code, name, serial number, custodian or tag number." />}
            </View>
          )}
        renderItem={({ item: r }) => (
          <Pressable accessibilityRole="button" accessibilityLabel={`${r.code}, ${r.name}`} onPress={() => void open(r)} style={{ padding: 14, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, gap: 2 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
              <AppText size={13} weight={700} color={c.primary}>{r.code}</AppText>
              {r.badge ? <AppText size={13} weight={800} color={tone(r.badge.tone)}>{r.badge.label}</AppText> : null}
            </View>
            <AppText head weight={800} size={17} numberOfLines={1}>{r.name}</AppText>
            <AppText size={13} color={c.muted} numberOfLines={1}>{r.where} · {r.note}</AppText>
          </Pressable>
        )}
        ListFooterComponent={q ? <View style={{ marginTop: 6 }}><InfoStrip><AppText size={13} color={c.primary}>{capped ? 'Showing the first 100. Type more to narrow it down. ' : ''}Only assets on this handheld are searched while offline. Online, results also come from other locations.</AppText></InfoStrip></View> : null}
      />
      <CameraQrScannerModal
        visible={qrOpen}
        title="Scan Asset QR / Barcode"
        subtitle="Point camera at an asset QR or barcode label to search"
        onClose={() => setQrOpen(false)}
        onScan={(code) => {
          setQrOpen(false);
          const trimmed = code.trim();
          if (trimmed) setText(trimmed);
        }}
      />
    </ScreenFrame>
  );
}
export { dateInZone };
