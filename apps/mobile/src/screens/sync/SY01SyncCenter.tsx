import { useCallback, useState } from 'react';
import { Alert, RefreshControl, ScrollView, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import NetInfo from '@react-native-community/netinfo';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { flushOutbox, useOutbox } from '../../outbox/outbox';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { usePrefs } from '../../state/prefsStore';
import { useShell } from '../../state/shellStore';
import {
  formatBytes,
  readSyncOverview,
  saveWifiOnly,
  type SyncOverview,
} from '../../sync/center';
import { syncBranch } from '../../sync/engine';
import { useSync } from '../../sync/syncStore';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { Icon } from '../../ui/Icon';
import { ListRow } from '../../ui/ListRow';
import { SectionLabel } from '../../ui/SectionLabel';
import { Switch } from '../../ui/Switch';

function relativeTime(ts: number | null): string {
  if (!ts) return 'Never synced';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function SY01SyncCenter() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const branch = useDevice((s) => s.workingBranch);
  const lastContactAt = useDevice((s) => s.lastContactAt);
  const online = useShell((s) => s.online);
  const wifiOnly = usePrefs((s) => s.wifiOnly);
  const sync = useSync();
  const outbox = useOutbox();

  const [overview, setOverview] = useState<SyncOverview | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!branch?.id) return;
    try {
      const db = await openDb();
      const ov = await readSyncOverview(db, branch.id);
      setOverview(ov);
    } catch { /* ignore */ }
  }, [branch?.id]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const runSync = useCallback(async (force: boolean) => {
    if (!branch?.id || busy) return;
    setBusy(true);
    try {
      await flushOutbox();
      await syncBranch(branch.id, { force });
      await load();
    } catch (e) {
      Alert.alert('Sync did not finish', e instanceof Error ? e.message : 'Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }, [branch?.id, busy, load]);

  const onSyncNow = useCallback(async () => {
    if (!online) {
      Alert.alert('You are offline', 'Connect to Wi-Fi or mobile data to sync with the server.');
      return;
    }
    if (wifiOnly) {
      try {
        const net = await NetInfo.fetch();
        if (net.type !== 'wifi') {
          Alert.alert(
            'Wi-Fi only is on',
            'You are currently on mobile data. Sync anyway?',
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Sync anyway', onPress: () => { void runSync(true); } },
            ],
          );
          return;
        }
      } catch { /* proceed */ }
    }
    void runSync(true);
  }, [online, wifiOnly, runSync]);

  const onToggleWifiOnly = useCallback(async (next: boolean) => {
    try {
      const db = await openDb();
      await saveWifiOnly(db, next);
    } catch { /* ignore */ }
  }, []);

  const onPullRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const waiting = overview?.waiting ?? outbox.waiting;
  const failed = overview?.failed ?? outbox.failed;
  const conflicts = overview?.openConflicts ?? outbox.conflicts;
  const totalQueued = waiting + failed;
  const isSyncing = busy || sync.status === 'running';

  // Offline limit progress (hours since last server contact vs server policy)
  const limitHours = sync.settings?.rules.offlineLimitHours ?? 24;
  const contactTs = sync.lastSyncedAt ?? lastContactAt;
  const offlineHours = contactTs ? Math.max(0, (Date.now() - contactTs) / 3_600_000) : 0;
  const limitRatio = Math.min(1, offlineHours / Math.max(1, limitHours));
  const limitTone = limitRatio >= 0.85 ? c.danger : limitRatio >= 0.6 ? c.warning : c.success;

  // Hero status
  const heroTone = !online
    ? { label: 'Offline', chip: 'warning' as const, icon: 'offline' as const, bg: c.warningTint, fg: c.warningText }
    : isSyncing
      ? { label: 'Syncing now', chip: 'primary' as const, icon: 'sync' as const, bg: c.primaryTint, fg: c.primary }
      : failed > 0 || conflicts > 0 || sync.status === 'failed'
        ? { label: 'Needs attention', chip: 'danger' as const, icon: 'syncFailed' as const, bg: c.dangerTint, fg: c.dangerText }
        : totalQueued > 0
          ? { label: `${totalQueued} waiting to upload`, chip: 'warning' as const, icon: 'cloud' as const, bg: c.warningTint, fg: c.warningText }
          : { label: 'All caught up', chip: 'success' as const, icon: 'check' as const, bg: c.successTint, fg: c.successText };

  const intervalMin = sync.settings?.rules.syncIntervalMinutes ?? 15;

  return (
    <ScreenFrame routeId="SY-01" frame="inner" title="Sync center" sub={branch?.name ?? 'Working branch'}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor={c.primary} />}
      >
        {/* Hero Status Card */}
        <Card style={{ gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ width: 48, height: 48, borderRadius: 14, backgroundColor: heroTone.bg, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name={heroTone.icon} size={24} color={heroTone.fg} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <AppText size={18} weight={800} head>{heroTone.label}</AppText>
                <Chip label={online ? 'Online' : 'Offline'} tone={online ? 'success' : 'warning'} dot />
              </View>
              <AppText size={13} color={c.muted}>
                {isSyncing && sync.step
                  ? `Step ${sync.done + 1} of ${sync.total || 1}: ${sync.step}`
                  : `Last synced ${relativeTime(sync.lastSyncedAt)}`}
              </AppText>
            </View>
          </View>

          {sync.status === 'failed' && sync.error ? (
            <View style={{ backgroundColor: c.dangerTint, borderRadius: 10, padding: 10 }}>
              <AppText size={13} weight={600} color={c.dangerText}>{sync.error}</AppText>
            </View>
          ) : null}

          {/* Offline window bar */}
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <AppText size={13} weight={700} color={c.textSecondary}>Offline window</AppText>
              <AppText size={13} weight={700} color={limitRatio >= 0.85 ? c.dangerText : c.muted}>
                {offlineHours < 1 ? '< 1 hr' : `${Math.floor(offlineHours)} hr`} of {limitHours} hr limit
              </AppText>
            </View>
            <View style={{ height: 8, borderRadius: 4, backgroundColor: c.line, overflow: 'hidden' }}>
              <View style={{ width: `${Math.max(4, Math.round(limitRatio * 100))}%`, height: '100%', backgroundColor: limitTone, borderRadius: 4 }} />
            </View>
          </View>

          <Button
            label={isSyncing ? 'Syncing…' : 'Sync now'}
            onPress={() => { void onSyncNow(); }}
            busy={isSyncing}
            disabled={!online || isSyncing}
          />
        </Card>

        {/* Queued Work Breakdown */}
        {overview && overview.buckets.length > 0 ? (
          <View style={{ gap: 8 }}>
            <SectionLabel>Waiting to upload</SectionLabel>
            <Card style={{ padding: 12, gap: 8 }}>
              {overview.buckets.map((b, idx) => (
                <View
                  key={b.key}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingVertical: 6,
                    borderBottomWidth: idx === overview.buckets.length - 1 ? 0 : 1,
                    borderBottomColor: c.line,
                  }}
                >
                  <AppText size={15} weight={600}>{b.label}</AppText>
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    {b.waiting > 0 ? <Chip label={`${b.waiting} waiting`} tone="warning" /> : null}
                    {b.failed > 0 ? <Chip label={`${b.failed} failed`} tone="danger" /> : null}
                  </View>
                </View>
              ))}
            </Card>
          </View>
        ) : null}

        {/* Sub-page navigation */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Manage sync</SectionLabel>
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <ListRow
              icon="cloud"
              tint={failed > 0 ? c.dangerTint : totalQueued > 0 ? c.warningTint : c.primaryTint}
              color={failed > 0 ? c.dangerText : totalQueued > 0 ? c.warningText : c.primary}
              title="Upload queue"
              sub={totalQueued === 0 ? 'Nothing waiting to send' : `${waiting} waiting · ${failed} failed`}
              right={totalQueued > 0 ? <Chip label={String(totalQueued)} tone={failed > 0 ? 'danger' : 'warning'} /> : undefined}
              onPress={() => nav.navigate('SY-02')}
            />
            <ListRow
              icon="warn"
              tint={conflicts > 0 ? c.dangerTint : c.successTint}
              color={conflicts > 0 ? c.dangerText : c.successText}
              title="Conflicts"
              sub={conflicts > 0 ? `${conflicts} need your decision` : 'No conflicts'}
              right={conflicts > 0 ? <Chip label={String(conflicts)} tone="danger" /> : undefined}
              onPress={() => nav.navigate('SY-03')}
            />
            <ListRow
              icon="download"
              tint={c.primaryTint}
              color={c.primary}
              title="Offline data"
              sub={
                overview
                  ? `${overview.storage.assets.toLocaleString()} assets · ${overview.storage.locations} locations · ${formatBytes(overview.storage.approxBytes)}`
                  : 'Downloaded locations and streams'
              }
              onPress={() => nav.navigate('SY-04')}
              last
            />
          </Card>
        </View>

        {/* Sync preferences */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Preferences</SectionLabel>
          <Card style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <View style={{ flex: 1, gap: 2 }}>
                <AppText size={16} weight={700}>Wi-Fi only</AppText>
                <AppText size={13} color={c.muted}>
                  Pause automatic background sync and large downloads on mobile data.
                </AppText>
              </View>
              <Switch value={wifiOnly} onValueChange={(v) => { void onToggleWifiOnly(v); }} label="Wi-Fi only" />
            </View>
            <View style={{ borderTopWidth: 1, borderTopColor: c.line, paddingTop: 10, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Icon name="clock" size={16} color={c.muted} />
              <AppText size={13} color={c.muted}>
                Automatic sync runs every {intervalMin} min while active (company setting).
              </AppText>
            </View>
          </Card>
        </View>
      </ScrollView>
    </ScreenFrame>
  );
}
