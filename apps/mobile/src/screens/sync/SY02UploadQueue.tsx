import { useCallback, useMemo, useState } from 'react';
import { Alert, RefreshControl, ScrollView, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { flushOutbox } from '../../outbox/outbox';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useShell } from '../../state/shellStore';
import {
  discardOutboxItem,
  readUploadQueue,
  retryAllFailed,
  retryOutboxItem,
  type QueueItemView,
} from '../../sync/center';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { StatusTabs } from '../../ui/StatusTabs';

function fmtTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function SY02UploadQueue() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const online = useShell((s) => s.online);

  const [items, setItems] = useState<QueueItemView[]>([]);
  const [tab, setTab] = useState<'all' | 'waiting' | 'failed'>('all');
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const load = useCallback(async () => {
    try {
      const db = await openDb();
      setItems(await readUploadQueue(db));
    } catch { /* ignore */ }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const waitingCount = useMemo(() => items.filter((i) => i.status !== 'failed').length, [items]);
  const failedCount = useMemo(() => items.filter((i) => i.status === 'failed').length, [items]);

  const visible = useMemo(() => {
    if (tab === 'waiting') return items.filter((i) => i.status !== 'failed');
    if (tab === 'failed') return items.filter((i) => i.status === 'failed');
    return items;
  }, [items, tab]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const onUploadNow = useCallback(async () => {
    if (!online) {
      Alert.alert('You are offline', 'Connect to upload queued changes.');
      return;
    }
    setUploading(true);
    try {
      await flushOutbox();
      await load();
    } finally {
      setUploading(false);
    }
  }, [online, load]);

  const onRetryAll = useCallback(async () => {
    setUploading(true);
    try {
      const db = await openDb();
      await retryAllFailed(db);
      await load();
    } finally {
      setUploading(false);
    }
  }, [load]);

  const onRetryItem = useCallback(async (id: string) => {
    setBusyId(id);
    try {
      const db = await openDb();
      await retryOutboxItem(db, id);
      await load();
    } finally {
      setBusyId(null);
    }
  }, [load]);

  const onDiscardItem = useCallback((item: QueueItemView) => {
    Alert.alert(
      'Discard queued change?',
      `Remove "${item.title}" from this handheld? Any local change it made will be reverted.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Discard',
          style: 'destructive',
          onPress: () => {
            setBusyId(item.id);
            void (async () => {
              try {
                const db = await openDb();
                await discardOutboxItem(db, item.id);
                await load();
              } finally {
                setBusyId(null);
              }
            })();
          },
        },
      ],
    );
  }, [load]);

  return (
    <ScreenFrame routeId="SY-02" frame="inner" title="Upload queue" sub={`${items.length} queued`}>
      <View style={{ paddingTop: 12, paddingBottom: 8 }}>
        <StatusTabs
          active={tab}
          onChange={(k) => setTab(k as 'all' | 'waiting' | 'failed')}
          tabs={[
            { key: 'all', label: 'All', count: items.length },
            { key: 'waiting', label: 'Waiting', count: waitingCount },
            { key: 'failed', label: 'Failed', count: failedCount, badge: failedCount > 0 ? failedCount : undefined },
          ]}
        />
      </View>

      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.primary} />}
      >
        {/* Top bulk actions */}
        {items.length > 0 ? (
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Button
                label={uploading ? 'Uploading…' : 'Upload now'}
                onPress={() => { void onUploadNow(); }}
                busy={uploading}
                disabled={!online || uploading}
                tall={false}
              />
            </View>
            {failedCount > 0 ? (
              <View style={{ flex: 1 }}>
                <Button
                  label={`Retry failed (${failedCount})`}
                  kind="secondary"
                  onPress={() => { void onRetryAll(); }}
                  disabled={!online || uploading}
                  tall={false}
                />
              </View>
            ) : null}
          </View>
        ) : null}

        {visible.length === 0 ? (
          <Card>
            <EmptyState
              title={tab === 'failed' ? 'No failed uploads' : 'Upload queue is empty'}
              hint={
                tab === 'failed'
                  ? 'Every queued item is either waiting for connection or already sent.'
                  : 'All scans, moves, and updates from this handheld have been sent to the server.'
              }
            />
          </Card>
        ) : (
          visible.map((item) => {
            const isFailed = item.status === 'failed';
            const isBusy = busyId === item.id;
            return (
              <Card key={item.id} style={{ gap: 10 }}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <AppText size={16} weight={700}>{item.title}</AppText>
                    <AppText size={13} color={c.muted}>
                      {item.kindLabel} · {fmtTime(item.createdAt)}
                      {item.attempts > 0 ? ` · ${item.attempts} ${item.attempts === 1 ? 'try' : 'tries'}` : ''}
                    </AppText>
                  </View>
                  <Chip
                    label={item.hasConflict ? 'Conflict' : isFailed ? 'Failed' : item.status === 'sending' ? 'Sending' : 'Waiting'}
                    tone={item.hasConflict || isFailed ? 'danger' : item.status === 'sending' ? 'primary' : 'warning'}
                  />
                </View>

                {item.lastError ? (
                  <View style={{ backgroundColor: c.dangerTint, borderRadius: 10, padding: 10 }}>
                    <AppText size={13} weight={600} color={c.dangerText}>{item.lastError}</AppText>
                  </View>
                ) : null}

                <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                  {item.hasConflict ? (
                    <View style={{ flex: 1 }}>
                      <Button
                        label="Open conflict"
                        onPress={() => nav.navigate('SY-03')}
                        tall={false}
                      />
                    </View>
                  ) : isFailed ? (
                    <View style={{ flex: 1 }}>
                      <Button
                        label="Retry"
                        onPress={() => { void onRetryItem(item.id); }}
                        busy={isBusy}
                        disabled={!online || isBusy}
                        tall={false}
                      />
                    </View>
                  ) : null}
                  <View style={{ flex: 1 }}>
                    <Button
                      label="Discard"
                      kind="dangerSoft"
                      onPress={() => onDiscardItem(item)}
                      disabled={isBusy}
                      tall={false}
                    />
                  </View>
                </View>
              </Card>
            );
          })
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
