import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import {
  bindUnknownTagToAsset,
  classifyLookupOutcome,
  formatEpc,
  reportUnknownTag,
  resolveBarcodeOrText,
  resolveScannedTags,
} from '../src/lookup/resolve';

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

import { ApiError } from '../src/api/client';
import { flushOutbox } from '../src/outbox/outbox';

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

describe('M5 Scan Look up (SC-05 / SC-06 / SC-07)', () => {
  let db: Db;

  beforeEach(() => {
    db = memoryDb();
    state.db = db;
    state.calls = [];
    state.script = [];
  });

  it('deduplicates, sorts strongest RSSI first, resolves local asset + location + remote asset + unknown', async () => {
    await db.run(
      'INSERT INTO locations (id, name, path, data) VALUES (?, ?, ?, ?)',
      ['L1', 'Server Room', 'HQ / Server Room', JSON.stringify({ location_tag_epc: 'E200LOC00001' })],
    );
    await db.run(
      'INSERT INTO assets (id, asset_code, name, status, location_path, current_epc, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ['A1', 'AST-100', 'Dell Server', 'missing', 'HQ / Server Room', 'E200AAA00001', '{}'],
    );
    await db.run(
      "INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES ('T1', 'A1', 'E200AAA00001', 'active', '{}')",
    );

    // Server fallback: E200REM00001 belongs to a remote asset; E200UNK00001 is truly unknown
    state.script.push(
      (path) => (path.includes('E200REM00001') ? { holder: { assetId: 'A9', code: 'AST-900', name: 'Projector', place: 'Branch B' } } : { holder: null }),
      (path) => (path.includes('E200REM00001') ? { holder: { assetId: 'A9', code: 'AST-900', name: 'Projector', place: 'Branch B' } } : { holder: null }),
    );

    const out = await resolveScannedTags(db, [
      { epc: 'e200aaa00001', rssi: -68, count: 1, at: 100 },
      { epc: 'E200AAA00001', rssi: -45, count: 2, at: 150 },
      { epc: 'E200LOC00001', rssi: -55, count: 1, at: 110 },
      { epc: 'E200REM00001', rssi: -60, count: 1, at: 120 },
      { epc: 'E200UNK00001', rssi: -75, count: 1, at: 130 },
    ]);

    expect(out).toHaveLength(4);
    // Strongest RSSI first: -45 (A1), -55 (L1), -60 (A9), -75 (unknown)
    expect(out[0]).toMatchObject({ kind: 'asset', assetId: 'A1', rssi: -45, count: 3, lost: true });
    expect(out[1]).toMatchObject({ kind: 'location', locationId: 'L1', rssi: -55 });
    expect(out[2]).toMatchObject({ kind: 'remote_asset', assetId: 'A9', code: 'AST-900', place: 'Branch B' });
    expect(out[3]).toMatchObject({ kind: 'unknown', epc: 'E200UNK00001', rssi: -75 });

    expect(classifyLookupOutcome([])).toEqual({ action: 'empty' });
    expect(classifyLookupOutcome([out[0]!]).action).toBe('single');
    expect(classifyLookupOutcome(out).action).toBe('multiple');
    expect(formatEpc('e2001234abcd')).toBe('E200 1234 ABCD');
  });

  it('resolves barcodes, asset codes, and serial numbers locally', async () => {
    await db.run(
      'INSERT INTO assets (id, asset_code, name, status, barcode_value, serial_number, current_epc, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ['A2', 'AST-202', 'Oscilloscope', 'active', 'BC-998877', 'SN-5544', 'E200BBB00002', '{}'],
    );
    expect((await resolveBarcodeOrText(db, 'bc-998877'))[0]).toMatchObject({ kind: 'asset', assetId: 'A2' });
    expect((await resolveBarcodeOrText(db, 'AST-202'))[0]).toMatchObject({ kind: 'asset', assetId: 'A2' });
    expect((await resolveBarcodeOrText(db, 'sn-5544'))[0]).toMatchObject({ kind: 'asset', assetId: 'A2' });
    expect(await resolveBarcodeOrText(db, 'NO-SUCH-CODE')).toEqual([]);
  });

  it('reports unknown tags online, queues to outbox when offline, and binds unknown tags to assets', async () => {
    // 1. Online report
    state.script.push(() => ({ id: 'U-1', status: 'open' }));
    const online = await reportUnknownTag(db, { epc: 'E200UNK00099', note: 'Under desk' });
    expect(online).toEqual({ queued: false, id: 'U-1' });
    expect(state.calls[0]?.path).toContain('unknown-tags');

    // 2. Offline report -> queues to outbox -> flushes on reconnect
    state.script.push(() => { throw new ApiError(0, 'offline'); });
    const offline = await reportUnknownTag(db, { epc: 'E200UNK00088', note: 'Hallway' });
    expect(offline.queued).toBe(true);
    expect(await db.all('SELECT * FROM outbox')).toHaveLength(1);

    // Reconnect flush sends the queued unknown tag
    state.script.push(() => ({ id: 'U-2', status: 'open' }));
    await flushOutbox();
    expect(await db.all('SELECT * FROM outbox')).toHaveLength(0);

    // 3. Bind unknown tag to untagged asset updates local SQLite
    await db.run(
      "INSERT INTO assets (id, asset_code, name, status, tag_state, data) VALUES ('A3', 'AST-303', 'Monitor', 'active', 'not_tagged', '{}')",
    );
    state.script.push(() => ({ ok: true }));
    await bindUnknownTagToAsset(db, { epc: 'E200NEW00003', assetId: 'A3' });
    const row = (await db.all<{ current_epc: string; tag_state: string }>('SELECT current_epc, tag_state FROM assets WHERE id = ?', ['A3']))[0];
    expect(row).toEqual({ current_epc: 'E200NEW00003', tag_state: 'tagged' });
  });
});
