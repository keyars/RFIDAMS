import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import { AuditSession } from '../src/scan/audit';
import { sqlLookup } from '../src/scan/lookup';
import { describeItems, shortEpc } from '../src/scan/items';
import { departmentOptions } from '../src/scan/departments';
import { candidatesForLink } from '../src/scan/candidates';
import { buildReport, clockText } from '../src/scan/report';
import { blockingAudit, keptAudits } from '../src/scan/sessions';
import { uploadAudit } from '../src/scan/upload';
import { searchText } from '../src/inventory/text';
import { readLocations } from '../src/inventory/tree';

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
const epc = (n: number) => `E2${String(n).padStart(10, '0')}`;
const T0 = 1_000_000;

/** Floor 3 > Store (here), Room 304 (home of the misplaced one); Floor 4 elsewhere. Assets 0-9 in the store, 10-12 in Room 304, 13 lost in the store, 20-24 untagged. */
async function seed(db: Db) {
  const loc = (id: string, parent: string | null, path: string, name: string) => db.run('INSERT INTO locations (id, parent_id, path, name, data) VALUES (?,?,?,?,?)', [id, parent, path, name, '{}']);
  await loc('F3', null, 'f3', 'Floor 3'); await loc('ST', 'F3', 'f3.st', 'IT Store'); await loc('R4', 'F3', 'f3.r4', 'Room 304'); await loc('F4', null, 'f4', 'Floor 4');
  const asset = async (i: number, place: string, path: string, o: { status?: string; tag?: boolean; name?: string; seen?: string } = {}) => {
    const tag = o.tag !== false;
    const name = o.name ?? `Asset ${i}`;
    await db.run('INSERT INTO assets (id, asset_code, name, location_id, location_path, status, current_epc, tag_state, last_seen_at, search_text, data) VALUES (?,?,?,?,?,?,?,?,?,?,?)', [`A${i}`, `AST-${i}`, name, place, path, o.status ?? 'in_use', tag ? epc(i) : null, tag ? 'tagged' : 'not_tagged', o.seen ?? null, searchText({ asset_code: `AST-${i}`, name }), '{}']);
    if (tag) await db.run("INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES (?,?,?,'active','{}')", [`T${i}`, `A${i}`, epc(i)]);
  };
  for (let i = 0; i < 10; i++) await asset(i, 'ST', 'f3.st', { seen: '2026-11-24T10:00:00Z' });
  for (let i = 10; i < 13; i++) await asset(i, 'R4', 'f3.r4');
  await asset(13, 'ST', 'f3.st', { status: 'missing' });
  await db.run("INSERT INTO missing_cases (id, asset_id, status, missing_since, data) VALUES ('M13','A13','missing','2026-10-12T00:00:00Z','{}')");
  await asset(20, 'ST', 'f3.st', { tag: false, name: 'HP EliteBook 840 G10' }); await asset(21, 'F4', 'f4', { tag: false, name: 'HP EliteBook 840 G10' });
  await asset(22, 'R4', 'f3.r4', { tag: false, name: '100% Cotton_Chair' }); await asset(23, 'ST', 'f3.st', { tag: false, name: 'Retired', status: 'disposed' });
}
async function ready() {
  const db = memoryDb(); await seed(db);
  const s = await AuditSession.start(db, { id: 'S', locationId: 'ST', locationPath: 'f3.st', locationName: 'IT Store', now: T0 });
  const lk = await sqlLookup(db);
  return { db, s, read: (...e: string[]) => s.ingest(e.map((x) => ({ epc: x })), lk, T0 + 1000) };
}

describe('decisions that stop fitting', () => {
  it('drops a Missing decision when the asset is read after all, and says how many', async () => {
    const { s, read } = await ready();
    await s.decide('A0', 'confirmed_missing'); await s.decide('A1', 'confirmed_missing');
    expect(s.counts().pending).toBe(s.counts().missing - 2 + 0);
    const r = await read(epc(0));
    expect(r.dropped).toBe(1);
    expect(s.decisionFor('A0')).toBeUndefined();
    expect(s.decisionFor('A1')).toBeDefined();
    expect((await read(epc(0))).dropped).toBe(0);
  });
  it('keeps the note on a decision through a restart and sends it with the decision and its department', async () => {
    const { db, s, read } = await ready();
    await read('E2FFFFFFFFFF', epc(11), epc(13));
    await s.decide('E2FFFFFFFFFF', 'reported', { note: '  seen by the dock  ' });
    await s.decide('A11', 'department_changed', { locationId: 'ST' });
    await s.decide('A13', 'marked_found', { locationId: 'ST' });
    await s.decideAll('missing', 'ignored');
    const back = (await AuditSession.resume(db, 'S'))!;
    expect(back.decisionFor('E2FFFFFFFFFF')?.note).toBe('seen by the dock');
    await s.finish(T0 + 5000);
    let body: any = null;
    const call = async (m: string, p: string, b?: any) => {
      if (p === 'audit-sessions') return { id: 'SRV' };
      if (p.endsWith('/results')) return { rows: [{ id: 'R1', result: 'unknown', asset_id: null, epc: 'E2FFFFFFFFFF', action: 'none', linked_asset_id: null }, { id: 'R2', result: 'misplaced', asset_id: 'A11', epc: epc(11), action: 'none', linked_asset_id: null }, { id: 'R3', result: 'found_from_lost', asset_id: 'A13', epc: epc(13), action: 'none', linked_asset_id: null }] };
      if (p.endsWith('/resolve')) { body = b; return { updated: b.items.length }; }
      if (p.endsWith('/result')) return { status: p === '' ? 'x' : 'submitted', pendingDecisions: 0, expected: 0, found: 0, missing: 0, misplaced: 0, unknown: 0, foundFromLost: 0, foundPct: 0 };
      return {};
    };
    await uploadAudit(call as never, s, {}, async () => {}, () => 'ref');
    const by = Object.fromEntries(body.items.map((i: any) => [i.resultId, i]));
    expect(by.R1).toEqual({ resultId: 'R1', action: 'reported', note: 'seen by the dock' });
    expect(by.R2).toEqual({ resultId: 'R2', action: 'department_changed', actionLocationId: 'ST' });
    expect(by.R3).toEqual({ resultId: 'R3', action: 'marked_found', actionLocationId: 'ST' });
  });
  it('limits a note to 500 characters and ignores a blank one', async () => {
    const { s, read } = await ready();
    await read('E2FFFFFFFFFF', 'E2EEEEEEEEEE');
    await s.decide('E2FFFFFFFFFF', 'reported', { note: 'x'.repeat(900) });
    await s.decide('E2EEEEEEEEEE', 'reported', { note: '   ' });
    expect(s.decisionFor('E2FFFFFFFFFF')?.note).toHaveLength(500);
    expect(s.decisionFor('E2EEEEEEEEEE')?.note).toBeNull();
  });
});

describe('item details for the rows on screen', () => {
  it('names the asset, its home and its lost date, and survives an asset that is gone', async () => {
    const { db, s, read } = await ready();
    await read(epc(11), epc(13), 'E280116000009A1C0000AB12');
    const rows = await describeItems(db, [...s.list('misplaced'), ...s.list('found_from_lost'), ...s.list('unknown'), { key: 'GONE', kind: 'missing', epc: null, assetId: 'GONE', homeLocationId: null, rssi: null, reads: 0, at: 0, decided: null }]);
    const mis = rows.find((r) => r.assetId === 'A11')!;
    expect(mis).toMatchObject({ name: 'Asset 11', code: 'AST-11', homeName: 'Room 304', gone: false });
    expect(rows.find((r) => r.assetId === 'A13')).toMatchObject({ lostSince: '2026-10-12T00:00:00Z', homeName: 'IT Store' });
    expect(rows.find((r) => r.kind === 'unknown')).toMatchObject({ name: 'Unknown tag', shortEpc: 'E280 1160 …AB12', code: null });
    expect(rows.find((r) => r.assetId === 'GONE')).toMatchObject({ name: 'Asset no longer on this handheld', gone: true });
    expect(await describeItems(db, [])).toEqual([]);
  });
  it('shortens a tag number the way it is printed', () => {
    expect(shortEpc('e28011609a1c0000')).toBe('E280 1160 …0000');
    expect(shortEpc('E2801160')).toBe('E280 1160');
    expect(shortEpc(null)).toBeNull();
  });
});

describe('department choices', () => {
  it('puts here first, then home, neighbours and recents, without repeats', async () => {
    const { db } = await ready();
    const locations = await readLocations(db);
    const o = departmentOptions({ locations, hereId: 'ST', homeId: 'R4', recentIds: ['F4', 'ST', 'R4'] });
    expect(o.map((x) => [x.id, x.hint])).toEqual([['ST', 'Scanning now'], ['R4', 'Its home'], ['F4', null]]);
    expect(departmentOptions({ locations, hereId: 'ST' }).map((x) => x.id)).toEqual(['ST', 'R4']);
    expect(departmentOptions({ locations, hereId: 'ST', homeId: 'ST' }).map((x) => x.id)).toEqual(['ST', 'R4']);
    expect(departmentOptions({ locations, hereId: 'ST', homeId: 'NOPE', recentIds: ['ALSO-NOPE'] }).map((x) => x.id)).toEqual(['ST', 'R4']);
    expect(departmentOptions({ locations, hereId: 'ST', recentIds: ['F4'], limit: 2 })).toHaveLength(2);
  });
});

describe('assets a tag can be linked to', () => {
  it('lists untagged assets here first, never tagged or disposed ones', async () => {
    const { db } = await ready();
    const c = await candidatesForLink(db, { herePath: 'f3.st' });
    expect(c.map((x) => x.code)).toEqual(['AST-20', 'AST-22', 'AST-21']);
    expect(c.map((x) => x.here)).toEqual([true, false, false]);
    expect(c[0]).toMatchObject({ name: 'HP EliteBook 840 G10', locationName: 'IT Store' });
  });
  it('searches by name or code, treats % and _ as plain characters, and leaves out ones already taken', async () => {
    const { db } = await ready();
    expect((await candidatesForLink(db, { herePath: 'f3.st', query: 'elitebook' })).map((x) => x.code)).toEqual(['AST-20', 'AST-21']);
    expect((await candidatesForLink(db, { herePath: 'f3.st', query: 'AST-22' })).map((x) => x.code)).toEqual(['AST-22']);
    expect((await candidatesForLink(db, { herePath: 'f3.st', query: '100%' })).map((x) => x.code)).toEqual(['AST-22']);
    expect(await candidatesForLink(db, { herePath: 'f3.st', query: '%' })).toHaveLength(1);
    expect(await candidatesForLink(db, { herePath: 'f3.st', query: 'zzz' })).toEqual([]);
    expect((await candidatesForLink(db, { herePath: 'f3.st', taken: ['A20'] })).map((x) => x.code)).toEqual(['AST-22', 'AST-21']);
  });
  it('pages the list', async () => {
    const { db } = await ready();
    expect((await candidatesForLink(db, { herePath: 'f3.st', limit: 2 })).map((x) => x.code)).toEqual(['AST-20', 'AST-22']);
    expect((await candidatesForLink(db, { herePath: 'f3.st', limit: 2, offset: 2 })).map((x) => x.code)).toEqual(['AST-21']);
  });
  it('does not offer an asset that has an active tag even if its tag state says untagged', async () => {
    const { db } = await ready();
    await db.run("INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES ('TX','A20','E2000000AAAA','active','{}')");
    expect((await candidatesForLink(db, { herePath: 'f3.st' })).map((x) => x.code)).not.toContain('AST-20');
  });
  it('stays fast with 20,000 untagged assets', async () => {
    const { db } = await ready();
    await db.transaction(async (tx) => { for (let i = 0; i < 20_000; i++) await tx.run('INSERT INTO assets (id, asset_code, name, location_id, location_path, status, tag_state, search_text, data) VALUES (?,?,?,?,?,?,?,?,?)', [`B${i}`, `AST-B${i}`, `Chair ${i}`, 'F4', 'f4', 'in_use', 'not_tagged', `ast-b${i} chair ${i}`, '{}']); });
    const t = Date.now();
    expect(await candidatesForLink(db, { herePath: 'f3.st', query: 'chair 19999' })).toHaveLength(1);
    expect((await candidatesForLink(db, { herePath: 'f3.st' })).length).toBe(50);
    expect(Date.now() - t).toBeLessThan(500);
  });
});

describe('the audit report wording', () => {
  const place = (id: string) => ({ ST: 'IT Store', R4: 'Room 304' } as Record<string, string>)[id] ?? null;

  it('says what was decided for each kind, with the right singular and plural', async () => {
    const { s, read } = await ready();
    await read(epc(0), epc(1), epc(11), epc(12), epc(13), 'E2000000000A', 'E2000000000B', 'E2000000000C', 'E2000000000D');
    await s.finish(T0 + 125_000);
    await s.decide('E2000000000A', 'linked_existing_asset', { linkedAssetId: 'A20' });
    await s.decide('E2000000000B', 'created_new_asset', { newAsset: { name: 'Projector', categoryId: 'C', locationId: 'ST' } });
    await s.decide('E2000000000C', 'reported');
    await s.decide('E2000000000D', 'ignored');
    await s.decide('A11', 'department_changed', { locationId: 'ST' });
    await s.decide('A12', 'flagged_to_return');
    await s.decide('A13', 'marked_found', { locationId: 'ST' });
    await s.decideAll('missing', 'confirmed_missing');
    const r = buildReport(s, 'IT Store', place);
    const by = Object.fromEntries(r.kinds.map((k) => [k.kind, k])) as Record<string, import('../src/scan/report').KindSummary>;
    expect(by.found!).toMatchObject({ count: 2, outcome: 'Confirmed in IT Store', pending: 0 });
    expect(by.missing!).toMatchObject({ count: 9, outcome: 'All 9 confirmed missing', pending: 0 });
    expect(by.unknown!.outcome).toBe('1 assigned to an existing asset · 1 new asset created · 1 reported · 1 ignored');
    expect(by.misplaced!.outcome).toBe('1 moved to IT Store · 1 flagged to return');
    expect(by.found_from_lost!.outcome).toBe('1 found here');
    expect(r.pending).toBe(0);
    expect(r.counts.pct).toBe(Math.round(10000 * 3 / 12) / 100);
    expect(s.canSubmit(true)).toBe(true);
  });
  it('shows what still needs action, and a mix of outcomes', async () => {
    const { s, read } = await ready();
    await read(epc(11), epc(12), 'E2000000000A');
    await s.finish(T0 + 1);
    await s.decide('A11', 'department_changed', { locationId: 'ST' });
    const m = s.list('missing'); await s.decide(m[0]!.key, 'confirmed_missing'); await s.decide(m[1]!.key, 'ignored');
    const r = buildReport(s, 'IT Store', place);
    const by = Object.fromEntries(r.kinds.map((k) => [k.kind, k])) as Record<string, import('../src/scan/report').KindSummary>;
    expect(by.misplaced!).toMatchObject({ pending: 1, decided: 1, outcome: '1 moved to IT Store · 1 need action' });
    expect(by.missing!.outcome).toBe(`1 confirmed missing · 1 ignored · ${m.length - 2} need action`);
    expect(by.unknown!).toMatchObject({ pending: 1, outcome: '1 need action' });
    expect(by.found_from_lost!).toMatchObject({ count: 0, outcome: 'None', pending: 0 });
    expect(r.pending).toBe(1 + (m.length - 2) + 1);
  });
  it('does not name a place when moves went to different places, and handles an empty audit', async () => {
    const { s, read } = await ready();
    await read(epc(11), epc(12));
    await s.decide('A11', 'department_changed', { locationId: 'ST' }); await s.decide('A12', 'department_changed', { locationId: 'R4' });
    expect(buildReport(s, 'IT Store', place).kinds[3]!.outcome).toBe('2 moved');
    const db = memoryDb();
    await db.run("INSERT INTO locations (id, path, name, data) VALUES ('E','e','Empty','{}')");
    const e = await AuditSession.start(db, { id: 'E', locationId: 'E', locationPath: 'e', locationName: 'Empty', now: 0 });
    const r = buildReport(e, 'Empty', () => null);
    expect(r.kinds.every((k) => k.count === 0 && k.outcome === 'None')).toBe(true);
    expect(r.counts.pct).toBe(0);
    expect(r.pending).toBe(0);
  });
  it('writes a time as minutes and seconds, or hours when long', () => {
    expect(clockText(128_000)).toBe('2:08');
    expect(clockText(0)).toBe('0:00');
    expect(clockText(-5)).toBe('0:00');
    expect(clockText(3_728_000)).toBe('1:02:08');
  });
});

describe('audits kept on this handheld', () => {
  it('lists unfinished audits and blocks leaving while one exists; a failed upload says so', async () => {
    const db = memoryDb(); await seed(db);
    expect(await blockingAudit(db)).toBeNull();
    const s = await AuditSession.start(db, { id: 'S', locationId: 'ST', locationPath: 'f3.st', locationName: 'IT Store', now: T0 });
    expect((await keptAudits(db))[0]).toMatchObject({ id: 'S', status: 'scanning', locationName: 'IT Store' });
    await s.finish(T0 + 1);
    expect((await blockingAudit(db))?.status).toBe('on_hold');
    await db.run("UPDATE scan_sessions SET status = 'queued' WHERE id = 'S'");
    expect((await blockingAudit(db))?.reason).toBe('Waiting to send');
    await db.run("INSERT INTO outbox (id, kind, entity_id, payload, created_at, status) VALUES ('S','scan_session','S','{}',1,'failed')");
    expect((await blockingAudit(db))?.status).toBe('failed');
    await db.run("UPDATE scan_sessions SET status = 'uploaded' WHERE id = 'S'");
    expect(await blockingAudit(db)).toBeNull();
    await db.run("UPDATE scan_sessions SET status = 'abandoned' WHERE id = 'S'");
    expect(await keptAudits(db)).toEqual([]);
  });
});
