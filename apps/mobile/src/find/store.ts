import type { Db } from '../data/db/types';
import { snapshot, type Snapshot } from '../ops/store';
import { enqueue, flushOutbox } from '../outbox/outbox';
import { newId } from '../util/id';

export type RecoveryMethod = 'signal_finder' | 'barcode' | 'visual';
export type FindFilter = 'all' | 'watchlist' | 'over30';

export interface MissingAssetItem {
  assetId: string;
  code: string;
  name: string;
  epc: string | null;
  locationId: string | null;
  locationName: string;
  locationPath: string | null;
  missingSince: string | null;
  daysMissing: number;
  lastSeenAt: string | null;
  onWatchlist: boolean;
  lastNote: { note: string; createdAt: number } | null;
}

export interface FindSummary {
  missing: number;
  watchlist: number;
  recoveredToday: number;
  groups: Array<{ locationId: string | null; locationName: string; items: MissingAssetItem[] }>;
}

const parse = <T,>(s: string | null | undefined, fallback: T): T => {
  try { return s ? (JSON.parse(s) as T) : fallback; } catch { return fallback; }
};

function daysBetween(iso: string | null, nowMs: number): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.floor((nowMs - t) / 86_400_000));
}

/** Loads missing assets + watchlist flags + recent search notes from local SQLite, grouped by location. */
export async function loadMissingNearMe(
  db: Db,
  opts: { filter?: FindFilter; locationPath?: string | null; q?: string; nowMs?: number } = {},
): Promise<FindSummary> {
  const nowMs = opts.nowMs ?? Date.now();
  const filter = opts.filter ?? 'all';
  const q = (opts.q ?? '').trim().toLowerCase();

  // Watchlist asset IDs from active watchlists & hits
  const wlAssetIds = new Set<string>();
  const wlRows = await db.all<{ data: string }>('SELECT data FROM watchlists');
  for (const r of wlRows) {
    const d = parse<{ asset_ids?: string[] }>(r.data, {});
    if (Array.isArray(d.asset_ids)) for (const id of d.asset_ids) wlAssetIds.add(String(id));
  }
  const hitRows = await db.all<{ asset_id: string }>('SELECT DISTINCT asset_id FROM watchlist_hits WHERE asset_id IS NOT NULL');
  for (const r of hitRows) wlAssetIds.add(r.asset_id);

  const noteRows = await db.all<{ asset_id: string; note: string; created_at: number }>(
    'SELECT asset_id, note, created_at FROM find_notes ORDER BY created_at DESC',
  );
  const latestNote = new Map<string, { note: string; createdAt: number }>();
  for (const n of noteRows) {
    if (!latestNote.has(n.asset_id)) latestNote.set(n.asset_id, { note: n.note, createdAt: Number(n.created_at) });
  }

  const todayIso = new Date(nowMs).toISOString().slice(0, 10);
  const recRows = await db.all<{ n: number }>(
    "SELECT count(*) AS n FROM missing_cases WHERE status = 'recovered' AND recovered_at LIKE ?",
    [`${todayIso}%`],
  );
  const recoveredToday = Number(recRows[0]?.n ?? 0);

  const whereLoc = opts.locationPath ? "AND (l.path = ? OR l.path LIKE ? || '.%')" : '';
  const params = opts.locationPath ? [opts.locationPath, opts.locationPath] : [];
  const rows = await db.all<{
    id: string; asset_code: string; name: string; current_epc: string | null; location_id: string | null;
    loc_name: string | null; loc_path: string | null; missing_since: string | null; last_seen_at: string | null;
  }>(
    `SELECT a.id, a.asset_code, a.name, a.current_epc, a.location_id, l.name AS loc_name, l.path AS loc_path, a.missing_since, a.last_seen_at
       FROM assets a
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE (a.missing_since IS NOT NULL OR a.status = 'missing') ${whereLoc}
      ORDER BY a.missing_since ASC NULLS LAST, a.asset_code ASC
      LIMIT 1000`,
    params,
  );

  const allItems: MissingAssetItem[] = rows.map((r) => ({
    assetId: r.id,
    code: r.asset_code ?? '',
    name: r.name ?? '',
    epc: r.current_epc,
    locationId: r.location_id,
    locationName: r.loc_name ?? 'Unassigned place',
    locationPath: r.loc_path,
    missingSince: r.missing_since,
    daysMissing: daysBetween(r.missing_since, nowMs),
    lastSeenAt: r.last_seen_at,
    onWatchlist: wlAssetIds.has(r.id),
    lastNote: latestNote.get(r.id) ?? null,
  }));

  const watchlistCount = allItems.filter((x) => x.onWatchlist).length;

  const filtered = allItems.filter((it) => {
    if (filter === 'watchlist' && !it.onWatchlist) return false;
    if (filter === 'over30' && it.daysMissing < 30) return false;
    if (q) {
      const hay = `${it.code} ${it.name} ${it.locationName}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const byLoc = new Map<string, { locationId: string | null; locationName: string; items: MissingAssetItem[] }>();
  for (const it of filtered) {
    const key = it.locationId ?? '__none__';
    let g = byLoc.get(key);
    if (!g) {
      g = { locationId: it.locationId, locationName: it.locationName, items: [] };
      byLoc.set(key, g);
    }
    g.items.push(it);
  }
  const groups = Array.from(byLoc.values()).sort((a, b) => b.items.length - a.items.length || a.locationName.localeCompare(b.locationName));

  return { missing: allItems.length, watchlist: watchlistCount, recoveredToday, groups };
}

/** Locally marks a missing asset recovered (with Snapshot undo) and queues `find_recover` in outbox. */
export async function submitFindRecover(
  db: Db,
  input: {
    assetId: string;
    assetCode: string;
    recoveryMethod: RecoveryMethod;
    locationId: string | null;
    moveToLocation: boolean;
    condition: 'good' | 'damaged';
    note: string | null;
    rssi?: number | null;
  },
): Promise<string> {
  const snap: Snapshot = await snapshot(db, [input.assetId]);
  const nowIso = new Date().toISOString();
  await db.transaction(async (tx) => {
    const row = (await tx.all<{ data: string }>('SELECT data FROM assets WHERE id = ?', [input.assetId]))[0];
    if (row) {
      const parsed = parse<Record<string, unknown>>(row.data, {});
      let locPath = (parsed.location_path as string | null) ?? null;
      let locName = (parsed.location_name as string | null) ?? null;
      if (input.moveToLocation && input.locationId) {
        const loc = (await tx.all<{ path: string | null; name: string | null }>('SELECT path, name FROM locations WHERE id = ?', [input.locationId]))[0];
        if (loc) { locPath = loc.path; locName = loc.name; }
      }
      const next = {
        ...parsed,
        status: 'in_use',
        missing_since: null,
        last_seen_at: nowIso,
        ...(input.condition === 'damaged' ? { condition: 'damaged' } : {}),
        ...(input.moveToLocation && input.locationId ? { location_id: input.locationId, location_path: locPath, location_name: locName } : {}),
      };
      await tx.run(
        `UPDATE assets SET status = 'in_use', missing_since = NULL, last_seen_at = ?,
                condition = CASE WHEN ? = 'damaged' THEN 'damaged' ELSE condition END,
                location_id = COALESCE(?, location_id), location_path = COALESCE(?, location_path), data = ?
          WHERE id = ?`,
        [nowIso, input.condition, input.moveToLocation ? input.locationId : null, input.moveToLocation ? locPath : null, JSON.stringify(next), input.assetId],
      );
    }
    await tx.run("UPDATE missing_cases SET status = 'recovered', recovered_at = ? WHERE asset_id = ? AND status <> 'recovered'", [nowIso, input.assetId]);
  });

  const outboxId = await enqueue(db, {
    kind: 'find_recover',
    entityId: input.assetId,
    payload: {
      label: `Found ${input.assetCode}`,
      path: `missing/${encodeURIComponent(input.assetId)}/recover`,
      body: {
        recoveryMethod: input.recoveryMethod,
        locationId: input.locationId ?? undefined,
        moveToLocation: input.moveToLocation,
        condition: input.condition,
        note: input.note?.trim() || undefined,
        rssi: typeof input.rssi === 'number' ? Math.round(input.rssi) : undefined,
      },
      snap,
    },
  });
  void flushOutbox();
  return outboxId;
}

/** Records a local "Not found here" search note and queues `find_not_found` in outbox. */
export async function submitFindNotFound(
  db: Db,
  input: { assetId: string; assetCode: string; locationId: string | null; note: string },
): Promise<string> {
  const noteId = newId();
  await db.run(
    'INSERT INTO find_notes (id, asset_id, location_id, kind, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [noteId, input.assetId, input.locationId, 'not_found', input.note.trim(), Date.now()],
  );
  const outboxId = await enqueue(db, {
    kind: 'find_not_found',
    entityId: input.assetId,
    payload: {
      label: `Search note · ${input.assetCode}`,
      path: `missing/${encodeURIComponent(input.assetId)}/not-found`,
      body: { locationId: input.locationId ?? undefined, note: input.note.trim() },
      snap: null,
    },
  });
  void flushOutbox();
  return outboxId;
}
