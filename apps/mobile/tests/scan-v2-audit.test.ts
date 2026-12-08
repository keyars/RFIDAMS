import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import {
  bulkDecideAuditTabV2,
  decideAuditItemV2,
  linkAssetDuringAuditV2,
  loadAuditSnapshotV2,
  recordAuditReadsBatch,
  startAuditSessionV2,
  submitAuditSessionV2,
} from '../src/scan-v2/auditEngine';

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

describe('Scan v2 Audit Engine (§8)', () => {
  async function seedRoom(db: Db) {
    await db.run(`INSERT INTO locations (id, parent_id, path, name, data) VALUES ('r1', NULL, 'b1.r1', 'IT Store', '{}')`);
    await db.run(`INSERT INTO locations (id, parent_id, path, name, data) VALUES ('r2', NULL, 'b1.r2', 'Room 304', '{}')`);
    await db.run(`INSERT INTO location_counts (location_id, total, tagged, not_tagged, updated_at) VALUES ('r1', 3, 2, 1, 0)`);

    // Expected tagged assets in r1
    await db.run(`INSERT INTO assets (id, asset_code, name, location_id, location_path, status, tag_state, current_epc, data) VALUES ('a1', 'AST-001', 'Laptop 1', 'r1', 'b1.r1', 'active', 'tagged', 'EPC-A1', '{}')`);
    await db.run(`INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES ('t1', 'a1', 'EPC-A1', 'active', '{}')`);
    // Old replaced tag for a1
    await db.run(`INSERT INTO asset_tags (id, asset_id, epc, state, replace_reason, data) VALUES ('t1-old', 'a1', 'EPC-OLD', 'replaced', 'damaged', '{}')`);

    await db.run(`INSERT INTO assets (id, asset_code, name, location_id, location_path, status, tag_state, current_epc, data) VALUES ('a2', 'AST-002', 'Monitor 2', 'r1', 'b1.r1', 'active', 'tagged', 'EPC-A2', '{}')`);
    await db.run(`INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES ('t2', 'a2', 'EPC-A2', 'active', '{}')`);

    // Untagged asset in r1
    await db.run(`INSERT INTO assets (id, asset_code, name, location_id, location_path, status, tag_state, current_epc, data) VALUES ('a3', 'AST-003', 'Printer 3', 'r1', 'b1.r1', 'active', 'not_tagged', NULL, '{}')`);

    // Misplaced asset belonging to r2
    await db.run(`INSERT INTO assets (id, asset_code, name, location_id, location_path, status, tag_state, current_epc, data) VALUES ('a4', 'AST-004', 'Projector 4', 'r2', 'b1.r2', 'active', 'tagged', 'EPC-M1', '{}')`);
    await db.run(`INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES ('t4', 'a4', 'EPC-M1', 'active', '{}')`);

    // Weak misplaced asset from next door r2
    await db.run(`INSERT INTO assets (id, asset_code, name, location_id, location_path, status, tag_state, current_epc, data) VALUES ('a5', 'AST-005', 'Dock 5', 'r2', 'b1.r2', 'active', 'tagged', 'EPC-M2-WEAK', '{}')`);
    await db.run(`INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES ('t5', 'a5', 'EPC-M2-WEAK', 'active', '{}')`);

    // Missing case asset
    await db.run(`INSERT INTO assets (id, asset_code, name, location_id, location_path, status, tag_state, current_epc, missing_since, data) VALUES ('a6', 'AST-006', 'Camera 6', 'r2', 'b1.r2', 'missing', 'tagged', 'EPC-LOST', '2026-10-03', '{}')`);
    await db.run(`INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES ('t6', 'a6', 'EPC-LOST', 'active', '{}')`);
    await db.run(`INSERT INTO missing_cases (id, asset_id, status, data) VALUES ('mc1', 'a6', 'open', '{}')`);
  }

  it('classifies strong, weak, old_tag, misplaced, unknown, and found_from_lost accurately per §8.2', async () => {
    const db = memoryDb();
    await seedRoom(db);
    const sid = await startAuditSessionV2(db, { locationId: 'r1', locationName: 'IT Store', locationPath: 'b1.r1' });

    const now = Date.now();
    await recordAuditReadsBatch(
      db,
      sid,
      [
        // Weak read of expected asset a1 -> STILL counts as found!
        { epc: 'EPC-A1', rssi: -75, count: 1, at: now, source: 'rfid' },
        // Old replaced tag -> old_tag, never counted, never adds to pending
        { epc: 'EPC-OLD', rssi: -45, count: 1, at: now, source: 'rfid' },
        // Strong unknown tag -> unknown tab (adds to pending)
        { epc: 'EPC-UNK-STRONG', rssi: -50, count: 1, at: now, source: 'rfid' },
        // Weak unknown tag -> folded under weakUnknown (NEVER adds to pending)
        { epc: 'EPC-UNK-WEAK', rssi: -78, count: 1, at: now, source: 'rfid' },
        // Strong misplaced -> misplaced tab (adds to pending)
        { epc: 'EPC-M1', rssi: -52, count: 1, at: now, source: 'rfid' },
        // Weak misplaced -> folded under weakMisplaced (NEVER adds to pending)
        { epc: 'EPC-M2-WEAK', rssi: -74, count: 1, at: now, source: 'rfid' },
        // Found from lost -> fromLost tab (adds to pending)
        { epc: 'EPC-LOST', rssi: -55, count: 1, at: now, source: 'rfid' },
      ],
      -65,
    );

    const snap = (await loadAuditSnapshotV2(db, sid))!;
    expect(snap.expectedCount).toBe(2);
    expect(snap.notTaggedCount).toBe(1);
    expect(snap.found.map((r) => r.assetId)).toEqual(['a1']);
    expect(snap.missing.map((r) => r.assetId)).toEqual(['a2']);
    expect(snap.notTagged.map((r) => r.assetId)).toEqual(['a3']);
    expect(snap.unknown.map((r) => r.epc)).toEqual(['EPC-UNK-STRONG']);
    expect(snap.weakUnknown.map((r) => r.epc)).toEqual(['EPC-UNK-WEAK']);
    expect(snap.misplaced.map((r) => r.assetId)).toEqual(['a4']);
    expect(snap.weakMisplaced.map((r) => r.assetId)).toEqual(['a5']);
    expect(snap.fromLost.map((r) => r.assetId)).toEqual(['a6']);
    expect(snap.oldTags).toHaveLength(1);
    expect(snap.oldTags[0]!.replaceReason).toBe('damaged');

    // Pending = 1 missing (a2) + 1 not_tagged (a3) + 1 strong unknown + 1 strong misplaced + 1 from_lost = 5
    // Weak reads & old_tag NEVER add to pending!
    expect(snap.pending).toBe(5);
  });

  it('links an untagged asset during audit (§8.4), clears pending with bulk actions, and enforces submit guard (§8.5)', async () => {
    const db = memoryDb();
    await seedRoom(db);
    const sid = await startAuditSessionV2(db, { locationId: 'r1', locationName: 'IT Store', locationPath: 'b1.r1' });

    const now = Date.now();
    await recordAuditReadsBatch(
      db,
      sid,
      [
        { epc: 'EPC-A1', rssi: -50, count: 1, at: now, source: 'rfid' },
        { epc: 'EPC-NEW-TAG', rssi: -48, count: 1, at: now, source: 'rfid' },
      ],
      -65,
    );

    // Link EPC-NEW-TAG (currently in Unknown) to untagged asset a3
    await linkAssetDuringAuditV2(db, sid, { assetId: 'a3', epc: 'EPC-NEW-TAG' });

    const afterLink = (await loadAuditSnapshotV2(db, sid))!;
    // Expected 2 -> 3, Found 1 -> 2, Unknown 1 -> 0, Not tagged 1 -> 0
    expect(afterLink.expectedCount).toBe(3);
    expect(afterLink.found).toHaveLength(2);
    expect(afterLink.unknown).toHaveLength(0);
    expect(afterLink.notTagged).toHaveLength(0);
    expect(afterLink.pending).toBe(1); // Only a2 missing remains

    // Submit blocked while pending > 0 WITHOUT a note
    const blocked = await submitAuditSessionV2(db, sid, { confirmed: true });
    expect(blocked.ok).toBe(false);

    // Partial submit WITH a note succeeds and preserves stats + partial=1
    const partialOk = await submitAuditSessionV2(db, sid, { confirmed: true, note: 'Remaining asset yet to be tagged' });
    expect(partialOk.ok).toBe(true);
    const partialRow = (await db.all<{ status: string; partial: number; note: string }>(`SELECT status, partial, note FROM scan_sessions WHERE id = ?`, [sid]))[0]!;
    expect(partialRow).toEqual({ status: 'submitted', partial: 1, note: 'Remaining asset yet to be tagged' });

    // Bulk confirm missing clears pending -> 0 and full submit works without note
    await bulkDecideAuditTabV2(db, sid, 'missing');
    const ready = (await loadAuditSnapshotV2(db, sid))!;
    expect(ready.pending).toBe(0);

    // Submit blocked if checkbox not ticked
    expect((await submitAuditSessionV2(db, sid, { confirmed: false })).ok).toBe(false);

    // Submit succeeds when pending === 0 and confirmed === true
    const ok = await submitAuditSessionV2(db, sid, { confirmed: true, note: 'All checked' });
    expect(ok.ok).toBe(true);

    // Verify tag_link outbox item was written with sessionId
    const outbox = await db.all<{ kind: string; payload: string }>(`SELECT kind, payload FROM outbox WHERE kind = 'tag_link'`);
    expect(outbox).toHaveLength(1);
    expect(JSON.parse(outbox[0]!.payload).sessionId).toBe(sid);
  });

  it('queues untagged_decision outbox items on submit', async () => {
    const db = memoryDb();
    await seedRoom(db);
    const sid = await startAuditSessionV2(db, { locationId: 'r1', locationName: 'IT Store', locationPath: 'b1.r1' });
    await bulkDecideAuditTabV2(db, sid, 'missing');
    await decideAuditItemV2(db, sid, { itemKey: 'a3', result: 'not_tagged', action: 'seen_no_tag' });
    const res = await submitAuditSessionV2(db, sid, { confirmed: true });
    expect(res.ok).toBe(true);
    const outbox = await db.all<{ kind: string; payload: string }>(`SELECT kind, payload FROM outbox WHERE kind = 'untagged_decision'`);
    expect(outbox).toHaveLength(1);
    expect(JSON.parse(outbox[0]!.payload)).toMatchObject({ sessionId: sid, assetId: 'a3', action: 'seen_no_tag' });
  });
});
