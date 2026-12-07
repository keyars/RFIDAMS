import type { Db } from '../data/db/types';
import type { ItemRow } from './types';

/** What a row shows about its asset, read from the saved tables for the rows on screen only. */
export type ItemView = ItemRow & { name: string; code: string | null; lastSeenAt: string | null; homeName: string | null; lostSince: string | null; shortEpc: string | null; gone: boolean };

/** "E280 1160 …9A1C": first eight and last four hex digits, so a person can compare a tag with the label. */
export function shortEpc(epc: string | null): string | null {
  if (!epc) return null;
  const e = epc.toUpperCase();
  if (e.length <= 12) return e.replace(/(.{4})/g, '$1 ').trim();
  return `${e.slice(0, 4)} ${e.slice(4, 8)} …${e.slice(-4)}`;
}

export async function describeItems(db: Db, rows: ItemRow[]): Promise<ItemView[]> {
  const ids = [...new Set(rows.map((r) => r.assetId).filter((x): x is string => !!x))];
  const assets = new Map<string, { code: string | null; name: string | null; seen: string | null; loc: string | null }>();
  const lost = new Map<string, string | null>();
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    const marks = chunk.map(() => '?').join(',');
    for (const a of await db.all<{ id: string; asset_code: string | null; name: string | null; last_seen_at: string | null; location_id: string | null }>(`SELECT id, asset_code, name, last_seen_at, location_id FROM assets WHERE id IN (${marks})`, chunk)) assets.set(a.id, { code: a.asset_code, name: a.name, seen: a.last_seen_at, loc: a.location_id });
    for (const m of await db.all<{ asset_id: string; missing_since: string | null }>(`SELECT asset_id, missing_since FROM missing_cases WHERE asset_id IN (${marks}) AND status IN ('missing', 'watching', 'write_off_requested')`, chunk)) lost.set(m.asset_id, m.missing_since);
  }
  const names = new Map((await db.all<{ id: string; name: string | null }>('SELECT id, name FROM locations')).map((l) => [l.id, l.name]));
  return rows.map((r) => {
    const a = r.assetId ? assets.get(r.assetId) : undefined;
    const home = r.homeLocationId ?? a?.loc ?? null;
    return {
      ...r,
      name: a?.name?.trim() || (r.assetId ? 'Asset no longer on this handheld' : 'Unknown tag'),
      code: a?.code ?? null, lastSeenAt: a?.seen ?? null, homeName: home ? names.get(home) ?? null : null,
      lostSince: r.assetId ? lost.get(r.assetId) ?? null : null, shortEpc: shortEpc(r.epc), gone: !!r.assetId && !a,
    };
  });
}
