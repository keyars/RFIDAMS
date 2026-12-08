import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import {
  findOpenPrintBatchForLocation,
  flushSweepAppliedBatch,
  loadAssignListSnapshot,
  loadSweepSnapshot,
  loadWalkQueue,
  searchByCodeSuffix,
} from '../src/scan-v2/assignEngine';

function memoryDb(): Db {
  const raw = new DatabaseSync(':memory:');
  const make = (): Db => ({
    run: async (sql, params = []) => { raw.prepare(sql).run(...(params as SqlValue[])); },
    all: async <T,>(sql: string, params: SqlValue[] = []) => raw.prepare(sql).all(...params) as T[],
    transaction: async (fn) => {
      raw.exec('BEGIN');
      try { const out = await fn(make()); raw.exec('COMMIT'); return out; }
      catch (e) { raw.exec('ROLLBACK'); throw e; }
    },
  });
  for (const m of MIGRATIONS) for (const s of m) raw.exec(s);
  return make();
}

describe('Scan v2 Assign Engine (S7: Sweep, Code-then-Tag, Queue, List)', () => {
  it('groups unread sweep labels by rack (biggest gaps first) and flushes labels_applied batches', async () => {
    const db = memoryDb();
    await db.run(`INSERT INTO locations (id, parent_id, path, name, data) VALUES ('bay3', NULL, 'b1.bay3', 'Bay 3', '{}')`);
    await db.run(`INSERT INTO location_counts (location_id, total, tagged, not_tagged, updated_at) VALUES ('bay3', 3, 0, 3, 0)`);

    await db.run(`INSERT INTO assets (id, asset_code, code_suffix, name, location_id, location_path, status, tag_state, data) VALUES ('a1', 'AST-104233', '104233', 'OptiPlex 1', 'bay3', 'b1.bay3', 'active', 'not_tagged', '{}')`);
    await db.run(`INSERT INTO assets (id, asset_code, code_suffix, name, location_id, location_path, status, tag_state, data) VALUES ('a2', 'AST-104234', '104234', 'OptiPlex 2', 'bay3', 'b1.bay3', 'active', 'not_tagged', '{}')`);
    await db.run(`INSERT INTO assets (id, asset_code, code_suffix, name, location_id, location_path, status, tag_state, data) VALUES ('a3', 'AST-104235', '104235', 'Cabinet 3', 'bay3', 'b1.bay3', 'active', 'not_tagged', '{}')`);

    await db.run(`INSERT INTO print_batches (id, batch_code, status, total_items, applied_items, created_at, data) VALUES ('pb1', 'PB-0412', 'ready', 3, 0, '2026-12-07', '{}')`);
    await db.run(`INSERT INTO print_batch_items (id, print_batch_id, asset_id, epc_planned, state, location_name) VALUES ('i1', 'pb1', 'a1', 'EPC-P1', 'printed', 'Aisle C › Rack 11')`);
    await db.run(`INSERT INTO print_batch_items (id, print_batch_id, asset_id, epc_planned, state, location_name) VALUES ('i2', 'pb1', 'a2', 'EPC-P2', 'printed', 'Aisle C › Rack 11')`);
    await db.run(`INSERT INTO print_batch_items (id, print_batch_id, asset_id, epc_planned, state, location_name) VALUES ('i3', 'pb1', 'a3', 'EPC-P3', 'printed', 'Aisle B › Rack 07')`);

    const batch = await findOpenPrintBatchForLocation(db, 'b1.bay3');
    expect(batch?.batchCode).toBe('PB-0412');

    const before = (await loadSweepSnapshot(db, 'pb1'))!;
    expect(before.notReadGroups.map((g) => `${g.rackName}:${g.count}`)).toEqual([
      'Aisle C › Rack 11:2',
      'Aisle B › Rack 07:1',
    ]);

    const applied = await flushSweepAppliedBatch(db, 'pb1', ['EPC-P1', 'EPC-P2']);
    expect(applied).toBe(2);

    const after = (await loadSweepSnapshot(db, 'pb1'))!;
    expect(after.appliedCount).toBe(2);
    expect(after.notReadCount).toBe(1);

    const outbox = await db.all<{ kind: string; payload: string }>(`SELECT kind, payload FROM outbox WHERE kind = 'labels_applied'`);
    expect(outbox).toHaveLength(1);
    expect(JSON.parse(outbox[0]!.payload).epcs).toEqual(['EPC-P1', 'EPC-P2']);
  });

  it('searches by code suffix (KeypadSheet) and orders walk queue by location_path + asset_code', async () => {
    const db = memoryDb();
    await db.run(`INSERT INTO locations (id, parent_id, path, name, data) VALUES ('s1', NULL, 'b1.a1.s1', 'Shelf 1', '{}')`);
    await db.run(`INSERT INTO locations (id, parent_id, path, name, data) VALUES ('s2', NULL, 'b1.a1.s2', 'Shelf 2', '{}')`);
    await db.run(`INSERT INTO assets (id, asset_code, code_suffix, name, location_id, location_path, status, tag_state, data) VALUES ('a2', 'AST-114233', '114233', 'Cabinet', 's2', 'b1.a1.s2', 'active', 'not_tagged', '{}')`);
    await db.run(`INSERT INTO assets (id, asset_code, code_suffix, name, location_id, location_path, status, tag_state, data) VALUES ('a1', 'AST-104233', '104233', 'OptiPlex', 's1', 'b1.a1.s1', 'active', 'not_tagged', '{}')`);

    const matches = await searchByCodeSuffix(db, '4233', 'b1.a1');
    expect(matches.map((m) => m.code)).toEqual(['AST-104233', 'AST-114233']);

    const queue = await loadWalkQueue(db, 'b1.a1');
    expect(queue.map((q) => q.id)).toEqual(['a1', 'a2']);

    const list = await loadAssignListSnapshot(db, 'b1.a1');
    expect(list.notTaggedCount).toBe(2);
  });
});
