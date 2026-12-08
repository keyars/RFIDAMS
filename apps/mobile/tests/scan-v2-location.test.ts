import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import {
  adjustLocationTaggedCount,
  loadLocationsForPicker,
  rebuildLocationCounts,
} from '../src/scan-v2/locationCounts';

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

describe('Scan v2 Migration 8 & SV-02 Location Picker (S4)', () => {
  it('populates location_counts rollup and updates ancestors on tag link', async () => {
    const db = memoryDb();
    await db.run(
      `INSERT INTO locations (id, parent_id, path, name, has_children, data) VALUES (?, NULL, ?, ?, 1, ?)`,
      ['f3', 'b1.f3', 'Floor 3', JSON.stringify({ code: 'FL-03', asset_count: 100, tagged_count: 80, not_tagged_count: 20 })],
    );
    await db.run(
      `INSERT INTO locations (id, parent_id, path, name, has_children, data) VALUES (?, 'f3', ?, ?, 0, ?)`,
      ['it', 'b1.f3.it', 'IT Store', JSON.stringify({ code: 'LOC-0312', asset_count: 60, tagged_count: 50, not_tagged_count: 10 })],
    );

    await rebuildLocationCounts(db);
    await adjustLocationTaggedCount(db, 'it', 1);

    const rows = await db.all<{ location_id: string; total: number; tagged: number; not_tagged: number }>(
      `SELECT location_id, total, tagged, not_tagged FROM location_counts ORDER BY location_id`,
    );
    expect(rows).toEqual([
      { location_id: 'f3', total: 100, tagged: 81, not_tagged: 19 },
      { location_id: 'it', total: 60, tagged: 51, not_tagged: 9 },
    ]);
  });

  it('filters by tasks, overdue 30+ days, untagged, search, and tracks offline readiness', async () => {
    const db = memoryDb();
    const nowMs = Date.parse('2026-12-08T12:00:00Z');
    const oldAudit = '2026-10-01T10:00:00Z';
    const freshAudit = '2026-12-01T10:00:00Z';

    await db.run(
      `INSERT INTO locations (id, parent_id, path, name, last_audited_at, has_children, data) VALUES (?, NULL, ?, ?, ?, 1, ?)`,
      ['f3', 'b1.f3', 'Floor 3', oldAudit, JSON.stringify({ code: 'FL-03', asset_count: 500, tagged_count: 480, not_tagged_count: 20 })],
    );
    await db.run(
      `INSERT INTO locations (id, parent_id, path, name, last_audited_at, has_children, data) VALUES (?, 'f3', ?, ?, ?, 0, ?)`,
      ['r1', 'b1.f3.r1', 'IT Store', oldAudit, JSON.stringify({ code: 'LOC-0312', asset_count: 300, tagged_count: 280, not_tagged_count: 20 })],
    );
    await db.run(
      `INSERT INTO locations (id, parent_id, path, name, last_audited_at, has_children, data) VALUES (?, 'f3', ?, ?, ?, 0, ?)`,
      ['r2', 'b1.f3.r2', 'Room 301', freshAudit, JSON.stringify({ code: 'LOC-0301', asset_count: 200, tagged_count: 200, not_tagged_count: 0 })],
    );
    await db.run(
      `INSERT INTO audit_tasks (id, location_id, due_date, status, data) VALUES ('t1', 'r1', '2026-12-08', 'not_started', '{}')`,
    );
    await db.run(`INSERT INTO offline_locations (location_id, reason, asset_count) VALUES ('r1', 'task', 300)`);

    // Audit: overdue 30+ filter excludes fresh Room 301
    const overdue = await loadLocationsForPicker(db, { mode: 'audit', filter: 'overdue', search: '', nowMs });
    expect(overdue.taskLocations.map((x) => x.id)).toEqual(['r1']);
    expect(overdue.groups.flatMap((g) => g.items).some((x) => x.id === 'r2')).toBe(false);

    // Assign: has untagged filter excludes fully-tagged Room 301
    const untagged = await loadLocationsForPicker(db, { mode: 'assign', filter: 'untagged', search: '', nowMs });
    expect(untagged.groups.flatMap((g) => g.items).some((x) => x.id === 'r2')).toBe(false);
    expect(untagged.allById.get('r1')?.offlineReady).toBe(true);
    expect(untagged.allById.get('r2')?.offlineReady).toBe(false);

    // Search by code
    const byCode = await loadLocationsForPicker(db, { mode: 'audit', filter: 'all', search: '0301', nowMs });
    expect(byCode.groups.flatMap((g) => g.items).map((x) => x.id)).toEqual(['r2']);
  });

  it('caps picker results cleanly for large 1,000+ location datasets (§7)', async () => {
    const db = memoryDb();
    await db.transaction(async (tx) => {
      for (let i = 0; i < 350; i++) {
        await tx.run(
          `INSERT INTO locations (id, parent_id, path, name, data) VALUES (?, NULL, ?, ?, ?)`,
          [`loc-${i}`, `b1.l${i}`, `Bay ${i}`, JSON.stringify({ code: `BAY-${i}`, asset_count: 30, tagged_count: 25, not_tagged_count: 5 })],
        );
      }
    });
    const res = await loadLocationsForPicker(db, { mode: 'audit', filter: 'all', search: '' });
    const returned = res.groups.reduce((acc, g) => acc + g.items.length, 0);
    expect(returned).toBeLessThanOrEqual(200);
  });
});
