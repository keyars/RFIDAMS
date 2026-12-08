import { create } from 'zustand';
import { handheldCall, ApiError } from '../api/client';
import { openDb } from '../data/db/open';
import { useDevice } from '../device/deviceStore';
import { applyPage } from '../sync/pull';
import { rebuildLocationCounts } from '../scan-v2/locationCounts';

/** Locations being added or removed right now (id → true), so each row shows its own spinner. */
export const useOfflineBusy = create<{ busy: Record<string, boolean>; set: (id: string, on: boolean) => void }>((set) => ({
  busy: {},
  set: (id, on) => set((s) => { const busy = { ...s.busy }; if (on) busy[id] = true; else delete busy[id]; return { busy }; }),
}));

/**
 * Keep a location (and every place inside it) on this handheld, or let it go.
 * Downloads ONLY that location's assets & tags (fast!) instead of wiping the whole branch cursor.
 */
export async function setLocationOffline(locationId: string, action: 'add' | 'remove'): Promise<{ ok: true; changed: number } | { ok: false; error: string }> {
  const d = useDevice.getState();
  const branch = d.workingBranch?.id;
  if (!branch || !d.server || !d.deviceId || !d.token) return { ok: false, error: 'Sign in again to change what is kept on this handheld.' };
  const busy = useOfflineBusy.getState();
  if (busy.busy[locationId]) return { ok: false, error: 'Already working on this location.' };
  busy.set(locationId, true);
  try {
    const res = await handheldCall<{ changed: number; locationIds: string[] }>('POST', `sync/packages?branch=${branch}`, { server: d.server, deviceId: d.deviceId, token: d.token, body: { locationId, action } });
    const db = await openDb();
    if (action === 'remove') {
      await db.transaction(async (tx) => {
        for (const id of res.locationIds) {
          await tx.run('DELETE FROM asset_tags WHERE asset_id IN (SELECT id FROM assets WHERE location_id = ?)', [id]);
          await tx.run('DELETE FROM assets WHERE location_id = ?', [id]);
          await tx.run('DELETE FROM offline_locations WHERE location_id = ?', [id]);
        }
      });
    } else {
      // Download ONLY this location's assets and tags (usually 1 page = ~50ms!)
      for (const stream of ['assets', 'asset-tags'] as const) {
        let cursor: string | undefined;
        for (;;) {
          const qs = `branch=${encodeURIComponent(branch)}&locationId=${encodeURIComponent(locationId)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
          const page = await handheldCall<{ rows: Array<Record<string, unknown>>; nextCursor?: string | null; hasMore?: boolean }>('GET', `sync/${stream}?${qs}`, {
            server: d.server, deviceId: d.deviceId, token: d.token,
          });
          if (page.rows.length > 0) {
            await db.transaction(async (tx) => {
              await applyPage(tx, stream, page.rows);
            });
          }
          cursor = page.nextCursor ?? undefined;
          if (!page.hasMore || !cursor) break;
        }
      }
      // Mark location(s) as offline-ready locally right away
      const idsToMark = Array.from(new Set([locationId, ...(res.locationIds ?? [])]));
      const now = Date.now();
      await db.transaction(async (tx) => {
        for (const id of idsToMark) {
          const cnt = (await tx.all<{ n: number }>("SELECT count(*) AS n FROM assets WHERE location_id = ? AND status <> 'disposed'", [id]))[0]?.n ?? 0;
          await tx.run(
            "INSERT OR REPLACE INTO offline_locations (location_id, reason, asset_count, downloaded_at) VALUES (?, 'manual', ?, ?)",
            [id, cnt, now],
          );
        }
      });
      await rebuildLocationCounts(db).catch(() => {});
    }
    return { ok: true, changed: res.changed };
  } catch (e) {
    return { ok: false, error: e instanceof ApiError && e.network ? 'You are offline. Connect to Wi-Fi to change what is kept on this handheld.' : e instanceof Error ? e.message : 'Could not change this location.' };
  } finally {
    busy.set(locationId, false);
  }
}
