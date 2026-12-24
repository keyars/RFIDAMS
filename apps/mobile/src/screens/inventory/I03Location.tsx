import { useMemo, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { reader, requireScanner } from '../../reader';
import { useReaderStatus } from '../../reader/useReaderStatus';
import { useTheme } from '../../theme/ThemeProvider';
import { useSync, serverNow } from '../../sync/syncStore';
import { useShell } from '../../state/shellStore';
import { dateInZone, formatDate, relativeDate, timeInZone } from '../../dashboard/dates';
import { int, pct } from '../../dashboard/format';
import { useCached } from '../../dashboard/useCached';
import { useClock, useLocal } from '../../inventory/hooks';
import { setLocationOffline, useOfflineBusy } from '../../inventory/offline';
import { NO_FILTERS, countAssets, pageAssets, type ListRow } from '../../inventory/queries';
import { ancestors, buildTree, findNode, readLocations, type ServerStat } from '../../inventory/tree';
import { AssetRowView, Tabs, Tile } from './parts';
import { coverageText } from './I02Locations';

type Audit = { id: string; session_code: string; started_at: string; finished_at: string | null; status: string; expected_count: number; found_count: number; missing_count: number; misplaced_count: number; unknown_count: number; found_pct: string | number | null; by: string | null };
type TabId = 'assets' | 'inside' | 'audits' | 'info';

/** I-03: one place: its numbers, audit shortcuts and four tabs. */
export function I03Location() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { id } = (useRoute().params ?? {}) as { id?: string };
  const s = useSync((x) => x.settings);
  const online = useShell((x) => x.online);
  const perms = s?.permissions ?? [];
  const canAudit = perms.includes('audit.execute_handheld') || perms.includes('audit.read');
  const readerStatus = useReaderStatus();
  const scannerOn = reader.integrated && readerStatus.connected;
  const offlineBusy = useOfflineBusy((x) => (id ? !!x.busy[id] : false));
  const clock = useClock();
  const [tab, setTab] = useState<TabId>('assets');
  const [pulling, setPulling] = useState(false);
  const locs = useLocal(readLocations, []);
  const stats = useCached<{ rows: ServerStat[] }>('inventory:locations', 'inventory/locations');
  const tree = useMemo(() => (locs.data ? buildTree(locs.data, stats.data?.rows ?? null, s?.today ?? '') : []), [locs.data, stats.data, s?.today]);
  const node = id ? findNode(tree, id) : null;
  const trail = id ? ancestors(tree, id) : [];
  const audits = useCached<{ rows: Audit[] }>(`location-audits:${id}`, `inventory/locations/${id}/audits`, !!id && tab === 'audits');
  const remoteAssets = useCached<{ rows: ListRow[] }>(`location-assets:${id}`, `inventory/locations/${id}/assets`, !!id && online && tab === 'assets');

  const local = useLocal(async (db) => {
    if (!id || !clock) return null;
    const scope = { kind: 'location' as const, id };
    const path = node?.path ?? '';
    const escPath = path ? `${path.replace(/[\\%_]/g, (x) => `\\${x}`)}.%` : '';
    const [rows, mineRows, held, missingRows, untaggedRows, taskRows] = await Promise.all([
      pageAssets(db, scope, NO_FILTERS, clock, { sort: 'last_seen', group: 'none', limit: 4, offset: 0 }),
      db.all<{ n: number }>('SELECT count(*) AS n FROM assets WHERE location_id = ?', [id]),
      countAssets(db, scope, NO_FILTERS, clock),
      path
        ? db.all<{ n: number }>(
            `SELECT count(*) AS n FROM missing_cases m JOIN locations l ON l.id = m.home_location_id WHERE m.status IN ('missing','watching','write_off_requested') AND (l.path = ? OR l.path LIKE ? ESCAPE '\\')`,
            [path, escPath],
          )
        : Promise.resolve([{ n: 0 }]),
      path
        ? db.all<{ n: number }>(
            `SELECT count(*) AS n FROM assets WHERE status <> 'disposed' AND coalesce(tag_state, 'not_tagged') IN ('not_tagged', 'printed') AND (location_path = ? OR location_path LIKE ? ESCAPE '\\')`,
            [path, escPath],
          )
        : Promise.resolve([{ n: 0 }]),
      db.all<{ id: string; status: string; data: string }>(
        `SELECT id, status, data FROM audit_tasks WHERE location_id = ? AND status IN ('not_started','in_progress','on_hold','re_audit') ORDER BY due_date LIMIT 1`,
        [id],
      ),
    ]);
    const task = taskRows[0] ?? null;
    let progress: number | null = null;
    try { progress = task ? Number(JSON.parse(task.data).progress_pct ?? 0) : null; } catch { progress = null; }
    return {
      rows,
      mine: Number(mineRows[0]?.n ?? 0),
      held,
      missing: Number(missingRows[0]?.n ?? 0),
      untagged: Number(untaggedRows[0]?.n ?? 0),
      task: task ? { id: task.id, status: task.status, progress } : null,
    };
  }, [id, clock?.today, node?.path]);

  const fmt = s?.company.dateFormat ?? 'DD MMM YYYY';
  const tz = s?.company.timeZone ?? 'UTC';
  const total = node?.assets ?? local.data?.held ?? 0;
  const d = local.data;
  const ctx = clock ? { today: clock.today, timeZone: clock.timeZone, nowMs: serverNow(), hereId: id ?? null } : null;

  if (!id || (locs.data && !node)) {
    return <ScreenFrame routeId="I-03" frame="inner" title="Location"><EmptyState title="This location is not on this handheld" hint="It may have been removed. Go back and pick another place." /></ScreenFrame>;
  }
  const cov = node && s ? coverageText(node, s.today, fmt, tz) : null;

  return (
    <ScreenFrame routeId="I-03" frame="inner" title={node?.name ?? 'Location'} sub={[...trail.map((t) => t.name), node?.code].filter(Boolean).join(' › ')}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12 }}
        refreshControl={
          <RefreshControl
            refreshing={pulling}
            tintColor={c.primary}
            onRefresh={async () => {
              setPulling(true);
              try {
                await Promise.all([stats.refresh(), remoteAssets.refresh(), audits.refresh(), local.reload()]);
              } finally {
                setPulling(false);
              }
            }}
          />
        }
      >
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Tile value={int(total)} label="assets" />
          <Tile value={d?.task ? pct(d.task.progress) : '—'} label="today’s audit" color="#126B34" />
          <Tile value={int(d?.missing ?? 0)} label="missing" color={d && d.missing > 0 ? '#A61B1B' : undefined} />
        </View>
        {total > 0 ? (
          <Button
            label="Verify Location (Manual / QR)"
            color="#0F766E"
            tall={false}
            onPress={() => nav.navigate('MA-01', { locationId: id, locationName: node?.name ?? 'Location' })}
          />
        ) : null}
        {canAudit && d?.task ? <Button label={d.task.status === 'in_progress' ? `Continue audit here · ${pct(d.task.progress)}` : 'Start audit here'} color="#16A34A" disabled={!scannerOn} onPress={() => { if (requireScanner()) nav.navigate('SC-01', { taskId: d.task!.id }); }} /> : null}
        {d && d.untagged > 0 && scannerOn ? (
          <Button
            label={`Tag the untagged (${int(d.untagged)})`}
            color="#7C3AED"
            tall={false}
            onPress={() =>
              nav.navigate('TA-02', {
                scope: { kind: 'location', id, label: node?.name ?? 'Location', need: d.untagged, total },
              })
            }
          />
        ) : null}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}><Button label={`Find missing${d?.missing ? ` (${d.missing})` : ''}`} kind="dangerSoft" tall={false} disabled={!scannerOn || !d?.missing} onPress={() => { if (requireScanner()) nav.navigate('SC-08', { locationId: id }); }} /></View>
          <View style={{ flex: 1 }}><Button label="Scan location tag" kind="tealSoft" tall={false} disabled={!scannerOn} onPress={() => { if (requireScanner()) nav.navigate('SC-02', { locationId: id }); }} /></View>
        </View>
        <Tabs<TabId> tabs={[{ id: 'assets', label: 'Assets' }, { id: 'inside', label: 'Inside' }, ...(canAudit ? [{ id: 'audits' as const, label: 'Audits' }] : []), { id: 'info', label: 'Info' }]} value={tab} onChange={setTab} />

        {tab === 'assets' ? (
          <View style={{ gap: 8 }}>
            {local.error ? <EmptyState title="Could not read the assets" hint={local.error} /> : null}
            {(() => {
              const localRows = d?.rows ?? [];
              const liveRows = localRows.length === 0 ? (remoteAssets.data?.rows ?? []) : [];
              const usingOnline = localRows.length === 0 && liveRows.length > 0;
              const downloadHere = async () => {
                if (!id || offlineBusy) return;
                const r = await setLocationOffline(id, 'add');
                if (!r.ok) Alert.alert('Could not download location', r.error);
                else { void stats.refresh(); void local.reload(); }
              };
              if (!local.error && d && localRows.length === 0 && liveRows.length === 0) {
                if (remoteAssets.loading && online && total > 0) {
                  return <View style={{ padding: 24, alignItems: 'center' }}><ActivityIndicator color={c.primary} /><AppText size={13} color={c.muted} style={{ marginTop: 8 }}>Loading assets online…</AppText></View>;
                }
                return (
                  <View style={{ gap: 10 }}>
                    <EmptyState
                      title={total > 0 ? 'Not downloaded yet' : 'No assets here'}
                      hint={total > 0 ? (online ? 'Tap Download below to save this location on your device.' : 'Connect to the internet to view online or download this location.') : undefined}
                    />
                    {total > 0 && online ? (
                      <Button label={offlineBusy ? 'Downloading…' : `Download ${int(total)} assets for offline`} busy={offlineBusy} tall={false} onPress={() => void downloadHere()} />
                    ) : null}
                  </View>
                );
              }
              return (
                <>
                  {usingOnline ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: 12, borderRadius: 12, backgroundColor: c.primaryTint }}>
                      <AppText size={13} weight={700} color={c.primary} style={{ flex: 1 }}>Showing online assets · not saved offline yet</AppText>
                      <Pressable accessibilityRole="button" disabled={offlineBusy} onPress={() => void downloadHere()} style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: c.primary }}>
                        <AppText size={12} weight={800} color="#FFFFFF">{offlineBusy ? 'Saving…' : 'Download'}</AppText>
                      </Pressable>
                    </View>
                  ) : null}
                  {ctx && (usingOnline ? liveRows : localRows).map((r) => (
                    <AssetRowView key={r.id} row={r} ctx={ctx} onPress={() => nav.navigate('I-08', { id: r.id, remote: usingOnline })} />
                  ))}
                  {localRows.length > 0 && total > 0 ? (
                    <Pressable accessibilityRole="button" onPress={() => nav.navigate('I-05', { scope: { kind: 'location', id }, title: node?.name ?? 'Assets', subtitle: trail.map((t) => t.name).concat(node?.name ?? '').join(' › ') })} style={{ alignItems: 'center', padding: 12 }}>
                      <AppText size={16} weight={700} color={c.primary}>See all {int(total)} assets</AppText>
                    </Pressable>
                  ) : null}
                </>
              );
            })()}
          </View>
        ) : null}

        {tab === 'inside' ? (
          <View style={{ gap: 8 }}>
            {node?.children.length === 0 ? <EmptyState title="Nothing inside" hint="This place has no sub-locations." /> : null}
            {node?.children.map((k) => (
              <Pressable key={k.id} accessibilityRole="button" onPress={() => nav.push('I-03', { id: k.id })} style={{ flexDirection: 'row', alignItems: 'center', padding: 14, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, gap: 8 }}>
                <View style={{ flex: 1 }}><AppText head weight={800} size={16}>{k.name}</AppText><AppText size={13} color={c.muted}>{k.children.length ? `${k.children.length} inside · ` : ''}{int(k.assets)} assets</AppText></View>
                <AppText size={20} color={c.faint}>›</AppText>
              </Pressable>
            ))}
          </View>
        ) : null}

        {tab === 'audits' ? (
          <View style={{ gap: 8 }}>
            {audits.loading && !audits.data ? <EmptyState title="Loading…" /> : null}
            {audits.error && !audits.data ? <EmptyState title="Audit history needs a connection" hint="Open this place once while online to keep its audits here." /> : null}
            {audits.data && audits.data.rows.length === 0 ? <EmptyState title="Not audited yet" hint="Audits done here will be listed." /> : null}
            {audits.data?.rows.map((a) => {
              const day = dateInZone(a.started_at, tz);
              const found = a.found_pct === null ? null : Number(a.found_pct);
              return (
                <View key={a.id} style={{ padding: 14, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, gap: 3 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><AppText head weight={800} size={16}>{relativeDate(day, s?.today ?? day, fmt)} · {timeInZone(a.started_at, tz)}</AppText><AppText head weight={800} size={16} color={found !== null && found < 90 ? '#A61B1B' : '#126B34'}>{pct(found)}</AppText></View>
                  <AppText size={13} color={c.muted}>{a.session_code} · {a.by ?? 'Unknown'} · {a.status.replace(/_/g, ' ')}</AppText>
                  <AppText size={13} color={c.muted}>{a.found_count} found · {a.missing_count} missing · {a.misplaced_count} misplaced · {a.unknown_count} unknown</AppText>
                </View>
              );
            })}
          </View>
        ) : null}

        {tab === 'info' && node ? (
          <View style={{ borderRadius: 16, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, overflow: 'hidden' }}>
            {([
              ['Name', node.name], ['Code', node.code ?? '—'], ['Type', node.type ? node.type.replace(/_/g, ' ') : '—'], ['Full path', [...trail.map((t) => t.name), node.name].join(' › ')],
              ['Assets here', `${int(node.directAssets)} directly · ${int(node.assets)} in total`], ['Tagged', node.assets > 0 ? pct(Math.round((node.tagged / node.assets) * 100)) : '—'],
              ['Last audited', node.lastAuditedAt ? formatDate(dateInZone(node.lastAuditedAt, tz), fmt) : 'Never'], ['Next audit due', node.nextAuditDue ? formatDate(node.nextAuditDue, fmt) : '—'], ['Coverage', cov?.text ?? '—'],
            ] as Array<[string, string]>).map(([k, v], i, arr) => (
              <View key={k} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: i === arr.length - 1 ? 0 : 1, borderBottomColor: c.line }}>
                <AppText size={14} color={c.muted}>{k}</AppText><AppText size={14} weight={700} style={{ flexShrink: 1, textAlign: 'right' }}>{v}</AppText>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </ScreenFrame>
  );
}
export { FlatList };
