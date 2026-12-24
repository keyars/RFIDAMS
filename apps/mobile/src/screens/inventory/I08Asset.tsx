import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Modal, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { Icon, type IconName } from '../../ui/Icon';
import { reader, requireScanner } from '../../reader';
import { useReaderStatus } from '../../reader/useReaderStatus';
import { useTheme } from '../../theme/ThemeProvider';
import { ApiError, handheldCall, handheldFile } from '../../api/client';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { useShell } from '../../state/shellStore';
import { serverNow, useSync } from '../../sync/syncStore';
import { dateInZone, formatDate, relativeDate, timeInZone } from '../../dashboard/dates';
import { money as fmtMoney } from '../../dashboard/format';
import { assetBadge } from '../../inventory/badges';
import { eventLabel, placeNames, prettyKey, readAsset, readCachedDetail, saveDetail, showValue, toNumber, type AssetData, type Detail } from '../../inventory/asset';
import { useClock, useLocal } from '../../inventory/hooks';
import { addRecentAsset } from '../../inventory/queries';
import { MobileCustodyPanel } from './MobileCustodyPanel';

type TabId = 'overview' | 'tag' | 'custody' | 'history' | 'audits' | 'files';
const TABS: Array<{ id: TabId; label: string }> = [{ id: 'overview', label: 'Overview' }, { id: 'tag', label: 'Tag' }, { id: 'custody', label: 'Custody' }, { id: 'history', label: 'History' }, { id: 'audits', label: 'Audits' }, { id: 'files', label: 'Files' }];

/** The server's extra facts about one asset, kept for the last 50 assets opened. */
function useDetail(id: string | undefined) {
  const online = useShell((s) => s.online);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [asOf, setAsOf] = useState<number | null>(null);
  const [state, setState] = useState<'loading' | 'live' | 'saved' | 'none' | 'gone'>('loading');
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const refresh = useCallback(async () => {
    if (!id) return;
    const db = await openDb();
    const saved = await readCachedDetail(db, id).catch(() => null);
    if (saved && alive.current) { setDetail(saved.json); setAsOf(saved.fetchedAt); setState('saved'); }
    const d = useDevice.getState();
    if (!online || !d.server || !d.deviceId || !d.token || !d.workingBranch) { if (alive.current && !saved) setState('none'); return; }
    try {
      const json = await handheldCall<Detail>('GET', `assets/${id}/detail?branch=${d.workingBranch.id}`, { server: d.server, deviceId: d.deviceId, token: d.token });
      await saveDetail(db, id, json);
      if (alive.current) { setDetail(json); setAsOf(Date.now()); setState('live'); setError(null); }
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof ApiError && e.status === 404) { setState('gone'); setError(e.message); }
      else if (!saved) { setState('none'); setError(e instanceof Error ? e.message : null); }
    }
  }, [id, online]);
  useEffect(() => { void refresh(); }, [refresh]);
  return { detail, asOf, state, error, refresh };
}

/** I-08: one asset, everything about it, and what can be done next. */
export function I08Asset() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { id, remote } = (useRoute().params ?? {}) as { id?: string; remote?: boolean };
  const s = useSync((x) => x.settings);
  const clock = useClock();
  const [tab, setTab] = useState<TabId>('overview');
  const [selectedHistory, setSelectedHistory] = useState<Detail['history'][number] | null>(null);
  const [pulling, setPulling] = useState(false);
  const [readinessBusy, setReadinessBusy] = useState(false);
  const { detail, asOf, state, error, refresh } = useDetail(id);
  const perms = s?.permissions ?? [];
  const readerStatus = useReaderStatus();
  const scannerOn = reader.integrated && readerStatus.connected;

  const local = useLocal(async (db) => {
    if (!id) return null;
    const a = await readAsset(db, id);
    if (!a) return { asset: null, places: [] as string[], category: null as string | null, sub: null as string | null, custodian: null as { name: string; code: string | null } | null, tags: [], statusLabel: null, conditionLabel: null, checkedOut: false };
    const one = async <T,>(sql: string, p: string[]) => (await db.all<T>(sql, p))[0] ?? null;
    const [cat, sub, emp, lookups, tags, places] = await Promise.all([
      a.category_id ? one<{ name: string | null }>('SELECT name FROM categories WHERE id = ?', [a.category_id]) : Promise.resolve(null),
      a.sub_category_id ? one<{ name: string | null }>('SELECT name FROM sub_categories WHERE id = ?', [a.sub_category_id]) : Promise.resolve(null),
      a.custodian_employee_id ? one<{ full_name: string | null; employee_code: string | null }>('SELECT full_name, employee_code FROM employees WHERE id = ?', [a.custodian_employee_id]) : Promise.resolve(null),
      db.all<{ list_type: string; label: string | null; data: string }>("SELECT list_type, label, data FROM lookup_values WHERE list_type IN ('asset_status', 'condition')"),
      db.all<{ id: string; epc: string; state: string; data: string }>('SELECT id, epc, state, data FROM asset_tags WHERE asset_id = ?', [id]),
      placeNames(db, a.location_path),
    ]);
    void addRecentAsset(db, id, Date.now()).catch(() => {});
    const lab = (type: string, code?: string | null) =>
      code ? lookups.find((r) => r.list_type === type && (() => { try { return (JSON.parse(r.data) as { code?: string }).code === code; } catch { return false; } })())?.label ?? null : null;
    return { asset: a, places, category: cat?.name ?? null, sub: sub?.name ?? null, custodian: emp ? { name: emp.full_name ?? '—', code: emp.employee_code } : null, tags, statusLabel: lab('asset_status', a.status), conditionLabel: lab('condition', a.condition), checkedOut: a.status === 'checked_out' };
  }, [id]);

  // Coming back from Report Issue, Move, Check out, Check in or Replace tag: pull fresh local + live cloud data immediately
  const reloadLocal = local.reload;
  useFocusEffect(useCallback(() => {
    void reloadLocal();
    void refresh();
  }, [reloadLocal, refresh]));

  const onPullRefresh = useCallback(async () => {
    setPulling(true);
    try {
      await Promise.all([reloadLocal(), refresh()]);
    } finally {
      setPulling(false);
    }
  }, [reloadLocal, refresh]);

  const updateReadiness = useCallback(async (next: 'ready' | 'in_use' | 'needs_sanitization' | 'in_sterilization' | 'quarantined') => {
    if (!id || readinessBusy) return;
    const d = useDevice.getState();
    if (!d.server || !d.deviceId || !d.token) return;
    setReadinessBusy(true);
    try {
      await handheldCall('PATCH', `assets/${id}/readiness`, { server: d.server, deviceId: d.deviceId, token: d.token, body: { sanitizationStatus: next } });
      await refresh();
    } catch (e) {
      Alert.alert('Readiness update failed', e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setReadinessBusy(false);
    }
  }, [id, readinessBusy, refresh]);

  const asset: AssetData | null = local.data?.asset ?? detail?.asset ?? null;
  const fmt = s?.company.dateFormat ?? 'DD MMM YYYY';
  const tz = s?.company.timeZone ?? 'UTC';
  const today = s?.today ?? '';
  const canMoney = !!s?.canSeeMoney;
  const d = (v?: string | null) => (v ? formatDate(v.slice(0, 10), fmt) : '—');
  const when = (iso: string | null | undefined) => (iso ? `${relativeDate(dateInZone(iso, tz), today || dateInZone(iso, tz), fmt)} ${timeInZone(iso, tz)}` : '—');
  const badge = asset && clock ? assetBadge({ last_audited_at: asset.last_audited_at ?? null, last_seen_at: asset.last_seen_at ?? null, missing_since: asset.missing_since ?? null, location_id: asset.location_id ?? null, last_seen_location_id: asset.last_seen_location_id ?? null }, { today: clock.today, timeZone: clock.timeZone, nowMs: serverNow() }) : null;
  const found = badge?.label === 'Found today' && asset?.last_audited_at ? `Found today ${timeInZone(asset.last_audited_at, tz)}` : badge?.label;

  if (!id) return <ScreenFrame routeId="I-08" frame="inner" title="Asset"><EmptyState title="No asset chosen" hint="Go back and pick an asset." /></ScreenFrame>;
  if (state === 'gone' && !asset) return <ScreenFrame routeId="I-08" frame="inner" title="Asset"><View style={{ gap: 12, padding: 16 }}><EmptyState title="This asset was removed" hint={error ?? 'It is no longer available on the server.'} /><Button label="Back" onPress={() => nav.goBack()} /></View></ScreenFrame>;
  if (!asset) {
    return (
      <ScreenFrame routeId="I-08" frame="inner" title="Asset">
        {local.loading || state === 'loading' ? <View style={{ padding: 40 }}><ActivityIndicator /></View>
          : <View style={{ gap: 12, padding: 16 }}><EmptyState title={remote ? 'Could not open this asset' : 'This asset is not on this handheld'} hint={state === 'none' ? 'Connect to Wi-Fi to open it, or download its location in Locations.' : error ?? undefined} /><Button label="Try again" onPress={() => { void local.reload(); void refresh(); }} /></View>}
      </ScreenFrame>
    );
  }

  const L = local.data;
  const checkedOut = (L?.checkedOut ?? asset.status === 'checked_out');
  const hasTag = !!asset.current_epc;
  const needs = (perm: string, label: string) => (perms.includes(perm) ? null : `You do not have permission to ${label}.`);
  const actions: Array<{ id: string; label: string; icon: IconName; bg: string; fg: string; why: string | null; needsScanner?: boolean; go: () => void }> = [
    { id: 'locate', label: 'Locate', icon: 'pin', bg: '#E3F4F1', fg: '#0F766E', needsScanner: true, why: !scannerOn ? 'Scanner not connected.' : (hasTag ? null : 'This asset has no tag to look for.'), go: () => { if (requireScanner()) nav.navigate('SC-08', { assetId: asset.id }); } },
    { id: 'replace', label: 'Replace tag', icon: 'tag', bg: '#EFE7FB', fg: '#6D28D9', needsScanner: true, why: !scannerOn ? 'Scanner not connected.' : (needs('tag.bind_handheld', 'replace a tag') ?? (hasTag ? null : 'This asset has no tag to replace.')), go: () => { if (requireScanner()) nav.navigate('TA-06', { assetId: asset.id }); } },
    { id: 'move', label: 'Move', icon: 'swap', bg: '#FDEBDD', fg: '#B45309', why: needs('transfer.scan_handheld', 'move assets'), go: () => nav.navigate('MV-01', { assetId: asset.id }) },
    { id: 'checkout', label: checkedOut ? 'Check in' : 'Check out', icon: 'checkSquare', bg: '#FBF1D8', fg: '#8A6100', why: needs('checkout.manage', 'check assets out or in'), go: () => nav.navigate(checkedOut ? 'CO-02' : 'CO-01', { assetId: asset.id }) },
    { id: 'issue', label: 'Report issue', icon: 'warn', bg: '#FDEEEE', fg: '#A61B1B', why: needs('asset.read', 'report an issue'), go: () => nav.navigate('I-09', { id: asset.id }) },
  ];
  const mny = (v: unknown) => { const n = toNumber(v); return n === null ? '—' : fmtMoney(n, asset.currency ?? s?.company.currency ?? null, false) ?? '—'; };
  const daysToCal = (() => {
    if (!asset.next_calibration_due) return null;
    const baseIso = (today || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const dueIso = asset.next_calibration_due.slice(0, 10);
    const diff = Date.parse(`${dueIso}T00:00:00Z`) - Date.parse(`${baseIso}T00:00:00Z`);
    return Number.isFinite(diff) ? Math.round(diff / 86_400_000) : null;
  })();
  const riskTierLabel = asset.risk_tier === 'life_support' ? 'Life-Support (Class III)' : asset.risk_tier === 'critical' ? 'Critical (Class II)' : asset.risk_tier === 'general' ? 'General (Class I)' : null;
  const rows: Array<[string, string]> = [
    ['Make / model', [asset.manufacturer_name, asset.model_name].filter(Boolean).join(' · ') || '—'],
    ['Serial', asset.serial_number ?? '—'],
    ...(asset.udi_code ? ([['UDI', asset.udi_code]] as Array<[string, string]>) : []),
    ['Category', [L?.category, L?.sub].filter(Boolean).join(' › ') || '—'],
    ['Status', L?.statusLabel ?? (asset.status ? eventLabel(asset.status) : '—')],
    ['Condition', L?.conditionLabel ?? (asset.condition ? eventLabel(asset.condition) : '—')],
    ...(riskTierLabel && asset.risk_tier !== 'general' ? ([['Risk tier', riskTierLabel]] as Array<[string, string]>) : []),
    ...(asset.next_calibration_due ? ([['Calibration due', d(asset.next_calibration_due)]] as Array<[string, string]>) : []),
    ...(asset.sanitization_status && asset.sanitization_status !== 'ready' ? ([['Sanitization', eventLabel(asset.sanitization_status)]] as Array<[string, string]>) : []),
    ['Bought', asset.purchase_date ? `${d(asset.purchase_date)}${asset.warranty_end ? ` · warranty to ${d(asset.warranty_end)}` : ''}` : (asset.warranty_end ? `Warranty to ${d(asset.warranty_end)}` : '—')],
    ['Cost centre', [asset.cost_centre_code, asset.cost_centre_name].filter(Boolean).join(' · ') || '—'],
    ['Vendor', asset.vendor_name ?? '—'],
    ['PO / invoice', [asset.po_number, asset.invoice_number].filter(Boolean).join(' / ') || '—'],
    ['Barcode', asset.barcode_value ?? '—'],
    ...(asset.description ? ([['Description', asset.description]] as Array<[string, string]>) : []),
    ...(canMoney && (asset.cost != null || asset.book_value != null) ? ([['Cost', mny(asset.cost)], ['Book value', mny(asset.book_value)]] as Array<[string, string]>) : []),
    ...Object.entries(asset.custom ?? {}).filter(([, v]) => v !== null && v !== '').map(([k, v]) => [prettyKey(k), showValue(v)] as [string, string]),
  ];
  const Table = ({ data }: { data: Array<[string, string]> }) => (
    <View style={{ borderRadius: 16, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, overflow: 'hidden' }}>
      {data.map(([k, v], i) => (
        <View key={`${k}${i}`} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 14, paddingHorizontal: 14, paddingVertical: 13, borderBottomWidth: i === data.length - 1 ? 0 : 1, borderBottomColor: c.line }}>
          <AppText size={15} color={c.muted}>{k}</AppText><AppText size={15} weight={700} style={{ flexShrink: 1, textAlign: 'right' }}>{v}</AppText>
        </View>
      ))}
    </View>
  );
  const needOnline = (what: string) => <EmptyState title={state === 'loading' ? 'Loading…' : `${what} needs a connection`} hint={state === 'loading' ? undefined : 'Open this asset once while online and it is kept here for next time.'} />;
  const card = (children: React.ReactNode, key?: string) => <View key={key} style={{ padding: 14, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, gap: 3 }}>{children}</View>;

  return (
    <ScreenFrame routeId="I-08" frame="inner" title={asset.name || 'Asset'} sub={[asset.asset_code, [L?.category, L?.sub].filter(Boolean).join(' › ')].filter(Boolean).join(' · ')}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12 }}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void onPullRefresh()} tintColor={c.primary} />}
      >
        <View style={{ flexDirection: 'row', gap: 12, padding: 14, borderRadius: 18, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth }}>
          <View style={{ width: 68, height: 68, borderRadius: 16, backgroundColor: '#E3F1FA', alignItems: 'center', justifyContent: 'center' }}><Icon name="box" size={32} color="#0284C7" /></View>
          <View style={{ flex: 1, gap: 3 }}>
            {found ? <View style={{ alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999, backgroundColor: badge?.tone === 'good' ? c.successTint : badge?.tone === 'bad' ? c.dangerTint : badge?.tone === 'warn' ? c.warningTint : c.line }}><AppText size={12} weight={800} color={badge?.tone === 'good' ? c.successText : badge?.tone === 'bad' ? c.dangerText : badge?.tone === 'warn' ? c.warningText : c.textSecondary}>{found}</AppText></View> : null}
            <AppText head weight={800} size={16}>{(L?.places.slice(-3) ?? []).join(' · ') || asset.location_name || 'No location'}</AppText>
            <AppText size={13} color={c.muted}>{[L?.custodian ? `Custodian ${L.custodian.name}` : 'Pool', L?.statusLabel, L?.conditionLabel].filter(Boolean).join(' · ')}</AppText>
          </View>
        </View>

        {asset.sanitization_status === 'quarantined' && (
          <View
            accessibilityRole="alert"
            style={{
              padding: 13,
              borderRadius: 14,
              backgroundColor: '#FEF2F2',
              borderWidth: 1.5,
              borderColor: '#B91C1C',
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <Icon name="warn" size={22} color="#B91C1C" />
            <View style={{ flex: 1, gap: 2 }}>
              <AppText size={13} weight={800} color="#B91C1C">QUARANTINED — DO NOT USE</AppText>
              <AppText size={12} color="#991B1B">Held for safety recall, maintenance, or compliance review.</AppText>
            </View>
          </View>
        )}

        {daysToCal !== null && daysToCal < 0 && (
          <View
            accessibilityRole="alert"
            style={{
              padding: 13,
              borderRadius: 14,
              backgroundColor: '#FEF2F2',
              borderWidth: 1.5,
              borderColor: '#DC2626',
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <Icon name="warn" size={22} color="#DC2626" />
            <View style={{ flex: 1, gap: 2 }}>
              <AppText size={13} weight={800} color="#DC2626">DO NOT USE — CALIBRATION OVERDUE</AppText>
              <AppText size={12} color="#991B1B">{`Due ${d(asset.next_calibration_due)} · ${Math.abs(daysToCal)}d overdue`}</AppText>
            </View>
          </View>
        )}

        {daysToCal !== null && daysToCal >= 0 && daysToCal <= 30 && (
          <View
            accessibilityRole="alert"
            style={{
              padding: 12,
              borderRadius: 14,
              backgroundColor: '#FFFBEB',
              borderWidth: 1.5,
              borderColor: '#D97706',
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <Icon name="warn" size={20} color="#D97706" />
            <View style={{ flex: 1, gap: 2 }}>
              <AppText size={13} weight={800} color="#92400E">{`Calibration due in ${daysToCal} days`}</AppText>
              <AppText size={12} color="#92400E">{`Due ${d(asset.next_calibration_due)}`}</AppText>
            </View>
          </View>
        )}

        <View style={{ flexDirection: 'row', gap: 8 }}>
          {actions.map((a) => {
            const inactive = !!a.why || (a.needsScanner && !scannerOn);
            return (
              <Pressable
                key={a.id}
                accessibilityRole="button"
                accessibilityState={{ disabled: inactive }}
                accessibilityLabel={a.why ? `${a.label}. ${a.why}` : a.label}
                disabled={inactive}
                onPress={() => a.go()}
                style={({ pressed }) => ({
                  flex: 1, minHeight: 78, borderRadius: 16, backgroundColor: inactive ? '#EEF2F6' : a.bg,
                  alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 2,
                  opacity: inactive ? 0.45 : (pressed ? 0.8 : 1),
                  transform: [{ scale: !inactive && pressed ? 0.96 : 1 }],
                })}
              >
                <Icon name={a.icon} size={22} color={inactive ? '#64748B' : a.fg} />
                <AppText size={12} weight={800} color={inactive ? '#64748B' : a.fg} style={{ textAlign: 'center' }} numberOfLines={2}>{a.label}</AppText>
              </Pressable>
            );
          })}
        </View>

        {(perms.includes('asset.update') || perms.includes('maintenance.manage') || perms.includes('checkout.manage')) && (
          <View style={{ gap: 6 }}>
            <AppText size={11} weight={700} color={c.muted}>READINESS STATUS (1-TAP)</AppText>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {([
                { id: 'ready', label: 'Ready', bg: '#DCFCE7', fg: '#166534' },
                { id: 'in_use', label: 'In Use', bg: '#DBEAFE', fg: '#1E40AF' },
                { id: 'needs_sanitization', label: 'Needs Clean/Check', bg: '#FEF3C7', fg: '#92400E' },
                { id: 'in_sterilization', label: 'In Service', bg: '#E0E7FF', fg: '#3730A3' },
                { id: 'quarantined', label: 'Quarantined', bg: '#FEE2E2', fg: '#991B1B' },
              ] as const).map((opt) => {
                const active = (asset.sanitization_status ?? 'ready') === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    disabled={readinessBusy || active}
                    onPress={() => void updateReadiness(opt.id)}
                    style={{
                      paddingHorizontal: 11,
                      paddingVertical: 6,
                      borderRadius: 999,
                      backgroundColor: active ? opt.bg : c.card,
                      borderWidth: active ? 1.5 : 1,
                      borderColor: active ? opt.fg : c.cardBorder,
                      opacity: readinessBusy ? 0.6 : 1,
                    }}
                  >
                    <AppText size={12} weight={active ? 800 : 600} color={active ? opt.fg : c.textSecondary}>{opt.label}</AppText>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        )}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, borderBottomWidth: 1, borderBottomColor: c.cardBorder }}>
          {TABS.filter((t) => (t.id === 'audits' ? perms.includes('audit.execute_handheld') || perms.includes('audit.read') : true)).map((t) => (
            <Pressable key={t.id} accessibilityRole="tab" accessibilityState={{ selected: tab === t.id }} onPress={() => setTab(t.id)} style={{ minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', borderBottomWidth: 3, borderBottomColor: tab === t.id ? c.primary : 'transparent' }}>
              <AppText size={15} weight={700} color={tab === t.id ? c.primary : c.muted}>{t.label}</AppText>
            </Pressable>
          ))}
        </ScrollView>

        {tab === 'overview' ? <Table data={rows} /> : null}

        {tab === 'tag' ? (
          <View style={{ gap: 10 }}>
            <Table data={[['Current tag (EPC)', asset.current_epc ?? 'No tag'], ['Tag state', asset.tag_state ? eventLabel(asset.tag_state) : '—'], ['Barcode', asset.barcode_value ?? '—'], ['QR', asset.qr_value ?? '—']]} />
            {(detail?.tags ?? (L?.tags ?? []).map((t) => ({ id: t.id, epc: t.epc, state: t.state, method: null, bound_at: null, ended_at: null, end_reason: null, tag_type: null }))).map((t) => card(
              <>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><AppText size={14} weight={800}>{t.epc}</AppText><AppText size={13} weight={800} color={t.state === 'active' ? c.successText : c.muted}>{eventLabel(t.state)}</AppText></View>
                <AppText size={13} color={c.muted}>{[t.tag_type, t.method ? eventLabel(t.method) : null, t.bound_at ? `attached ${when(t.bound_at)}` : null, t.ended_at ? `ended ${when(t.ended_at)}` : null].filter(Boolean).join(' · ') || ' '}</AppText>
              </>, t.id))}
          </View>
        ) : null}

        {tab === 'custody' ? (
          <MobileCustodyPanel
            assetId={asset.id}
            assetCode={asset.asset_code}
            canManage={perms.includes('checkout.manage')}
            onChanged={() => void refresh()}
          />
        ) : null}

        {tab === 'history' ? (
          <View style={{ gap: 8 }}>
            {detail ? (detail.history.length === 0 ? <EmptyState title="No history yet" /> : detail.history.map((h) => {
              const p = h.payload ?? {};
              const matchedIssue = h.event_type === 'issue_reported' && detail.issues
                ? detail.issues.find((iss) =>
                    (p.issueCode && iss.issue_code === String(p.issueCode)) ||
                    Math.abs(new Date(iss.created_at).getTime() - new Date(h.occurred_at).getTime()) < 120_000,
                  ) ?? null
                : null;
              const photoCount = matchedIssue?.photo_file_ids?.length ?? (typeof p.photos === 'number' ? p.photos : 0);
              const summaryParts = [
                matchedIssue ? matchedIssue.issue_code : (p.issueCode ? String(p.issueCode) : null),
                matchedIssue ? eventLabel(matchedIssue.type) : (p.type ? eventLabel(String(p.type)) : null),
                p.checkoutCode ? String(p.checkoutCode) : null,
                p.employeeName ? String(p.employeeName) : (p.employee ? String(p.employee) : null),
                p.due ? `due ${d(String(p.due))}` : null,
                p.durationMinutes ? `${p.durationMinutes} min` : null,
                p.purpose ? String(p.purpose) : null,
                p.condition ? `cond: ${String(p.condition)}` : null,
                matchedIssue?.note ? matchedIssue.note : (p.note ? String(p.note) : null),
                photoCount > 0 ? `${photoCount} photo${photoCount === 1 ? '' : 's'}` : null,
              ].filter(Boolean);
              return (
                <Pressable
                  key={h.id}
                  accessibilityRole="button"
                  onPress={() => setSelectedHistory(h)}
                  style={({ pressed }) => ({
                    padding: 14, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, gap: 4,
                    opacity: pressed ? 0.78 : 1, transform: [{ scale: pressed ? 0.99 : 1 }],
                  })}
                >
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <AppText size={15} weight={800} style={{ flex: 1 }}>{eventLabel(h.event_type)}</AppText>
                    <AppText size={12} color={c.muted}>{when(h.occurred_at)}</AppText>
                  </View>
                  {summaryParts.length > 0 ? (
                    <AppText size={13} color={c.textSecondary} numberOfLines={2}>{summaryParts.join(' · ')}</AppText>
                  ) : null}
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <AppText size={12} color={c.muted}>By {h.actor ?? 'System'}</AppText>
                    <AppText size={12} weight={700} color={c.primary}>View details ›</AppText>
                  </View>
                </Pressable>
              );
            })) : needOnline('History')}
            {detail?.historyHasMore ? <AppText size={13} color={c.muted} style={{ textAlign: 'center' }}>Showing the latest {detail.history.length} events.</AppText> : null}
            {asOf && state === 'saved' ? <AppText size={12} color={c.muted} style={{ textAlign: 'center' }}>Saved copy from {when(new Date(asOf).toISOString())}</AppText> : null}
          </View>
        ) : null}

        {tab === 'audits' ? (
          <View style={{ gap: 8 }}>
            {detail ? (detail.audits.length === 0 ? <EmptyState title="Not in an audit yet" /> : detail.audits.map((a) => card(
              <>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><AppText size={15} weight={800}>{when(a.started_at)}</AppText><AppText size={13} weight={800} color={a.result === 'found' ? c.successText : a.result === 'missing' ? c.dangerText : c.warningText}>{eventLabel(a.result)}</AppText></View>
                <AppText size={13} color={c.muted}>{[a.location_name, a.session_code, a.by].filter(Boolean).join(' · ')}</AppText>
              </>, a.id))) : needOnline('Audit history')}
          </View>
        ) : null}

        {tab === 'files' ? <Files detail={detail} assetId={asset.id} fallback={needOnline('Photos and documents')} fmtDate={d} /> : null}
        <View style={{ height: 8 }} />
      </ScrollView>

      {/* Rich History / Checkout / Issue Event Detail Modal */}
      <Modal visible={!!selectedHistory} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setSelectedHistory(null)}>
        {selectedHistory ? (() => {
          const p = selectedHistory.payload ?? {};
          const isCheckoutEvent = selectedHistory.event_type === 'checked_out' || selectedHistory.event_type === 'checked_in';
          const matchedCheckout = isCheckoutEvent && detail?.custody
            ? detail.custody.find((ch) =>
                (p.checkoutCode && ch.checkout_code === String(p.checkoutCode)) ||
                (p.employee && ch.employee_code === String(p.employee)) ||
                Math.abs(new Date(ch.checked_out_at).getTime() - new Date(selectedHistory.occurred_at).getTime()) < 120_000,
              ) ?? null
            : null;
          const matchedIssue = selectedHistory.event_type === 'issue_reported' && detail?.issues
            ? detail.issues.find((iss) =>
                (p.issueCode && iss.issue_code === String(p.issueCode)) ||
                Math.abs(new Date(iss.created_at).getTime() - new Date(selectedHistory.occurred_at).getTime()) < 120_000,
              ) ?? null
            : null;
          const skipKeys = new Set(matchedIssue ? ['issueCode', 'type', 'note', 'photos'] : []);
          const detailRows: Array<[string, string]> = [
            ['Event', eventLabel(selectedHistory.event_type)],
            ['Date & Time', when(selectedHistory.occurred_at)],
            ['Performed By', matchedIssue?.reported_by ?? selectedHistory.actor ?? 'System'],
            ...(matchedIssue ? ([
              ['Issue Code', matchedIssue.issue_code],
              ['Issue Type', eventLabel(matchedIssue.type)],
              ['Status', eventLabel(matchedIssue.status)],
              ...(matchedIssue.location_name ? [['Location', matchedIssue.location_name]] : []),
              ['Description / Note', matchedIssue.note || '—'],
              ['Photos Attached', String(matchedIssue.photo_file_ids?.length ?? 0)],
            ] as Array<[string, string]>) : []),
            ...(matchedCheckout ? ([
              ['Checkout Code', matchedCheckout.checkout_code],
              ['Custodian', matchedCheckout.employee_code ? `${matchedCheckout.employee} (${matchedCheckout.employee_code})` : matchedCheckout.employee],
              ['Status', eventLabel(matchedCheckout.status)],
              ['Checked Out', when(matchedCheckout.checked_out_at)],
              ['Due Back', matchedCheckout.due_at ? d(matchedCheckout.due_at) : '—'],
              ['Returned', matchedCheckout.checked_in_at ? when(matchedCheckout.checked_in_at) : 'Still checked out'],
            ] as Array<[string, string]>) : []),
            ...Object.entries(p)
              .filter(([k, v]) => !skipKeys.has(k) && v !== null && v !== undefined && v !== '')
              .map(([k, v]) => [prettyKey(k), showValue(v)] as [string, string]),
          ];
          return (
            <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={{ padding: 20, paddingTop: 24, gap: 16 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <View style={{ flex: 1 }}>
                  <AppText head size={20} weight={800}>{eventLabel(selectedHistory.event_type)}</AppText>
                  <AppText size={13} color={c.muted}>{asset.asset_code} · {asset.name}</AppText>
                </View>
                <Pressable accessibilityRole="button" onPress={() => setSelectedHistory(null)} style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder }}>
                  <AppText size={14} weight={800} color={c.primary}>Close</AppText>
                </Pressable>
              </View>
              <Table data={detailRows} />
              {matchedIssue?.photo_file_ids && matchedIssue.photo_file_ids.length > 0 ? (
                <IssuePhotos assetId={asset.id} fileIds={matchedIssue.photo_file_ids} />
              ) : null}
              <Button label="Done" onPress={() => setSelectedHistory(null)} />
            </ScrollView>
          );
        })() : null}
      </Modal>
    </ScreenFrame>
  );
}

function Files({ detail, assetId, fallback, fmtDate }: { detail: Detail | null; assetId: string; fallback: React.ReactNode; fmtDate: (v?: string | null) => string }) {
  const { c } = useTheme();
  const online = useShell((s) => s.online);
  const [shown, setShown] = useState<{ uri: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (!detail) return <>{fallback}</>;
  const open = async (fileId: string, mime: string) => {
    const dv = useDevice.getState();
    if (!online || !dv.server || !dv.deviceId || !dv.token) { Alert.alert('You are offline', 'Connect to Wi-Fi to open this file.'); return; }
    if (!mime.startsWith('image/')) { Alert.alert('Cannot show this file here', 'Documents open on the web. Photos open here.'); return; }
    setBusy(fileId);
    try {
      const f = await handheldFile(`assets/${assetId}/files/${fileId}?branch=${dv.workingBranch?.id ?? ''}`, { server: dv.server, deviceId: dv.deviceId, token: dv.token });
      setShown({ uri: `data:${f.mime};base64,${f.base64}` });
    } catch (e) { Alert.alert('Could not open the file', e instanceof Error ? e.message : 'Try again.'); } finally { setBusy(null); }
  };
  const none = detail.photos.length === 0 && detail.documents.length === 0;
  return (
    <View style={{ gap: 8 }}>
      {none ? <EmptyState title="No photos or documents" /> : null}
      {[...detail.photos.map((p) => ({ id: p.id, fileId: p.file_id, title: p.caption || 'Photo', sub: p.is_primary ? 'Main photo' : 'Photo', mime: p.mime_type, ok: p.available })),
        ...detail.documents.map((x) => ({ id: x.id, fileId: x.file_id, title: x.caption || x.original_name, sub: `${x.kind.replace(/_/g, ' ')}${x.valid_until ? ` · valid to ${fmtDate(x.valid_until)}` : ''}`, mime: x.mime_type, ok: x.available }))].map((f) => (
        <Pressable key={f.id} accessibilityRole="button" disabled={!f.ok || busy === f.fileId} onPress={() => void open(f.fileId, f.mime)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 14, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, opacity: f.ok ? 1 : 0.5 }}>
          <Icon name={f.mime.startsWith('image/') ? 'camera' : 'info'} size={22} color={c.primary} />
          <View style={{ flex: 1 }}><AppText size={15} weight={700} numberOfLines={1}>{f.title}</AppText><AppText size={13} color={c.muted}>{f.ok ? f.sub : 'Being checked for viruses'}</AppText></View>
          {busy === f.fileId ? <ActivityIndicator /> : <AppText size={14} weight={800} color={c.primary}>View</AppText>}
        </Pressable>
      ))}
      <Modal visible={!!shown} transparent animationType="fade" onRequestClose={() => setShown(null)}>
        <Pressable accessibilityLabel="Close photo" onPress={() => setShown(null)} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', alignItems: 'center', justifyContent: 'center' }}>
          {shown ? <Image source={{ uri: shown.uri }} style={{ width: '100%', height: '80%' }} resizeMode="contain" /> : null}
          <AppText size={14} color="#FFFFFF" style={{ marginTop: 12 }}>Tap to close</AppText>
        </Pressable>
      </Modal>
    </View>
  );
}

function IssuePhotos({ assetId, fileIds }: { assetId: string; fileIds: string[] }) {
  const { c } = useTheme();
  const online = useShell((s) => s.online);
  const [uris, setUris] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [zoom, setZoom] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const dv = useDevice.getState();
    if (!online || !dv.server || !dv.deviceId || !dv.token) {
      setLoading(false);
      return;
    }
    Promise.all(
      fileIds.map(async (fid) => {
        try {
          const f = await handheldFile(`assets/${assetId}/files/${fid}?branch=${dv.workingBranch?.id ?? ''}`, {
            server: dv.server!,
            deviceId: dv.deviceId!,
            token: dv.token!,
          });
          return [fid, `data:${f.mime};base64,${f.base64}`] as const;
        } catch {
          return null;
        }
      }),
    ).then((res) => {
      if (!alive) return;
      const map: Record<string, string> = {};
      for (const item of res) if (item) map[item[0]] = item[1];
      setUris(map);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [assetId, fileIds.join(','), online]);

  const list = fileIds.map((id) => ({ id, uri: uris[id] })).filter((x) => !!x.uri);

  return (
    <View style={{ gap: 8 }}>
      <AppText size={13} weight={800} color={c.muted}>ATTACHED PHOTOS ({fileIds.length})</AppText>
      {loading ? (
        <View style={{ padding: 16, alignItems: 'center', borderRadius: 14, backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder }}>
          <ActivityIndicator color={c.primary} />
          <AppText size={12} color={c.muted} style={{ marginTop: 6 }}>Loading attached photos…</AppText>
        </View>
      ) : list.length === 0 ? (
        <View style={{ padding: 14, borderRadius: 14, backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder }}>
          <AppText size={13} color={c.muted}>{online ? 'Photos could not be loaded.' : 'Connect to the internet to view attached photos.'}</AppText>
        </View>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {list.map((p, idx) => (
            <Pressable
              key={p.id}
              accessibilityRole="button"
              accessibilityLabel={`View attached photo ${idx + 1}`}
              onPress={() => setZoom(p.uri!)}
              style={{ width: 104, height: 104, borderRadius: 14, overflow: 'hidden', borderWidth: 1, borderColor: c.cardBorder, backgroundColor: c.card }}
            >
              <Image source={{ uri: p.uri! }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
            </Pressable>
          ))}
        </View>
      )}
      <Modal visible={!!zoom} transparent animationType="fade" onRequestClose={() => setZoom(null)}>
        <Pressable accessibilityLabel="Close photo" onPress={() => setZoom(null)} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', alignItems: 'center', justifyContent: 'center' }}>
          {zoom ? <Image source={{ uri: zoom }} style={{ width: '100%', height: '82%' }} resizeMode="contain" /> : null}
          <AppText size={14} color="#FFFFFF" style={{ marginTop: 12 }}>Tap anywhere to close</AppText>
        </Pressable>
      </Modal>
    </View>
  );
}
