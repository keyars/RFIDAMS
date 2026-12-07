import { useCallback, useMemo, useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { setLocationOffline, useOfflineBusy } from '../../inventory/offline';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useShell } from '../../state/shellStore';
import {
  formatBytes,
  readOfflinePackages,
  readSyncOverview,
  type OfflinePackageView,
  type SyncOverview,
} from '../../sync/center';
import { syncBranch } from '../../sync/engine';
import { body } from '../../theme/fonts';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { BottomSheet } from '../../ui/BottomSheet';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import { SectionLabel } from '../../ui/SectionLabel';

type LocalLocation = { id: string; name: string; path: string; expected: number };

function fmtTime(ts: number | string | null): string {
  if (!ts) return 'Never';
  const n = typeof ts === 'string' ? Date.parse(ts) : ts;
  if (!Number.isFinite(n)) return 'Never';
  const mins = Math.max(0, Math.floor((Date.now() - n) / 60_000));
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(n).toLocaleDateString();
}

export function SY04OfflineData() {
  const { c, scale } = useTheme();
  const branch = useDevice((s) => s.workingBranch);
  const online = useShell((s) => s.online);
  const busyMap = useOfflineBusy((s) => s.busy);

  const [overview, setOverview] = useState<SyncOverview | null>(null);
  const [packages, setPackages] = useState<OfflinePackageView[]>([]);
  const [fromCache, setFromCache] = useState(false);
  const [allLocations, setAllLocations] = useState<LocalLocation[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);

  const load = useCallback(async () => {
    if (!branch?.id) return;
    try {
      const db = await openDb();
      const [ov, pkgRes, locs] = await Promise.all([
        readSyncOverview(db, branch.id),
        readOfflinePackages(db, branch.id),
        db.all<{ id: string; name: string | null; path: string | null; expected_asset_count: number | null }>(
          'SELECT id, name, path, expected_asset_count FROM locations ORDER BY path ASC, name ASC',
        ),
      ]);
      setOverview(ov);
      setPackages(pkgRes.packages);
      setFromCache(pkgRes.offline);
      setAllLocations(locs.map((l) => ({
        id: l.id,
        name: l.name ?? 'Location',
        path: l.path ?? l.name ?? '',
        expected: Number(l.expected_asset_count ?? 0),
      })));
    } catch { /* ignore */ }
  }, [branch?.id]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const taskPackages = useMemo(() => packages.filter((p) => p.reason === 'task'), [packages]);
  const manualPackages = useMemo(() => packages.filter((p) => p.reason === 'manual'), [packages]);
  const downloadedIds = useMemo(() => new Set(packages.map((p) => p.locationId)), [packages]);

  const filteredLocations = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allLocations
      .filter((l) => !downloadedIds.has(l.id))
      .filter((l) => !q || l.name.toLowerCase().includes(q) || l.path.toLowerCase().includes(q))
      .slice(0, 40);
  }, [allLocations, downloadedIds, query]);

  const onPullRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const onRefreshAll = useCallback(async () => {
    if (!branch?.id || syncingAll) return;
    if (!online) {
      Alert.alert('You are offline', 'Connect to refresh offline data.');
      return;
    }
    setSyncingAll(true);
    try {
      await syncBranch(branch.id, { force: true });
      await load();
    } catch (e) {
      Alert.alert('Refresh failed', e instanceof Error ? e.message : 'Try again.');
    } finally {
      setSyncingAll(false);
    }
  }, [branch?.id, online, syncingAll, load]);

  const onAddLocation = useCallback(async (loc: LocalLocation) => {
    setPickerOpen(false);
    const res = await setLocationOffline(loc.id, 'add');
    if (!res.ok) Alert.alert('Could not download location', res.error);
    await load();
  }, [load]);

  const onRefreshLocation = useCallback(async (pkg: OfflinePackageView) => {
    const res = await setLocationOffline(pkg.locationId, 'add');
    if (!res.ok) Alert.alert('Could not refresh location', res.error);
    await load();
  }, [load]);

  const onRemoveLocation = useCallback((pkg: OfflinePackageView) => {
    Alert.alert(
      'Remove offline location?',
      `Remove "${pkg.name}" and its cached assets from this handheld? You can download it again anytime.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              const res = await setLocationOffline(pkg.locationId, 'remove');
              if (!res.ok) Alert.alert('Could not remove location', res.error);
              await load();
            })();
          },
        },
      ],
    );
  }, [load]);

  return (
    <ScreenFrame routeId="SY-04" frame="inner" title="Offline data" sub={fromCache ? 'Showing cached list' : branch?.name ?? 'Working branch'}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor={c.primary} />}
      >
        {/* Storage summary */}
        <Card style={{ gap: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <AppText size={17} weight={800} head>Saved on this handheld</AppText>
            <Chip label={formatBytes(overview?.storage.approxBytes ?? 0)} tone="primary" />
          </View>

          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1, backgroundColor: c.bg, borderRadius: 10, padding: 10 }}>
              <AppText size={20} weight={800}>{overview?.storage.assets.toLocaleString() ?? '0'}</AppText>
              <AppText size={12} color={c.muted}>Assets</AppText>
            </View>
            <View style={{ flex: 1, backgroundColor: c.bg, borderRadius: 10, padding: 10 }}>
              <AppText size={20} weight={800}>{overview?.storage.tags.toLocaleString() ?? '0'}</AppText>
              <AppText size={12} color={c.muted}>Tags</AppText>
            </View>
            <View style={{ flex: 1, backgroundColor: c.bg, borderRadius: 10, padding: 10 }}>
              <AppText size={20} weight={800}>{overview?.storage.locations.toLocaleString() ?? '0'}</AppText>
              <AppText size={12} color={c.muted}>Locations</AppText>
            </View>
          </View>

          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Button
                label={syncingAll ? 'Refreshing…' : 'Refresh all now'}
                onPress={() => { void onRefreshAll(); }}
                busy={syncingAll}
                disabled={!online || syncingAll}
                tall={false}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                label="+ Download location"
                kind="secondary"
                onPress={() => { setQuery(''); setPickerOpen(true); }}
                disabled={!online}
                tall={false}
              />
            </View>
          </View>
        </Card>

        {/* Task locations (protected) */}
        <View style={{ gap: 8 }}>
          <SectionLabel>{`Task locations (${taskPackages.length})`}</SectionLabel>
          {taskPackages.length === 0 ? (
            <Card>
              <EmptyState title="No task locations yet" hint="Locations from your assigned audits and tagging jobs are kept here automatically." />
            </Card>
          ) : (
            <Card style={{ padding: 12, gap: 10 }}>
              {taskPackages.map((pkg, idx) => (
                <View
                  key={pkg.locationId}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    paddingBottom: idx === taskPackages.length - 1 ? 0 : 10,
                    borderBottomWidth: idx === taskPackages.length - 1 ? 0 : 1,
                    borderBottomColor: c.line,
                  }}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <AppText size={15} weight={700}>{pkg.name}</AppText>
                    <AppText size={12} color={c.muted}>
                      {pkg.path} · {pkg.assetCount} assets
                    </AppText>
                  </View>
                  <Chip label="Task" tone="primary" />
                </View>
              ))}
            </Card>
          )}
        </View>

        {/* Added by you (manual) */}
        <View style={{ gap: 8 }}>
          <SectionLabel>{`Added by you (${manualPackages.length})`}</SectionLabel>
          {manualPackages.length === 0 ? (
            <Card>
              <EmptyState
                title="No extra locations downloaded"
                hint="Tap + Download location above to keep any room or floor available offline."
              />
            </Card>
          ) : (
            manualPackages.map((pkg) => {
              const isBusy = !!busyMap[pkg.locationId];
              return (
                <Card key={pkg.locationId} style={{ gap: 10 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <AppText size={16} weight={700}>{pkg.name}</AppText>
                      <AppText size={13} color={c.muted}>
                        {pkg.path} · {pkg.assetCount} assets · {fmtTime(pkg.downloadedAt)}
                      </AppText>
                    </View>
                    <Chip label="Offline" tone="success" />
                  </View>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <View style={{ flex: 1 }}>
                      <Button
                        label="Refresh"
                        kind="secondary"
                        onPress={() => { void onRefreshLocation(pkg); }}
                        busy={isBusy}
                        disabled={!online || isBusy}
                        tall={false}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Button
                        label="Remove"
                        kind="dangerSoft"
                        onPress={() => onRemoveLocation(pkg)}
                        disabled={!online || isBusy}
                        tall={false}
                      />
                    </View>
                  </View>
                </Card>
              );
            })
          )}
        </View>

        {/* Sync streams freshness */}
        {overview && overview.cursors.length > 0 ? (
          <View style={{ gap: 8 }}>
            <SectionLabel>Sync streams</SectionLabel>
            <Card style={{ padding: 12, gap: 8 }}>
              {overview.cursors.map((cur, idx) => (
                <View
                  key={cur.stream}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingBottom: idx === overview.cursors.length - 1 ? 0 : 8,
                    borderBottomWidth: idx === overview.cursors.length - 1 ? 0 : 1,
                    borderBottomColor: c.line,
                  }}
                >
                  <AppText size={14} weight={600}>{cur.stream}</AppText>
                  <AppText size={13} color={c.muted}>{fmtTime(cur.lastPulledAt)}</AppText>
                </View>
              ))}
            </Card>
          </View>
        ) : null}
      </ScrollView>

      {/* Download a location picker */}
      <BottomSheet visible={pickerOpen} onClose={() => setPickerOpen(false)} label="Download a location">
        <AppText size={18} weight={800} head>Download a location</AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 2, borderColor: c.primary, borderRadius: 12, paddingHorizontal: 12, minHeight: 48, backgroundColor: c.bg }}>
          <Icon name="search" size={18} color={c.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search room, floor, or building…"
            placeholderTextColor={c.faint}
            autoCorrect={false}
            style={{ flex: 1, color: c.text, fontFamily: body[600], fontSize: 15 * scale }}
          />
        </View>
        <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ gap: 6, paddingBottom: 12 }}>
          {filteredLocations.length === 0 ? (
            <EmptyState title="No matching locations" hint="Try a different search term or check that your branch has synced." />
          ) : (
            filteredLocations.map((loc) => (
              <Pressable
                key={loc.id}
                onPress={() => { void onAddLocation(loc); }}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: 12,
                  borderRadius: 12,
                  backgroundColor: c.bg,
                  gap: 10,
                }}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText size={15} weight={700}>{loc.name}</AppText>
                  <AppText size={12} color={c.muted}>{loc.path}</AppText>
                </View>
                <Chip label={`${loc.expected} assets`} tone="neutral" />
              </Pressable>
            ))
          )}
        </ScrollView>
      </BottomSheet>
    </ScreenFrame>
  );
}
