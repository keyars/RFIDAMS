import { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import {
  markAllNotificationsRead,
  markNotificationRead,
  readNotifications,
  resolveNotificationRoute,
  type NotificationItem,
} from '../../notifications/store';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { syncBranch } from '../../sync/engine';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { StatusTabs } from '../../ui/StatusTabs';

function fmtRel(iso: string | null): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function N01Notifications() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const branchId = useDevice((s) => s.workingBranch?.id ?? null);

  const [items, setItems] = useState<NotificationItem[]>([]);
  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const db = await openDb();
      setItems(await readNotifications(db));
    } catch { /* ignore */ }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const unreadCount = useMemo(() => items.filter((i) => !i.readAt).length, [items]);
  const visible = useMemo(() => (tab === 'unread' ? items.filter((i) => !i.readAt) : items), [items, tab]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (branchId) await syncBranch(branchId, { withAssets: false }).catch(() => {});
      await load();
    } finally {
      setRefreshing(false);
    }
  }, [branchId, load]);

  const onTapItem = useCallback(async (item: NotificationItem) => {
    if (!item.readAt) {
      const db = await openDb();
      await markNotificationRead(db, item.id);
      await load();
    }
    const target = resolveNotificationRoute(item);
    if (target) nav.navigate(target.screen, target.params);
  }, [load, nav]);

  const onMarkAll = useCallback(async () => {
    const db = await openDb();
    await markAllNotificationsRead(db);
    await load();
  }, [load]);

  return (
    <ScreenFrame
      routeId="N-01"
      frame="inner"
      title="Notifications"
      sub={unreadCount > 0 ? `${unreadCount} unread` : 'All caught up'}
    >
      <View style={{ paddingTop: 12, paddingBottom: 8 }}>
        <StatusTabs
          active={tab}
          onChange={(k) => setTab(k as 'all' | 'unread')}
          tabs={[
            { key: 'all', label: 'All', count: items.length },
            { key: 'unread', label: 'Unread', count: unreadCount, badge: unreadCount > 0 ? unreadCount : undefined },
          ]}
        />
      </View>

      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.primary} />}
      >
        {unreadCount > 0 ? (
          <Button label={`Mark all ${unreadCount} as read`} kind="secondary" onPress={() => { void onMarkAll(); }} tall={false} />
        ) : null}

        {visible.length === 0 ? (
          <Card>
            <EmptyState
              title={tab === 'unread' ? 'No unread notifications' : 'No notifications yet'}
              hint="Audit approvals, re-audit requests, task assignments, and watchlist alerts appear here."
            />
          </Card>
        ) : (
          visible.map((item) => {
            const unread = !item.readAt;
            return (
              <Pressable key={item.id} onPress={() => { void onTapItem(item); }} style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}>
                <Card
                  style={{
                    gap: 6,
                    padding: 12,
                    borderColor: unread ? c.primary : c.cardBorder,
                    borderWidth: unread ? 1.5 : c.cardBorderWidth,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                      {unread ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.primary }} /> : null}
                      <AppText size={15} weight={unread ? 800 : 700} numberOfLines={2} style={{ flex: 1 }}>{item.title}</AppText>
                    </View>
                    <AppText size={12} color={c.muted}>{fmtRel(item.createdAt)}</AppText>
                  </View>
                  {item.body ? <AppText size={13} color={c.muted}>{item.body}</AppText> : null}
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Chip label={item.type.replace(/_/g, ' ')} tone={unread ? 'primary' : 'neutral'} />
                    {resolveNotificationRoute(item) ? <AppText size={12} weight={700} color={c.primary}>Open ›</AppText> : null}
                  </View>
                </Card>
              </Pressable>
            );
          })
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
