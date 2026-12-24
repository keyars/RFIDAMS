import type { Db } from '../data/db/types';

/** Everything the server sends for one asset (see sync/assets). Every field may be missing; the screens never assume one. */
export type AssetData = {
  id: string; asset_code: string; name: string; description?: string | null; category_id?: string | null; sub_category_id?: string | null; location_id?: string | null; location_path?: string | null;
  status?: string | null; condition?: string | null; tag_state?: string | null; current_epc?: string | null; barcode_value?: string | null; qr_value?: string | null; serial_number?: string | null;
  custodian_employee_id?: string | null; last_audited_at?: string | null; last_seen_at?: string | null; last_seen_location_id?: string | null; missing_since?: string | null;
  manufacturer_name?: string | null; model_name?: string | null; vendor_name?: string | null; cost_centre_name?: string | null; cost_centre_code?: string | null;
  po_number?: string | null; invoice_number?: string | null; purchase_date?: string | null; in_service_date?: string | null; warranty_end?: string | null; amc_end?: string | null; insurance_end?: string | null;
  risk_tier?: string | null; ownership_mode?: string | null; udi_code?: string | null; next_calibration_due?: string | null; last_calibrated_at?: string | null; sanitization_status?: string | null;
  custom?: Record<string, unknown> | null; cost?: string | number | null; book_value?: string | number | null; currency?: string | null; location_name?: string | null;
};

export type Detail = {
  serverTime: string; money: boolean; asset?: AssetData;
  history: Array<{ id: string; event_type: string; payload: Record<string, unknown> | null; occurred_at: string; actor: string | null }>; historyHasMore: boolean;
  audits: Array<{ id: string; session_code: string; started_at: string; finished_at: string | null; location_name: string | null; result: string; by: string | null }>;
  tags: Array<{ id: string; epc: string; state: string; method: string | null; bound_at: string | null; ended_at: string | null; end_reason: string | null; tag_type: string | null }>;
  photos: Array<{ id: string; file_id: string; caption: string | null; is_primary: boolean; mime_type: string; available: boolean }>;
  documents: Array<{ id: string; file_id: string; kind: string; caption: string | null; valid_until: string | null; mime_type: string; original_name: string; available: boolean }>;
  custody: Array<{ id: string; checkout_code: string; status: string; checked_out_at: string; due_at: string | null; checked_in_at: string | null; employee: string; employee_code: string | null }>;
  issues?: Array<{ id: string; issue_code: string; type: string; status: string; note: string | null; photo_file_ids: string[] | null; created_at: string; reported_by: string | null; location_name: string | null }>;
};

/** A number the server sent as text ("1250.00"), or null when it is not a number. One place, so a total can never become NaN. */
export function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** The saved row of an asset, with its full data. Null when it is not on this handheld. */
export async function readAsset(db: Db, id: string): Promise<AssetData | null> {
  const r = (await db.all<{ data: string }>('SELECT data FROM assets WHERE id = ?', [id]))[0];
  if (!r) return null;
  try { const a = JSON.parse(r.data) as AssetData; return a && typeof a === 'object' ? a : null; } catch { return null; }
}

/** Names of the places above and including a location, outermost first. */
export async function placeNames(db: Db, path: string | null | undefined): Promise<string[]> {
  if (!path) return [];
  const rows = await db.all<{ name: string | null; path: string }>('SELECT name, path FROM locations WHERE ? = path OR ? LIKE path || \'.%\' ORDER BY length(path)', [path, path]);
  return rows.map((r) => r.name?.trim() || '').filter(Boolean);
}

export async function readCachedDetail(db: Db, id: string): Promise<{ json: Detail; fetchedAt: number } | null> {
  const r = (await db.all<{ json: string; fetched_at: number }>('SELECT json, fetched_at FROM asset_details WHERE asset_id = ?', [id]))[0];
  if (!r) return null;
  try { return { json: JSON.parse(r.json) as Detail, fetchedAt: r.fetched_at }; } catch { return null; }
}
/** Keeps what the server said about an asset, and only the last 50 assets' worth. */
export async function saveDetail(db: Db, id: string, json: Detail) {
  await db.run('INSERT OR REPLACE INTO asset_details (asset_id, fetched_at, json) VALUES (?, ?, ?)', [id, Date.now(), JSON.stringify(json)]);
  await db.run('DELETE FROM asset_details WHERE asset_id NOT IN (SELECT asset_id FROM asset_details ORDER BY fetched_at DESC LIMIT 50)');
}

const EVENTS: Record<string, string> = {
  created: 'Added', updated: 'Details changed', moved: 'Moved', status_changed: 'Status changed', custodian_changed: 'Custodian changed', tag_bound: 'Tag attached', tag_replaced: 'Tag replaced',
  tag_damaged_reported: 'Tag reported damaged', audited_found: 'Found in an audit', audited_missing: 'Not found in an audit', audited_misplaced: 'Found in the wrong place', recovered: 'Recovered',
  checked_out: 'Checked out', checked_in: 'Checked in', transfer_dispatched: 'Sent in a transfer', transfer_received: 'Received in a transfer', maintenance: 'Maintenance', issue_reported: 'Issue reported',
  disposal_requested: 'Disposal requested', disposed: 'Disposed', written_off: 'Written off',
};
export const eventLabel = (t: string) => EVENTS[t] ?? t.replace(/_/g, ' ').replace(/^\w/, (m) => m.toUpperCase());
/** "warranty_end" → "Warranty end": a field name from the company's own custom fields, shown as written. */
export const prettyKey = (k: string) => k.replace(/[_-]+/g, ' ').replace(/^\w/, (m) => m.toUpperCase());
export const showValue = (v: unknown): string => (v === null || v === undefined || v === '' ? '—' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'object' ? JSON.stringify(v) : String(v));
