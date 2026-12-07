import type { Db } from '../data/db/types';
import type { ReaderDriver } from '../reader/types';
import { cleanEpc } from './epc';
import type { Lookup } from './types';

/** Reads tags until one is a location tag (or time runs out). Gives the reader back either way. */
export async function scanLocationTag(reader: ReaderDriver, lookup: Lookup, timeoutMs = 10_000): Promise<{ locationId: string } | { error: 'busy' | 'timeout' | 'failed' }> {
  const owner = 'location-tag';
  if (!(await reader.claim(owner))) return { error: 'busy' };
  let off = () => {};
  try {
    const found = new Promise<string>((resolve) => {
      off = reader.onTags((reads) => { for (const r of reads) { const e = cleanEpc(r.epc); const id = e ? lookup.locationTag(e) : null; if (id) resolve(id); } });
    });
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), timeoutMs));
    await reader.startInventory();
    const id = await Promise.race([found, timeout]);
    return id ? { locationId: id } : { error: 'timeout' };
  } catch { return { error: 'failed' }; }
  finally { off(); await reader.stopInventory().catch(() => {}); await reader.release(owner); }
}

/** Extracts candidate location identifiers from a scanned QR code (JSON, URL, or plain ID/code/EPC). */
function parseLocationQr(raw: string): string[] {
  const text = raw.trim();
  if (!text) return [];
  const out: string[] = [text];
  try {
    const obj = JSON.parse(text) as Record<string, unknown>;
    if (obj && typeof obj === 'object') {
      for (const k of ['locationId', 'location_id', 'id', 'code', 'epc', 'location_tag_epc']) {
        if (typeof obj[k] === 'string' && obj[k]) out.push(String(obj[k]).trim());
      }
    }
  } catch { /* not JSON */ }
  try {
    if (text.includes('://')) {
      const u = new URL(text);
      for (const k of ['locationId', 'location_id', 'id', 'code']) {
        const v = u.searchParams.get(k);
        if (v) out.push(v.trim());
      }
      const last = u.pathname.split('/').filter(Boolean).pop();
      if (last) out.push(last.trim());
    }
  } catch { /* not URL */ }
  return Array.from(new Set(out.map((v) => v.toUpperCase())));
}

/** Scans a location QR code using the 2D optical imager ONLY (no UHF RFID) and resolves it against SQLite `locations`. */
export async function scanLocationQr(
  reader: ReaderDriver,
  db: Db,
  timeoutMs = 6000,
): Promise<{ locationId: string } | { error: 'busy' | 'timeout' | 'not_found' | 'failed'; raw?: string }> {
  const owner = 'location-qr';
  if (!(await reader.claim(owner))) return { error: 'busy' };
  try {
    const scanned = await reader.scanBarcode?.(timeoutMs);
    if (!scanned) return { error: 'timeout' };
    const candidates = parseLocationQr(scanned);
    if (candidates.length === 0) return { error: 'not_found', raw: scanned };
    const marks = candidates.map(() => '?').join(',');
    const row = (await db.all<{ id: string }>(
      `SELECT id FROM locations
        WHERE upper(id) IN (${marks})
           OR upper(coalesce(json_extract(data, '$.code'), '')) IN (${marks})
           OR upper(coalesce(json_extract(data, '$.location_tag_epc'), '')) IN (${marks})
           OR upper(coalesce(name, '')) IN (${marks})
        LIMIT 1`,
      [...candidates, ...candidates, ...candidates, ...candidates],
    ))[0];
    return row ? { locationId: row.id } : { error: 'not_found', raw: scanned };
  } catch {
    return { error: 'failed' };
  } finally {
    await reader.release(owner);
  }
}
