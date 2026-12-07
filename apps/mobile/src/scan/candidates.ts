import type { Db } from '../data/db/types';
import { escapeLike, fold } from '../inventory/text';

export type Candidate = { id: string; code: string | null; name: string; locationName: string | null; here: boolean };

/**
 * Assets with no tag that an unknown tag could belong to: those in this place first, then the rest, by name.
 * `taken` are assets already chosen for another tag in this audit. Pages of `limit`.
 */
export async function candidatesForLink(db: Db, o: { hereId?: string; herePath: string; query?: string; taken?: string[]; limit?: number; offset?: number }): Promise<Candidate[]> {
  const params: Array<string | number> = [o.herePath, `${escapeLike(o.herePath)}.%`];
  const where = ["a.status NOT IN ('disposed', 'reverted')", "NOT EXISTS (SELECT 1 FROM asset_tags t WHERE t.asset_id = a.id AND t.state = 'active')", "(a.tag_state IS NULL OR a.tag_state IN ('not_tagged', 'untagged', ''))"];
  const q = fold(o.query ?? '').trim();
  if (q) { where.push("a.search_text LIKE ? ESCAPE '\\'"); params.push(`%${escapeLike(q)}%`); }
  const taken = (o.taken ?? []).slice(0, 500);
  if (taken.length) { where.push(`a.id NOT IN (${taken.map(() => '?').join(',')})`); params.push(...taken); }
  params.push(o.limit ?? 50, o.offset ?? 0);
  const rows = await db.all<{ id: string; asset_code: string | null; name: string | null; loc: string | null; here: number }>(
    `SELECT a.id, a.asset_code, a.name, l.name AS loc, (a.location_path = ? OR a.location_path LIKE ? ESCAPE '\\') AS here
       FROM assets a LEFT JOIN locations l ON l.id = a.location_id
      WHERE ${where.join(' AND ')}
      ORDER BY here DESC, a.name COLLATE NOCASE, a.asset_code LIMIT ? OFFSET ?`,
    params,
  );
  return rows.map((r) => ({ id: r.id, code: r.asset_code, name: r.name?.trim() || 'Unnamed asset', locationName: r.loc, here: !!r.here }));
}
