import { beforeEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import {
  filterAuditHistory,
  groupSessionItems,
  readReportsHubSummary,
  readTaggingReport,
  type AuditHistoryItem,
  type SessionResultItem,
} from '../src/reports/data';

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

describe('M8 Reports data & analytics', () => {
  let db: Db;

  beforeEach(() => {
    db = memoryDb();
  });

  it('computes branch tagging report by location, category, and tagging jobs', async () => {
    await db.run("INSERT INTO locations (id, name, path, data) VALUES ('L1', 'Room 101', 'HQ / Room 101', '{}'), ('L2', 'Lab B', 'HQ / Lab B', '{}')");
    await db.run("INSERT INTO categories (id, name, data) VALUES ('C1', 'Laptops', '{}'), ('C2', 'Printers', '{}')");
    await db.run(
      `INSERT INTO assets (id, asset_code, name, category_id, location_id, status, tag_state, current_epc, data) VALUES
        ('A1', 'AST-1', 'MacBook', 'C1', 'L1', 'active', 'tagged', 'E2001', '{}'),
        ('A2', 'AST-2', 'ThinkPad', 'C1', 'L1', 'active', 'not_tagged', NULL, '{}'),
        ('A3', 'AST-3', 'HP Laser', 'C2', 'L2', 'active', 'not_tagged', NULL, '{}'),
        ('A4', 'AST-4', 'Epson', 'C2', 'L2', 'active', 'not_tagged', NULL, '{}')`,
    );
    await db.run(
      "INSERT INTO tagging_jobs (id, due_date, status, data) VALUES ('J1', '2026-12-10', 'open', ?)",
      [JSON.stringify({ id: 'J1', scope_label: 'Lab B', done_count: 1, target_count: 3 })],
    );

    const r = await readTaggingReport(db);
    expect(r.totalAssets).toBe(4);
    expect(r.taggedCount).toBe(1);
    expect(r.untaggedCount).toBe(3);
    expect(r.taggedPct).toBe(25);
    // Lab B has 2 untagged (first), Room 101 has 1 untagged (second)
    expect(r.byLocation[0]).toMatchObject({ id: 'L2', name: 'Lab B', tagged: 0, untagged: 2, pct: 0 });
    expect(r.byLocation[1]).toMatchObject({ id: 'L1', name: 'Room 101', tagged: 1, untagged: 1, pct: 50 });
    expect(r.byCategory[0]).toMatchObject({ id: 'C2', name: 'Printers', untagged: 2 });
    expect(r.jobs[0]).toMatchObject({ id: 'J1', title: 'Lab B', done: 1, target: 3 });
  });

  it('aggregates R-01 hub summary from SQLite and cached dashboard snapshots', async () => {
    await db.run(
      "INSERT INTO assets (id, asset_code, name, status, tag_state, current_epc, data) VALUES ('A1', 'AST-1', 'Laptop', 'active', 'tagged', 'E2001', '{}')",
    );
    await db.run(
      "INSERT INTO dashboard_snapshots (key, branch_id, fetched_at, json) VALUES ('summary:month', 'B1', 1000, ?), ('missing', 'B1', 1000, ?), ('perf:7', 'B1', 1000, ?)",
      [
        JSON.stringify({ coverage: { pct: 80, onTime: 8, total: 10 } }),
        JSON.stringify({ missingTotal: 5 }),
        JSON.stringify({ itemsScanned: 340 }),
      ],
    );

    const sum = await readReportsHubSummary(db, 'B1');
    expect(sum.coveragePct).toBe(80);
    expect(sum.locationsOnTime).toBe(8);
    expect(sum.locationsTotal).toBe(10);
    expect(sum.missingTotal).toBe(5);
    expect(sum.taggedPct).toBe(100);
    expect(sum.scans7d).toBe(340);
  });

  it('filters R-02 audit history and groups R-03 session results cleanly', () => {
    const history: AuditHistoryItem[] = [
      { id: '1', code: 'AUD-001', status: 'approved', locationId: 'L1', locationName: 'Server Room', locationPath: 'HQ', startedAt: null, submittedAt: null, expected: 10, found: 10, missing: 0, foundPct: 100, comment: null, reviewer: null },
      { id: '2', code: 'AUD-002', status: 'to_review', locationId: 'L2', locationName: 'Lab B', locationPath: 'HQ', startedAt: null, submittedAt: null, expected: 10, found: 8, missing: 2, foundPct: 80, comment: null, reviewer: null },
      { id: '3', code: 'AUD-003', status: 're_audit', locationId: 'L3', locationName: 'Lobby', locationPath: 'HQ', startedAt: null, submittedAt: null, expected: 5, found: 3, missing: 2, foundPct: 60, comment: 'Recount', reviewer: 'Admin' },
    ];
    expect(filterAuditHistory(history, 'approved', '')).toHaveLength(1);
    expect(filterAuditHistory(history, 'waiting', '')).toHaveLength(1);
    expect(filterAuditHistory(history, 'rejected', '')).toHaveLength(1);
    expect(filterAuditHistory(history, 'all', 'lab')).toHaveLength(1);

    const items: SessionResultItem[] = [
      { id: 'r1', result: 'found', assetId: 'A1', epc: 'E1', action: null, assetCode: 'AST-1', assetName: 'Laptop' },
      { id: 'r2', result: 'found_from_lost', assetId: 'A2', epc: 'E2', action: null, assetCode: 'AST-2', assetName: 'Tablet' },
      { id: 'r3', result: 'missing', assetId: 'A3', epc: null, action: null, assetCode: 'AST-3', assetName: 'Monitor' },
      { id: 'r4', result: 'misplaced', assetId: 'A4', epc: 'E4', action: 'moved_here', assetCode: 'AST-4', assetName: 'Dock' },
      { id: 'r5', result: 'unknown', assetId: null, epc: 'E9', action: 'reported', assetCode: null, assetName: null },
    ];
    const all = groupSessionItems(items, 'all');
    expect(all.counts).toEqual({ all: 5, missing: 1, misplaced: 1, found: 2, unknown: 1 });
    expect(groupSessionItems(items, 'missing').visible).toHaveLength(1);
    expect(groupSessionItems(items, 'found').visible).toHaveLength(2);
  });
});
