import type { Db } from '../data/db/types';
import type { Lookup, TagInfo } from './types';

/** Recognises tags from the downloaded tables. Location tags are read once into memory when the session opens. */
export async function sqlLookup(db: Db): Promise<Lookup> {
  const locTags = new Map<string, string>();
  for (const l of await db.all<{ id: string; epc: string | null }>("SELECT id, upper(json_extract(data, '$.location_tag_epc')) AS epc FROM locations WHERE json_extract(data, '$.location_tag_epc') IS NOT NULL")) {
    if (l.epc) locTags.set(l.epc, l.id);
  }
  const lost = new Set((await db.all<{ asset_id: string }>("SELECT asset_id FROM missing_cases WHERE status IN ('missing', 'watching', 'write_off_requested')")).map((r) => r.asset_id));
  return {
    locationTag: (epc) => locTags.get(epc) ?? null,
    async tags(epcs) {
      const out = new Map<string, TagInfo>();
      for (let i = 0; i < epcs.length; i += 400) {
        const chunk = epcs.slice(i, i + 400);
        const rows = await db.all<{ epc: string; asset_id: string; location_id: string | null; location_path: string | null; status: string | null }>(
          `SELECT upper(t.epc) AS epc, a.id AS asset_id, a.location_id, a.location_path, a.status
             FROM asset_tags t JOIN assets a ON a.id = t.asset_id
            WHERE t.state = 'active' AND upper(t.epc) IN (${chunk.map(() => '?').join(',')})`,
          chunk,
        );
        for (const r of rows) out.set(r.epc, { assetId: r.asset_id, homeLocationId: r.location_id, homePath: r.location_path, lost: r.status === 'missing' || lost.has(r.asset_id) });
      }
      return out;
    },
  };
}
