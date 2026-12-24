import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, RefreshControl, TextInput, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import { PinnedFooter } from '../../ui/PinnedFooter';
import { CameraQrScannerModal } from '../../ui/CameraQrScannerModal';
import { useTheme } from '../../theme/ThemeProvider';
import { enc, handheldCall } from '../../api/client';
import { useDevice } from '../../device/deviceStore';
import { useShell } from '../../state/shellStore';

type Outcome = 'present' | 'in_use' | 'damaged' | 'missing';
type Mark = { outcome: Outcome; source: 'checklist' | 'qr_scan' };

interface AuditLocation {
  id: string;
  code: string;
  name: string;
  assetCount: number;
  lastVerifiedAt: string | null;
}

interface ChecklistItem {
  id: string;
  assetCode: string;
  name: string;
  status: string;
  trackingMode: string;
  barcodeValue: string | null;
  qrValue: string | null;
  locationName: string;
  custodianName: string | null;
  lastVerifiedAt: string | null;
  lastOutcome: string | null;
  lastSource: string | null;
}

interface AssetGroup {
  key: string;
  name: string;
  items: ChecklistItem[];
}

const OUTCOMES: Array<{ id: Outcome; label: string; color: string; bg: string }> = [
  { id: 'present', label: 'Present', color: '#065F46', bg: '#ECFDF5' },
  { id: 'in_use', label: 'In Use', color: '#1D4ED8', bg: '#EFF6FF' },
  { id: 'damaged', label: 'Damaged', color: '#92400E', bg: '#FEF3C7' },
  { id: 'missing', label: 'Missing', color: '#991B1B', bg: '#FEF2F2' },
];

function fmtShortDate(iso: string | null): string {
  if (!iso) return 'Never verified';
  try {
    return new Date(iso).toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
  } catch {
    return iso.slice(0, 10);
  }
}

/**
 * MA-01: Manual & Camera-QR Checklist Audit for Non-Scanner devices (iPhone & standard Android).
 * Step 1: Pick a specific Location that actually has assets.
 * Step 2: Identical assets (2+ with same name) are grouped with 1-tap "All Present / In Use / Damaged / Missing"
 *         plus an Expand toggle to override any individual item (e.g. mark 1 as Damaged or Missing).
 */
export function ManualAuditScreen() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const params = (useRoute().params ?? {}) as { locationId?: string; locationName?: string };
  const online = useShell((s) => s.online);
  const branch = useDevice((s) => s.workingBranch);

  const [locationId, setLocationId] = useState<string | null>(params.locationId ?? null);
  const [locationName, setLocationName] = useState<string>(params.locationName ?? '');

  // Step 1: Locations with assets
  const [locations, setLocations] = useState<AuditLocation[]>([]);
  const [locQuery, setLocQuery] = useState('');
  const [locLoading, setLocLoading] = useState(!params.locationId);
  const [locPulling, setLocPulling] = useState(false);

  // Step 2: Checklist items inside selected location
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<ChecklistItem[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(!!params.locationId);
  const [pulling, setPulling] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [qrOpen, setQrOpen] = useState(false);
  const [banner, setBanner] = useState<{ tone: 'good' | 'warn'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const loadLocations = useCallback(async (isPull = false) => {
    const d = useDevice.getState();
    if (!online || !d.server || !d.deviceId || !d.token || !d.workingBranch) {
      setLocLoading(false);
      setLocPulling(false);
      if (!online) setErr('Connect to the internet to load locations for Manual / QR Audit.');
      return;
    }
    if (isPull) setLocPulling(true);
    else setLocLoading(true);
    setErr(null);
    try {
      const res = await handheldCall<{ locations: AuditLocation[] }>(
        'GET',
        `checklist/locations?branch=${enc(d.workingBranch.id)}`,
        { server: d.server, deviceId: d.deviceId, token: d.token },
      );
      setLocations(res.locations ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not load locations.');
    } finally {
      setLocLoading(false);
      setLocPulling(false);
    }
  }, [online]);

  const loadAssets = useCallback(async (isPull = false) => {
    if (!locationId) return;
    const d = useDevice.getState();
    if (!online || !d.server || !d.deviceId || !d.token || !d.workingBranch) {
      setLoading(false);
      setPulling(false);
      if (!online) setErr('Connect to the internet to load and save Manual / QR Audits.');
      return;
    }
    if (isPull) setPulling(true);
    else setLoading(true);
    setErr(null);
    try {
      const qs = [
        `branch=${enc(d.workingBranch.id)}`,
        `locationId=${enc(locationId)}`,
        `limit=500`,
        q.trim() ? `q=${enc(q.trim())}` : '',
      ].filter(Boolean).join('&');
      const res = await handheldCall<{ rows: ChecklistItem[] }>('GET', `checklist?${qs}`, {
        server: d.server,
        deviceId: d.deviceId,
        token: d.token,
      });
      setRows(res.rows ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not load assets for this location.');
    } finally {
      setLoading(false);
      setPulling(false);
    }
  }, [online, locationId, q]);

  useEffect(() => {
    if (!locationId) void loadLocations(false);
  }, [locationId, loadLocations]);

  useEffect(() => {
    if (!locationId) return;
    const t = setTimeout(() => { void loadAssets(false); }, 180);
    return () => clearTimeout(t);
  }, [locationId, loadAssets]);

  useFocusEffect(
    useCallback(() => {
      if (locationId) void loadAssets(false);
      else void loadLocations(false);
    }, [locationId, loadAssets, loadLocations]),
  );

  const filteredLocations = useMemo(() => {
    const term = locQuery.trim().toLowerCase();
    if (!term) return locations;
    return locations.filter((l) => l.name.toLowerCase().includes(term) || l.code.toLowerCase().includes(term));
  }, [locations, locQuery]);

  // Group assets with identical names (case-insensitive) so bulk assets (e.g. 100 identical chairs) can be marked in 1 tap
  const groups = useMemo<AssetGroup[]>(() => {
    const map = new Map<string, AssetGroup>();
    for (const r of rows) {
      const norm = r.name.trim().toLowerCase() || r.id;
      let g = map.get(norm);
      if (!g) {
        g = { key: norm, name: r.name.trim() || r.assetCode, items: [] };
        map.set(norm, g);
      }
      g.items.push(r);
    }
    // Show multi-item groups first (largest first), then single items
    return [...map.values()].sort((a, b) => (b.items.length !== a.items.length ? b.items.length - a.items.length : a.name.localeCompare(b.name)));
  }, [rows]);

  const markedCount = Object.keys(marks).length;
  const counts = useMemo(() => {
    const vals = Object.values(marks);
    return {
      present: vals.filter((m) => m.outcome === 'present').length,
      inUse: vals.filter((m) => m.outcome === 'in_use').length,
      damaged: vals.filter((m) => m.outcome === 'damaged').length,
      missing: vals.filter((m) => m.outcome === 'missing').length,
    };
  }, [marks]);

  const toggleSingle = (assetId: string, outcome: Outcome) => {
    setMarks((prev) => {
      if (prev[assetId]?.outcome === outcome) {
        const copy = { ...prev };
        delete copy[assetId];
        return copy;
      }
      return { ...prev, [assetId]: { outcome, source: 'checklist' } };
    });
  };

  const toggleGroup = (items: ChecklistItem[], outcome: Outcome) => {
    setMarks((prev) => {
      const allSame = items.every((item) => prev[item.id]?.outcome === outcome);
      const next = { ...prev };
      for (const item of items) {
        if (allSame) delete next[item.id];
        else next[item.id] = { outcome, source: 'checklist' };
      }
      return next;
    });
  };

  const onQrScanned = (raw: string) => {
    setQrOpen(false);
    const code = raw.trim().toUpperCase();
    if (!code) return;
    const match = rows.find((r) =>
      r.assetCode.toUpperCase() === code ||
      (r.barcodeValue && r.barcodeValue.toUpperCase() === code) ||
      (r.qrValue && r.qrValue.toUpperCase() === code),
    );
    if (match) {
      setMarks((prev) => ({ ...prev, [match.id]: { outcome: 'present', source: 'qr_scan' } }));
      setBanner({ tone: 'good', text: `Verified via QR: ${match.assetCode} · ${match.name}` });
    } else {
      setBanner({ tone: 'warn', text: `Scanned “${raw.trim()}” — not found in ${locationName}.` });
    }
  };

  const submitAudit = async () => {
    const entries = Object.entries(marks);
    if (entries.length === 0 || saving) return;
    const d = useDevice.getState();
    if (!online || !d.server || !d.deviceId || !d.token || !d.workingBranch) {
      Alert.alert('Offline', 'Connect to the internet to save and sync your audit.');
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      const res = await handheldCall<{ ok: boolean; verified: number }>(
        'POST',
        `checklist/verify?branch=${enc(d.workingBranch.id)}`,
        {
          server: d.server,
          deviceId: d.deviceId,
          token: d.token,
          body: {
            items: entries.map(([assetId, m]) => ({
              assetId,
              outcome: m.outcome,
              source: m.source,
            })),
          },
        },
      );
      setMarks({});
      setBanner({ tone: 'good', text: `Saved & synced ${res.verified} verified asset${res.verified === 1 ? '' : 's'} to cloud!` });
      await loadAssets(false);
    } catch (e) {
      Alert.alert('Could not save audit', e instanceof Error ? e.message : 'Try again.');
    } finally {
      setSaving(false);
    }
  };

  // ---- STEP 1: Pick a Location that has Assets ----
  if (!locationId) {
    return (
      <ScreenFrame routeId="MA-01" frame="inner" title="Manual & QR Audit" sub={branch ? `${branch.name} · Select a location` : 'Select a location'}>
        <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 12, borderRadius: 12, backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder }}>
            <Icon name="search" size={16} color={c.muted} />
            <TextInput
              value={locQuery}
              onChangeText={setLocQuery}
              placeholder="Search location by name or code…"
              placeholderTextColor={c.faint}
              autoCapitalize="none"
              autoCorrect={false}
              style={{ flex: 1, fontSize: 15, color: c.text, paddingVertical: 8 }}
            />
            {locQuery ? <Pressable onPress={() => setLocQuery('')}><Icon name="close" size={16} color={c.muted} /></Pressable> : null}
          </View>
          <AppText size={13} color={c.muted}>
            Showing only locations with assets ({filteredLocations.length})
          </AppText>
          {err ? <AppText size={13} weight={700} color={c.dangerText}>{err}</AppText> : null}
        </View>

        <FlatList
          data={filteredLocations}
          keyExtractor={(l) => l.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32, gap: 10, flexGrow: 1 }}
          refreshControl={<RefreshControl refreshing={locPulling} tintColor={c.primary} onRefresh={() => void loadLocations(true)} />}
          ListEmptyComponent={
            locLoading ? (
              <View style={{ padding: 32, alignItems: 'center' }}><ActivityIndicator color={c.primary} /></View>
            ) : (
              <EmptyState title="No locations with assets" hint="Pull down to refresh or check your branch selection." />
            )
          }
          renderItem={({ item: l }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setLocationId(l.id);
                setLocationName(l.name);
                setMarks({});
                setExpanded({});
                setBanner(null);
                setQ('');
              }}
              style={({ pressed }) => ({
                padding: 15,
                borderRadius: 16,
                backgroundColor: c.card,
                borderWidth: 1,
                borderColor: c.cardBorder,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                opacity: pressed ? 0.78 : 1,
                transform: [{ scale: pressed ? 0.99 : 1 }],
              })}
            >
              <View style={{ width: 42, height: 42, borderRadius: 12, backgroundColor: c.primaryTint, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="pin" size={20} color={c.primary} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <AppText head size={16} weight={800} numberOfLines={1}>{l.name}</AppText>
                <AppText size={12} color={c.muted}>
                  {l.code} · {l.lastVerifiedAt ? `Last verified ${fmtShortDate(l.lastVerifiedAt)}` : 'Not verified yet'}
                </AppText>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 2 }}>
                <AppText head size={17} weight={800} color={c.primary}>{l.assetCount}</AppText>
                <AppText size={11} color={c.muted}>{l.assetCount === 1 ? 'asset' : 'assets'}</AppText>
              </View>
              <Icon name="chevronRight" size={16} color={c.faint} />
            </Pressable>
          )}
        />
      </ScreenFrame>
    );
  }

  // ---- STEP 2: Grouped Manual & QR Audit for the Selected Location ----
  return (
    <ScreenFrame routeId="MA-01" frame="inner" title={locationName || 'Location Audit'} sub="Manual & Camera-QR Checklist">
      <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, gap: 10 }}>
        {/* Change Location + Camera QR Verify Action */}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => { setLocationId(null); setLocationName(''); setMarks({}); setExpanded({}); setBanner(null); }}
            style={{ flex: 1, minHeight: 46, borderRadius: 14, borderWidth: 1.5, borderColor: c.inputBorder, backgroundColor: c.card, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}
          >
            <AppText size={14} weight={700} color={c.primary} numberOfLines={1}>Change location</AppText>
            <Icon name="chevronDown" size={16} color={c.primary} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => setQrOpen(true)}
            style={({ pressed }) => ({
              minHeight: 46, paddingHorizontal: 16, borderRadius: 14, backgroundColor: c.primary,
              flexDirection: 'row', alignItems: 'center', gap: 6,
              opacity: pressed ? 0.8 : 1, transform: [{ scale: pressed ? 0.97 : 1 }],
            })}
          >
            <Icon name="camera" size={18} color="#FFFFFF" />
            <AppText size={14} weight={800} color="#FFFFFF">QR Verify</AppText>
          </Pressable>
        </View>

        {/* Search Input */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 12, borderRadius: 12, backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder }}>
          <Icon name="search" size={16} color={c.muted} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder="Filter by code, name or barcode…"
            placeholderTextColor={c.faint}
            autoCapitalize="none"
            autoCorrect={false}
            style={{ flex: 1, fontSize: 15, color: c.text, paddingVertical: 8 }}
          />
          {q ? <Pressable onPress={() => setQ('')}><Icon name="close" size={16} color={c.muted} /></Pressable> : null}
        </View>

        {/* Progress Bar */}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <AppText size={13} weight={700} color={c.muted}>
            {markedCount} of {rows.length} ticked
          </AppText>
          <AppText size={12} color={c.muted}>
            {counts.present} Present · {counts.inUse} In Use · {counts.damaged} Damaged · {counts.missing} Missing
          </AppText>
        </View>

        {banner ? (
          <View style={{ padding: 10, borderRadius: 12, backgroundColor: banner.tone === 'good' ? c.successTint : c.warningTint }}>
            <AppText size={13} weight={700} color={banner.tone === 'good' ? c.successText : c.warningText}>{banner.text}</AppText>
          </View>
        ) : null}
        {err ? <AppText size={13} weight={700} color={c.dangerText}>{err}</AppText> : null}
      </View>

      <FlatList
        data={groups}
        keyExtractor={(g) => g.key}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 100, gap: 10, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={pulling} tintColor={c.primary} onRefresh={() => void loadAssets(true)} />}
        ListEmptyComponent={
          loading ? (
            <View style={{ padding: 32, alignItems: 'center' }}><ActivityIndicator color={c.primary} /></View>
          ) : (
            <EmptyState title="No assets in this location" hint="Pull down to refresh or choose another location." />
          )
        }
        renderItem={({ item: g }) => {
          // Single unique asset: render direct card
          if (g.items.length === 1) {
            const r = g.items[0]!;
            const mark = marks[r.id];
            return (
              <View style={{ padding: 12, borderRadius: 16, backgroundColor: c.card, borderWidth: mark ? 2 : 1, borderColor: mark ? c.primary : c.cardBorder, gap: 8 }}>
                <Pressable accessibilityRole="button" onPress={() => nav.navigate('I-08', { id: r.id, remote: true })} style={{ gap: 2 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <AppText size={13} weight={800} color={c.primary}>{r.assetCode}</AppText>
                    <AppText size={11} weight={700} color={mark?.source === 'qr_scan' ? c.successText : c.muted}>
                      {mark?.source === 'qr_scan' ? 'QR Verified ✓' : r.lastVerifiedAt ? `Last: ${fmtShortDate(r.lastVerifiedAt)} (${r.lastOutcome ?? 'ok'})` : 'Not verified'}
                    </AppText>
                  </View>
                  <AppText size={15} weight={800} numberOfLines={1}>{r.name}</AppText>
                  {r.custodianName ? <AppText size={12} color={c.muted} numberOfLines={1}>Custodian: {r.custodianName}</AppText> : null}
                </Pressable>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  {OUTCOMES.map((o) => {
                    const active = mark?.outcome === o.id;
                    return (
                      <Pressable
                        key={o.id}
                        accessibilityRole="button"
                        onPress={() => toggleSingle(r.id, o.id)}
                        style={({ pressed }) => ({
                          flex: 1, minHeight: 36, borderRadius: 10, borderWidth: active ? 1.5 : 1,
                          borderColor: active ? o.color : c.cardBorder, backgroundColor: active ? o.bg : c.bg,
                          alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.75 : 1,
                        })}
                      >
                        <AppText size={12} weight={800} color={active ? o.color : c.textSecondary}>{o.label}</AppText>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            );
          }

          // Multi-asset Group Card (2+ identical assets): 1-tap bulk set + Expand to override individual items
          const isOpen = !!expanded[g.key];
          const groupMarks = g.items.map((x) => marks[x.id]?.outcome).filter(Boolean) as Outcome[];
          const tickedInGroup = groupMarks.length;
          const allTicked = tickedInGroup === g.items.length;
          const firstCode = g.items[0]!.assetCode;
          const lastCode = g.items[g.items.length - 1]!.assetCode;
          const breakdown = OUTCOMES.map((o) => {
            const n = groupMarks.filter((m) => m === o.id).length;
            return n > 0 ? `${n} ${o.label}` : null;
          }).filter(Boolean).join(' · ');

          return (
            <View style={{ borderRadius: 16, backgroundColor: c.card, borderWidth: tickedInGroup > 0 ? 2 : 1, borderColor: allTicked ? c.primary : tickedInGroup > 0 ? '#0284C7' : c.cardBorder, overflow: 'hidden' }}>
              <View style={{ padding: 13, gap: 9 }}>
                {/* Group Header + Expand Toggle */}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setExpanded((prev) => ({ ...prev, [g.key]: !prev[g.key] }))}
                  style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <AppText head size={16} weight={800} numberOfLines={1} style={{ flexShrink: 1 }}>{g.name}</AppText>
                      <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: c.primaryTint }}>
                        <AppText size={12} weight={800} color={c.primary}>× {g.items.length}</AppText>
                      </View>
                    </View>
                    <AppText size={12} color={c.muted}>
                      {firstCode} … {lastCode} · {tickedInGroup > 0 ? breakdown : `0 / ${g.items.length} ticked`}
                    </AppText>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, backgroundColor: c.bg, borderWidth: 1, borderColor: c.cardBorder }}>
                    <AppText size={12} weight={800} color={c.primary}>{isOpen ? 'Hide' : 'Expand'}</AppText>
                    <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={14} color={c.primary} />
                  </View>
                </Pressable>

                {/* 1-Tap Bulk Set All Pills */}
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  {OUTCOMES.map((o) => {
                    const allThis = g.items.every((item) => marks[item.id]?.outcome === o.id);
                    return (
                      <Pressable
                        key={o.id}
                        accessibilityRole="button"
                        onPress={() => toggleGroup(g.items, o.id)}
                        style={({ pressed }) => ({
                          flex: 1, minHeight: 38, borderRadius: 10, borderWidth: allThis ? 1.5 : 1,
                          borderColor: allThis ? o.color : c.cardBorder, backgroundColor: allThis ? o.bg : c.bg,
                          alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2,
                          opacity: pressed ? 0.75 : 1,
                        })}
                      >
                        <AppText size={11.5} weight={800} color={allThis ? o.color : c.textSecondary} numberOfLines={1}>
                          All {o.label}
                        </AppText>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Expanded Individual Items (override any specific item as Damaged / Missing / etc.) */}
              {isOpen ? (
                <View style={{ borderTopWidth: 1, borderTopColor: c.line, backgroundColor: c.bg, padding: 10, gap: 8 }}>
                  {g.items.map((r) => {
                    const mark = marks[r.id];
                    return (
                      <View key={r.id} style={{ padding: 10, borderRadius: 12, backgroundColor: c.card, borderWidth: 1, borderColor: mark ? c.primary : c.cardBorder, gap: 6 }}>
                        <Pressable accessibilityRole="button" onPress={() => nav.navigate('I-08', { id: r.id, remote: true })} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                          <AppText size={13} weight={800} color={c.primary}>{r.assetCode}</AppText>
                          <AppText size={11} weight={700} color={mark?.source === 'qr_scan' ? c.successText : c.muted}>
                            {mark?.source === 'qr_scan' ? 'QR Verified ✓' : r.custodianName ? r.custodianName : r.lastVerifiedAt ? fmtShortDate(r.lastVerifiedAt) : 'Not verified'}
                          </AppText>
                        </Pressable>
                        <View style={{ flexDirection: 'row', gap: 5 }}>
                          {OUTCOMES.map((o) => {
                            const active = mark?.outcome === o.id;
                            return (
                              <Pressable
                                key={o.id}
                                accessibilityRole="button"
                                onPress={() => toggleSingle(r.id, o.id)}
                                style={({ pressed }) => ({
                                  flex: 1, minHeight: 32, borderRadius: 8, borderWidth: active ? 1.5 : 1,
                                  borderColor: active ? o.color : c.cardBorder, backgroundColor: active ? o.bg : c.bg,
                                  alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.75 : 1,
                                })}
                              >
                                <AppText size={11.5} weight={800} color={active ? o.color : c.textSecondary}>{o.label}</AppText>
                              </Pressable>
                            );
                          })}
                        </View>
                      </View>
                    );
                  })}
                </View>
              ) : null}
            </View>
          );
        }}
      />

      <PinnedFooter>
        <Button
          label={saving ? 'Syncing to cloud…' : `Save & Sync Audit (${markedCount} verified)`}
          disabled={markedCount === 0 || saving}
          busy={saving}
          onPress={() => void submitAudit()}
        />
      </PinnedFooter>

      <CameraQrScannerModal
        visible={qrOpen}
        title="Scan Asset QR / Barcode"
        subtitle={`Scan an asset label in ${locationName} to verify as Present`}
        onClose={() => setQrOpen(false)}
        onScan={onQrScanned}
      />
    </ScreenFrame>
  );
}
