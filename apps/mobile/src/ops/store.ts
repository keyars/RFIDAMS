import type { Db } from '../data/db/types';
import { newId } from '../util/id';
import type { AssetLite } from './rules';

export type Employee = { id: string; code: string; name: string; title: string | null; out: number };
export type OpenCheckout = { id: string; assetId: string; assetCode: string; assetName: string; employeeId: string; outAt: string | null; dueAt: string | null; local: boolean };

const parse = <T,>(s: string | null | undefined, fallback: T): T => { try { return s ? (JSON.parse(s) as T) : fallback; } catch { return fallback; } };

/** People of this branch, with how many things each already holds. Search by name or code. */
export async function readEmployees(db: Db, q: string, limit = 60): Promise<Employee[]> {
  const like = `%${q.trim().toLowerCase().replace(/[%_]/g, '')}%`;
  const rows = await db.all<{ id: string; employee_code: string | null; full_name: string | null; data: string; out: number }>(
    `SELECT e.id, e.employee_code, e.full_name, e.data,
            (SELECT count(*) FROM checkouts c WHERE json_extract(c.data, '$.employee_id') = e.id) AS out
       FROM employees e
      WHERE ? = '%%' OR lower(coalesce(e.full_name, '')) LIKE ? OR lower(coalesce(e.employee_code, '')) LIKE ?
      ORDER BY e.full_name LIMIT ?`,
    [like, like, like, limit],
  );
  return rows.map((r) => ({ id: r.id, code: r.employee_code ?? '', name: r.full_name?.trim() || r.employee_code || 'Unnamed', title: parse<{ job_title?: string }>(r.data, {}).job_title ?? null, out: Number(r.out) }));
}
export async function readEmployee(db: Db, id: string): Promise<Employee | null> {
  const r = (await db.all<{ id: string }>('SELECT id FROM employees WHERE id = ?', [id]))[0];
  if (!r) return null;
  const all = await readEmployees(db, '', 5000);
  return all.find((e) => e.id === id) ?? null;
}

export async function openCheckouts(db: Db, where: { employeeId?: string; assetId?: string } = {}): Promise<OpenCheckout[]> {
  const rows = await db.all<{ id: string; data: string }>('SELECT id, data FROM checkouts');
  return rows.map((r) => {
    const d = parse<{ asset_id?: string; asset_code?: string; asset_name?: string; employee_id?: string; checked_out_at?: string; due_at?: string }>(r.data, {});
    return { id: r.id, assetId: d.asset_id ?? '', assetCode: d.asset_code ?? '', assetName: d.asset_name ?? '', employeeId: d.employee_id ?? '', outAt: d.checked_out_at ?? null, dueAt: d.due_at ?? null, local: r.id.startsWith('local-') };
  }).filter((c) => c.assetId && (!where.employeeId || c.employeeId === where.employeeId) && (!where.assetId || c.assetId === where.assetId));
}

/** Reasons for a move, as the company defined them (never typed in the app). */
export async function moveReasons(db: Db): Promise<Array<{ code: string; label: string }>> {
  const rows = await db.all<{ label: string | null; data: string }>("SELECT label, data FROM lookup_values WHERE list_type = 'move_reason' ORDER BY sort_order, label");
  return rows.map((r) => ({ code: parse<{ code?: string }>(r.data, {}).code ?? '', label: r.label ?? '' })).filter((r) => r.code && r.label);
}

export async function readAssetsLite(db: Db, ids: string[]): Promise<AssetLite[]> {
  if (ids.length === 0) return [];
  const rows = await db.all<AssetLite>(`SELECT id, asset_code, name, status, location_id, current_epc, custodian_employee_id, missing_since FROM assets WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
  return rows;
}
export const readAssetLite = async (db: Db, id: string) => (await readAssetsLite(db, [id]))[0] ?? null;

/** Find an asset by what a person types or a reader gives: code, tag, barcode or serial. Newest first, at most `limit`. */
export async function findAssets(db: Db, text: string, limit = 25): Promise<AssetLite[]> {
  const t = text.trim();
  if (!t) return [];
  const like = `%${t.toLowerCase().replace(/[%_]/g, '')}%`;
  return db.all<AssetLite>(
    `SELECT id, asset_code, name, status, location_id, current_epc, custodian_employee_id, missing_since FROM assets
      WHERE upper(current_epc) = upper(?) OR upper(barcode_value) = upper(?) OR lower(asset_code) LIKE ? OR lower(name) LIKE ? OR lower(coalesce(serial_number, '')) LIKE ?
         OR id IN (SELECT asset_id FROM asset_tags WHERE upper(epc) = upper(?))
      ORDER BY asset_code LIMIT ?`,
    [t, t, like, like, like, t, limit],
  );
}

// ---- Local effects with an undo ---------------------------------------------------------------------------
/** A copy of every row an action touches, so a server refusal can put the phone back exactly as it was. */
export type Snapshot = { assets: Array<Record<string, unknown>>; checkouts: Array<Record<string, unknown>>; tags: Array<Record<string, unknown>>; assetIds: string[] };

export async function snapshot(db: Db, assetIds: string[]): Promise<Snapshot> {
  const marks = assetIds.map(() => '?').join(',');
  if (assetIds.length === 0) return { assets: [], checkouts: [], tags: [], assetIds };
  return {
    assetIds,
    assets: await db.all(`SELECT * FROM assets WHERE id IN (${marks})`, assetIds),
    checkouts: await db.all(`SELECT * FROM checkouts WHERE json_extract(data, '$.asset_id') IN (${marks})`, assetIds),
    tags: await db.all(`SELECT * FROM asset_tags WHERE asset_id IN (${marks})`, assetIds),
  };
}

async function putRows(db: Db, table: string, rows: Array<Record<string, unknown>>) {
  for (const r of rows) {
    const cols = Object.keys(r);
    await db.run(`INSERT OR REPLACE INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map((c) => r[c] as string | number | null));
  }
}
export async function restore(db: Db, s: Snapshot) {
  if (s.assetIds.length === 0) return;
  const marks = s.assetIds.map(() => '?').join(',');
  await db.transaction(async (tx) => {
    await tx.run(`DELETE FROM checkouts WHERE json_extract(data, '$.asset_id') IN (${marks})`, s.assetIds);
    await tx.run(`DELETE FROM asset_tags WHERE asset_id IN (${marks})`, s.assetIds);
    await putRows(tx, 'assets', s.assets);
    await putRows(tx, 'checkouts', s.checkouts);
    await putRows(tx, 'asset_tags', s.tags);
  });
}

/** Changes the columns and the saved copy of one asset together (the screens read both). */
async function patchAsset(db: Db, id: string, cols: Record<string, string | null>, data: Record<string, unknown> = cols) {
  const row = (await db.all<{ data: string }>('SELECT data FROM assets WHERE id = ?', [id]))[0];
  if (!row) return;
  const next = { ...parse<Record<string, unknown>>(row.data, {}), ...data };
  const keys = Object.keys(cols);
  await db.run(`UPDATE assets SET ${[...keys, 'data'].map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => cols[k]!), JSON.stringify(next), id]);
}

export async function applyMove(db: Db, assetIds: string[], toLocationId: string) {
  const loc = (await db.all<{ path: string | null; name: string | null }>('SELECT path, name FROM locations WHERE id = ?', [toLocationId]))[0];
  for (const id of assetIds) await patchAsset(db, id, { location_id: toLocationId, location_path: loc?.path ?? null }, { location_id: toLocationId, location_path: loc?.path ?? null, location_name: loc?.name ?? null });
}

export async function applyCheckOut(db: Db, assetIds: string[], employeeId: string, dueAt: string, clientRef: string, now: string) {
  const assets = await readAssetsLite(db, assetIds);
  for (const a of assets) {
    await patchAsset(db, a.id, { status: 'checked_out', custodian_employee_id: employeeId });
    const id = `local-${clientRef}-${a.id}`;
    await db.run('INSERT OR REPLACE INTO checkouts (id, due_at, status, data) VALUES (?, ?, ?, ?)', [id, dueAt, 'checked_out', JSON.stringify({ id, asset_id: a.id, asset_code: a.asset_code, asset_name: a.name, employee_id: employeeId, checked_out_at: now, due_at: dueAt, status: 'checked_out' })]);
  }
}

export async function applyCheckIn(db: Db, assetIds: string[], opts: { damaged: Set<string>; toLocationId?: string | null }) {
  for (const id of assetIds) {
    await db.run("DELETE FROM checkouts WHERE json_extract(data, '$.asset_id') = ?", [id]);
    await patchAsset(db, id, { status: 'in_use', custodian_employee_id: null }, { status: 'in_use', custodian_employee_id: null, ...(opts.damaged.has(id) ? { condition: 'damaged' } : {}) });
    if (opts.toLocationId) await applyMove(db, [id], opts.toLocationId);
  }
}

export async function applyReplaceTag(db: Db, assetId: string, newEpc: string) {
  await db.run("UPDATE asset_tags SET state = 'replaced' WHERE asset_id = ? AND state = 'active'", [assetId]);
  const id = `local-${newId()}`;
  await db.run('INSERT OR REPLACE INTO asset_tags (id, asset_id, epc, state, data) VALUES (?, ?, ?, ?, ?)', [id, assetId, newEpc, 'active', JSON.stringify({ id, asset_id: assetId, epc: newEpc, state: 'active' })]);
  await patchAsset(db, assetId, { current_epc: newEpc, tag_state: 'active' });
}
