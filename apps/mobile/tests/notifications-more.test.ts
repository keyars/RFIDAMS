import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import {
  markAllNotificationsRead,
  markNotificationRead,
  readNotifications,
  resolveNotificationRoute,
} from '../src/notifications/store';
import { loadAppPrefs, saveAppPrefs } from '../src/state/prefsPersist';
import { usePrefs } from '../src/state/prefsStore';
import { useShell } from '../src/state/shellStore';

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; path: string; body: any }>,
}));

vi.mock('../src/device/deviceStore', () => ({
  useDevice: { getState: () => ({ server: 'http://x', deviceId: 'D1', token: 'T1', workingBranch: { id: 'B1' } }) },
}));
vi.mock('../src/api/client', () => ({
  handheldCall: async (method: string, path: string, o: { body?: any }) => {
    state.calls.push({ method, path, body: o.body });
    return { ok: true, updated: 1 };
  },
}));

function memoryDb(): Db {
  const raw = new DatabaseSync(':memory:');
  const make = (): Db => ({
    run: async (sql, params = []) => { raw.prepare(sql).run(...(params as SqlValue[])); },
    all: async <T,>(sql: string, params: SqlValue[] = []) => raw.prepare(sql).all(...params) as T[],
    transaction: async (fn) => {
      raw.exec('BEGIN');
      try { const out = await fn(make()); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; }
    },
  });
  for (const m of MIGRATIONS) for (const s of m) raw.exec(s);
  return make();
}

describe('M10 Notifications & M11 More prefs', () => {
  let db: Db;

  beforeEach(() => {
    db = memoryDb();
    state.calls = [];
    useShell.getState().patch({ unreadCount: 0 });
    usePrefs.setState({ textSize: 'standard', highContrast: false, autoLockMinutes: null, wifiOnly: false });
  });

  it('reads notifications, marks single and all read in SQLite + server, and updates unread badge', async () => {
    await db.run(
      `INSERT INTO notifications (id, created_at, read_at, data) VALUES
        ('N1', '2026-12-07T10:00:00Z', NULL, ?),
        ('N2', '2026-12-07T11:00:00Z', NULL, ?)`,
      [
        JSON.stringify({ title: 'Audit assigned', body: 'Room 101', type: 'audit_task', entity_type: 'audit_task', entity_id: 'T-9' }),
        JSON.stringify({ title: 'Transfer ready', body: 'TR-100', type: 'transfer', entity_type: 'transfer', entity_id: 'TR-9' }),
      ],
    );

    const list = await readNotifications(db);
    expect(list).toHaveLength(2);
    expect(list[0]!.id).toBe('N2'); // newest first

    await markNotificationRead(db, 'N2');
    expect(useShell.getState().unreadCount).toBe(1);
    expect(state.calls[0]).toMatchObject({ method: 'POST', body: { ids: ['N2'] } });

    await markAllNotificationsRead(db);
    expect(useShell.getState().unreadCount).toBe(0);
    expect(state.calls[1]).toMatchObject({ method: 'POST', body: { all: true } });

    expect(resolveNotificationRoute(list[1]!)).toEqual({ screen: 'T-02', params: { id: 'T-9' } });
    expect(resolveNotificationRoute(list[0]!)).toEqual({ screen: 'TR-01', params: { id: 'TR-9' } });
  });

  it('persists and reloads textSize, highContrast, and autoLockMinutes in SQLite', async () => {
    expect(await loadAppPrefs(db)).toEqual({ textSize: 'standard', highContrast: false, autoLockMinutes: null });

    await saveAppPrefs(db, { textSize: 'extra_large', highContrast: true, autoLockMinutes: 3 });
    expect(usePrefs.getState().textSize).toBe('extra_large');
    expect(usePrefs.getState().highContrast).toBe(true);
    expect(usePrefs.getState().autoLockMinutes).toBe(3);

    // Reload from DB into fresh state
    usePrefs.setState({ textSize: 'standard', highContrast: false, autoLockMinutes: null });
    const loaded = await loadAppPrefs(db);
    expect(loaded).toEqual({ textSize: 'extra_large', highContrast: true, autoLockMinutes: 3 });
  });
});
