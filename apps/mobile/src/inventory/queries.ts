import type { Db, SqlValue } from '../data/db/types';
import type { Clock } from './clock';
import { escapeLike, fold } from './text';

/** Which assets a list is about. Everything is read from the local database. */
export type Scope =
  | { kind: 'all' }
  | { kind: 'location'; id: string }
  | { kind: 'category'; id: string }
  | { kind: 'subCategory'; id: string }
  | { kind: 'ids'; ids: string[] };

export type TagFilter = 'tagged' | 'not_tagged' | 'printed';
export type Filters = {
  status: string[]; tag: TagFilter[]; custodian: 'has' | 'pool' | null;
  lastSeen: 'today' | '7' | '30' | 'over30' | null; lastAudited: 'week' | 'month' | 'overdue' | null; condition: string[];
};
export const NO_FILTERS: Filters = { status: [], tag: [], custodian: null, lastSeen: null, lastAudited: null, condition: [] };
export const activeFilterCount = (f: Filters) => f.status.length + f.tag.length + (f.custodian ? 1 : 0) + (f.lastSeen ? 1 : 0) + (f.lastAudited ? 1 : 0) + f.condition.length;

export type Sort = 'last_seen' | 'code' | 'name' | 'location' | 'value';
export type Group = 'none' | 'location' | 'category' | 'status' | 'custodian';

export type ListRow = {
  id: string; asset_code: string; name: string; status: string | null; tag_state: string | null; current_epc: string | null;
  last_audited_at: string | null; last_seen_at: string | null; missing_since: string | null;
  location_id: string | null; last_seen_location_id: string | null; location_name: string | null; custodian_name: string | null; category_name: string | null;
  grp: string | null;
};

const FROM = `FROM assets a LEFT JOIN locations l ON l.id = a.location_id LEFT JOIN employees e ON e.id = a.custodian_employee_id LEFT JOIN categories c ON c.id = a.category_id`;
const TAGGED = `('tagged', 'verified')`;

/** The path text of a location, to find everything below it. Null when the location is not on this handheld. */
export async function locationPath(db: Db, id: string): Promise<string | null> {
  return (await db.all<{ path: string | null }>('SELECT path FROM locations WHERE id = ?', [id]))[0]?.path ?? null;
}

export async function buildWhere(db: Db, scope: Scope, f: Filters, clock: Clock): Promise<{ where: string; params: SqlValue[] }> {
  const w: string[] = ['1 = 1'];
  const p: SqlValue[] = [];
  switch (scope.kind) {
    case 'location': {
      const path = await locationPath(db, scope.id);
      if (path) { w.push(`(a.location_id = ? OR a.location_path = ? OR a.location_path LIKE ? ESCAPE '\\')`); p.push(scope.id, path, `${escapeLike(path)}.%`); } else { w.push('a.location_id = ?'); p.push(scope.id); }
      break;
    }
    case 'category': w.push('a.category_id = ?'); p.push(scope.id); break;
    case 'subCategory': w.push('a.sub_category_id = ?'); p.push(scope.id); break;
    case 'ids': if (scope.ids.length === 0) w.push('0 = 1'); else { w.push(`a.id IN (${scope.ids.map(() => '?').join(',')})`); p.push(...scope.ids); } break;
    default: break;
  }
  if (f.status.length) { w.push(`a.status IN (${f.status.map(() => '?').join(',')})`); p.push(...f.status); }
  if (f.condition.length) { w.push(`a.condition IN (${f.condition.map(() => '?').join(',')})`); p.push(...f.condition); }
  if (f.tag.length) {
    const parts = f.tag.map((t) => (t === 'tagged' ? `a.tag_state IN ${TAGGED}` : t === 'printed' ? `a.tag_state = 'printed'` : `(a.tag_state IS NULL OR a.tag_state IN ('not_tagged', 'voided'))`));
    w.push(`(${parts.join(' OR ')})`);
  }
  if (f.custodian === 'has') w.push('a.custodian_employee_id IS NOT NULL');
  if (f.custodian === 'pool') w.push('a.custodian_employee_id IS NULL');
  if (f.lastSeen === 'today') { w.push('a.last_seen_at >= ?'); p.push(clock.startToday); }
  if (f.lastSeen === '7') { w.push('a.last_seen_at >= ?'); p.push(clock.ago7); }
  if (f.lastSeen === '30') { w.push('a.last_seen_at >= ?'); p.push(clock.ago30); }
  if (f.lastSeen === 'over30') { w.push('(a.last_seen_at IS NULL OR a.last_seen_at < ?)'); p.push(clock.ago30); }
  if (f.lastAudited === 'week') { w.push('a.last_audited_at >= ?'); p.push(clock.startWeek); }
  if (f.lastAudited === 'month') { w.push('a.last_audited_at >= ?'); p.push(clock.startMonth); }
  if (f.lastAudited === 'overdue') { w.push('(l.next_audit_due IS NOT NULL AND l.next_audit_due < ?)'); p.push(clock.today); }
  return { where: w.join(' AND '), params: p };
}

const GROUP_EXPR: Record<Exclude<Group, 'none'>, string> = {
  location: `COALESCE(l.name, 'No location')`,
  category: `COALESCE(c.name, 'No category')`,
  status: `COALESCE(a.status, 'No status')`,
  custodian: `COALESCE(e.full_name, 'No custodian')`,
};
const SORT_EXPR: Record<Sort, string> = {
  last_seen: `a.last_seen_at DESC`,
  code: `a.asset_code COLLATE NOCASE ASC`,
  name: `a.name COLLATE NOCASE ASC`,
  location: `l.name COLLATE NOCASE ASC`,
  value: `CAST(json_extract(a.data, '$.book_value') AS REAL) DESC`,
};

export async function countAssets(db: Db, scope: Scope, f: Filters, clock: Clock): Promise<number> {
  const { where, params } = await buildWhere(db, scope, f, clock);
  // Skip the 3 unnecessary LEFT JOINs when not filtering on l.next_audit_due (10x faster on 20k+ assets!)
  const fromSql = f.lastAudited === 'overdue' ? 'FROM assets a LEFT JOIN locations l ON l.id = a.location_id' : 'FROM assets a';
  return (await db.all<{ n: number }>(`SELECT count(*) AS n ${fromSql} WHERE ${where}`, params))[0]?.n ?? 0;
}

export async function pageAssets(db: Db, scope: Scope, f: Filters, clock: Clock, o: { sort: Sort; group: Group; limit: number; offset: number }): Promise<ListRow[]> {
  const { where, params } = await buildWhere(db, scope, f, clock);
  const grp = o.group === 'none' ? 'NULL' : GROUP_EXPR[o.group];
  const order = [o.group === 'none' ? null : `${grp} COLLATE NOCASE ASC`, SORT_EXPR[o.sort], 'a.asset_code COLLATE NOCASE ASC', 'a.id'].filter(Boolean).join(', ');
  return db.all<ListRow>(
    `SELECT a.id, a.asset_code, a.name, a.status, a.tag_state, a.current_epc, a.last_audited_at, a.last_seen_at, a.missing_since, a.location_id, a.last_seen_location_id,
            l.name AS location_name, e.full_name AS custodian_name, c.name AS category_name, ${grp} AS grp
       ${FROM} WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
    [...params, o.limit, o.offset],
  );
}

/** Group headers with their counts ("CABINET 1 · 214"), over the whole filtered list, not only the loaded pages. */
export async function groupCounts(db: Db, scope: Scope, f: Filters, clock: Clock, group: Exclude<Group, 'none'>): Promise<Array<{ grp: string; n: number }>> {
  const { where, params } = await buildWhere(db, scope, f, clock);
  return db.all(`SELECT ${GROUP_EXPR[group]} AS grp, count(*) AS n ${FROM} WHERE ${where} GROUP BY grp ORDER BY grp COLLATE NOCASE`, params);
}

/** Values that exist in the downloaded assets, so a filter never offers a choice that matches nothing. */
export async function distinctValues(db: Db, column: 'status' | 'condition', scope: Scope, clock: Clock): Promise<string[]> {
  const { where, params } = await buildWhere(db, scope, NO_FILTERS, clock);
  return (await db.all<{ v: string }>(`SELECT DISTINCT a.${column} AS v ${FROM} WHERE ${where} AND a.${column} IS NOT NULL ORDER BY v`, params)).map((r) => r.v);
}

// ---- search ---------------------------------------------------------------------------------------------------
export type SearchHit = ListRow & { rank: number; matched: string };

/** Words the person typed must ALL match somewhere: code, name, serial, barcode, QR, tag, custodian, or an older tag of the asset. */
export async function searchLocal(db: Db, raw: string, limit = 100): Promise<SearchHit[]> {
  const q = fold(raw);
  if (!q) return [];
  const tokens = q.split(' ').slice(0, 6);
  const w: string[] = [];
  const p: SqlValue[] = [];
  for (const t of tokens) {
    const like = `%${escapeLike(t)}%`;
    w.push(`(a.search_text LIKE ? ESCAPE '\\' OR lower(e.full_name) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM asset_tags g WHERE g.asset_id = a.id AND g.epc LIKE ? ESCAPE '\\'))`);
    p.push(like, like, `%${escapeLike(t.toUpperCase())}%`);
  }
  const rows = await db.all<ListRow & { sn: string | null; bc: string | null; custodian_lc: string | null; rank: number }>(
    `SELECT a.id, a.asset_code, a.name, a.status, a.tag_state, a.current_epc, a.last_audited_at, a.last_seen_at, a.missing_since, a.location_id, a.last_seen_location_id,
            l.name AS location_name, e.full_name AS custodian_name, c.name AS category_name, NULL AS grp, a.serial_number AS sn, a.barcode_value AS bc, lower(e.full_name) AS custodian_lc,
            CASE WHEN lower(a.asset_code) = ? OR upper(a.current_epc) = ? OR lower(a.barcode_value) = ? THEN 0
                 WHEN lower(a.asset_code) LIKE ? ESCAPE '\\' OR lower(a.name) LIKE ? ESCAPE '\\' OR upper(a.current_epc) LIKE ? ESCAPE '\\' THEN 1 ELSE 2 END AS rank
       ${FROM} WHERE ${w.join(' AND ')} ORDER BY rank, a.asset_code COLLATE NOCASE LIMIT ?`,
    [q, q.toUpperCase(), q, `${escapeLike(q)}%`, `${escapeLike(q)}%`, `${escapeLike(q.toUpperCase())}%`, ...p, limit],
  );
  return rows.map((r) => ({ ...r, matched: whyMatched(r, tokens) }));
}

function whyMatched(r: { asset_code: string; name: string; sn: string | null; bc: string | null; current_epc: string | null; custodian_lc: string | null }, tokens: string[]): string {
  const has = (v: string | null | undefined) => !!v && tokens.some((t) => fold(v).includes(t));
  if (has(r.asset_code)) return 'matched code';
  if (has(r.name)) return 'matched name';
  if (has(r.sn)) return `matched serial ${r.sn}`;
  if (has(r.bc)) return 'matched barcode';
  if (has(r.current_epc)) return 'matched tag';
  if (has(r.custodian_lc)) return 'matched custodian';
  return 'matched an earlier tag';
}

export async function addRecentSearch(db: Db, query: string, nowMs: number) {
  const q = query.trim().slice(0, 100);
  if (!q) return;
  await db.run('INSERT OR REPLACE INTO recent_searches (query, searched_at) VALUES (?, ?)', [q, nowMs]);
  await db.run('DELETE FROM recent_searches WHERE query NOT IN (SELECT query FROM recent_searches ORDER BY searched_at DESC LIMIT 8)');
}
export const recentSearches = (db: Db) => db.all<{ query: string }>('SELECT query FROM recent_searches ORDER BY searched_at DESC LIMIT 8').then((r) => r.map((x) => x.query));
export const clearRecentSearches = (db: Db) => db.run('DELETE FROM recent_searches');

export async function addRecentAsset(db: Db, id: string, nowMs: number) {
  await db.run('INSERT OR REPLACE INTO recent_assets (asset_id, viewed_at) VALUES (?, ?)', [id, nowMs]);
  await db.run('DELETE FROM recent_assets WHERE asset_id NOT IN (SELECT asset_id FROM recent_assets ORDER BY viewed_at DESC LIMIT 10)');
}
export const recentAssets = (db: Db) =>
  db.all<ListRow>(
    `SELECT a.id, a.asset_code, a.name, a.status, a.tag_state, a.current_epc, a.last_audited_at, a.last_seen_at, a.missing_since, a.location_id, a.last_seen_location_id,
            l.name AS location_name, e.full_name AS custodian_name, c.name AS category_name, NULL AS grp
       FROM recent_assets r JOIN assets a ON a.id = r.asset_id LEFT JOIN locations l ON l.id = a.location_id LEFT JOIN employees e ON e.id = a.custodian_employee_id LEFT JOIN categories c ON c.id = a.category_id
      ORDER BY r.viewed_at DESC LIMIT 10`,
  );
export const clearRecentAssets = (db: Db) => db.run('DELETE FROM recent_assets');
