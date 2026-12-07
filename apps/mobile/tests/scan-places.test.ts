import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import { buildTree, readLocations, type ServerStat } from '../src/inventory/tree';
import { buildPlaces, dueText, filterPlaces, readOpenTasks, readRecentPlaces } from '../src/scan/places';
import { scanLocationTag } from '../src/scan/locationTag';
import { noScannerReader } from '../src/reader/NoScannerReader';
import type { ReaderDriver, TagRead } from '../src/reader/types';

function memoryDb(): Db {
  const raw = new DatabaseSync(':memory:');
  const make = (): Db => ({
    run: async (sql, params = []) => { raw.prepare(sql).run(...(params as SqlValue[])); },
    all: async <T,>(sql: string, params: SqlValue[] = []) => raw.prepare(sql).all(...params) as T[],
    transaction: async (fn) => { raw.exec('BEGIN'); try { const out = await fn(make()); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; } },
  });
  for (const m of MIGRATIONS) for (const s of m) raw.exec(s);
  return make();
}
const TODAY = '2026-12-07';
async function seed(db: Db) {
  const loc = (id: string, parent: string | null, path: string, name: string, extra: object = {}) => db.run('INSERT INTO locations (id, parent_id, path, name, expected_asset_count, data) VALUES (?,?,?,?,?,?)', [id, parent, path, name, 0, JSON.stringify(extra)]);
  await loc('F3', null, 'f3', 'Floor 3'); await loc('IT', 'F3', 'f3.it', 'IT Store'); await loc('R4', 'F3', 'f3.r4', 'Room 304'); await loc('W1', null, 'w1', 'Warehouse W1');
  const task = (id: string, loc: string, due: string, status: string, expected?: number) => db.run('INSERT INTO audit_tasks (id, location_id, due_date, status, data) VALUES (?,?,?,?,?)', [id, loc, due, status, JSON.stringify(expected === undefined ? {} : { expected_count: expected })]);
  await task('T1', 'IT', '2026-12-07', 'not_started', 980); await task('T2', 'W1', '2026-12-04', 'in_progress', 214); await task('T3', 'R4', '2026-12-30', 'not_started'); await task('T4', 'R4', '2026-12-01', 'approved', 9); await task('T5', 'IT', '2026-12-09', 'not_started', 7);
}
const stats: ServerStat[] = [
  { id: 'IT', assets: 990, tagged: 900, downloaded: true, kept_by_task: true, last_audited_at: null, next_audit_due: null },
  { id: 'R4', assets: 486, tagged: 400, downloaded: false, kept_by_task: false, last_audited_at: '2026-11-30T08:00:00Z', next_audit_due: null },
  { id: 'W1', assets: 214, tagged: 214, downloaded: true, kept_by_task: false, last_audited_at: null, next_audit_due: null },
  { id: 'F3', assets: 1476, tagged: 1300, downloaded: false, kept_by_task: false, last_audited_at: null, next_audit_due: null },
];

describe('scan places', () => {
  it('words the due date from the company calendar', () => {
    expect(dueText('2026-12-07', TODAY)).toEqual({ text: 'due today', late: false });
    expect(dueText('2026-12-04', TODAY)).toEqual({ text: 'overdue 3 days', late: true });
    expect(dueText('2026-12-06', TODAY)).toEqual({ text: 'overdue 1 day', late: true });
    expect(dueText('2026-12-09', TODAY)).toEqual({ text: 'due in 2 days', late: false });
    expect(dueText(null, TODAY).late).toBe(false);
  });

  it('lists only open tasks, earliest due first, one row per place, with the task\'s own expected count', async () => {
    const db = memoryDb(); await seed(db);
    const tasks = await readOpenTasks(db);
    expect(tasks.map((t) => t.id)).toEqual(['T2', 'T1', 'T5', 'T3']); // T4 is approved
    const tree = buildTree(await readLocations(db), stats, TODAY);
    const { tasks: mine, recent } = buildPlaces(tree, tasks, ['IT', 'R4', 'F3'], { today: TODAY, fmt: 'DD MMM YYYY' });
    expect(mine.map((p) => p.id)).toEqual(['W1', 'IT', 'R4']);
    expect(mine[0]).toMatchObject({ name: 'Warehouse W1', sub: 'overdue 3 days', assets: 214, onPhone: true, late: true, taskId: 'T2' });
    expect(mine[1]).toMatchObject({ sub: 'Floor 3 · due today', assets: 980, onPhone: true, taskId: 'T1' });
    expect(mine[2]).toMatchObject({ assets: 486, onPhone: false, taskId: 'T3' }); // no count on the task: the place's own
    expect(recent.map((p) => p.id)).toEqual(['F3']); // IT and R4 are already task places
    expect(recent[0]).toMatchObject({ onPhone: false, taskId: null });
  });

  it('never lists a place that was removed or is unknown', async () => {
    const db = memoryDb(); await seed(db);
    const tree = buildTree(await readLocations(db), stats, TODAY);
    expect(buildPlaces(tree, [{ id: 'X', locationId: 'GONE', status: 'not_started', dueDate: null, expected: 3 }], ['GONE2'], { today: TODAY, fmt: 'DD MMM YYYY' })).toEqual({ tasks: [], recent: [] });
  });

  it('reads recent places from earlier scans, newest first, once each, not abandoned ones', async () => {
    const db = memoryDb(); await seed(db);
    const s = (id: string, loc: string, at: number, status: string) => db.run('INSERT INTO scan_sessions (id, purpose, location_id, location_path, location_name, status, started_at) VALUES (?,?,?,?,?,?,?)', [id, 'audit', loc, 'x', 'x', status, at]);
    await s('a', 'IT', 100, 'uploaded'); await s('b', 'W1', 300, 'uploaded'); await s('c', 'IT', 200, 'on_hold'); await s('d', 'R4', 400, 'abandoned');
    expect(await readRecentPlaces(db)).toEqual(['W1', 'IT']);
    expect(await readRecentPlaces(db, 1)).toEqual(['W1']);
  });

  it('searches names and parent names without caring about case or accents, and stops at the limit', async () => {
    const db = memoryDb(); await seed(db);
    await db.run('INSERT INTO locations (id, parent_id, path, name, data) VALUES (?,?,?,?,?)', ['CAFE', null, 'cafe', 'Café Étage', '{"code":"CF-01"}']);
    const tree = buildTree(await readLocations(db), stats, TODAY);
    expect(filterPlaces(tree, 'it store').map((n) => n.id)).toEqual(['IT']);
    expect(filterPlaces(tree, 'FLOOR 3').map((n) => n.id)).toEqual(['F3', 'IT', 'R4']); // its children match through the parent's name
    expect(filterPlaces(tree, 'cafe etage').map((n) => n.id)).toEqual(['CAFE']);
    expect(filterPlaces(tree, 'cf-01').map((n) => n.id)).toEqual(['CAFE']);
    expect(filterPlaces(tree, '   ')).toEqual([]);
    expect(filterPlaces(tree, 'nothing here')).toEqual([]);
    expect(filterPlaces(tree, 'floor', 2)).toHaveLength(2);
  });
});

function stub(over: Partial<ReaderDriver> & { push?: (r: TagRead[]) => void } = {}) {
  let fn: ((r: TagRead[]) => void) | null = null;
  const calls: string[] = [];
  const driver: ReaderDriver = {
    ...noScannerReader, integrated: true,
    claim: async () => { calls.push('claim'); return true; },
    release: async () => { calls.push('release'); },
    startInventory: async () => { calls.push('start'); },
    stopInventory: async () => { calls.push('stop'); },
    onTags: (f) => { fn = f; return () => { fn = null; }; },
    ...over,
  };
  return { driver, calls, push: (r: TagRead[]) => fn?.(r) };
}
const read = (epc: string): TagRead => ({ epc, rssi: -50, count: 1, at: 0 });
const lookup = { tags: async () => new Map(), locationTag: (e: string) => (e === 'E2AAAAAAAA02' ? 'IT' : null) };

describe('scan the location tag', () => {
  it('answers with the place when a location tag is read, ignores asset tags, and gives the reader back', async () => {
    const s = stub();
    const p = scanLocationTag(s.driver, lookup, 1000);
    await new Promise((r) => setTimeout(r, 5));
    s.push([read('e2 0000 0001'), read('E2AAAAAAAA02')]);
    expect(await p).toEqual({ locationId: 'IT' });
    expect(s.calls).toEqual(['claim', 'start', 'stop', 'release']);
  });
  it('times out when no location tag is read, and still gives the reader back', async () => {
    const s = stub();
    expect(await scanLocationTag(s.driver, lookup, 20)).toEqual({ error: 'timeout' });
    expect(s.calls.at(-1)).toBe('release');
  });
  it('says busy when another screen holds the reader, and failed when it will not start', async () => {
    expect(await scanLocationTag(stub({ claim: async () => false }).driver, lookup, 20)).toEqual({ error: 'busy' });
    const s = stub({ startInventory: async () => { throw new Error('x'); } });
    expect(await scanLocationTag(s.driver, lookup, 20)).toEqual({ error: 'failed' });
    expect(s.calls).toContain('release');
    expect(await scanLocationTag(noScannerReader, lookup, 20)).toEqual({ error: 'busy' });
  });
});
