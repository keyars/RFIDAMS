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
