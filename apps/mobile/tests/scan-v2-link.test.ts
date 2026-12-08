import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import {
  checkBeforeLink,
  executeTagLinkV2,
  searchAssetsForLink,
  undoTagLinkV2,
} from '../src/scan-v2/linkChecks';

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

describe('Scan v2 Link Checks & SV-06 mutations (S6)', () => {
  async function seed(db: Db) {
    await db.run(`INSERT INTO locations (id, parent_id, path, name, data) VALUES ('bay1', NULL, 'b1.bay1', 'Bay 1', '{}')`);
    await db.run(`INSERT INTO location_counts (location_id, total, tagged, not_tagged, updated_at) VALUES ('bay1', 2, 1, 1, 0)`);
    await db.run(`INSERT INTO assets (id, asset_code, name, location_id, location_path, status, tag_state, current_epc, data) VALUES ('a1', 'AST-001', 'HP LaserJet', 'bay1', 'b1.bay1', 'active', 'tagged', 'EPC-TAKEN', '{}')`);
    await db.run(`INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES ('t1', 'a1', 'EPC-TAKEN', 'active', '{}')`);
    await db.run(`INSERT INTO asset_tags (id, asset_id, epc, state, replace_reason, data) VALUES ('t-old', 'a1', 'EPC-OLD', 'replaced', 'damaged', '{}')`);
    await db.run(`INSERT INTO assets (id, asset_code, name, location_id, location_path, status, tag_state, current_epc, data) VALUES ('a2', 'AST-002', 'HP ProBook', 'bay1', 'b1.bay1', 'active', 'not_tagged', NULL, '{}')`);
  }

  it('enforces every pre-link check (ok, already_same, blocked_on_other, asset_has_tag, old_replaced_tag)', async () => {
    const db = memoryDb();
    await seed(db);

    expect(await checkBeforeLink(db, { assetId: 'a2', epc: 'EPC-FRESH' })).toEqual({ status: 'ok', epc: 'EPC-FRESH' });
    expect(await checkBeforeLink(db, { assetId: 'a1', epc: 'EPC-TAKEN' })).toEqual({ status: 'already_same', epc: 'EPC-TAKEN' });
    expect(await checkBeforeLink(db, { assetId: 'a2', epc: 'EPC-TAKEN' })).toMatchObject({
      status: 'blocked_on_other',
      otherAssetId: 'a1',
      otherAssetName: 'HP LaserJet',
    });
    expect(await checkBeforeLink(db, { assetId: 'a1', epc: 'EPC-FRESH' })).toEqual({
      status: 'asset_has_tag',
      epc: 'EPC-FRESH',
      currentEpc: 'EPC-TAKEN',
    });
    expect(await checkBeforeLink(db, { assetId: 'a2', epc: 'EPC-OLD' })).toMatchObject({
      status: 'old_replaced_tag',
      prevAssetName: 'HP LaserJet',
    });
  });

  it('executes fresh link, replace with reason, move tag, and undo cleanly with outbox + location_counts', async () => {
    const db = memoryDb();
    await seed(db);

    // 1. Fresh link on a2
    const { clientId } = await executeTagLinkV2(db, { assetId: 'a2', epc: 'EPC-NEW1', method: 'label_code_scan', source: 'label_code', labelCode: 'QR-NEW1' });
    const cAfterLink = (await db.all<{ tagged: number; not_tagged: number }>(`SELECT tagged, not_tagged FROM location_counts WHERE location_id = 'bay1'`))[0]!;
    expect(cAfterLink).toEqual({ tagged: 2, not_tagged: 0 });

    // 2. Undo fresh link on a2
    await undoTagLinkV2(db, { tagLinkClientId: clientId, assetId: 'a2', epc: 'EPC-NEW1' });
    const a2AfterUndo = (await db.all<{ tag_state: string; current_epc: string | null }>(`SELECT tag_state, current_epc FROM assets WHERE id = 'a2'`))[0]!;
    expect(a2AfterUndo).toEqual({ tag_state: 'not_tagged', current_epc: null });

    // 3. Replace tag on a1 with reason 'damaged'
    await executeTagLinkV2(db, { assetId: 'a1', epc: 'EPC-REPL2', replaceReason: 'damaged' });
    const oldT1 = (await db.all<{ state: string; replace_reason: string }>(`SELECT state, replace_reason FROM asset_tags WHERE epc = 'EPC-TAKEN'`))[0]!;
    expect(oldT1).toEqual({ state: 'replaced', replace_reason: 'damaged' });

    // 4. Move EPC-REPL2 from a1 -> a2
    await executeTagLinkV2(db, { assetId: 'a2', epc: 'EPC-REPL2', moveFromAssetId: 'a1' });
    const a1Now = (await db.all<{ tag_state: string }>(`SELECT tag_state FROM assets WHERE id = 'a1'`))[0]!;
    const a2Now = (await db.all<{ tag_state: string; current_epc: string }>(`SELECT tag_state, current_epc FROM assets WHERE id = 'a2'`))[0]!;
    expect(a1Now.tag_state).toBe('not_tagged');
    expect(a2Now).toEqual({ tag_state: 'tagged', current_epc: 'EPC-REPL2' });

    // Outbox has all 4 kinds
    const kinds = (await db.all<{ kind: string }>(`SELECT kind FROM outbox ORDER BY rowid`)).map((r) => r.kind);
    expect(kinds).toEqual(['tag_link', 'tag_link_undo', 'tag_replace', 'tag_move']);
  });

  it('searchAssetsForLink lists untagged first, then tagged', async () => {
    const db = memoryDb();
    await seed(db);
    const res = await searchAssetsForLink(db, { locationPath: 'b1.bay1' });
    expect(res.untagged.map((a) => a.id)).toEqual(['a2']);
    expect(res.tagged.map((a) => a.id)).toEqual(['a1']);
  });
});
