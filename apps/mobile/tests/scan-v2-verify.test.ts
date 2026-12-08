import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import {
  loadVerifiedToday,
  recordAssetVerifiedV2,
  resolveVerifyTarget,
} from '../src/scan-v2/verifyEngine';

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

describe('Scan v2 Verify Engine (S8: SV-05)', () => {
  it('resolves verified (with/without room QR), elsewhere, not_assigned, and old_tag', async () => {
    const db = memoryDb();
    await db.run(`INSERT INTO locations (id, parent_id, path, name, data) VALUES ('r304', NULL, 'b1.f3.r304', 'Room 304', '{}')`);
    await db.run(`INSERT INTO locations (id, parent_id, path, name, data) VALUES ('r309', NULL, 'b1.f3.r309', 'Room 309', '{}')`);
    await db.run(`INSERT INTO assets (id, asset_code, name, location_id, location_path, status, tag_state, current_epc, data) VALUES ('a1', 'AST-431', 'Dell Latitude 5440', 'r304', 'b1.f3.r304', 'active', 'tagged', 'EPC-431', '{}')`);
    await db.run(`INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES ('t1', 'a1', 'EPC-431', 'active', '{}')`);
    await db.run(`INSERT INTO asset_tags (id, asset_id, epc, state, replace_reason, data) VALUES ('t-old', 'a1', 'EPC-OLD', 'replaced', 'damaged', '{}')`);

    // 1. No room QR set -> verified + needsLocationQuestion = true
    const noRoom = await resolveVerifyTarget(db, { epc: 'EPC-431' }, null);
    expect(noRoom).toMatchObject({ kind: 'verified', needsLocationQuestion: true });

    // 2. Room 304 set -> verified + needsLocationQuestion = false
    const sameRoom = await resolveVerifyTarget(db, { epc: 'EPC-431' }, { id: 'r304', name: 'Room 304', path: 'b1.f3.r304' });
    expect(sameRoom).toMatchObject({ kind: 'verified', needsLocationQuestion: false });

    // 3. Room 309 set -> elsewhere
    const wrongRoom = await resolveVerifyTarget(db, { epc: 'EPC-431' }, { id: 'r309', name: 'Room 309', path: 'b1.f3.r309' });
    expect(wrongRoom).toMatchObject({ kind: 'elsewhere' });

    // 4. Unknown tag -> not_assigned
    expect(await resolveVerifyTarget(db, { epc: 'EPC-UNKNOWN' }, null)).toEqual({ kind: 'not_assigned', epc: 'EPC-UNKNOWN' });

    // 5. Replaced tag -> old_tag
    expect(await resolveVerifyTarget(db, { epc: 'EPC-OLD' }, null)).toMatchObject({ kind: 'old_tag', replaceReason: 'damaged' });
  });

  it('writes asset_verified outbox items and returns them in loadVerifiedToday', async () => {
    const db = memoryDb();
    await db.run(`INSERT INTO locations (id, parent_id, path, name, data) VALUES ('r304', NULL, 'b1.f3.r304', 'Room 304', '{}')`);
    await db.run(`INSERT INTO assets (id, asset_code, name, location_id, location_path, status, tag_state, current_epc, data) VALUES ('a1', 'AST-431', 'Dell Latitude 5440', 'r304', 'b1.f3.r304', 'active', 'tagged', 'EPC-431', '{}')`);

    await recordAssetVerifiedV2(db, { assetId: 'a1', locationId: 'r304', source: 'rfid' });
    const today = await loadVerifiedToday(db);
    expect(today).toHaveLength(1);
    expect(today[0]!.assetName).toBe('Dell Latitude 5440');

    const outbox = await db.all<{ payload: string }>(`SELECT payload FROM outbox WHERE kind = 'asset_verified'`);
    expect(JSON.parse(outbox[0]!.payload)).toMatchObject({ kind: 'asset_verified', assetId: 'a1', locationId: 'r304', source: 'rfid' });
  });
});
