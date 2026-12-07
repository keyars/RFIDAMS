import { create } from 'zustand';
import { handheldCall, ApiError } from '../api/client';
import { openDb } from '../data/db/open';
import { useDevice } from '../device/deviceStore';
import { syncAssets } from '../sync/engine';
import { useSync } from '../sync/syncStore';

/** Locations being added or removed right now (id → true), so each row shows its own spinner. */
export const useOfflineBusy = create<{ busy: Record<string, boolean>; set: (id: string, on: boolean) => void }>((set) => ({
  busy: {},
  set: (id, on) => set((s) => { const busy = { ...s.busy }; if (on) busy[id] = true; else delete busy[id]; return { busy }; }),
}));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Keep a location (and every place inside it) on this handheld, or let it go.
 * The server decides which places count; the handheld then downloads or deletes the matching assets.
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
        }
      });
    } else if (res.changed > 0) {
      // Start the asset download over so rows older than the saved position are included; rows are replaced in place.
      await db.run("DELETE FROM sync_cursors WHERE stream IN ('assets', 'asset-tags') AND branch_id = ?", [branch]);
      for (let i = 0; i < 120 && useSync.getState().assetsRunning; i++) await wait(500);
      await syncAssets(branch, { force: true });
    }
    return { ok: true, changed: res.changed };
  } catch (e) {
    return { ok: false, error: e instanceof ApiError && e.network ? 'You are offline. Connect to Wi-Fi to change what is kept on this handheld.' : e instanceof Error ? e.message : 'Could not change this location.' };
  } finally {
    busy.set(locationId, false);
  }
}
