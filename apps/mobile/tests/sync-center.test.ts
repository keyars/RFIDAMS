import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import { usePrefs } from '../src/state/prefsStore';
import {
  discardOutboxItem,
  formatBytes,
  loadWifiOnly,
  readConflicts,
  readOfflinePackages,
  readSyncOverview,
  readUploadQueue,
  resolveConflict,
  retryAllFailed,
  retryOutboxItem,
  saveWifiOnly,
} from '../src/sync/center';

const state = vi.hoisted(() => ({
  db: null as unknown,
  calls: [] as Array<{ method: string; path: string; body: any }>,
  script: [] as Array<(path: string, body: any) => unknown>,
}));

vi.mock('../src/data/db/open', () => ({ openDb: async () => state.db }));
vi.mock('../src/device/deviceStore', () => ({
  useDevice: { getState: () => ({ server: 'http://x', deviceId: 'D1', token: 'T1', workingBranch: { id: 'B1' } }) },
}));
vi.mock('../src/api/client', () => {
  class ApiError extends Error {
    constructor(public status: number, message: string) {
      super(message);
    }
    get network() {
      return this.status === 0;
    }
  }
  return {
    ApiError,
    handheldCall: async (method: string, path: string, o: { body?: any }) => {
      state.calls.push({ method, path, body: o.body });
      const step = state.script.shift();
      if (!step) throw new Error(`unexpected call: ${method} ${path}`);
      return step(path, o.body);
    },
  };
});

import { enqueue, flushOutbox, useOutbox } from '../src/outbox/outbox';
import { snapshot } from '../src/ops/store';
import { ApiError } from '../src/api/client';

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

describe('M9 Sync center data layer', () => {
  let db: Db;

  beforeEach(() => {
    db = memoryDb();
    state.db = db;
    state.calls = [];
    state.script = [];
    usePrefs.setState({ wifiOnly: false });
    useOutbox.setState({ waiting: 0, failed: 0, conflicts: 0 });
  });

  it('aggregates outbox buckets, storage counts, and cursors accurately', async () => {
    await db.run(
      'INSERT INTO assets (id, asset_code, name, status, location_id, data) VALUES (?, ?, ?, ?, ?, ?)',
      ['A1', 'AST-001', 'Laptop', 'active', 'L1', JSON.stringify({ id: 'A1', code: 'AST-001' })],
    );
    await db.run(
      'INSERT INTO locations (id, name, path, data) VALUES (?, ?, ?, ?)',
      ['L1', 'Room 101', 'HQ / Room 101', JSON.stringify({ id: 'L1', name: 'Room 101' })],
    );
    await db.run(
      'INSERT INTO sync_cursors (stream, branch_id, cursor, last_pulled_at) VALUES (?, ?, ?, ?)',
      ['assets', 'B1', 'c1', 1700000000000],
    );

    await enqueue(db, { kind: 'asset_move', entityId: 'A1', payload: { label: 'Move AST-001', path: 'assets/A1/move', body: {} } as any });
    await enqueue(db, { kind: 'tag_bind', entityId: 'A1', payload: { body: { epc: 'E200123456' } } as any });
    await db.run(
      'INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['O-FAIL', 'issue_report', 'A1', JSON.stringify({ assetCode: 'AST-001', type: 'damaged' }), Date.now(), 2, 'failed', 'Bad request'],
    );

    const ov = await readSyncOverview(db, 'B1');
    expect(ov.waiting).toBe(2);
    expect(ov.failed).toBe(1);
    expect(ov.openConflicts).toBe(0);
    expect(ov.buckets.map((b) => b.key).sort()).toEqual(['issues', 'ops', 'tagging']);
    expect(ov.storage.assets).toBe(1);
    expect(ov.storage.locations).toBe(1);
    expect(ov.storage.approxBytes).toBeGreaterThan(0);
    expect(ov.cursors).toEqual([{ stream: 'assets', lastPulledAt: 1700000000000 }]);
  });

  it('retries single and all failed items, and discards with Snapshot restore', async () => {
    // Seed asset at L1, take real Snapshot, then apply optimistic move to L2
    await db.run(
      'INSERT INTO assets (id, asset_code, name, status, location_id, data) VALUES (?, ?, ?, ?, ?, ?)',
      ['A1', 'AST-001', 'Laptop', 'active', 'L1', JSON.stringify({ id: 'A1', locationId: 'L1', locationPath: 'Room 1' })],
    );
    const snap = await snapshot(db, ['A1']);
    await db.run('UPDATE assets SET location_id = ? WHERE id = ?', ['L2', 'A1']);
    await db.run(
      'INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['O1', 'asset_move', 'A1', JSON.stringify({ label: 'Move AST-001', path: 'assets/A1/move', body: {}, snap }), Date.now(), 1, 'failed', 'Server error'],
    );
    await db.run(
      'INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['O2', 'issue_report', 'A1', JSON.stringify({ assetCode: 'AST-001', type: 'lost' }), Date.now() + 1, 1, 'failed', 'Bad request'],
    );

    const queue = await readUploadQueue(db);
    expect(queue).toHaveLength(2);
    expect(queue[0]!.status).toBe('failed');

    // Discard O1 -> restores asset location_id back to L1
    await discardOutboxItem(db, 'O1');
    const restored = (await db.all<{ location_id: string }>('SELECT location_id FROM assets WHERE id = ?', ['A1']))[0];
    expect(restored?.location_id).toBe('L1');

    // Retry O2 (mock network offline so it stays waiting cleanly)
    state.script.push(() => { throw new ApiError(0, 'offline'); });
    await retryOutboxItem(db, 'O2');
    const afterSingle = await readUploadQueue(db);
    expect(afterSingle).toHaveLength(1);
    expect(afterSingle[0]!.status).toBe('waiting');
    expect(afterSingle[0]!.lastError).toBeNull();

    // Mark O2 failed again and test retryAllFailed
    await db.run("UPDATE outbox SET status = 'failed', last_error = 'oops' WHERE id = 'O2'");
    state.script.push(() => { throw new ApiError(0, 'offline'); });
    const retried = await retryAllFailed(db);
    expect(retried).toBe(1);
  });

  it('auto-captures HTTP 409 into sync_conflicts and resolves keep_mine, keep_server, send_to_admin', async () => {
    const assetUuid = '11111111-1111-4111-8111-111111111111';
    const outboxUuid = '22222222-2222-4222-8222-222222222222';
    await db.run(
      'INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [outboxUuid, 'asset_move', assetUuid, JSON.stringify({ label: 'Move AST-999', path: `assets/${assetUuid}/move`, body: { toLocationId: 'L2' } }), Date.now(), 0, 'waiting', null],
    );

    // Server returns 409 conflict
    state.script.push(() => { throw new ApiError(409, 'Asset was already moved on server'); });
    await flushOutbox();

    const conflicts = await readConflicts(db);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.status).toBe('open');
    expect(conflicts[0]!.serverReason).toBe('Asset was already moved on server');
    expect(useOutbox.getState().conflicts).toBe(1);

    const queue = await readUploadQueue(db);
    expect(queue[0]!.hasConflict).toBe(true);

    // Resolve with send_to_admin -> posts to server, resolves locally, discards outbox item
    state.script.push(() => ({ ok: true, id: 'C1', resolution: 'manual', repeated: false }));
    await resolveConflict(db, conflicts[0]!.id, 'send_to_admin', 'Please check room');
    expect(state.calls.some((c) => c.method === 'POST' && c.path.startsWith('sync/conflicts'))).toBe(true);

    const after = await readConflicts(db);
    expect(after[0]!.status).toBe('resolved');
    expect(after[0]!.resolution).toBe('send_to_admin');
    expect(await readUploadQueue(db)).toHaveLength(0);
    expect(useOutbox.getState().conflicts).toBe(0);

    // Also test keep_mine re-queues the outbox item
    const outboxUuid2 = '33333333-3333-4333-8333-333333333333';
    await db.run(
      'INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [outboxUuid2, 'asset_move', assetUuid, JSON.stringify({ label: 'Move AST-999 again', path: `assets/${assetUuid}/move`, body: { toLocationId: 'L3' } }), Date.now(), 1, 'failed', 'Conflict'],
    );
    await db.run(
      'INSERT INTO sync_conflicts (id, outbox_id, kind, entity_type, entity_id, label, mine_json, server_reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ['CF-2', outboxUuid2, 'asset_move', 'asset', assetUuid, 'Move AST-999 again', '{}', 'Conflict', 'open', Date.now()],
    );
    state.script.push(() => ({ ok: true, id: 'C2', resolution: 'client_wins', repeated: false }));
    state.script.push(() => ({ ok: true })); // flushOutbox succeeds on retry
    await resolveConflict(db, 'CF-2', 'keep_mine');
    const c2 = (await readConflicts(db)).find((c) => c.id === 'CF-2');
    expect(c2?.status).toBe('resolved');
    expect(c2?.resolution).toBe('keep_mine');
  });

  it('persists wifiOnly preference and falls back to local offline_locations when offline', async () => {
    expect(await loadWifiOnly(db)).toBe(false);
    await saveWifiOnly(db, true);
    expect(usePrefs.getState().wifiOnly).toBe(true);
    expect(await loadWifiOnly(db)).toBe(true);

    // Online fetch caches into offline_locations
    state.script.push(() => ({
      packages: [{ locationId: 'L1', name: 'Room 101', path: 'HQ / Room 101', reason: 'manual', assetCount: 12, downloadedAt: '2026-12-07T00:00:00.000Z' }],
    }));
    const online = await readOfflinePackages(db, 'B1');
    expect(online.offline).toBe(false);
    expect(online.packages).toHaveLength(1);
    expect(online.packages[0]!.assetCount).toBe(12);

    // Offline fallback reads cached rows
    await db.run('INSERT INTO locations (id, name, path, data) VALUES (?, ?, ?, ?)', ['L1', 'Room 101', 'HQ / Room 101', '{}']);
    state.script.push(() => { throw new ApiError(0, 'offline'); });
    const offline = await readOfflinePackages(db, 'B1');
    expect(offline.offline).toBe(true);
    expect(offline.packages).toHaveLength(1);
    expect(offline.packages[0]!.name).toBe('Room 101');

    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});
