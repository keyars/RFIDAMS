import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import { applyPage } from '../src/sync/pull';
import { makeClock, startOfDayIso } from '../src/inventory/clock';
import { NO_FILTERS, addRecentAsset, addRecentSearch, countAssets, distinctValues, groupCounts, pageAssets, recentAssets, recentSearches, searchLocal, type Filters } from '../src/inventory/queries';
import { assetBadge, tagLabel } from '../src/inventory/badges';
import { buildTree, findNode, ancestors, type LocationRow } from '../src/inventory/tree';
import { fold, searchText } from '../src/inventory/text';

function memoryDb(upTo = MIGRATIONS.length): { db: Db; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  const make = (): Db => ({
    run: async (sql, params = []) => { raw.prepare(sql).run(...(params as SqlValue[])); },
    all: async <T,>(sql: string, params: SqlValue[] = []) => raw.prepare(sql).all(...params) as T[],
    transaction: async (fn) => { raw.exec('BEGIN'); try { const out = await fn(make()); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; } },
  });
  for (const m of MIGRATIONS.slice(0, upTo)) for (const stmt of m) raw.exec(stmt);
  return { db: make(), raw };
}

const NOW = Date.parse('2026-12-07T10:00:00Z');
const clock = makeClock('2026-12-07', 'Asia/Dubai', NOW);
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString();

type Seed = { n: number };
async function seed(db: Db, { n }: Seed) {
  await db.run('INSERT INTO locations (id, parent_id, path, name, expected_asset_count, next_audit_due, last_audited_at, data) VALUES (?,?,?,?,?,?,?,?)', ['L1', null, 'hq', 'Dubai HQ', 0, null, null, '{"depth":0}']);
  await db.run('INSERT INTO locations (id, parent_id, path, name, expected_asset_count, next_audit_due, last_audited_at, data) VALUES (?,?,?,?,?,?,?,?)', ['L2', 'L1', 'hq.f3', 'Floor 3', 0, '2026-12-01', iso(10), '{"depth":1}']);
  await db.run('INSERT INTO locations (id, parent_id, path, name, expected_asset_count, next_audit_due, last_audited_at, data) VALUES (?,?,?,?,?,?,?,?)', ['L3', 'L2', 'hq.f3.store', 'IT Store', 0, '2026-12-20', iso(1), '{"depth":2}']);
  await db.run('INSERT INTO locations (id, parent_id, path, name, expected_asset_count, next_audit_due, last_audited_at, data) VALUES (?,?,?,?,?,?,?,?)', ['L4', 'L1', 'hq.f4', 'Floor 4', 0, null, null, '{"depth":1}']);
  await db.run("INSERT INTO categories (id, name, sort_order, data) VALUES ('C1','IT equipment',1,'{}'), ('C2','Furniture',2,'{}')");
  await db.run("INSERT INTO employees (id, employee_code, full_name, data) VALUES ('E1','E001','Ravi Menon','{}')");
  const rows: Array<Record<string, unknown>> = [];
  const places = ['L3', 'L3', 'L2', 'L4'];
  for (let i = 0; i < n; i++) {
    const loc = places[i % 4]!;
    rows.push({
      id: `A${i}`, asset_code: `AST-${String(i).padStart(6, '0')}`, name: i % 3 === 0 ? 'Dell Latitude 7450' : i % 3 === 1 ? 'Lenovo ThinkPad T14' : 'Office chair',
      category_id: i % 3 === 2 ? 'C2' : 'C1', sub_category_id: null, location_id: loc, location_path: loc === 'L3' ? 'hq.f3.store' : loc === 'L2' ? 'hq.f3' : 'hq.f4',
      status: i % 5 === 0 ? 'in_store' : 'in_use', tag_state: i % 7 === 0 ? 'not_tagged' : 'tagged', current_epc: `E2${String(i).padStart(10, '0')}`, barcode_value: `BC${i}`, serial_number: `SN-${i}X`,
      condition: i % 4 === 0 ? 'damaged' : 'good', custodian_employee_id: i % 2 === 0 ? 'E1' : null,
      last_audited_at: i % 10 === 0 ? iso(0) : i % 10 === 1 ? iso(40) : null, last_seen_at: i % 6 === 0 ? iso(0) : i % 6 === 1 ? iso(10) : i % 6 === 2 ? iso(60) : null,
      last_seen_location_id: null, missing_since: i % 50 === 0 ? iso(12) : null, book_value: String(100 + i),
    });
  }
  await db.transaction(async (tx) => { for (let i = 0; i < rows.length; i += 1000) await applyPage(tx, 'assets', rows.slice(i, i + 1000)); });
}

describe('migration 2 on a database that already holds M3 data', () => {
  it('keeps the old rows, adds the columns, and makes assets download again', async () => {
    const { db, raw } = memoryDb(1);
    await db.run("INSERT INTO assets (id, asset_code, name, data) VALUES ('X','AST-1','Old row','{}')");
    await db.run("INSERT INTO sync_cursors (stream, branch_id, cursor, last_pulled_at) VALUES ('assets','B','abc',1), ('asset-tags','B','abc',1), ('locations','B','keep',1)");
    for (const stmt of MIGRATIONS[1]!) raw.exec(stmt);
    expect((await db.all("SELECT name FROM assets"))).toHaveLength(1);
    const cols = (await db.all<{ name: string }>('PRAGMA table_info(assets)')).map((c) => c.name);
    for (const c of ['tag_state', 'custodian_employee_id', 'sub_category_id', 'serial_number', 'condition', 'last_seen_at', 'location_path', 'search_text']) expect(cols).toContain(c);
    const left = (await db.all<{ stream: string }>('SELECT stream FROM sync_cursors')).map((r) => r.stream);
    expect(left).toEqual(['locations']);
    for (const t of ['asset_details', 'recent_assets', 'recent_searches', 'offline_locations']) await db.all(`SELECT * FROM ${t}`);
  });
});

describe('time boundaries use the company time zone', () => {
  it('starts "today" at local midnight, not UTC midnight', () => {
    expect(startOfDayIso('2026-12-07', 'Asia/Dubai')).toBe('2026-12-06T20:00:00.000Z');
    expect(startOfDayIso('2026-12-07', 'UTC')).toBe('2026-12-07T00:00:00.000Z');
    expect(startOfDayIso('2026-12-07', 'America/New_York')).toBe('2026-12-07T05:00:00.000Z');
    expect(startOfDayIso('2026-03-29', 'Europe/London')).toBe('2026-03-29T00:00:00.000Z');
    expect(startOfDayIso('2026-03-30', 'Europe/London')).toBe('2026-03-29T23:00:00.000Z');
  });
  it('knows Monday as the start of the week and the 1st as the start of the month', () => {
    expect(clock.startWeek).toBe('2026-12-06T20:00:00.000Z');
    expect(clock.startMonth).toBe('2026-11-30T20:00:00.000Z');
  });
});

describe('search text', () => {
  it('folds case, accents and spaces the same way for stored text and typed text', () => {
    expect(fold('  Café  Latté ')).toBe('cafe latte');
    expect(searchText({ asset_code: 'AST-1', name: 'Dell  Latitude', serial_number: 'SN-9', barcode_value: 'BC1', qr_value: null, current_epc: 'E200' })).toBe('ast-1 dell latitude sn-9 bc1 e200');
  });
});

describe('lists over a 20,000 asset handheld', () => {
  const big = (async () => { const m = memoryDb(); await seed(m.db, { n: 20_000 }); return m.db; })();

  it('counts everything and each scope exactly', async () => {
    const db = await big;
    expect(await countAssets(db, { kind: 'all' }, NO_FILTERS, clock)).toBe(20_000);
    const f4 = await countAssets(db, { kind: 'location', id: 'L4' }, NO_FILTERS, clock);
    expect(f4).toBe(5_000);
    // A parent location holds everything below it
    expect(await countAssets(db, { kind: 'location', id: 'L2' }, NO_FILTERS, clock)).toBe(15_000);
    expect(await countAssets(db, { kind: 'location', id: 'L1' }, NO_FILTERS, clock)).toBe(20_000);
    expect(await countAssets(db, { kind: 'category', id: 'C2' }, NO_FILTERS, clock)).toBe(6_666);
    expect(await countAssets(db, { kind: 'location', id: 'does-not-exist' }, NO_FILTERS, clock)).toBe(0);
    expect(await countAssets(db, { kind: 'ids', ids: [] }, NO_FILTERS, clock)).toBe(0);
    expect(await countAssets(db, { kind: 'ids', ids: ['A1', 'A2', 'nope'] }, NO_FILTERS, clock)).toBe(2);
  });

  it('filters by every facet and the counts add up', async () => {
    const db = await big;
    const n = (f: Partial<Filters>) => countAssets(db, { kind: 'all' }, { ...NO_FILTERS, ...f }, clock);
    const tagged = await n({ tag: ['tagged'] }); const not = await n({ tag: ['not_tagged'] });
    expect(tagged + not).toBe(20_000);
    expect(await n({ custodian: 'has' }) + await n({ custodian: 'pool' })).toBe(20_000);
    expect(await n({ status: ['in_store'] })).toBe(4_000);
    expect(await n({ status: ['in_store', 'in_use'] })).toBe(20_000);
    expect(await n({ condition: ['damaged'] })).toBe(5_000);
    expect(await n({ status: ['in_use'], tag: ['tagged'], custodian: 'has' })).toBeLessThan(await n({ status: ['in_use'] }));
    const seen = await n({ lastSeen: 'today' }) + (await n({ lastSeen: '7' }) - await n({ lastSeen: 'today' }));
    expect(seen).toBe(await n({ lastSeen: '7' }));
    expect(await n({ lastSeen: 'over30' })).toBeGreaterThan(0);
    expect(await n({ lastAudited: 'week' })).toBe(2_000);
    expect(await n({ lastAudited: 'month' })).toBe(2_000);
  });

  it('marks overdue by the location’s due date', async () => {
    const db = await big;
    const overdue = await countAssets(db, { kind: 'all' }, { ...NO_FILTERS, lastAudited: 'overdue' }, clock);
    expect(overdue).toBe(5_000); // only Floor 3 is past its due date (1 Dec) among the places that hold assets
  });

  it('pages without gaps or repeats and keeps the order stable', async () => {
    const db = await big;
    const seen = new Set<string>();
    for (let off = 0; off < 20_000; off += 2_500) {
      const page = await pageAssets(db, { kind: 'all' }, NO_FILTERS, clock, { sort: 'code', group: 'none', limit: 2_500, offset: off });
      for (const r of page) { expect(seen.has(r.id)).toBe(false); seen.add(r.id); }
    }
    expect(seen.size).toBe(20_000);
  });

  it('sorts by each key', async () => {
    const db = await big;
    const first = (sort: 'last_seen' | 'code' | 'name' | 'location' | 'value') => pageAssets(db, { kind: 'all' }, NO_FILTERS, clock, { sort, group: 'none', limit: 3, offset: 0 });
    expect((await first('code'))[0]!.asset_code).toBe('AST-000000');
    expect((await first('value'))[0]!.asset_code).toBe('AST-019999');
    expect((await first('name'))[0]!.name).toBe('Dell Latitude 7450');
    expect((await first('location'))[0]!.location_name).toBe('Floor 3');
    const seen = await first('last_seen');
    expect(seen[0]!.last_seen_at).not.toBeNull();
  });

  it('groups with the right counts, and rows come out grouped', async () => {
    const db = await big;
    const g = await groupCounts(db, { kind: 'all' }, NO_FILTERS, clock, 'location');
    expect(g.reduce((a, x) => a + x.n, 0)).toBe(20_000);
    expect(g.map((x) => x.grp)).toEqual(['Floor 3', 'Floor 4', 'IT Store']);
    const rows = await pageAssets(db, { kind: 'all' }, NO_FILTERS, clock, { sort: 'code', group: 'custodian', limit: 20_000, offset: 0 });
    const order = rows.map((r) => r.grp);
    const changes = order.filter((v, i) => i > 0 && v !== order[i - 1]).length;
    expect(changes).toBe(1);
    const none = await groupCounts(db, { kind: 'all' }, NO_FILTERS, clock, 'custodian');
    expect(none.map((x) => x.grp).sort()).toEqual(['No custodian', 'Ravi Menon']);
  });

  it('offers only values that exist', async () => {
    const db = await big;
    expect(await distinctValues(db, 'status', { kind: 'all' }, clock)).toEqual(['in_store', 'in_use']);
    expect(await distinctValues(db, 'condition', { kind: 'location', id: 'L3' }, clock)).toEqual(['damaged', 'good']);
    expect(await distinctValues(db, 'condition', { kind: 'location', id: 'L4' }, clock)).toEqual(['good']);
  });

  it('is fast enough on 20,000 rows', async () => {
    const db = await big;
    const t0 = performance.now();
    await countAssets(db, { kind: 'all' }, { ...NO_FILTERS, status: ['in_use'], tag: ['tagged'] }, clock);
    await pageAssets(db, { kind: 'all' }, NO_FILTERS, clock, { sort: 'last_seen', group: 'location', limit: 100, offset: 0 });
    await searchLocal(db, 'dell 74');
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe('local search', () => {
  it('finds by code, name words, serial, barcode, tag, custodian and an earlier tag', async () => {
    const { db } = memoryDb();
    await seed(db, { n: 400 });
    await db.run("INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES ('T1','A7','OLD-TAG-77','replaced','{}')");
    expect((await searchLocal(db, 'ast-000012'))[0]!.id).toBe('A12');
    expect((await searchLocal(db, 'AST-000012'))[0]!.rank).toBe(0);
    expect((await searchLocal(db, 'dell 74')).length).toBeGreaterThan(50);
    expect((await searchLocal(db, 'SN-15X')).map((r) => r.id)).toContain('A15');
    expect((await searchLocal(db, 'bc15'))[0]!.id).toBe('A15');
    expect((await searchLocal(db, 'e20000000015'))[0]!.id).toBe('A15');
    expect((await searchLocal(db, 'ravi menon')).length).toBeGreaterThan(0);
    const old = await searchLocal(db, 'old-tag-77');
    expect(old.map((r) => r.id)).toEqual(['A7']);
    expect(old[0]!.matched).toBe('matched an earlier tag');
  });
  it('treats % and _ as ordinary characters and never throws', async () => {
    const { db } = memoryDb();
    await seed(db, { n: 100 });
    await db.run("UPDATE assets SET name = '100% genuine_part', search_text = '100% genuine_part' WHERE id = 'A3'");
    expect((await searchLocal(db, '100%')).map((r) => r.id)).toEqual(['A3']);
    expect((await searchLocal(db, '_'))).toHaveLength(1);
    for (const bad of ['%', '\\', "a'b", '"', '   ', '', 'a'.repeat(300), '😀', 'a b c d e f g h i j']) await expect(searchLocal(db, bad)).resolves.toBeDefined();
  });
  it('ranks an exact code before a name that merely contains it, and caps the result', async () => {
    const { db } = memoryDb();
    await seed(db, { n: 400 });
    const r = await searchLocal(db, 'ast-000001');
    expect(r[0]!.asset_code).toBe('AST-000001');
    expect((await searchLocal(db, 'ast', 100)).length).toBe(100);
  });
  it('keeps recent searches and recent assets to their limits, newest first', async () => {
    const { db } = memoryDb();
    await seed(db, { n: 30 });
    for (let i = 0; i < 12; i++) await addRecentSearch(db, `query ${i}`, 1000 + i);
    await addRecentSearch(db, '  ', 5000);
    expect(await recentSearches(db)).toEqual(['query 11', 'query 10', 'query 9', 'query 8', 'query 7', 'query 6', 'query 5', 'query 4']);
    for (let i = 0; i < 14; i++) await addRecentAsset(db, `A${i}`, 1000 + i);
    await addRecentAsset(db, 'A3', 9000);
    const r = await recentAssets(db);
    expect(r).toHaveLength(10);
    expect(r[0]!.id).toBe('A3');
  });
});

describe('status chips', () => {
  const base = { today: '2026-12-07', timeZone: 'Asia/Dubai', nowMs: NOW };
  const row = { last_audited_at: null, last_seen_at: null, missing_since: null, location_id: 'L3', last_seen_location_id: null };
  it('follows one order: missing, found today, misplaced, not yet today, last seen', () => {
    expect(assetBadge({ ...row, missing_since: iso(12) }, base)).toEqual({ label: 'Missing 12 days', tone: 'bad' });
    expect(assetBadge({ ...row, missing_since: iso(0) }, base)!.label).toBe('Missing since today');
    expect(assetBadge({ ...row, last_audited_at: '2026-12-07T08:00:00Z' }, base)).toEqual({ label: 'Found today', tone: 'good' });
    // 21:00 UTC on the 6th is already the 7th in Dubai
    expect(assetBadge({ ...row, last_audited_at: '2026-12-06T21:00:00Z' }, base)!.label).toBe('Found today');
    expect(assetBadge({ ...row, last_audited_at: '2026-12-06T19:00:00Z' }, base)!.label).toBe('Audited 1 day ago');
    const away = { ...row, last_seen_location_id: 'L2', last_seen_at: iso(1), last_audited_at: iso(5) };
    expect(assetBadge(away, base)!.label).toBe('Misplaced');
    expect(assetBadge(away, { ...base, hereId: 'L2' })!.label).toBe('Misplaced here');
    expect(assetBadge({ ...away, last_seen_at: iso(9) }, base)!.label).not.toMatch(/Misplaced/);
    expect(assetBadge(row, { ...base, auditingLocationIds: new Set(['L3']) })!.label).toBe('Not yet today');
    expect(assetBadge({ ...row, last_seen_at: iso(2) }, base)!.label).toBe('Seen 2 days ago');
    expect(assetBadge({ ...row, last_seen_at: iso(1) }, base)!.label).toBe('Seen 1 day ago');
    expect(assetBadge(row, base)).toBeNull();
  });
  it('never breaks on bad data', () => {
    expect(assetBadge({ ...row, missing_since: 'garbage', last_seen_at: 'garbage' }, base)).toBeNull();
    expect(assetBadge({ last_audited_at: null, last_seen_at: null, missing_since: null, location_id: null, last_seen_location_id: null }, base)).toBeNull();
  });
  it('labels tags from the tag state', () => {
    expect(tagLabel({ tag_state: 'tagged' }).label).toBe('RFID');
    expect(tagLabel({ tag_state: 'verified' }).label).toBe('RFID');
    expect(tagLabel({ tag_state: 'printed' }).label).toBe('Label printed');
    expect(tagLabel({ tag_state: null }).label).toBe('Not tagged');
  });
});

describe('location tree', () => {
  const locs: LocationRow[] = [
    { id: 'L1', parent_id: null, path: 'hq', name: 'Dubai HQ', expected_asset_count: 0, next_audit_due: null, last_audited_at: null },
    { id: 'L2', parent_id: 'L1', path: 'hq.f3', name: 'Floor 3', expected_asset_count: 10, next_audit_due: '2026-12-01', last_audited_at: iso(10) },
    { id: 'L3', parent_id: 'L2', path: 'hq.f3.store', name: 'IT Store', expected_asset_count: 30, next_audit_due: '2026-12-20', last_audited_at: iso(1) },
    { id: 'L4', parent_id: 'L1', path: 'hq.f4', name: 'Floor 4', expected_asset_count: 20, next_audit_due: null, last_audited_at: null },
  ];
  it('adds counts up from the places below when the server has no answer', () => {
    const [hq] = buildTree(locs, null, '2026-12-07');
    expect(hq!.assets).toBe(60);
    expect(findNode([hq!], 'L2')!.assets).toBe(40);
    expect(findNode([hq!], 'L2')!.directAssets).toBe(10);
    // Only IT Store (30 of 60) is audited and not overdue; Floor 3 is overdue; Floor 4 never audited
    expect(hq!.coveragePct).toBe(50);
    expect(findNode([hq!], 'L4')!.coveragePct).toBe(0);
  });
  it('trusts the server counts, which already include everything below', () => {
    const stats = [
      { id: 'L1', assets: 100, tagged: 80, downloaded: false, kept_by_task: false, last_audited_at: null, next_audit_due: null },
      { id: 'L2', assets: 70, tagged: 50, downloaded: true, kept_by_task: true, last_audited_at: iso(10), next_audit_due: '2026-12-01' },
      { id: 'L3', assets: 60, tagged: 40, downloaded: true, kept_by_task: true, last_audited_at: iso(1), next_audit_due: '2026-12-20' },
      { id: 'L4', assets: 30, tagged: 30, downloaded: false, kept_by_task: false, last_audited_at: null, next_audit_due: null },
    ];
    const [hq] = buildTree(locs, stats, '2026-12-07');
    expect(hq!.assets).toBe(100);
    expect(findNode([hq!], 'L2')!.directAssets).toBe(10);
    expect(findNode([hq!], 'L3')!.keptByTask).toBe(true);
    expect(hq!.coveragePct).toBe(60);
  });
  it('survives a location without a path, a missing parent and a cycle-looking parent', () => {
    const odd: LocationRow[] = [
      { id: 'X1', parent_id: 'GONE', path: 'a.b', name: null, expected_asset_count: null, next_audit_due: null, last_audited_at: null },
      { id: 'X2', parent_id: 'X2', path: 'c', name: '  ', expected_asset_count: 5, next_audit_due: null, last_audited_at: null },
      { id: 'X3', parent_id: null, path: null, name: 'No path', expected_asset_count: 1, next_audit_due: null, last_audited_at: null },
    ];
    const t = buildTree(odd, null, '2026-12-07');
    expect(t.map((n) => n.id).sort()).toEqual(['X1', 'X2']);
    expect(t.find((n) => n.id === 'X1')!.name).toBe('Unnamed location');
  });
  it('gives the trail of parents for the breadcrumb', () => {
    const tree = buildTree(locs, null, '2026-12-07');
    expect(ancestors(tree, 'L3').map((n) => n.name)).toEqual(['Dubai HQ', 'Floor 3']);
    expect(ancestors(tree, 'nope')).toEqual([]);
  });
});
