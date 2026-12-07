import * as SQLite from 'expo-sqlite';
import { MIGRATIONS } from '../data/db/schema';
import { setPreviewDb, wrap } from '../data/db/open';
import type { Db } from '../data/db/types';
import { searchText } from '../inventory/text';
import { AuditSession } from './audit';
import { sqlLookup } from './lookup';
import { usePreview } from './previewStore';

/**
 * DEVELOPMENT ONLY. Builds a throwaway database holding one complete example audit, so the audit and report screens can be checked
 * on a phone without a scanner. It is separate from the real database, never written to disk, and gone when the preview is closed.
 * The numbers follow the designs: 980 expected, 30 missing, 10 unknown tags, 5 misplaced, 8 found from lost.
 */
export type ExampleStage = 'scanning' | 'finished';
export const EXAMPLE_SESSION = 'EXAMPLE-AUDIT';

const NAMES = ['Dell Latitude 7450', 'HP EliteBook 840', 'Lenovo ThinkPad T14', 'Dell P2423 monitor', 'HP LaserJet M404', 'Jabra Evolve2 headset', 'APC UPS 1500', 'Cisco IP phone 8841', 'Logitech MX Keys', 'Epson projector'];
const epc = (n: number) => `E280116000${String(n).padStart(6, '0')}${(n * 2654435761 % 65536).toString(16).toUpperCase().padStart(4, '0')}`;

export async function openExample(stage: ExampleStage, opts: { expected?: number } = {}): Promise<string> {
  if (!__DEV__) throw new Error('The example audit is only for development builds.');
  const raw = await SQLite.openDatabaseAsync(':memory:');
  const db = wrap(raw);
  for (const m of MIGRATIONS) for (const s of m) await db.run(s);
  const expected = opts.expected ?? 980;
  const missing = Math.min(30, Math.floor(expected * 0.03)), lost = Math.min(8, Math.floor(expected / 100)), found = expected - missing - lost;
  await seed(db, { expected, missing, lost, found });
  const s = await AuditSession.start(db, { id: EXAMPLE_SESSION, locationId: 'ST', locationPath: 'f3.st', locationName: 'Floor 3 · IT Store', power: 24, readMode: 'continuous', now: Date.now() - 128_000 });
  const lk = await sqlLookup(db);
  const base = Date.now() - 128_000;
  const reads: Array<{ epc: string; rssi: number }> = [];
  for (let i = 0; i < found; i++) reads.push({ epc: epc(i), rssi: -45 - (i % 30) });
  for (let i = 0; i < lost; i++) reads.push({ epc: epc(2000 + i), rssi: -52 });
  for (let i = 0; i < 5; i++) reads.push({ epc: epc(3000 + i), rssi: -58 });
  for (let i = 0; i < 10; i++) reads.push({ epc: `E28011600000${String(9000 + i)}${(i * 977 % 65536).toString(16).toUpperCase().padStart(4, '0')}`, rssi: -66 });
  for (let i = 0; i < reads.length; i += 100) await s.ingest(reads.slice(i, i + 100), lk, base + (i / reads.length) * 120_000);
  if (stage === 'finished') await s.finish(Date.now() - 1000); else await s.pause(Date.now() - 1000);
  setPreviewDb(db);
  usePreview.getState().set(true);
  return EXAMPLE_SESSION;
}

export function closeExample() { setPreviewDb(null); usePreview.getState().set(false); }

async function seed(db: Db, n: { expected: number; missing: number; lost: number; found: number }) {
  const loc = (id: string, parent: string | null, path: string, name: string, tag?: string) => db.run('INSERT INTO locations (id, parent_id, path, name, data) VALUES (?,?,?,?,?)', [id, parent, path, name, JSON.stringify(tag ? { location_tag_epc: tag } : {})]);
  await loc('F3', null, 'f3', 'Floor 3'); await loc('ST', 'F3', 'f3.st', 'Floor 3 · IT Store', 'E2AAAAAAAA02'); await loc('R4', 'F3', 'f3.r4', 'Floor 3 · Room 304'); await loc('R9', 'F3', 'f3.r9', 'Floor 3 · Room 309'); await loc('F2', null, 'f2', 'Floor 2 · Room 204');
  await db.run("INSERT INTO categories (id, name, sort_order, data) VALUES ('C1','Laptops',1,'{}'),('C2','Monitors',2,'{}'),('C3','Furniture',3,'{}')");
  await db.transaction(async (tx) => {
    const add = async (i: number, place: string, path: string, o: { tagged?: boolean; status?: string; seen?: string | null; name?: string } = {}) => {
      const tagged = o.tagged !== false;
      const name = o.name ?? `${NAMES[i % NAMES.length]}`;
      await tx.run('INSERT INTO assets (id, asset_code, name, category_id, location_id, location_path, status, current_epc, tag_state, last_seen_at, search_text, data) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', [`A${i}`, `AST-${String(1000 + i).padStart(6, '0')}`, name, `C${(i % 3) + 1}`, place, path, o.status ?? 'in_use', tagged ? epc(i) : null, tagged ? 'tagged' : 'not_tagged', o.seen ?? '2026-11-24T10:00:00Z', searchText({ asset_code: `AST-${1000 + i}`, name }), '{}']);
      if (tagged) await tx.run("INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES (?,?,?,'active','{}')", [`T${i}`, `A${i}`, epc(i)]);
    };
    for (let i = 0; i < n.found; i++) await add(i, 'ST', 'f3.st');
    for (let i = 0; i < n.lost; i++) {
      await add(2000 + i, 'ST', 'f3.st', { name: i === 0 ? 'Epson projector' : undefined, status: 'missing' });
      await tx.run("INSERT INTO missing_cases (id, asset_id, status, missing_since, data) VALUES (?,?,?,?,'{}')", [`M${i}`, `A${2000 + i}`, 'missing', '2026-10-12T00:00:00Z']);
    }
    for (let i = 0; i < n.missing; i++) await add(4000 + i, 'ST', 'f3.st', { seen: `2026-11-${String(24 - (i % 20)).padStart(2, '0')}T09:00:00Z` });
    for (let i = 0; i < 5; i++) await add(3000 + i, 'R4', 'f3.r4', { name: i === 0 ? 'Dell Latitude 7450' : undefined });
    for (let i = 0; i < 6; i++) await add(5000 + i, i % 2 ? 'ST' : 'F2', i % 2 ? 'f3.st' : 'f2', { tagged: false, name: 'HP EliteBook 840 G10' });
  });
}
