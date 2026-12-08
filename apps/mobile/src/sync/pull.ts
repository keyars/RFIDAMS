import { REPLACE_TABLES, TABLES, type CursorStream, type TableSpec } from '../data/db/schema';
import type { Db, SqlValue } from '../data/db/types';

/** Calls one sync route and returns its JSON. Injected so the loops below run without a network. */
export type Fetcher = (path: string, query?: Record<string, string | number | undefined>) => Promise<any>;

const cell = (v: unknown): SqlValue => (v === undefined || v === null ? null : typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'number' || typeof v === 'string' ? v : JSON.stringify(v));

type Derived = Record<string, (row: Record<string, unknown>) => string | null>;

/** Multi-row batched INSERT OR REPLACE — cuts SQLite bridge calls by 25–100×. */
async function putRows(
  tx: Db,
  table: string,
  columns: readonly string[],
  rows: Array<Record<string, unknown>>,
  derived: Derived = {},
) {
  if (rows.length === 0) return;
  const extra = Object.keys(derived);
  const cols = ['id', ...columns, ...extra, 'data'];
  const colCount = cols.length;
  const colSql = cols.join(', ');
  const rowPlaceholder = `(${cols.map(() => '?').join(', ')})`;
  // Stay safely below SQLite's 999 bind-parameter limit per statement
  const batchSize = Math.max(1, Math.floor(900 / colCount));

  for (let i = 0; i < rows.length; i += batchSize) {
    const chunk = rows.slice(i, i + batchSize);
    const params: SqlValue[] = [];
    for (const row of chunk) {
      params.push(String(row.id));
      for (const c of columns) params.push(cell(row[c]));
      for (const c of extra) params.push(derived[c]!(row));
      params.push(JSON.stringify(row));
    }
    const placeholders = chunk.map(() => rowPlaceholder).join(', ');
    await tx.run(`INSERT OR REPLACE INTO ${table} (${colSql}) VALUES ${placeholders}`, params);
  }
}

/** Applies one page: batched upsert of changed rows, batched delete of rows the server marked removed. */
export async function applyPage(tx: Db, stream: CursorStream, rows: Array<Record<string, unknown>>) {
  if (rows.length === 0) return;
  const spec = TABLES[stream] as TableSpec;
  const toDelete: string[] = [];
  const toUpsert: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    if (row.removed === true) toDelete.push(String(row.id));
    else toUpsert.push(row);
  }
  for (let i = 0; i < toDelete.length; i += 200) {
    const chunk = toDelete.slice(i, i + 200);
    await tx.run(`DELETE FROM ${spec.table} WHERE id IN (${chunk.map(() => '?').join(', ')})`, chunk);
  }
  if (toUpsert.length > 0) {
    await putRows(tx, spec.table, spec.columns, toUpsert, spec.derived);
  }
}

export type PullResult = { rows: number; pages: number; serverTime: string | null };

/**
 * Downloads one cursor stream to the end. Each page and its cursor are saved in ONE transaction, so a kill at any
 * moment loses nothing and the next run carries on from the last saved page. Rows are upserted by id, so a repeated
 * page is harmless.
 */
export async function pullCursorStream(db: Db, fetch: Fetcher, stream: CursorStream, branchId: string, opts: { stop?: () => boolean; onPage?: (rows: number) => void } = {}): Promise<PullResult> {
  const existing = (await db.all<{ cursor: string | null }>('SELECT cursor FROM sync_cursors WHERE stream = ? AND branch_id = ?', [stream, branchId]))[0];
  let cursor = existing?.cursor ?? undefined;
  const hadCursorRow = existing !== undefined;
  let rows = 0, pages = 0, serverTime: string | null = null;
  for (;;) {
    if (opts.stop?.()) break;
    const page = await fetch(`sync/${stream}`, { branch: branchId, cursor });
    const nextCursor = page.nextCursor ?? cursor ?? null;
    // Skip disk write transaction completely when an unchanged delta returns 0 rows
    if (page.rows.length > 0 || !hadCursorRow || nextCursor !== (cursor ?? null)) {
      await db.transaction(async (tx) => {
        if (page.rows.length > 0) await applyPage(tx, stream, page.rows);
        await tx.run('INSERT OR REPLACE INTO sync_cursors (stream, branch_id, cursor, last_pulled_at) VALUES (?, ?, ?, ?)', [stream, branchId, nextCursor, Date.now()]);
      });
    }
    cursor = nextCursor ?? undefined;
    rows += page.rows.length; pages += 1; serverTime = page.serverTime ?? serverTime;
    opts.onPage?.(page.rows.length);
    if (!page.hasMore) break;
  }
  return { rows, pages, serverTime };
}

/** Replaces a whole set (tasks, watchlists, notifications): what the server no longer lists disappears here. */
export async function pullReplaceStream(db: Db, fetch: Fetcher, path: string, branchId: string, keys: Array<keyof typeof REPLACE_TABLES>): Promise<{ serverTime: string | null; extra: Record<string, unknown> }> {
  const body = await fetch(path, { branch: branchId });
  await db.transaction(async (tx) => {
    for (const k of keys) {
      const spec = REPLACE_TABLES[k];
      // Check-outs made on this handheld and not yet sent stay until the server has its own row for that asset
      if (spec.table === 'checkouts') {
        await tx.run("DELETE FROM checkouts WHERE id NOT LIKE 'local-%'");
        const assets = ((body[k] ?? []) as Array<Record<string, unknown>>).map((r) => String(r.asset_id ?? ''));
        for (const a of assets) await tx.run("DELETE FROM checkouts WHERE id LIKE 'local-%' AND json_extract(data, '$.asset_id') = ?", [a]);
        const pending = new Set((await tx.all<{ payload: string }>("SELECT payload FROM outbox WHERE kind = 'checkout' AND status IN ('waiting', 'sending')")).flatMap((o) => { try { return (JSON.parse(o.payload).body.assetIds as string[]) ?? []; } catch { return []; } }));
        for (const r of await tx.all<{ id: string; a: string }>("SELECT id, json_extract(data, '$.asset_id') AS a FROM checkouts WHERE id LIKE 'local-%'")) if (!pending.has(r.a)) await tx.run('DELETE FROM checkouts WHERE id = ?', [r.id]);
      } else {
        await tx.run(`DELETE FROM ${spec.table}`);
      }
      await putRows(tx, spec.table, spec.columns, (body[k] ?? []) as Array<Record<string, unknown>>);
    }
    await tx.run('INSERT OR REPLACE INTO sync_cursors (stream, branch_id, cursor, last_pulled_at) VALUES (?, ?, NULL, ?)', [path, branchId, Date.now()]);
  });
  const { replace: _r, serverTime, ...extra } = body;
  return { serverTime: serverTime ?? null, extra };
}

export async function getMeta(db: Db, key: string): Promise<string | null> {
  return (await db.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', [key]))[0]?.value ?? null;
}
export async function setMeta(db: Db, key: string, value: string): Promise<void> {
  await db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [key, value]);
}

/** Clears everything downloaded for another branch (never touches the outbox). Called when the branch changes. */
export async function purgeForBranch(db: Db, keepBranchId: string): Promise<boolean> {
  const current = await getMeta(db, 'branch_id');
  if (current === keepBranchId) return false;
  await db.transaction(async (tx) => {
    const tables = [...Object.values(TABLES).map((t) => t.table), ...Object.values(REPLACE_TABLES).map((t) => t.table), 'sync_cursors', 'dashboard_snapshots'];
    for (const t of new Set(tables)) await tx.run(`DELETE FROM ${t}`);
    await tx.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', ['branch_id', keepBranchId]);
  });
  return true;
}

/** Difference between the server's clock and the phone's, so "today" and "overdue" never depend on the phone. */
export const clockOffset = (serverTime: string, phoneNow = Date.now()) => Date.parse(serverTime) - phoneNow;
