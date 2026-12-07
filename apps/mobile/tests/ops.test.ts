import { describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';

const queued: Array<{ kind: string; payload: any }> = [];
vi.mock('../src/outbox/outbox', () => ({ enqueue: async (_db: unknown, row: any) => { queued.push({ kind: row.kind, payload: row.payload }); return 'x'; }, flushOutbox: async () => {} }));

import { beepGapMs, beepWord, checkOutVerdict, defaultDueChip, dueChips, dueDateFor, dueWords, isOverdue, levelOf, moveVerdict, percentToDbm, signalPercent, smooth } from '../src/ops/rules';
import { applyCheckIn, applyCheckOut, applyMove, applyReplaceTag, findAssets, moveReasons, openCheckouts, readEmployees, restore, snapshot } from '../src/ops/store';
import { submitCheckIn, submitCheckOut, submitMove, submitReplaceTag, submitSighting } from '../src/ops/submit';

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
async function seed(db: Db) {
  await db.run("INSERT INTO locations (id, parent_id, path, name, data) VALUES ('IT', NULL, 'it', 'IT Store', '{}'), ('R4', NULL, 'r4', 'Room 304', '{}')");
  const a = (id: string, code: string, name: string, loc: string, extra: Record<string, unknown> = {}) => db.run(
    'INSERT INTO assets (id, asset_code, name, location_id, status, current_epc, barcode_value, serial_number, custodian_employee_id, location_path, tag_state, missing_since, data) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [id, code, name, loc, (extra.status as string) ?? 'in_use', (extra.epc as string) ?? null, null, null, null, loc.toLowerCase(), 'active', null, JSON.stringify({ id, asset_code: code, name, location_id: loc, status: extra.status ?? 'in_use', current_epc: extra.epc ?? null })]);
  await a('A1', 'AST-1', 'Dell Latitude', 'IT', { epc: 'E2801160600000000000AA01' });
  await a('A2', 'AST-2', 'iPad', 'IT');
  await db.run("INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES ('T1', 'A1', 'E2801160600000000000AA01', 'active', '{}')");
  await db.run("INSERT INTO employees (id, employee_code, full_name, data) VALUES ('E1', 'EMP-2208', 'Omar Faris', '{\"job_title\":\"IT Operations\"}'), ('E2', 'EMP-1', 'Aisha Khan', '{}')");
  await db.run("INSERT INTO lookup_values (id, list_type, label, sort_order, data) VALUES ('L1', 'move_reason', 'Reorganised', 2, '{\"code\":\"reorg\"}'), ('L2', 'move_reason', 'Repair done', 1, '{\"code\":\"repair\"}'), ('L3', 'other', 'X', 1, '{\"code\":\"x\"}')");
}
const col = async (db: Db, id: string, c: string) => (await db.all<Record<string, string | null>>(`SELECT ${c} AS v FROM assets WHERE id = ?`, [id]))[0]?.v;
const dataOf = async (db: Db, id: string) => JSON.parse((await db.all<{ data: string }>('SELECT data FROM assets WHERE id = ?', [id]))[0]!.data);

describe('ops rules', () => {
  const base = { id: 'A', asset_code: 'AST-1', name: 'x', status: 'in_use', location_id: 'IT', current_epc: null, custodian_employee_id: null };
  it('moves: skips what is already there, refuses disposed', () => {
    expect(moveVerdict(base, 'R4')).toEqual({ ok: true });
    expect(moveVerdict(base, 'IT')).toMatchObject({ ok: false, skip: true });
    expect(moveVerdict({ ...base, status: 'disposed' }, 'R4')).toMatchObject({ ok: false });
  });
  it('check out: refuses held, missing and disposed', () => {
    expect(checkOutVerdict(base, new Set())).toEqual({ ok: true });
    expect(checkOutVerdict({ ...base, status: 'checked_out' }, new Set())).toMatchObject({ ok: false });
    expect(checkOutVerdict(base, new Set(['A']))).toMatchObject({ ok: false });
    expect(checkOutVerdict({ ...base, missing_since: '2026-12-01' }, new Set())).toMatchObject({ ok: false });
    expect(checkOutVerdict({ ...base, status: 'disposed' }, new Set())).toMatchObject({ ok: false });
  });
  it('due chips follow the company default and the company calendar', () => {
    expect(dueChips(7).map((c) => c.label)).toEqual(['Today', '3 days', '1 week', '1 month']);
    const c14 = dueChips(14);
    expect(c14[c14.length - 1]).toMatchObject({ label: 'Usual · 14 days', days: 14 });
    expect(defaultDueChip(c14, 14).id).toBe('default');
    expect(defaultDueChip(dueChips(7), 7).id).toBe('1w');
    expect(dueDateFor(dueChips(7)[2]!, '2026-12-30')).toBe('2027-01-06');
    expect(isOverdue('2026-12-06T23:59:59Z', '2026-12-07', 'UTC')).toBe(true);
    expect(isOverdue('2026-12-07T23:59:59Z', '2026-12-07', 'UTC')).toBe(false);
    expect(isOverdue(null, '2026-12-07', 'UTC')).toBe(false);
    expect(dueWords('2026-12-04T10:00:00Z', '2026-12-07', 'UTC')).toBe('overdue 3 days');
    expect(dueWords('2026-12-08T10:00:00Z', '2026-12-07', 'UTC')).toBe('due in 1 day');
    expect(dueWords('2026-12-07T10:00:00Z', '2026-12-07', 'UTC')).toBe('due today');
  });
  it('finder signal: scale, smoothing, levels, beeps', () => {
    expect(signalPercent(null)).toBe(0);
    expect(signalPercent(-90)).toBe(0);
    expect(signalPercent(-52)).toBe(62);
    expect(signalPercent(-20)).toBe(100);
    expect(percentToDbm(62)).toBe(-52);
    expect(smooth(0, 100)).toBe(40);
    expect(levelOf(80)).toBe('close'); expect(levelOf(79)).toBe('closer'); expect(levelOf(45)).toBe('closer'); expect(levelOf(44)).toBe('far'); expect(levelOf(0)).toBe('none');
    expect(beepGapMs(0, true)).toBeNull(); expect(beepGapMs(90, false)).toBeNull();
    expect(beepGapMs(90, true)!).toBeLessThan(beepGapMs(50, true)!); expect(beepGapMs(50, true)!).toBeLessThan(beepGapMs(10, true)!);
    expect(beepWord(90, false)).toBe('sound off'); expect(beepWord(50, true)).toBe('medium');
  });
});

describe('ops local effects', () => {
  it('reads people with how much they hold, and company move reasons in order', async () => {
    const db = memoryDb(); await seed(db);
    expect((await readEmployees(db, '')).map((e) => [e.name, e.out, e.title])).toEqual([['Aisha Khan', 0, null], ['Omar Faris', 0, 'IT Operations']]);
    expect((await readEmployees(db, 'emp-22')).map((e) => e.code)).toEqual(['EMP-2208']);
    expect((await readEmployees(db, 'zzz'))).toEqual([]);
    expect((await moveReasons(db)).map((r) => r.code)).toEqual(['repair', 'reorg']);
  });
  it('finds assets by code, name, tag and older tag', async () => {
    const db = memoryDb(); await seed(db);
    expect((await findAssets(db, 'dell')).map((a) => a.id)).toEqual(['A1']);
    expect((await findAssets(db, 'e2801160600000000000aa01')).map((a) => a.id)).toEqual(['A1']);
    expect((await findAssets(db, 'ast-')).length).toBe(2);
    expect(await findAssets(db, '  ')).toEqual([]);
  });
  it('move changes the place in the columns and the saved copy, and undo puts it back', async () => {
    const db = memoryDb(); await seed(db);
    const snap = await snapshot(db, ['A1', 'A2']);
    await applyMove(db, ['A1', 'A2'], 'R4');
    expect(await col(db, 'A1', 'location_id')).toBe('R4');
    expect((await dataOf(db, 'A2')).location_name).toBe('Room 304');
    await restore(db, snap);
    expect(await col(db, 'A1', 'location_id')).toBe('IT');
    expect((await dataOf(db, 'A2')).location_id).toBe('IT');
  });
  it('check out then check in, with damage and a new place, and undo of each', async () => {
    const db = memoryDb(); await seed(db);
    const s0 = await snapshot(db, ['A1']);
    await applyCheckOut(db, ['A1'], 'E1', '2026-12-14T23:59:59', 'ref', '2026-12-07T09:00:00Z');
    expect(await col(db, 'A1', 'status')).toBe('checked_out');
    expect(await col(db, 'A1', 'custodian_employee_id')).toBe('E1');
    expect((await openCheckouts(db, { employeeId: 'E1' })).map((c) => [c.assetCode, c.local])).toEqual([['AST-1', true]]);
    expect((await readEmployees(db, 'omar'))[0]!.out).toBe(1);
    const s1 = await snapshot(db, ['A1']);
    await applyCheckIn(db, ['A1'], { damaged: new Set(['A1']), toLocationId: 'R4' });
    expect(await openCheckouts(db, { assetId: 'A1' })).toEqual([]);
    expect(await col(db, 'A1', 'status')).toBe('in_use');
    expect(await col(db, 'A1', 'custodian_employee_id')).toBeNull();
    expect(await col(db, 'A1', 'location_id')).toBe('R4');
    expect((await dataOf(db, 'A1')).condition).toBe('damaged');
    await restore(db, s1);
    expect(await col(db, 'A1', 'status')).toBe('checked_out');
    expect((await openCheckouts(db, { assetId: 'A1' })).length).toBe(1);
    await restore(db, s0);
    expect(await col(db, 'A1', 'status')).toBe('in_use');
    expect(await openCheckouts(db, { assetId: 'A1' })).toEqual([]);
  });
  it('replace tag keeps the old one as replaced and undoes cleanly', async () => {
    const db = memoryDb(); await seed(db);
    const snap = await snapshot(db, ['A1']);
    await applyReplaceTag(db, 'A1', 'E2801160600000000000BB02');
    expect(await col(db, 'A1', 'current_epc')).toBe('E2801160600000000000BB02');
    expect((await db.all<{ epc: string; state: string }>("SELECT epc, state FROM asset_tags WHERE asset_id = 'A1' ORDER BY epc")).map((t) => `${t.epc.slice(-4)}:${t.state}`)).toEqual(['AA01:replaced', 'BB02:active']);
    expect((await findAssets(db, 'E2801160600000000000AA01')).map((a) => a.id)).toEqual(['A1']);
    await restore(db, snap);
    expect(await col(db, 'A1', 'current_epc')).toBe('E2801160600000000000AA01');
    expect((await db.all('SELECT id FROM asset_tags WHERE asset_id = ?', ['A1'])).length).toBe(1);
  });
});

describe('ops submit', () => {
  it('queues each action with its undo, and shows the change at once', async () => {
    const db = memoryDb(); await seed(db); queued.length = 0;
    await submitMove(db, { assetIds: ['A1'], toLocationId: 'R4', placeName: 'Room 304', reasonCode: 'reorg' });
    expect(await col(db, 'A1', 'location_id')).toBe('R4');
    await submitCheckOut(db, { assetIds: ['A2'], employeeId: 'E1', employeeCode: 'EMP-2208', employeeName: 'Omar Faris', dueDate: '2026-12-14', signature: 'AAAA' });
    await submitCheckIn(db, { assetIds: ['A2'], damagedIds: [], personName: 'Omar Faris' });
    await submitReplaceTag(db, { assetId: 'A1', assetCode: 'AST-1', newEpc: 'E2801160600000000000CC03', reason: 'Damaged' });
    await submitSighting(db, { epc: 'E2801160600000000000AA01', assetCode: 'AST-1', rssi: -300 });
    expect(queued.map((q) => q.kind)).toEqual(['asset_move', 'checkout', 'checkin', 'tag_replace', 'sighting']);
    expect(queued[0]!.payload.body).toMatchObject({ assetIds: ['A1'], toLocationId: 'R4', reasonCode: 'reorg' });
    expect(queued[1]!.payload.body).toMatchObject({ badge: 'EMP-2208', dueDate: '2026-12-14', signature: 'AAAA' });
    expect(queued[1]!.payload.body.clientRef).toMatch(/.+/);
    expect(queued[4]!.payload.body.reads[0].rssi).toBe(-127);
    expect(queued[0]!.payload.snap.assets).toHaveLength(1);
  });
  it('refuses empty or unsigned submissions without touching anything', async () => {
    const db = memoryDb(); await seed(db); queued.length = 0;
    await expect(submitMove(db, { assetIds: [], toLocationId: 'R4', placeName: 'x' })).rejects.toThrow();
    await expect(submitCheckOut(db, { assetIds: ['A1'], employeeId: 'E1', employeeCode: 'x', employeeName: 'x', dueDate: '2026-12-14', signature: '' })).rejects.toThrow();
    await expect(submitCheckIn(db, { assetIds: [], damagedIds: [], personName: 'x' })).rejects.toThrow();
    expect(queued).toEqual([]);
    expect(await col(db, 'A1', 'status')).toBe('in_use');
  });
});

import { SignalBoard, readMissing } from '../src/ops/finder';
describe('finder', () => {
  it('smooths reads, forgets silence, and ranks', () => {
    const b = new SignalBoard();
    b.read('A', -80, 1000); expect(b.percent('A', 1000)).toBe(0);
    b.read('A', -35, 1200); expect(b.percent('A', 1200)).toBe(40);
    b.read('A', -35, 1400); expect(b.percent('A', 1400)).toBe(64);
    expect(b.percent('A', 3500)).toBe(0);
    b.read('A', -35, 6000); expect(b.percent('A', 6000)).toBe(100);
    b.read('B', -60, 6000);
    expect(b.ranked(['B', 'A', null], 6100).map((r) => r.epc)).toEqual(['A', 'B', null]);
    expect(b.percent(null, 6000)).toBe(0);
  });
  it('lists missing assets, only inside a place when asked', async () => {
    const db = memoryDb(); await seed(db);
    await db.run("UPDATE assets SET missing_since = '2026-12-01' WHERE id = 'A1'");
    await db.run("UPDATE assets SET missing_since = '2026-12-03', location_id = 'R4' WHERE id = 'A2'");
    expect((await readMissing(db)).map((m) => m.code)).toEqual(['AST-2', 'AST-1']);
    expect((await readMissing(db, 'it')).map((m) => m.code)).toEqual(['AST-1']);
    expect((await readMissing(db, 'zz'))).toEqual([]);
  });
});
