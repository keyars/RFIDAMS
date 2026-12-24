import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { handheldCall } from '../../api/client';
import { useDevice } from '../../device/deviceStore';
import { useShell } from '../../state/shellStore';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';

interface CustodyEvent {
  id: string;
  kind: 'checkout' | 'usage_log';
  code: string;
  recipientName: string;
  recipientCode: string;
  actorName: string;
  startedAt: string;
  endedAt: string | null;
  durationMinutes: number;
  status: string;
  conditionOut: string | null;
  conditionIn: string | null;
  purpose: string | null;
  meterReading: string | null;
  meterUnit: string | null;
}

interface CustodyPayload {
  summary: {
    trackingMode: 'rfid' | 'qr_barcode' | 'tagless';
    usageCount: number;
    totalUsageMinutes: number;
    uniqueUsers: number;
    idleDays: number | null;
    currentCustodian: { name: string; code: string } | null;
    openCheckoutId: string | null;
  };
  events: CustodyEvent[];
}

interface Emp { id: string; code: string; name: string }

const MODES: Array<{ id: 'rfid' | 'qr_barcode' | 'tagless'; label: string }> = [
  { id: 'rfid', label: 'RFID' },
  { id: 'qr_barcode', label: 'QR / Barcode' },
  { id: 'tagless', label: 'Tagless' },
];

function fmtDur(mins: number) {
  if (mins <= 0) return '—';
  if (mins < 60) return `${mins}m`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

function fmtDate(iso: string) {
  try { return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); }
  catch { return iso.slice(0, 10); }
}

export function MobileCustodyPanel({ assetId, assetCode, canManage, onChanged }: { assetId: string; assetCode: string; canManage: boolean; onChanged?: () => void }) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const online = useShell((s) => s.online);
  const [data, setData] = useState<CustodyPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [modal, setModal] = useState<'issue' | 'return' | 'usage' | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<CustodyEvent | null>(null);
  const [busy, setBusy] = useState(false);

  // Modal fields
  const [empQ, setEmpQ] = useState('');
  const [emps, setEmps] = useState<Emp[]>([]);
  const [emp, setEmp] = useState<Emp | null>(null);
  const [condition, setCondition] = useState<'excellent' | 'good' | 'fair' | 'poor'>('good');
  const [purpose, setPurpose] = useState('');
  const [duration, setDuration] = useState('60');
  const [meter, setMeter] = useState('');

  const ctx = () => {
    const d = useDevice.getState();
    return d.server && d.deviceId && d.token ? { server: d.server, deviceId: d.deviceId, token: d.token } : null;
  };

  const load = useCallback(async () => {
    const auth = ctx();
    if (!online || !auth) { setLoading(false); return; }
    setLoading(true); setErr(null);
    try {
      const res = await handheldCall<CustodyPayload>('GET', `assets/${assetId}/custody`, auth);
      setData(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not load custody history.');
    } finally { setLoading(false); }
  }, [assetId, online]);

  useEffect(() => { void load(); }, [load]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  useEffect(() => {
    if (modal !== 'issue' && modal !== 'usage') return;
    const auth = ctx();
    if (!auth) return;
    let alive = true;
    const term = empQ.trim();
    const url = term ? `employees?q=${encodeURIComponent(term)}` : 'employees';
    void handheldCall<{ employees: Emp[] }>('GET', url, auth)
      .then((r) => { if (alive) setEmps(r.employees); })
      .catch(() => { if (alive) setEmps([]); });
    return () => { alive = false; };
  }, [empQ, modal]);

  const setMode = async (trackingMode: 'rfid' | 'qr_barcode' | 'tagless') => {
    const auth = ctx();
    if (!auth || !canManage) return;
    setBusy(true);
    try {
      await handheldCall('PATCH', `assets/${assetId}/tracking-mode`, { ...auth, body: { trackingMode } });
      await load();
      onChanged?.();
    } catch (e) { setErr(e instanceof Error ? e.message : 'Failed to change mode.'); }
    finally { setBusy(false); }
  };

  const submitIssue = async () => {
    const auth = ctx();
    if (!auth || !emp) return;
    setBusy(true); setErr(null);
    try {
      await handheldCall('POST', 'custody/checkout', { ...auth, body: { employeeId: emp.id, assetIds: [assetId], condition, purpose: purpose.trim() || null } });
      setModal(null); setEmp(null); setPurpose('');
      await load(); onChanged?.();
    } catch (e) { setErr(e instanceof Error ? e.message : 'Issue failed.'); }
    finally { setBusy(false); }
  };

  const submitReturn = async () => {
    const auth = ctx();
    if (!auth || !data?.summary.openCheckoutId) return;
    setBusy(true); setErr(null);
    try {
      await handheldCall('POST', `custody/${data.summary.openCheckoutId}/return`, { ...auth, body: { condition, note: purpose.trim() || null } });
      setModal(null); setPurpose('');
      await load(); onChanged?.();
    } catch (e) { setErr(e instanceof Error ? e.message : 'Return failed.'); }
    finally { setBusy(false); }
  };

  const submitUsage = async () => {
    const auth = ctx();
    if (!auth) return;
    setBusy(true); setErr(null);
    try {
      await handheldCall('POST', `assets/${assetId}/usage`, {
        ...auth,
        body: {
          employeeId: emp?.id ?? null,
          durationMinutes: Math.max(1, Number(duration) || 30),
          meterReading: meter ? Number(meter) : null,
          meterUnit: meter ? 'hours' : null,
          purpose: purpose.trim() || null,
          conditionAfter: condition,
        },
      });
      setModal(null); setEmp(null); setPurpose(''); setMeter('');
      await load(); onChanged?.();
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not log usage.'); }
    finally { setBusy(false); }
  };

  if (!online) return <EmptyState title="Offline" hint="Connect to the network to view or update custody & usage logs." />;
  if (loading && !data) return <View style={{ padding: 24, alignItems: 'center' }}><ActivityIndicator color={c.primary} /></View>;
  if (!data) return <EmptyState title="Custody unavailable" hint={err ?? 'Try refreshing.'} />;

  const s = data.summary;

  return (
    <View style={{ gap: 12 }}>
      {err ? <AppText size={13} weight={600} color={c.dangerText}>{err}</AppText> : null}

      {/* Tracking Mode Pills */}
      <View style={{ backgroundColor: c.card, borderRadius: 14, borderWidth: 1, borderColor: c.cardBorder, padding: 12, gap: 8 }}>
        <AppText size={12} weight={700} color={c.muted}>TRACKING MODE</AppText>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {MODES.map((m) => {
            const on = s.trackingMode === m.id;
            return (
              <Pressable key={m.id} disabled={!canManage || busy} onPress={() => void setMode(m.id)}
                style={{ flex: 1, paddingVertical: 8, borderRadius: 10, borderWidth: 1.5, borderColor: on ? c.primary : c.cardBorder, backgroundColor: on ? c.primaryTint : c.bg, alignItems: 'center' }}>
                <AppText size={12} weight={700} color={on ? c.primary : c.muted}>{m.label}</AppText>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Usage KPI Strip */}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {[
          { k: 'Times Used', v: String(s.usageCount) },
          { k: 'Total Time', v: fmtDur(s.totalUsageMinutes) },
          { k: 'Users', v: String(s.uniqueUsers) },
        ].map((item) => (
          <View key={item.k} style={{ flex: 1, backgroundColor: c.card, borderRadius: 12, borderWidth: 1, borderColor: c.cardBorder, padding: 10, alignItems: 'center' }}>
            <AppText size={18} weight={800} color={c.primary}>{item.v}</AppText>
            <AppText size={11} weight={600} color={c.muted}>{item.k}</AppText>
          </View>
        ))}
      </View>

      {/* Non-RFID Quick Actions */}
      {canManage ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Button label={s.openCheckoutId ? 'Return Asset' : 'Issue (No RFID)'} kind="primary" tall={false} onPress={() => { setErr(null); setModal(s.openCheckoutId ? 'return' : 'issue'); }} />
          </View>
          <View style={{ flex: 1 }}>
            <Button label="+ Log Use" kind="secondary" tall={false} onPress={() => { setErr(null); setModal('usage'); }} />
          </View>
        </View>
      ) : null}

      {/* Chronological History */}
      <AppText size={13} weight={800} color={c.muted}>CUSTODY &amp; USAGE HISTORY ({data.events.length})</AppText>
      {data.events.length === 0 ? (
        <EmptyState title="No custody or usage logs yet" hint="Tap Issue (No RFID) or + Log Use above." />
      ) : (
        data.events.map((ev) => (
          <Pressable
            key={`${ev.kind}-${ev.id}`}
            accessibilityRole="button"
            onPress={() => setSelectedEvent(ev)}
            style={({ pressed }) => ({
              backgroundColor: c.card, borderRadius: 14, borderWidth: 1, borderColor: c.cardBorder, padding: 12, gap: 4,
              opacity: pressed ? 0.78 : 1, transform: [{ scale: pressed ? 0.99 : 1 }],
            })}
          >
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <AppText size={14} weight={800}>{ev.recipientName}</AppText>
              <AppText size={12} weight={700} color={ev.endedAt ? c.muted : c.successText}>
                {ev.kind === 'usage_log' ? `Quick Use · ${fmtDur(ev.durationMinutes)}` : ev.endedAt ? `Returned · ${fmtDur(ev.durationMinutes)}` : 'Currently Out'}
              </AppText>
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <AppText size={12} color={c.muted} style={{ flex: 1 }}>
                {ev.code} · {fmtDate(ev.startedAt)}{ev.endedAt ? ` → ${fmtDate(ev.endedAt)}` : ''} · by {ev.actorName}
              </AppText>
              <AppText size={12} weight={700} color={c.primary}>Details ›</AppText>
            </View>
            {ev.purpose ? <AppText size={12} color={c.textSecondary} numberOfLines={2}>{ev.purpose}</AppText> : null}
          </Pressable>
        ))
      )}

      {/* Custody / Checkout / Usage Event Detail Modal */}
      <Modal visible={!!selectedEvent} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setSelectedEvent(null)}>
        {selectedEvent ? (
          <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={{ padding: 20, paddingTop: insets.top + 16, gap: 16 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <View style={{ flex: 1 }}>
                <AppText head size={20} weight={800}>
                  {selectedEvent.kind === 'checkout' ? `Check-Out ${selectedEvent.code}` : 'Quick Usage Log'}
                </AppText>
                <AppText size={13} color={c.muted}>{assetCode}</AppText>
              </View>
              <Pressable onPress={() => setSelectedEvent(null)} style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder }}>
                <AppText size={14} weight={800} color={c.primary}>Close</AppText>
              </Pressable>
            </View>
            <View style={{ borderRadius: 16, backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder, overflow: 'hidden' }}>
              {([
                ['Code / Type', selectedEvent.kind === 'checkout' ? `${selectedEvent.code} (Check-Out)` : 'Quick Use'],
                ['Status', selectedEvent.endedAt ? selectedEvent.status : 'Currently Checked Out'],
                ['Given To / Used By', `${selectedEvent.recipientName} (${selectedEvent.recipientCode})`],
                ['Recorded By', selectedEvent.actorName],
                ['Issued / Started', fmtDate(selectedEvent.startedAt)],
                ['Returned / Ended', selectedEvent.endedAt ? fmtDate(selectedEvent.endedAt) : 'Still out'],
                ['Duration', fmtDur(selectedEvent.durationMinutes)],
                ...(selectedEvent.conditionOut ? [['Condition Out', selectedEvent.conditionOut]] : []),
                ...(selectedEvent.conditionIn ? [['Condition In', selectedEvent.conditionIn]] : []),
                ...(selectedEvent.meterReading ? [['Meter Reading', `${selectedEvent.meterReading} ${selectedEvent.meterUnit ?? ''}`.trim()]] : []),
                ...(selectedEvent.purpose ? [['Purpose / Notes', selectedEvent.purpose]] : []),
              ] as Array<[string, string]>).map(([k, v], i, arr) => (
                <View key={`${k}-${i}`} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 14, paddingHorizontal: 14, paddingVertical: 13, borderBottomWidth: i === arr.length - 1 ? 0 : 1, borderBottomColor: c.line }}>
                  <AppText size={14} color={c.muted}>{k}</AppText>
                  <AppText size={14} weight={700} style={{ flexShrink: 1, textAlign: 'right' }}>{v}</AppText>
                </View>
              ))}
            </View>
            <Button label="Done" onPress={() => setSelectedEvent(null)} />
          </ScrollView>
        ) : null}
      </Modal>

      {/* Action Modal (Issue / Return / Log Use) */}
      <Modal visible={modal !== null} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setModal(null)}>
        <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={{ padding: 18, paddingTop: insets.top + 16, gap: 14 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <AppText head size={20} weight={800}>
              {modal === 'issue' ? `Issue ${assetCode}` : modal === 'return' ? `Return ${assetCode}` : `Log Use · ${assetCode}`}
            </AppText>
            <Pressable onPress={() => setModal(null)}><AppText size={15} weight={700} color={c.primary}>Close</AppText></Pressable>
          </View>

          {modal !== 'return' ? (
            <View style={{ gap: 6 }}>
              <AppText size={13} weight={700}>{modal === 'issue' ? 'Select Employee *' : 'Used By (optional)'}</AppText>
              {emp ? (
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 10, borderRadius: 10, backgroundColor: c.primaryTint, borderWidth: 1, borderColor: c.primary }}>
                  <AppText size={14} weight={700}>{emp.code} - {emp.name}</AppText>
                  <Pressable onPress={() => setEmp(null)}><AppText size={13} weight={700} color={c.primary}>Change</AppText></Pressable>
                </View>
              ) : (
                <>
                  <TextInput value={empQ} onChangeText={setEmpQ} placeholder="Search or pick by code or name…" placeholderTextColor={c.muted}
                    style={{ backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder, borderRadius: 10, padding: 12, fontSize: 15, color: c.text }} />
                  {emps.map((e) => (
                    <Pressable key={e.id} onPress={() => { setEmp(e); setEmpQ(''); }}
                      style={{ padding: 10, backgroundColor: c.card, borderRadius: 8, borderWidth: 1, borderColor: c.cardBorder }}>
                      <AppText size={14} weight={700}><AppText size={14} weight={800} color={c.primary}>{e.code}</AppText> - {e.name}</AppText>
                    </Pressable>
                  ))}
                </>
              )}
            </View>
          ) : null}

          {modal === 'usage' ? (
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1, gap: 4 }}>
                <AppText size={13} weight={700}>Duration (mins)</AppText>
                <TextInput value={duration} onChangeText={setDuration} keyboardType="number-pad"
                  style={{ backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder, borderRadius: 10, padding: 12, fontSize: 15, color: c.text }} />
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <AppText size={13} weight={700}>Meter (hrs, opt.)</AppText>
                <TextInput value={meter} onChangeText={setMeter} keyboardType="decimal-pad" placeholder="e.g. 120.5" placeholderTextColor={c.muted}
                  style={{ backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder, borderRadius: 10, padding: 12, fontSize: 15, color: c.text }} />
              </View>
            </View>
          ) : null}

          <View style={{ gap: 6 }}>
            <AppText size={13} weight={700}>Condition</AppText>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {(['excellent', 'good', 'fair', 'poor'] as const).map((cd) => (
                <Pressable key={cd} onPress={() => setCondition(cd)}
                  style={{ flex: 1, paddingVertical: 9, borderRadius: 8, borderWidth: 1.5, borderColor: condition === cd ? c.primary : c.cardBorder, backgroundColor: condition === cd ? c.primaryTint : c.card, alignItems: 'center' }}>
                  <AppText size={12} weight={700} color={condition === cd ? c.primary : c.muted}>{cd}</AppText>
                </Pressable>
              ))}
            </View>
          </View>

          <View style={{ gap: 4 }}>
            <AppText size={13} weight={700}>Purpose / Note (optional)</AppText>
            <TextInput value={purpose} onChangeText={setPurpose} placeholder="Project, site, or handover note…" placeholderTextColor={c.muted}
              style={{ backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder, borderRadius: 10, padding: 12, fontSize: 15, color: c.text }} />
          </View>

          <Button
            label={modal === 'issue' ? 'Confirm Issue' : modal === 'return' ? 'Confirm Return' : 'Save Usage Log'}
            busy={busy}
            disabled={modal === 'issue' && !emp}
            onPress={() => void (modal === 'issue' ? submitIssue() : modal === 'return' ? submitReturn() : submitUsage())}
          />
        </ScrollView>
      </Modal>
    </View>
  );
}
