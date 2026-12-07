import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import { clockOffset, pullCursorStream, pullReplaceStream, purgeForBranch, setMeta, getMeta, type Fetcher } from '../src/sync/pull';

/** A real SQLite (the same SQL the handheld runs), in memory. */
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
  const db = make();
  for (const m of MIGRATIONS) for (const stmt of m) raw.exec(stmt);
  return db;
}

const BRANCH = 'b1';
const cat = (n: number, extra: Record<string, unknown> = {}) => ({ id: `c${n}`, name: `Category ${n}`, sort_order: n, removed: false, ...extra });

/** A server that serves `rows` in pages of `size`, with a cursor that is just the index. */
function pagedServer(rows: Array<Record<string, unknown>>, size: number, failAtPage = -1) {
  const calls: Array<string | undefined> = [];
  const fetch: Fetcher = async (_p, q) => {
    calls.push(q?.cursor as string | undefined);
    const from = q?.cursor ? Number(q.cursor) : 0;
    if (calls.length - 1 === failAtPage) throw new Error('network');
    const part = rows.slice(from, from + size);
    const next = from + part.length;
    return { rows: part, nextCursor: String(next), hasMore: next < rows.length, pageSize: size, serverTime: '2026-12-06T10:00:00.000Z' };
  };
  return { fetch, calls };
}

describe('local database migrations', () => {
  it('create every table the dashboard reads', async () => {
    const db = memoryDb();
    const names = (await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name);
    for (const t of ['assets', 'asset_tags', 'locations', 'audit_tasks', 'missing_cases', 'watchlists', 'notifications', 'sync_cursors', 'dashboard_snapshots', 'dashboard_layout', 'outbox', 'meta']) expect(names).toContain(t);
  });
});

describe('cursor stream download', () => {
  it('downloads every page once and keeps the whole row', async () => {
    const db = memoryDb();
    const s = pagedServer([1, 2, 3, 4, 5].map((n) => cat(n)), 2);
    const r = await pullCursorStream(db, s.fetch, 'categories', BRANCH);
    expect(r).toMatchObject({ rows: 5, pages: 3 });
    expect((await db.all('SELECT id FROM categories')).length).toBe(5);
    const stored = (await db.all<{ data: string }>("SELECT data FROM categories WHERE id = 'c3'"))[0]!;
    expect(JSON.parse(stored.data).name).toBe('Category 3');
  });

  it('resumes from the last saved page after an interruption', async () => {
    const db = memoryDb();
    const rows = [1, 2, 3, 4, 5, 6].map((n) => cat(n));
    const broken = pagedServer(rows, 2, 1); // second page fails
    await expect(pullCursorStream(db, broken.fetch, 'categories', BRANCH)).rejects.toThrow('network');
    expect((await db.all('SELECT id FROM categories')).length).toBe(2); // page 1 was kept
    const healthy = pagedServer(rows, 2);
    const again = await pullCursorStream(db, healthy.fetch, 'categories', BRANCH);
    expect(healthy.calls[0]).toBe('2'); // carried on, did not start over
    expect(again.rows).toBe(4);
    expect((await db.all('SELECT id FROM categories')).length).toBe(6);
  });

  it('deletes rows the server marks removed and updates changed ones', async () => {
    const db = memoryDb();
    await pullCursorStream(db, pagedServer([cat(1), cat(2)], 10).fetch, 'categories', BRANCH);
    // What changed since the saved position: one row renamed, one retired
    const changes: Fetcher = async () => ({ rows: [cat(1, { name: 'Renamed' }), cat(2, { removed: true })], nextCursor: 'later', hasMore: false, pageSize: 10, serverTime: 'x' });
    await pullCursorStream(db, changes, 'categories', BRANCH);
    const rows = await db.all<{ id: string; name: string }>('SELECT id, name FROM categories');
    expect(rows).toEqual([{ id: 'c1', name: 'Renamed' }]);
  });

  it('keeps each branch’s position separately', async () => {
    const db = memoryDb();
    await pullCursorStream(db, pagedServer([cat(1)], 10).fetch, 'categories', 'b1');
    const other = pagedServer([cat(1)], 10);
    await pullCursorStream(db, other.fetch, 'categories', 'b2');
    expect(other.calls[0]).toBeUndefined(); // b2 starts from the beginning
  });

  it('can be stopped between pages', async () => {
    const db = memoryDb();
    let n = 0;
    const r = await pullCursorStream(db, pagedServer([1, 2, 3, 4].map((x) => cat(x)), 1).fetch, 'categories', BRANCH, { stop: () => n++ >= 2 });
    expect(r.pages).toBe(2);
  });
});

describe('replace stream download', () => {
  it('drops what the server no longer lists', async () => {
    const db = memoryDb();
    const send = (ids: string[]): Fetcher => async () => ({ replace: true, serverTime: 'x', auditTasks: ids.map((id) => ({ id, location_id: 'l1', due_date: '2026-12-06', status: 'not_started' })) });
    await pullReplaceStream(db, send(['t1', 't2']), 'sync/tasks', BRANCH, ['auditTasks']);
    await pullReplaceStream(db, send(['t2']), 'sync/tasks', BRANCH, ['auditTasks']);
    expect((await db.all<{ id: string }>('SELECT id FROM audit_tasks')).map((r) => r.id)).toEqual(['t2']);
  });
});

describe('branch change', () => {
  it('clears downloaded data for the old branch but never the outbox', async () => {
    const db = memoryDb();
    await purgeForBranch(db, 'b1');
    await pullCursorStream(db, pagedServer([cat(1)], 10).fetch, 'categories', 'b1');
    await db.run("INSERT INTO outbox (id, kind, payload, created_at) VALUES ('o1', 'move', '{}', 1)");
    expect(await purgeForBranch(db, 'b1')).toBe(false); // same branch: nothing happens
    expect((await db.all('SELECT id FROM categories')).length).toBe(1);
    expect(await purgeForBranch(db, 'b2')).toBe(true);
    expect((await db.all('SELECT id FROM categories')).length).toBe(0);
    expect((await db.all('SELECT stream FROM sync_cursors')).length).toBe(0);
    expect((await db.all('SELECT id FROM outbox')).length).toBe(1);
    expect(await getMeta(db, 'branch_id')).toBe('b2');
  });
  it('stores small values', async () => {
    const db = memoryDb();
    await setMeta(db, 'k', 'v1'); await setMeta(db, 'k', 'v2');
    expect(await getMeta(db, 'k')).toBe('v2');
  });
});

describe('clock', () => {
  it('measures the server clock against the phone', () => {
    expect(clockOffset('2026-12-06T10:00:05.000Z', Date.parse('2026-12-06T10:00:00.000Z'))).toBe(5000);
  });
});
