import { handheldCall } from '../api/client';
import type { Db } from '../data/db/types';
import { useDevice } from '../device/deviceStore';
import { useShell } from '../state/shellStore';

export type NotificationItem = {
  id: string;
  title: string;
  body: string;
  type: string;
  entityType: string | null;
  entityId: string | null;
  createdAt: string | null;
  readAt: string | null;
};

async function refreshUnreadCount(db: Db): Promise<number> {
  const n = Number((await db.all<{ n: number }>('SELECT count(*) AS n FROM notifications WHERE read_at IS NULL'))[0]?.n ?? 0);
  useShell.getState().patch({ unreadCount: n });
  return n;
}

export async function readNotifications(db: Db): Promise<NotificationItem[]> {
  const rows = await db.all<{ id: string; created_at: string | null; read_at: string | null; data: string }>(
    'SELECT id, created_at, read_at, data FROM notifications ORDER BY created_at DESC LIMIT 100',
  );
  return rows.map((r) => {
    let d: Record<string, any> = {};
    try { d = JSON.parse(r.data); } catch { /* ignore */ }
    return {
      id: r.id,
      title: String(d.title ?? d.subject ?? 'Notification'),
      body: String(d.body ?? d.message ?? ''),
      type: String(d.type ?? d.category ?? 'info'),
      entityType: d.entity_type ?? d.entityType ?? null,
      entityId: d.entity_id ?? d.entityId ?? null,
      createdAt: r.created_at ?? d.created_at ?? null,
      readAt: r.read_at ?? d.read_at ?? null,
    };
  });
}

export async function markNotificationRead(db: Db, id: string): Promise<void> {
  const now = new Date().toISOString();
  await db.run('UPDATE notifications SET read_at = coalesce(read_at, ?) WHERE id = ?', [now, id]);
  await refreshUnreadCount(db);
  const d = useDevice.getState();
  if (d.server && d.deviceId && d.token && d.workingBranch?.id) {
    await handheldCall('POST', `notifications/read?branch=${encodeURIComponent(d.workingBranch.id)}`, {
      server: d.server,
      deviceId: d.deviceId,
      token: d.token,
      body: { ids: [id] },
    }).catch(() => {});
  }
}

export async function markAllNotificationsRead(db: Db): Promise<void> {
  const now = new Date().toISOString();
  await db.run('UPDATE notifications SET read_at = ? WHERE read_at IS NULL', [now]);
  await refreshUnreadCount(db);
  const d = useDevice.getState();
  if (d.server && d.deviceId && d.token && d.workingBranch?.id) {
    await handheldCall('POST', `notifications/read?branch=${encodeURIComponent(d.workingBranch.id)}`, {
      server: d.server,
      deviceId: d.deviceId,
      token: d.token,
      body: { all: true },
    }).catch(() => {});
  }
}

export function resolveNotificationRoute(item: NotificationItem): { screen: string; params?: object } | null {
  const t = (item.entityType ?? item.type ?? '').toLowerCase();
  if ((t === 'audit_task' || t === 'tagging_job') && item.entityId) return { screen: 'T-02', params: { id: item.entityId } };
  if (t === 'asset' && item.entityId) return { screen: 'I-08', params: { id: item.entityId } };
  if (t === 'transfer' && item.entityId) return { screen: 'TR-01', params: { id: item.entityId } };
  if (t === 'location' && item.entityId) return { screen: 'I-03', params: { id: item.entityId } };
  if (t === 'missing_case' || t === 'watchlist') return { screen: 'F-01' };
  if (t.includes('sync') || t.includes('conflict')) return { screen: 'SY-01' };
  return null;
}
