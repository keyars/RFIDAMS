import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { requireScanner } from '../../reader';
import { useTheme } from '../../theme/ThemeProvider';
import { ago, timeInZone } from '../../dashboard/dates';
import { int } from '../../dashboard/format';
import { clearRecentAssets, recentAssets } from '../../inventory/queries';
import { useClock, useLocal } from '../../inventory/hooks';
import { useSync, serverNow } from '../../sync/syncStore';
import { syncBranch } from '../../sync/engine';
import { useDevice } from '../../device/deviceStore';
import { useShell } from '../../state/shellStore';
import { AssetRowView, IconSquare, InfoStrip } from './parts';
import { useState } from 'react';

/** I-01: where people start. Everything on it is counted from the handheld's own copy. */
export function I01Inventory() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const sync = useSync();
  const online = useShell((s) => s.online);
  const clock = useClock();
  const [refreshing, setRefreshing] = useState(false);
  const { data, error, loading, reload } = useLocal(async (db) => {
    // Run all counts in 1 SQLite query + levels & recent in parallel instead of 7 sequential awaits
    const [summaryRows, levels, recent] = await Promise.all([
      db.all<{ assets: number; categories: number; subs: number; places: number; pulledAt: number | null }>(
        `SELECT
           (SELECT count(*) FROM assets) AS assets,
           (SELECT count(*) FROM categories) AS categories,
           (SELECT count(*) FROM sub_categories) AS subs,
           (SELECT count(DISTINCT location_id) FROM assets) AS places,
           (SELECT max(last_pulled_at) FROM sync_cursors WHERE stream = 'assets') AS pulledAt`,
      ),
      db.all<{ depth: number | null; type: string | null }>(
        `SELECT json_extract(data, '$.depth') AS depth, json_extract(data, '$.type') AS type FROM locations GROUP BY depth ORDER BY depth`,
      ),
      recentAssets(db),
    ]);
    const s0 = summaryRows[0];
    return {
      assets: Number(s0?.assets ?? 0),
      categories: Number(s0?.categories ?? 0),
      subs: Number(s0?.subs ?? 0),
      places: Number(s0?.places ?? 0),
      pulledAt: s0?.pulledAt ?? null,
      levels: levels.map((l) => l.type).filter((t): t is string => !!t),
      recent,
    };
  }, []);

  const levelText = (() => {
    const names = [...new Set((data?.levels ?? []).map((t) => t.replace(/_/g, ' ')))].map((t) => t.charAt(0).toUpperCase() + t.slice(1));
    return names.length ? names.join(' › ') : 'Branch › locations';
  })();
  const open = (id: string, params?: object) => nav.navigate(id, params);
  const entry = (icon: Parameters<typeof IconSquare>[0]['name'], bg: string, fg: string, title: string, sub: string, onPress: () => void) => (
    <Pressable key={title} accessibilityRole="button" onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 18, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth }}>
      <IconSquare name={icon} bg={bg} fg={fg} size={46} />
      <View style={{ flex: 1, gap: 2 }}><AppText head weight={800} size={17}>{title}</AppText><AppText size={13} color={c.muted}>{sub}</AppText></View>
      <Icon name="chevronRight" size={18} color={c.faint} />
    </Pressable>
  );

  const when = data?.pulledAt ? (clock ? timeInZone(data.pulledAt, clock.timeZone) : '') : '';
  const strip = sync.assetsRunning
    ? `Downloading assets… ${int(sync.assetsRows)} so far`
    : data && data.assets > 0 ? `Offline: ${int(data.places)} ${data.places === 1 ? 'location' : 'locations'}, ${int(data.assets)} assets${when ? ` · updated ${when}` : ''}` : 'Nothing downloaded yet';

  return (
    <ScreenFrame routeId="I-01" frame="tab" title="Inventory">
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={c.primary} onRefresh={async () => { setRefreshing(true); try { const b = useDevice.getState().workingBranch?.id; if (online && b) await syncBranch(b, { withAssets: true, force: true }).catch(() => {}); await reload(); } finally { setRefreshing(false); } }} />}
      >
        <Pressable accessibilityRole="search" accessibilityLabel="Search assets" onPress={() => open('I-06')} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingLeft: 14, paddingRight: 6, borderRadius: 16, backgroundColor: c.card, borderColor: c.inputBorder, borderWidth: 2 }}>
          <Icon name="search" size={20} color={c.muted} />
          <AppText size={16} color={c.faint} style={{ flex: 1 }}>Code, name, serial or EPC</AppText>
          <Pressable accessibilityRole="button" accessibilityLabel="Scan to search" onPress={() => { if (requireScanner()) open('I-06', { scan: true }); }} style={{ height: 40, paddingHorizontal: 14, borderRadius: 12, backgroundColor: '#FACC15', justifyContent: 'center' }}>
            <AppText size={15} weight={800} color="#0B1B3F">Scan</AppText>
          </Pressable>
        </Pressable>

        {entry('pin', '#E3F4F1', '#0D9488', 'By location', levelText, () => open('I-02'))}
        {entry('layers', '#FBF1D8', '#B7791F', 'By category', data ? `${int(data.categories)} ${data.categories === 1 ? 'category' : 'categories'} · ${int(data.subs)} sub-categories` : '—', () => open('I-04'))}
        {entry('box', '#E3F1FA', '#0284C7', 'All assets', data ? `${int(data.assets)} on this handheld${online ? ' · search reaches the rest when online' : ''}` : '—', () => open('I-05', { scope: { kind: 'all' }, title: 'All assets' }))}
        {entry('checkSquare', '#ECFDF5', '#065F46', 'Manual & QR Audit', 'Verify locations by Camera QR or grouped 1-tap checklist', () => open('MA-01'))}

        <InfoStrip right={<Pressable accessibilityRole="button" onPress={() => open('I-02')} hitSlop={8}><AppText size={15} weight={800} color={c.primary}>Add</AppText></Pressable>}>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}><Icon name="download" size={18} color={c.primary} /><AppText size={13} weight={600} color={c.primary} style={{ flexShrink: 1 }}>{strip}</AppText></View>
        </InfoStrip>

        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 6 }}>
          <AppText head weight={800} size={18}>Recently viewed</AppText>
          {data?.recent.length ? <Pressable accessibilityRole="button" onPress={async () => { await clearRecentAssets(await (await import('../../data/db/open')).openDb()); void reload(); }} hitSlop={8}><AppText size={14} weight={700} color={c.primary}>Clear</AppText></Pressable> : null}
        </View>
        {error ? <EmptyState title="Could not read the saved data" hint={error} /> : null}
        {!error && !loading && !data?.recent.length ? <EmptyState title="Nothing viewed yet" hint="Assets you open appear here so you can get back to them." /> : null}
        <View>
          {clock && data?.recent.map((r) => <AssetRowView key={r.id} row={r} ctx={{ today: clock.today, timeZone: clock.timeZone, nowMs: serverNow() }} onPress={() => open('I-08', { id: r.id })} />)}
        </View>
        {error ? <Button label="Try again" onPress={() => void reload()} /> : null}
        <AppText size={12} color={c.muted} style={{ textAlign: 'center' }}>{sync.lastSyncedAt ? `Last synced ${ago(sync.lastSyncedAt, Date.now())}` : ''}</AppText>
      </ScrollView>
    </ScreenFrame>
  );
}
