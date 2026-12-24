import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Modal, Pressable, RefreshControl, ScrollView, TextInput, View } from 'react-native';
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
import { useLocal } from '../../inventory/hooks';
import { readLocations } from '../../inventory/tree';

type Outcome = 'present' | 'in_use' | 'damaged' | 'missing';
type Mark = { outcome: Outcome; source: 'checklist' | 'qr_scan' };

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

const OUTCOMES: Array<{ id: Outcome; label: string; color: string; bg: string }> = [
  { id: 'present', label: 'Present', color: '#065F46', bg: '#ECFDF5' },
  { id: 'in_use', label: 'In Use', color: '#1D4ED8', bg: '#EFF6FF' },
  { id: 'damaged', label: 'Damaged', color: '#92400E', bg: '#FEF3C7' },
  { id: 'missing', label: 'Missing', color: '#991B1B', bg: '#FEF2F2' },
];

function fmtShortDate(iso: string | null): string {
  if (!iso) return 'Never';
  try {
    return new Date(iso).toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
  } catch {
    return iso.slice(0, 10);
  }
}

/**
 * MA-01: Manual & Camera-QR Checklist Audit for Non-Scanner devices (iPhone & standard Android).
 * Allows officers to verify assets either by scanning QR/Barcode with the phone camera OR tapping Present/In Use/Damaged/Missing manually.
 */
export function ManualAuditScreen() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const params = (useRoute().params ?? {}) as { locationId?: string; locationName?: string };
  const online = useShell((s) => s.online);
  const branch = useDevice((s) => s.workingBranch);
  const locs = useLocal(readLocations, []);

  const [locationId, setLocationId] = useState<string | null>(params.locationId ?? null);
  const [locationName, setLocationName] = useState<string>(params.locationName ?? 'All locations');
  const [locPicker, setLocPicker] = useState(false);
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<ChecklistItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [pulling, setPulling] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [qrOpen, setQrOpen] = useState(false);
  const [banner, setBanner] = useState<{ tone: 'good' | 'warn'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (isPull = false) => {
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
        `limit=150`,
        locationId ? `locationId=${enc(locationId)}` : '',
        q.trim() ? `q=${enc(q.trim())}` : '',
      ].filter(Boolean).join('&');
      const res = await handheldCall<{ rows: ChecklistItem[] }>('GET', `checklist?${qs}`, {
        server: d.server,
        deviceId: d.deviceId,
        token: d.token,
      });
      setRows(res.rows);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not load audit checklist.');
    } finally {
      setLoading(false);
      setPulling(false);
    }
  }, [online, locationId, q]);

  useEffect(() => {
    const t = setTimeout(() => { void load(false); }, 180);
    return () => clearTimeout(t);
  }, [load]);

  useFocusEffect(useCallback(() => { void load(false); }, [load]));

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
      setBanner({ tone: 'warn', text: `Scanned “${raw.trim()}” — not in current list. Searching…` });
      setQ(raw.trim());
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
      await load(false);
    } catch (e) {
      Alert.alert('Could not save audit', e instanceof Error ? e.message : 'Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScreenFrame routeId="MA-01" frame="inner" title="Manual & QR Audit" sub={branch ? `${branch.name} · ${locationName}` : locationName}>
      <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, gap: 10 }}>
        {/* Location Filter + Camera QR Verify Action */}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setLocPicker(true)}
            style={{ flex: 1, minHeight: 46, borderRadius: 14, borderWidth: 1.5, borderColor: c.inputBorder, backgroundColor: c.card, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}
          >
            <AppText size={14} weight={700} numberOfLines={1} style={{ flex: 1 }}>{locationName}</AppText>
            <Icon name="chevronDown" size={16} color={c.muted} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => setQrOpen(true)}
            style={({ pressed }) => ({
              minHeight: 46, paddingHorizontal: 14, borderRadius: 14, backgroundColor: c.primary,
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
        data={rows}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 100, gap: 10, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={pulling} tintColor={c.primary} onRefresh={() => void load(true)} />}
        ListEmptyComponent={
          loading ? (
            <View style={{ padding: 32, alignItems: 'center' }}><ActivityIndicator color={c.primary} /></View>
          ) : (
            <EmptyState title="No assets found" hint="Try another location filter or pull down to refresh." />
          )
        }
        renderItem={({ item: r }) => {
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
                <AppText size={12} color={c.muted} numberOfLines={1}>
                  {r.locationName}{r.custodianName ? ` · ${r.custodianName}` : ''}
                </AppText>
              </Pressable>

              {/* 4 Manual 1-Tap Tick Pills */}
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {OUTCOMES.map((o) => {
                  const active = mark?.outcome === o.id;
                  return (
                    <Pressable
                      key={o.id}
                      accessibilityRole="button"
                      onPress={() =>
                        setMarks((prev) => {
                          if (prev[r.id]?.outcome === o.id) {
                            const copy = { ...prev };
                            delete copy[r.id];
                            return copy;
                          }
                          return { ...prev, [r.id]: { outcome: o.id, source: 'checklist' } };
                        })
                      }
                      style={({ pressed }) => ({
                        flex: 1,
                        minHeight: 36,
                        borderRadius: 10,
                        borderWidth: active ? 1.5 : 1,
                        borderColor: active ? o.color : c.cardBorder,
                        backgroundColor: active ? o.bg : c.bg,
                        alignItems: 'center',
                        justifyContent: 'center',
                        opacity: pressed ? 0.75 : 1,
                      })}
                    >
                      <AppText size={12} weight={800} color={active ? o.color : c.textSecondary}>{o.label}</AppText>
                    </Pressable>
                  );
                })}
              </View>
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

      {/* Location Picker Modal */}
      <Modal visible={locPicker} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setLocPicker(false)}>
        <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={{ padding: 18, gap: 10 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <AppText head size={20} weight={800}>Choose Location</AppText>
            <Pressable onPress={() => setLocPicker(false)}><AppText size={15} weight={800} color={c.primary}>Close</AppText></Pressable>
          </View>
          <Pressable
            onPress={() => { setLocationId(null); setLocationName('All locations'); setLocPicker(false); }}
            style={{ padding: 14, borderRadius: 14, backgroundColor: !locationId ? c.primaryTint : c.card, borderWidth: 1, borderColor: !locationId ? c.primary : c.cardBorder }}
          >
            <AppText size={15} weight={800} color={!locationId ? c.primary : c.text}>All locations in branch</AppText>
          </Pressable>
          {(locs.data ?? []).map((l) => (
            <Pressable
              key={l.id}
              onPress={() => { setLocationId(l.id); setLocationName(l.name ?? 'Location'); setLocPicker(false); }}
              style={{ padding: 14, borderRadius: 14, backgroundColor: locationId === l.id ? c.primaryTint : c.card, borderWidth: 1, borderColor: locationId === l.id ? c.primary : c.cardBorder }}
            >
              <AppText size={15} weight={700} color={locationId === l.id ? c.primary : c.text}>{l.name ?? 'Location'}</AppText>
            </Pressable>
          ))}
        </ScrollView>
      </Modal>

      <CameraQrScannerModal
        visible={qrOpen}
        title="Scan Asset QR / Barcode"
        subtitle="Point camera at the asset label to auto-verify as Present"
        onClose={() => setQrOpen(false)}
        onScan={onQrScanned}
      />
    </ScreenFrame>
  );
}
