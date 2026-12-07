import type { Db } from '../data/db/types';
import { levelOf, smooth, signalPercent, SIGNAL_LOST_MS } from './rules';

export type Hunted = { id: string; code: string; name: string; epc: string | null; missingSince: string | null; locationId: string | null };

/** Missing assets on this handheld (inside a place when one is given), newest case first. Assets without a tag are listed but cannot be found by signal. */
export async function readMissing(db: Db, locationPath?: string | null): Promise<Hunted[]> {
  const where = locationPath ? "AND (l.path = ? OR l.path LIKE ? || '.%')" : '';
  const rows = await db.all<{ id: string; asset_code: string; name: string; current_epc: string | null; missing_since: string | null; location_id: string | null }>(
    `SELECT a.id, a.asset_code, a.name, a.current_epc, a.missing_since, a.location_id FROM assets a LEFT JOIN locations l ON l.id = a.location_id
      WHERE a.missing_since IS NOT NULL ${where} ORDER BY a.missing_since DESC, a.asset_code LIMIT 500`,
    locationPath ? [locationPath, locationPath] : [],
  );
  return rows.map((r) => ({ id: r.id, code: r.asset_code, name: r.name, epc: r.current_epc, missingSince: r.missing_since, locationId: r.location_id }));
}

export type Signal = { pct: number; at: number };
/** Keeps the latest strength per tag. A new read is smoothed with the one before it; silence for 2 seconds means "no signal". */
export class SignalBoard {
  private m = new Map<string, Signal>();
  read(epc: string, rssi: number | null, now: number) {
    const prev = this.m.get(epc);
    const next = signalPercent(rssi);
    const fresh = prev && now - prev.at <= SIGNAL_LOST_MS;
    this.m.set(epc, { pct: fresh ? smooth(prev.pct, next) : next, at: now });
  }
  percent(epc: string | null, now: number): number {
    const s = epc ? this.m.get(epc) : undefined;
    return s && now - s.at <= SIGNAL_LOST_MS ? s.pct : 0;
  }
  /** Tags heard recently, strongest first. */
  ranked(epcs: Array<string | null>, now: number) { return epcs.map((e) => ({ epc: e, pct: this.percent(e, now) })).sort((a, b) => b.pct - a.pct); }
  clear() { this.m.clear(); }
}
export { levelOf };
