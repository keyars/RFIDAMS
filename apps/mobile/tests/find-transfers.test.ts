import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import { loadMissingNearMe, submitFindNotFound, submitFindRecover } from '../src/find/store';
import { TransferScanEngine, type TransferItem } from '../src/transfers/engine';
import {
  loadTransferScans,
  saveTransferScan,
  submitTransferDispatch,
  submitTransferReceive,
} from '../src/transfers/store';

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

import { flushOutbox } from '../src/outbox/outbox';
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

describe('M6 Find missing store & outbox', () => {
  let db: Db;
  beforeEach(async () => {
    db = memoryDb();
    state.db = db;
    state.calls = [];
    state.script = [];
    await db.run('INSERT INTO locations (id, parent_id, path, name, data) VALUES (?, ?, ?, ?, ?)', ['L1', null, 'DXB.F3', 'IT Store', '{}']);
    await db.run('INSERT INTO locations (id, parent_id, path, name, data) VALUES (?, ?, ?, ?, ?)', ['L2', null, 'DXB.F2', 'Reception', '{}']);
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const recent = new Date(Date.now() - 3 * 86_400_000).toISOString();
    await db.run(
      'INSERT INTO assets (id, asset_code, name, location_id, location_path, status, current_epc, missing_since, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ['A1', 'AST-001', 'Projector', 'L1', 'DXB.F3', 'missing', 'E2800001', old, JSON.stringify({ id: 'A1', status: 'missing', location_id: 'L1', missing_since: old })],
    );
    await db.run(
      'INSERT INTO assets (id, asset_code, name, location_id, location_path, status, current_epc, missing_since, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ['A2', 'AST-002', 'Tablet', 'L1', 'DXB.F3', 'missing', null, recent, JSON.stringify({ id: 'A2', status: 'missing', location_id: 'L1', missing_since: recent })],
    );
    await db.run('INSERT INTO missing_cases (id, asset_id, home_location_id, status, missing_since, data) VALUES (?, ?, ?, ?, ?, ?)', ['MC1', 'A1', 'L1', 'missing', old, '{}']);
    await db.run('INSERT INTO watchlists (id, name, data) VALUES (?, ?, ?)', ['W1', 'High value', JSON.stringify({ id: 'W1', asset_ids: ['A1'] })]);
  });

  it('groups missing assets, filters watchlist/over30, records not-found notes, and recovers with outbox & refusal restore', async () => {
    const all = await loadMissingNearMe(db);
    expect(all.missing).toBe(2);
    expect(all.watchlist).toBe(1);
    expect(all.groups).toHaveLength(1);
    expect(all.groups[0]!.items.map((i) => i.assetId)).toEqual(['A1', 'A2']);

    const wlOnly = await loadMissingNearMe(db, { filter: 'watchlist' });
    expect(wlOnly.groups[0]!.items.map((i) => i.assetId)).toEqual(['A1']);

    const over30 = await loadMissingNearMe(db, { filter: 'over30' });
    expect(over30.groups[0]!.items.map((i) => i.assetId)).toEqual(['A1']);

    // Not found note appears on F-01 immediately and flushes to server
    state.script = [() => ({ ok: true })];
    await submitFindNotFound(db, { assetId: 'A2', assetCode: 'AST-002', locationId: 'L1', note: 'Checked closet' });
    await flushOutbox();
    expect(state.calls[0]!.path.split('?')[0]).toBe('missing/A2/not-found');
    const afterNote = await loadMissingNearMe(db);
    expect(afterNote.groups[0]!.items.find((i) => i.assetId === 'A2')?.lastNote?.note).toBe('Checked closet');

    // Recover A1 in L2 with move + damaged -> server refuses 409 -> local asset restored to missing in L1!
    state.script = [() => { throw new ApiError(409, 'Already disposed on server.'); }];
    await submitFindRecover(db, {
      assetId: 'A1', assetCode: 'AST-001', recoveryMethod: 'signal_finder',
      locationId: 'L2', moveToLocation: true, condition: 'damaged', note: 'Cracked',
    });
    const optimistic = (await db.all<{ status: string; location_id: string }>('SELECT status, location_id FROM assets WHERE id = ?', ['A1']))[0]!;
    expect(optimistic).toEqual({ status: 'in_use', location_id: 'L2' });

    await flushOutbox();
    const restored = (await db.all<{ status: string; location_id: string }>('SELECT status, location_id FROM assets WHERE id = ?', ['A1']))[0]!;
    expect(restored).toEqual({ status: 'missing', location_id: 'L1' });
  });
});

describe('M6 TransferScanEngine & store', () => {
  const makeItems = (n: number): TransferItem[] =>
    Array.from({ length: n }, (_, i) => ({
      assetId: `TA${i + 1}`,
      code: `AST-${String(i + 1).padStart(5, '0')}`,
      name: `Item ${i + 1}`,
      epc: i === n - 1 ? null : `E280T${String(i + 1).padStart(19, '0')}`,
      barcode: `BC-${i + 1}`,
      locationName: 'Store A',
      categoryName: 'IT',
    }));

  it('classifies matched/extra/open items, supports barcode verify & damage toggle, and handles 500 items fast', () => {
    const items = makeItems(500);
    const eng = new TransferScanEngine(items, { mode: 'receive', selectionMode: 'register' });
    const t0 = performance.now();
    for (let i = 0; i < 499; i++) {
      const hit = eng.readEpc(items[i]!.epc!, null, 1000 + i);
      expect(hit.kind).toBe('matched');
    }
    const elapsed = performance.now() - t0;
    expect(elapsed / 499).toBeLessThan(5);
    // Double read is ignored
    expect(eng.readEpc(items[0]!.epc!)).toMatchObject({ kind: 'matched', repeated: true });
    // Extra EPC recorded separately
    expect(eng.readEpc('E280UNKNOWN0000000000001')).toMatchObject({ kind: 'extra', repeated: false });
    // Untagged item 500 verified by barcode
    expect(eng.verifyByCode('BC-500')?.assetId).toBe('TA500');
    // Toggle damaged on item 1 and item 500
    expect(eng.toggleDamaged('TA1')).toBe(true);
    expect(eng.toggleDamaged('TA500')).toBe(true);

    expect(eng.getCounts()).toMatchObject({ expected: 500, scanned: 500, remaining: 0, extra: 1, damaged: 2, percent: 100 });
    const sub = eng.buildSubmission();
    expect(sub.epcs).toHaveLength(499);
    expect(sub.assetIds).toHaveLength(500);
    expect(sub.damagedEpcs).toHaveLength(1);
    expect(sub.damagedAssetIds).toEqual(['TA1', 'TA500']);
  });

  it('persists transfer scans across restart and flushes dispatch & receive through outbox', async () => {
    const db = memoryDb();
    state.db = db;
    state.calls = [];
    state.script = [];
    await db.run('INSERT INTO locations (id, parent_id, path, name, data) VALUES (?, ?, ?, ?, ?)', ['L2', null, 'AUH.F1', 'AUH Store', '{}']);
    await db.run('INSERT INTO assets (id, asset_code, name, location_id, status, data) VALUES (?, ?, ?, ?, ?, ?)', ['TA1', 'AST-00001', 'Item 1', 'L1', 'in_use', JSON.stringify({ id: 'TA1', status: 'in_use' })]);
    await db.run('INSERT INTO transfer_cache (transfer_id, branch_id, direction, status, data, items_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)', ['T1', 'B1', 'out', 'approved', '{}', '[]', 1000]);

    await saveTransferScan(db, 'T1', 'dispatch', { assetId: 'TA1', epc: 'E2801', damaged: false, scannedAt: 2000 });
    expect(await loadTransferScans(db, 'T1', 'dispatch')).toHaveLength(1);

    state.script = [() => ({ status: 'in_transit', sent: 1 })];
    await submitTransferDispatch(db, { transferId: 'T1', transferCode: 'TRF-1', epcs: ['E2801'], assetIds: ['TA1'], carrierNote: 'Van 1' });
    expect(await loadTransferScans(db, 'T1', 'dispatch')).toHaveLength(0);
    await flushOutbox();
    expect(state.calls[0]!.path.split('?')[0]).toBe('transfers/T1/dispatch');
    expect(state.calls[0]!.body.clientOpId).toBeTruthy();

    state.script = [() => ({ status: 'received', received: 1 })];
    await submitTransferReceive(db, {
      transferId: 'T1', transferCode: 'TRF-1', epcs: ['E2801'], assetIds: ['TA1'],
      damagedEpcs: [], damagedAssetIds: [], toLocationId: 'L2', partial: false,
    });
    await flushOutbox();
    expect(state.calls[1]!.path.split('?')[0]).toBe('transfers/T1/receive');
    const a1 = (await db.all<{ location_id: string; status: string }>('SELECT location_id, status FROM assets WHERE id = ?', ['TA1']))[0]!;
    expect(a1).toEqual({ location_id: 'L2', status: 'in_use' });
  });
});
