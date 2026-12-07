import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { ScreenFrame } from '../../shell/ScreenFrame';
import {
  countLocalScansByTransfer,
  fetchTransfers,
  type HandheldTransfer,
  type TransferDirection,
} from '../../transfers/store';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { StatusTabs } from '../../ui/StatusTabs';

const STATUS_STYLE: Record<string, { label: string; bg: string; fg: string }> = {
  approved: { label: 'Ready to scan out', bg: '#E0F2FE', fg: '#0369A1' },
  in_transit: { label: 'In transit', bg: '#FEF3C7', fg: '#92400E' },
  partially_received: { label: 'Partially received', bg: '#FEE2E2', fg: '#B91C1C' },
  received: { label: 'Received', bg: '#DCFCE7', fg: '#166534' },
  cancelled: { label: 'Cancelled', bg: '#F1F5F9', fg: '#475569' },
};

/** TR-01: Transfers hub — Outgoing (Scan out), Incoming (Scan in), and Recent Done transfers. */
export function TR01Transfers() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const branchId = useDevice((s) => s.workingBranch?.id ?? '');
  const branchName = useDevice((s) => s.workingBranch?.name ?? 'This branch');

  const [tab, setTab] = useState<TransferDirection>('out');
  const [transfers, setTransfers] = useState<HandheldTransfer[]>([]);
  const [localScans, setLocalScans] = useState<Map<string, number>>(new Map());
  const [offlineAt, setOfflineAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (!branchId) { setLoading(false); return; }
    if (isRefresh) setRefreshing(true); else setLoading(true);
    try {
      const db = await openDb();
      const [res, scans] = await Promise.all([fetchTransfers(db, branchId), countLocalScansByTransfer(db)]);
      setTransfers(res.transfers);
      setLocalScans(scans);
      setOfflineAt(res.offline && res.fetchedAt ? res.fetchedAt : null);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [branchId]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => { void load(); }, [load]);

  const counts = useMemo(() => ({
    out: transfers.filter((t) => t.direction === 'out').length,
    in: transfers.filter((t) => t.direction === 'in').length,
    done: transfers.filter((t) => t.direction === 'done').length,
  }), [transfers]);

  const visible = useMemo(() => transfers.filter((t) => t.direction === tab), [transfers, tab]);

  return (
    <ScreenFrame routeId="TR-01" frame="inner" title="Transfers" sub={branchName}>
      <View style={{ paddingTop: 10 }}>
        <StatusTabs
          active={tab}
          onChange={(k) => setTab(k as TransferDirection)}
          tabs={[
            { key: 'out', label: 'Scan out', count: counts.out },
            { key: 'in', label: 'Scan in', count: counts.in },
            { key: 'done', label: 'Done', count: counts.done },
          ]}
        />
      </View>

      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 10 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
      >
        {offlineAt ? (
          <AppText size={12} color={c.muted}>
            Offline cache as of {new Date(offlineAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </AppText>
        ) : null}

        {loading && transfers.length === 0 ? (
          <ActivityIndicator color={c.primary} style={{ padding: 24 }} />
        ) : visible.length === 0 ? (
          <EmptyState
            title={tab === 'out' ? 'No transfers to scan out' : tab === 'in' ? 'No incoming transfers' : 'No recent transfers'}
            hint="Pull down to refresh when online."
          />
        ) : (
          visible.map((t) => {
            const st = STATUS_STYLE[t.status] ?? { label: t.status, bg: '#F1F5F9', fg: '#475569' };
            const scannedLocal = localScans.get(t.id) ?? 0;
            const actionLabel = t.direction === 'out' ? 'Scan out ›' : t.direction === 'in' ? 'Scan in ›' : null;
            const targetRoute = t.direction === 'out' ? 'TR-02' : 'TR-03';
            return (
              <Card key={t.id} style={{ gap: 8 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <AppText head weight={800} size={16}>{t.code}</AppText>
                  <View style={{ paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999, backgroundColor: st.bg }}>
                    <AppText size={11} weight={800} color={st.fg}>{st.label}</AppText>
                  </View>
                </View>

                <AppText size={14} weight={600} numberOfLines={2}>
                  {t.from} → {t.to}
                </AppText>

                <AppText size={13} color={c.muted}>
                  {t.selectionMode === 'on_handheld' && t.assetCount === 0
                    ? 'Open load (scan on handheld)'
                    : `${t.assetCount.toLocaleString()} ${t.assetCount === 1 ? 'asset' : 'assets'}`}
                  {t.neededBy ? ` · Needed ${t.neededBy}` : ''}
                  {scannedLocal > 0 ? ` · ${scannedLocal} scanned locally` : ''}
                </AppText>

                {actionLabel ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => nav.navigate(targetRoute, { transferId: t.id })}
                    style={{
                      minHeight: 44,
                      borderRadius: 12,
                      backgroundColor: t.direction === 'out' ? '#0284C7' : '#0F766E',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <AppText size={14} weight={800} color="#FFFFFF">{actionLabel}</AppText>
                  </Pressable>
                ) : null}
              </Card>
            );
          })
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
