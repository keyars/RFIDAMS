import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import { AuditSession } from '../src/scan/audit';
import { sqlLookup } from '../src/scan/lookup';
import { cleanEpc } from '../src/scan/epc';
import type { Lookup, TagInfo } from '../src/scan/types';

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

/** Places: hq > f3 (audited) > store; f4 elsewhere. Assets 0-9 live in the store, 10-12 on floor 4, 13 is lost in the store, 14 is untagged, 15 is disposed. */
async function seed(db: Db, extra = 0) {
  const loc = (id: string, path: string, name: string, tag?: string) => db.run('INSERT INTO locations (id, parent_id, path, name, data) VALUES (?,?,?,?,?)', [id, null, path, name, JSON.stringify(tag ? { location_tag_epc: tag } : {})]);
  await loc('L1', 'hq', 'HQ'); await loc('L2', 'hq.f3', 'Floor 3', 'E2AAAAAAAA01'); await loc('L3', 'hq.f3.store', 'Store', 'E2AAAAAAAA02'); await loc('L4', 'hq.f4', 'Floor 4', 'E2AAAAAAAA03');
  const asset = async (i: number, place: string, path: string, status = 'in_use', tag = true) => {
    await db.run('INSERT INTO assets (id, asset_code, name, location_id, location_path, status, current_epc, data) VALUES (?,?,?,?,?,?,?,?)', [`A${i}`, `AST-${i}`, `Asset ${i}`, place, path, status, tag ? epc(i) : null, '{}']);
    if (tag) await db.run("INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES (?,?,?,?,'{}')", [`T${i}`, `A${i}`, epc(i), 'active']);
  };
  for (let i = 0; i < 10; i++) await asset(i, 'L3', 'hq.f3.store');
  for (let i = 10; i < 13; i++) await asset(i, 'L4', 'hq.f4');
  await asset(13, 'L3', 'hq.f3.store', 'missing');
  await db.run("INSERT INTO missing_cases (id, asset_id, status, data) VALUES ('M13','A13','missing','{}')");
  await asset(14, 'L3', 'hq.f3.store', 'in_use', false);
  await asset(15, 'L3', 'hq.f3.store', 'disposed');
  await db.transaction(async (tx) => { for (let i = 0; i < extra; i++) await asset(100 + i, 'L3', 'hq.f3.store'); });
}
const start = async (db: Db, id = 'S1') => AuditSession.start(db, { id, locationId: 'L3', locationPath: 'hq.f3.store', locationName: 'Store', now: T0 });
const batch = async (s: AuditSession, db: Db, epcs: Array<string | { epc: string; rssi?: number; count?: number }>, at = T0 + 1000) => {
  const lk = await sqlLookup(db);
  return s.ingest(epcs.map((e) => (typeof e === 'string' ? { epc: e } : e)), lk, at);
};

describe('audit engine: recognising tags', () => {
  it('freezes what is expected in the place: its own assets and below, not disposed, and counts the untagged', async () => {
    const db = await seed0();
    const s = await start(db);
    expect(s.counts().expected).toBe(12); // 0-9, the lost one, the untagged one; not 10-12 (floor 4) and not 15 (disposed)
    expect(s.counts().missing).toBe(12);
    expect(s.counts().pct).toBe(0);
  });

  it('classifies in the documented order', async () => {
    const db = await seed0();
    const s = await start(db);
    const r = await batch(s, db, [epc(1), epc(11), epc(13), 'E2FFFFFFFFFF', 'E2AAAAAAAA02', 'E2AAAAAAAA03']);
    const cls = Object.fromEntries(r.fresh.map((f) => [f.epc, f.cls]));
    expect(cls[epc(1)]).toBe('found');
    expect(cls[epc(11)]).toBe('misplaced');
    expect(cls[epc(13)]).toBe('found_from_lost');
    expect(cls['E2FFFFFFFFFF']).toBe('unknown');
    expect(cls['E2AAAAAAAA02']).toBe('location_tag');
    expect(s.placeConfirmed).toBe(true);
    const c = s.counts();
    expect(c).toMatchObject({ found: 1, misplaced: 1, foundFromLost: 1, unknown: 1, tagsRead: 6 });
    // the lost asset leaves the missing list, the misplaced one was never in it
    expect(c.missing).toBe(12 - 2);
    expect(c.pct).toBe(Math.round(10000 * 2 / 12) / 100);
  });

  it('a location tag of another place does not confirm this place and is never counted as an asset', async () => {
    const db = await seed0();
    const s = await start(db);
    await batch(s, db, ['E2AAAAAAAA03']);
    expect(s.placeConfirmed).toBe(false);
    expect(s.counts()).toMatchObject({ found: 0, unknown: 0, misplaced: 0, tagsRead: 1 });
  });

  it('counts a tag once however often it comes back, keeps the strongest signal, and tells the screen only the first time', async () => {
    const db = await seed0();
    const s = await start(db);
    const a = await batch(s, db, [{ epc: epc(2), rssi: -70, count: 3 }, { epc: epc(2).toLowerCase(), rssi: -55 }]);
    expect(a.fresh).toHaveLength(1);
    const b = await batch(s, db, [{ epc: ` ${epc(2).slice(0, 6)} ${epc(2).slice(6)} `, rssi: -80, count: 2 }]);
    expect(b.fresh).toHaveLength(0);
    expect(b.repeats).toBe(1);
    const row = s.list('found')[0]!;
    expect(row.reads).toBe(3 + 1 + 2);
    expect(row.rssi).toBe(-55);
    expect(s.counts().found).toBe(1);
    expect(s.counts().totalReads).toBe(6);
  });

  it('drops tag numbers the server would refuse, without failing the batch', async () => {
    const db = await seed0();
    const s = await start(db);
    const r = await batch(s, db, ['', 'XYZ', '12', 'E2' + 'F'.repeat(70), epc(3), { epc: null as unknown as string }]);
    expect(r.rejected).toBe(5);
    expect(r.fresh.map((f) => f.epc)).toEqual([epc(3)]);
    expect(cleanEpc('e2 80 11')).toBeNull();
    expect(cleanEpc('e2 80 11 60')).toBe('E2801160');
  });

  it('with nothing expected the percentage is 0, not NaN', async () => {
    const db = memoryDb();
    await db.run("INSERT INTO locations (id, path, name, data) VALUES ('L9','x','Empty','{}')");
    const s = await AuditSession.start(db, { id: 'E', locationId: 'L9', locationPath: 'x', locationName: 'Empty', now: T0 });
    await batch(s, db, [epc(5)]);
    expect(s.counts()).toMatchObject({ expected: 0, pct: 0, unknown: 1, missing: 0 });
  });

  it('everything found gives 100, never more', async () => {
    const db = await seed0();
    const s = await start(db);
    await batch(s, db, [...Array(10).keys()].map(epc).concat([epc(13)]));
    const c = s.counts();
    expect(c.found).toBe(10);
    expect(c.missing).toBe(1); // the untagged asset can never be read
    expect(c.pct).toBeLessThanOrEqual(100);
  });
});

describe('audit engine: time, pause and finish', () => {
  it('measures reading time without the paused time', async () => {
    const db = await seed0();
    const s = await start(db);
    await s.pause(T0 + 10_000);
    expect(s.elapsedMs(T0 + 60_000)).toBe(10_000);
    await s.resumeScanning(T0 + 70_000);
    expect(s.elapsedMs(T0 + 75_000)).toBe(15_000);
    await s.finish(T0 + 80_000);
    expect(s.elapsedMs(T0 + 999_999)).toBe(20_000);
  });

  it('ignores tags that arrive while paused or after finishing', async () => {
    const db = await seed0();
    const s = await start(db);
    await s.pause(T0 + 1);
    await batch(s, db, [epc(1)]);
    expect(s.counts().tagsRead).toBe(0);
    await s.resumeScanning(T0 + 2);
    await batch(s, db, [epc(1)]);
    await s.finish(T0 + 3);
    await batch(s, db, [epc(2)]);
    expect(s.counts().tagsRead).toBe(1);
    expect(s.status).toBe('on_hold');
  });

  it('marks an expected asset found by its barcode, even on the report, keeps the code, and sends it with the reads', async () => {
    const db = await seed0();
    const s = await start(db);
    await s.finish(T0 + 5);
    const lk = await sqlLookup(db);
    expect(await s.markFoundByCode('A3', ' QR-3 ', lk, T0 + 10)).toBe('ok');
    expect(s.counts().found).toBe(1);
    expect(s.reads().find((r) => r.epc === epc(3))?.barcode).toBe('QR-3');
    expect(await s.markFoundByCode('A3', 'QR-3', lk, T0 + 11)).toBe('already');
    expect(await s.markFoundByCode('A14', 'QR-14', lk, T0 + 12)).toBe('no-tag');
    expect(await s.markFoundByCode('A11', 'QR-11', lk, T0 + 13)).toBe('not-expected');
    // saved: a session rebuilt from the rows has the same found item and code
    const again = await AuditSession.resume(db, 'S1');
    expect(again?.reads().find((r) => r.epc === epc(3))?.barcode).toBe('QR-3');
    expect(again?.counts().found).toBe(1);
  });

  it('says "complete" only after a tag has been read and the idle time has passed', async () => {
    const db = await seed0();
    const s = await start(db);
    expect(s.isIdleComplete(T0 + 999_999, 30)).toBe(false);
    await batch(s, db, [epc(1)], T0 + 5_000);
    expect(s.idleSeconds(T0 + 20_000)).toBe(15);
    expect(s.isIdleComplete(T0 + 20_000, 30)).toBe(false);
    expect(s.isIdleComplete(T0 + 36_000, 30)).toBe(true);
    expect(s.isIdleComplete(T0 + 36_000, 0)).toBe(false);
    await batch(s, db, [epc(1)], T0 + 40_000); // only a repeat: the clock does not restart
    expect(s.isIdleComplete(T0 + 40_000, 30)).toBe(true);
    await batch(s, db, [epc(2)], T0 + 41_000);
    expect(s.isIdleComplete(T0 + 42_000, 30)).toBe(false);
  });
});

describe('audit engine: saved as it goes', () => {
  it('a new session object built from the saved rows has the same numbers, lists and decisions', async () => {
    const db = await seed0();
    const s = await start(db);
    await batch(s, db, [epc(1), epc(2), epc(11), 'E2FFFFFFFFFF', epc(13), 'E2AAAAAAAA02']);
    await s.decide('A11', 'flagged_to_return');
    await s.decide('A0', 'confirmed_missing');
    await s.setNote('shelf 4 was locked');
    await s.pause(T0 + 9_000);
    const back = (await AuditSession.resume(db, 'S1'))!;
    expect(back.counts()).toEqual(s.counts());
    expect(back.status).toBe('paused');
    expect(back.note).toBe('shelf 4 was locked');
    expect(back.placeConfirmed).toBe(true);
    expect(back.elapsedMs(T0 + 99_999)).toBe(9_000);
    for (const k of ['found', 'missing', 'unknown', 'misplaced', 'found_from_lost'] as const) expect(back.list(k).map((x) => [x.key, x.decided, x.reads])).toEqual(s.list(k).map((x) => [x.key, x.decided, x.reads]));
    expect(await AuditSession.openOne(db)).toBe('S1');
    await back.finish(T0 + 10_000);
    expect(await AuditSession.openOne(db)).toBeNull();
  });

  it('a batch is all-or-nothing: a failure while saving leaves the saved rows as they were', async () => {
    const db = await seed0();
    const s = await start(db);
    await batch(s, db, [epc(1)]);
    const broken: Db = { ...db, transaction: async () => { throw new Error('disk full'); } };
    const s2 = (await AuditSession.resume(db, 'S1'))!;
    (s2 as unknown as { db: Db }).db = broken;
    await expect(batch(s2, db, [epc(2)])).rejects.toThrow('disk full');
    expect((await AuditSession.resume(db, 'S1'))!.counts().tagsRead).toBe(1);
  });

  it('there is no open session to continue when none exists', async () => {
    expect(await AuditSession.openOne(memoryDb())).toBeNull();
    expect(await AuditSession.resume(memoryDb(), 'nope')).toBeNull();
  });
});

describe('audit engine: decisions', () => {
  async function ready() {
    const db = await seed0();
    const s = await start(db);
    await batch(s, db, [epc(1), epc(11), 'E2FFFFFFFFFF', epc(13)]);
    await s.finish(T0 + 5000);
    return { db, s };
  }

  it('counts what still needs a decision, and lets the person submit only when it is zero and they ticked the box', async () => {
    const { s } = await ready();
    // missing: 12 expected - found 1 - lost 1 = 10; unknown 1; misplaced 1; from lost 1
    expect(s.counts().pending).toBe(10 + 1 + 1 + 1);
    expect(s.canSubmit(true)).toBe(false);
    expect(await s.decideAll('missing', 'confirmed_missing')).toBe(10);
    expect(await s.decide('E2FFFFFFFFFF', 'ignored')).toBeNull();
    expect(await s.decide('A11', 'department_changed', { locationId: 'L3' })).toBeNull();
    expect(s.canSubmit(true)).toBe(false);
    expect(await s.decide('A13', 'marked_found')).toBeNull();
    expect(s.counts().pending).toBe(0);
    expect(s.canSubmit(false)).toBe(false);
    expect(s.canSubmit(true)).toBe(true);
  });

  it('refuses an action that does not fit the item, and a decision without what it needs', async () => {
    const { s } = await ready();
    expect(await s.decide('A1', 'ignored')).toMatch(/does not need/);
    expect(await s.decide('nobody', 'ignored')).toMatch(/does not need/);
    expect(await s.decide('A11', 'marked_found')).toMatch(/does not fit/);
    expect(await s.decide('E2FFFFFFFFFF', 'confirmed_missing')).toMatch(/does not fit/);
    expect(await s.decide('E2FFFFFFFFFF', 'linked_existing_asset')).toMatch(/Choose the asset/);
    expect(await s.decide('E2FFFFFFFFFF', 'created_new_asset', { newAsset: { name: ' ', categoryId: 'C1', locationId: 'L3' } })).toMatch(/name and category/);
    expect(await s.decide('A11', 'department_changed')).toMatch(/Choose the new department/);
    expect(s.counts().pending).toBe(13);
  });

  it('keeps what a link or a new asset needs, and can take a decision back', async () => {
    const { s, db } = await ready();
    expect(await s.decide('E2FFFFFFFFFF', 'linked_existing_asset', { linkedAssetId: 'A14' })).toBeNull();
    expect(s.decisionFor('E2FFFFFFFFFF')).toMatchObject({ action: 'linked_existing_asset', linkedAssetId: 'A14' });
    expect(s.counts().pending).toBe(12);
    await s.undo('E2FFFFFFFFFF');
    expect(s.counts().pending).toBe(13);
    expect(await s.decide('E2FFFFFFFFFF', 'created_new_asset', { newAsset: { name: 'Projector', categoryId: 'C1', locationId: 'L3' } })).toBeNull();
    const back = (await AuditSession.resume(db, 'S1'))!;
    expect(back.decisionFor('E2FFFFFFFFFF')?.newAsset).toEqual({ name: 'Projector', categoryId: 'C1', locationId: 'L3' });
    // "all" never links or creates, and never touches something already decided
    expect(await s.decideAll('unknown', 'created_new_asset')).toBe(0);
    expect(await s.decideAll('unknown', 'ignored')).toBe(0);
  });

  it('can go back to scanning from the report', async () => {
    const { s } = await ready();
    await s.reopen(T0 + 6000);
    expect(s.status).toBe('paused');
    await s.resumeScanning(T0 + 7000);
    await batch(s, (s as unknown as { db: Db }).db, [epc(2)], T0 + 8000);
    expect(s.counts().found).toBe(2);
  });
});

describe('audit engine: big audits', () => {
  it('handles 20,000 expected assets and bursts of 400 tags with heavy repeats', async () => {
    const db = await seed0(20_000);
    const t0 = Date.now();
    const s = await start(db);
    const startedIn = Date.now() - t0;
    expect(s.counts().expected).toBe(20_012);
    const lk = await sqlLookup(db);
    let worst = 0;
    for (let b = 0; b < 50; b++) {
      const reads = Array.from({ length: 400 }, (_, i) => ({ epc: epc(100 + ((b * 200 + i) % 20_000)), rssi: -60 - (i % 20) }));
      const t = Date.now();
      await s.ingest(reads, lk, T0 + b * 100);
      worst = Math.max(worst, Date.now() - t);
    }
    const c = s.counts();
    expect(c.found).toBe(10_200); // batch b covers b*200 .. b*200+399, so 0 .. 10,199 are seen
    expect(c.totalReads).toBe(50 * 400);
    expect(c.missing).toBe(20_012 - 10_200);
    const fin = Date.now();
    await s.finish(T0 + 99_999);
    expect(s.list('missing')).toHaveLength(c.missing);
    const back = await AuditSession.resume(db, 'S1');
    expect(back!.counts()).toEqual(s.counts());
    console.log(`20k audit: start ${startedIn} ms, worst batch ${worst} ms, finish+list ${Date.now() - fin} ms`);
    expect(worst).toBeLessThan(500);
  }, 120_000);
});

async function seed0(extra = 0) { const db = memoryDb(); await seed(db, extra); return db; }
void ({} as Lookup & TagInfo);

describe('audit engine: starting, continuing and recovering', () => {
  it('a new audit waits for Start and counts no time until then', async () => {
    const { beginAudit } = await import('../src/scan/begin');
    const db = await seed0();
    const r = await beginAudit(db, { locationId: 'L3', now: T0 });
    if ('error' in r) throw new Error(r.error);
    expect(r.resumed).toBe(false);
    const s = (await AuditSession.resume(db, r.id))!;
    expect(s.isFresh).toBe(true);
    expect(s.elapsedMs(T0 + 99_999)).toBe(0);
    expect(s.counts().expected).toBe(12);
    await s.resumeScanning(T0 + 10_000);
    expect(s.isFresh).toBe(false);
  });

  it('continues the open audit of the same place instead of starting a second', async () => {
    const { beginAudit } = await import('../src/scan/begin');
    const db = await seed0();
    const a = await beginAudit(db, { locationId: 'L3', now: T0 });
    const b = await beginAudit(db, { locationId: 'L3', now: T0 + 5 });
    if ('error' in a || 'error' in b) throw new Error('unexpected');
    expect(b).toEqual({ id: a.id, resumed: true });
    expect((await db.all('SELECT id FROM scan_sessions')).length).toBe(1);
  });

  it('stops counting time at the last tag when the app was closed while reading', async () => {
    const db = await seed0();
    const s = await start(db);
    await batch(s, db, [epc(1)], T0 + 20_000);
    // the app dies here: the saved row still says "scanning" and the clock kept running for an hour
    const back = (await AuditSession.recover(db, 'S1'))!;
    expect(back.status).toBe('paused');
    expect(back.elapsedMs(T0 + 3_600_000)).toBe(20_000);
    expect(back.counts().found).toBe(1);
  });

  it('refuses a place that is not on this handheld', async () => {
    const { beginAudit } = await import('../src/scan/begin');
    expect(await beginAudit(memoryDb(), { locationId: 'nope' })).toEqual({ error: 'This place is not on this handheld. Sync, then try again.' });
  });
});
