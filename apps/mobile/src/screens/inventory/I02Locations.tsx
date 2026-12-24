import { ActivityIndicator, Alert, FlatList, Pressable, RefreshControl, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useMemo, useState } from 'react';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { EmptyState } from '../../ui/EmptyState';
import { Button } from '../../ui/Button';
import { useTheme } from '../../theme/ThemeProvider';
import { useDevice } from '../../device/deviceStore';
import { useSync } from '../../sync/syncStore';
import { dayWord, daysBetween, relativeDate, dateInZone } from '../../dashboard/dates';
import { int } from '../../dashboard/format';
import { useCached } from '../../dashboard/useCached';
import { useLocal } from '../../inventory/hooks';
import { setLocationOffline, useOfflineBusy } from '../../inventory/offline';
import { ancestors, buildTree, findNode, readLocations, type ServerStat, type TreeNode } from '../../inventory/tree';

const plural = (type: string | null | undefined, n: number) => {
  const t = (type ?? '').replace(/_/g, ' ').trim();
  if (!t) return `Locations · ${n}`;
  const name = t.charAt(0).toUpperCase() + t.slice(1);
  const word = n === 1 ? name : name.endsWith('y') ? `${name.slice(0, -1)}ies` : `${name}s`;
  return `${word} · ${n}`;
};

/** What the coverage line says about a place, from its audit dates (never typed). */
export function coverageText(n: TreeNode, today: string, fmt: string, tz: string): { text: string; late: boolean } {
  const pct = n.coveragePct === null ? '' : `${n.coveragePct}% covered`;
  if (n.nextAuditDue && n.nextAuditDue < today) return { text: [pct, `Overdue by ${dayWord(daysBetween(n.nextAuditDue, today))}`].filter(Boolean).join(' · '), late: true };
  if (!n.lastAuditedAt) return { text: [pct, 'Never audited'].filter(Boolean).join(' · '), late: true };
  return { text: [pct, `Last audit ${relativeDate(dateInZone(n.lastAuditedAt, tz), today, fmt).toLowerCase()}`].filter(Boolean).join(' · '), late: false };
}

/** I-02: the location tree, one level at a time, with the choice to keep a place on this handheld. */
export function I02Locations() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { parentId = null } = (useRoute().params ?? {}) as { parentId?: string | null };
  const s = useSync((x) => x.settings);
  const branch = useDevice((x) => x.workingBranch);
  const busy = useOfflineBusy((x) => x.busy);
  const locs = useLocal(readLocations, []);
  const stats = useCached<{ rows: ServerStat[] }>('inventory:locations', 'inventory/locations');
  const [pulling, setPulling] = useState(false);
  const today = s?.today ?? '';
  const fmt = s?.company.dateFormat ?? 'DD MMM YYYY';
  const tz = s?.company.timeZone ?? 'UTC';
  const tree = useMemo(() => (locs.data ? buildTree(locs.data, stats.data?.rows ?? null, today) : []), [locs.data, stats.data, today]);
  const here = parentId ? findNode(tree, parentId) : null;
  const level = here ? here.children : tree;
  const trail = parentId ? ancestors(tree, parentId) : [];
  const totalAssets = level.reduce((a, n) => a + n.assets, 0);

  const toggle = (n: TreeNode) => {
    if (busy[n.id]) return;
    const run = async (action: 'add' | 'remove') => {
      const r = await setLocationOffline(n.id, action);
      if (!r.ok) Alert.alert('Could not change this location', r.error);
      else void stats.refresh();
    };
    if (n.keptByTask) { Alert.alert('Kept for a task', 'This place is on this handheld because of an audit task. It is removed when the task is done.'); return; }
    if (n.downloaded) Alert.alert(`Remove ${n.name}?`, 'Its assets will be taken off this handheld. You can download it again when you are online.', [{ text: 'Keep it', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => void run('remove') }]);
    else Alert.alert(`Download ${n.name}?`, `${int(n.assets)} ${n.assets === 1 ? 'asset' : 'assets'} will be kept on this handheld for offline work.`, [{ text: 'Not now', style: 'cancel' }, { text: 'Download', onPress: () => void run('add') }]);
  };

  return (
    <ScreenFrame routeId="I-02" frame="inner" title={here ? here.name : 'Locations'} sub={here ? trail.map((t) => t.name).join(' › ') || (branch?.name ?? undefined) : 'Tap to open · tap ↓ to keep offline'}>
      <FlatList
        data={level} keyExtractor={(n) => n.id} contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={pulling} tintColor={c.primary} onRefresh={async () => { setPulling(true); try { await Promise.all([stats.refresh(), locs.reload()]); } finally { setPulling(false); } }} />}
        ListHeaderComponent={(
          <View style={{ gap: 12, marginBottom: 4 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <View style={{ paddingHorizontal: 14, height: 36, borderRadius: 18, backgroundColor: '#0B1B3F', justifyContent: 'center' }}><AppText size={14} weight={800} color="#FFFFFF">{branch?.name ?? 'Branch'}</AppText></View>
              {here ? (
                <Pressable accessibilityRole="button" onPress={() => nav.navigate('I-03', { id: here.id })} style={{ paddingHorizontal: 14, height: 36, borderRadius: 18, backgroundColor: c.primaryTint, justifyContent: 'center' }}><AppText size={14} weight={800} color={c.primary}>Open {here.name}</AppText></Pressable>
              ) : null}
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <AppText size={14} color={c.muted}>{plural(level[0]?.type, level.length)}</AppText>
              <AppText size={14} color={c.muted}>{int(totalAssets)} assets</AppText>
            </View>
          </View>
        )}
        ListEmptyComponent={locs.error ? <View style={{ gap: 12 }}><EmptyState title="Could not read the locations" hint={locs.error} /><Button label="Try again" onPress={() => void locs.reload()} /></View> : <EmptyState title={locs.loading ? 'Loading…' : 'No places here'} hint={locs.loading ? undefined : 'This place has no sub-locations. Open it to see its assets.'} />}
        renderItem={({ item: n }) => {
          const cov = coverageText(n, today, fmt, tz);
          const isBusy = !!busy[n.id];
          const pct = Math.max(2, n.coveragePct ?? 0);
          return (
            <View style={{ flexDirection: 'row', gap: 10, alignItems: 'stretch' }}>
              <Pressable
                accessibilityRole="button" accessibilityLabel={`${n.name}, ${n.assets} assets, ${cov.text}`}
                onPress={() => (n.children.length > 0 ? nav.push('I-02', { parentId: n.id }) : nav.navigate('I-03', { id: n.id }))}
                style={{ flex: 1, padding: 14, borderRadius: 16, backgroundColor: c.card, borderColor: c.cardBorder, borderWidth: c.cardBorderWidth, gap: 6 }}
              >
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                  <AppText head weight={800} size={17} numberOfLines={1} style={{ flex: 1 }}>{n.name}{n.children.length > 0 ? '  ›' : ''}</AppText>
                  <AppText head weight={800} size={17}>{int(n.assets)}</AppText>
                </View>
                <View style={{ height: 8, borderRadius: 4, backgroundColor: c.line }}><View style={{ width: `${pct}%`, height: 8, borderRadius: 4, backgroundColor: cov.late ? '#DC2626' : '#0D9488' }} /></View>
                <AppText size={13} color={cov.late ? c.dangerText : c.muted} numberOfLines={2}>{cov.text}</AppText>
              </Pressable>
              <Pressable
                accessibilityRole="button" accessibilityLabel={n.downloaded ? `${n.name} is on this handheld` : `Download ${n.name}`} onPress={() => toggle(n)} disabled={isBusy}
                style={{ width: 64, borderRadius: 16, backgroundColor: n.downloaded ? c.successTint : c.primaryTint, alignItems: 'center', justifyContent: 'center' }}
              >
                {isBusy ? <ActivityIndicator color={c.primary} /> : <Icon name={n.downloaded ? 'check' : 'download'} size={24} color={n.downloaded ? c.successText : c.primary} />}
              </Pressable>
            </View>
          );
        }}
        ListFooterComponent={<View style={{ marginTop: 14, padding: 12, borderRadius: 14, backgroundColor: c.primaryTint }}><AppText size={13} color={c.primary}>✓ = on this handheld for offline work. ↓ = Download this location.{stats.error && !stats.data ? ' Counts shown are from this handheld; connect to see the whole branch.' : ''}</AppText></View>}
      />
    </ScreenFrame>
  );
}
