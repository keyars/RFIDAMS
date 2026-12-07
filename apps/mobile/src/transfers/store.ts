import { handheldCall } from '../api/client';
import type { Db } from '../data/db/types';
import { useDevice } from '../device/deviceStore';
import { snapshot, type Snapshot } from '../ops/store';
import { enqueue, flushOutbox } from '../outbox/outbox';
import type { TransferItem, TransferMode, TransferScanState, TransferSelectionMode } from './engine';

export type TransferDirection = 'out' | 'in' | 'done';

export interface HandheldTransfer {
  id: string;
  code: string;
  from: string;
  to: string;
  fromBranchId: string;
  toBranchId: string;
  toLocationId: string | null;
  status: string;
  direction: TransferDirection;
  selectionMode: TransferSelectionMode;
  assetCount: number;
  neededBy: string | null;
  carrierNote: string | null;
  items: TransferItem[];
}

function deviceCall<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const d = useDevice.getState();
  if (!d.server || !d.deviceId || !d.token) throw new Error('Not signed in on this handheld.');
  const branch = d.workingBranch?.id ?? '';
  const sep = path.includes('?') ? '&' : '?';
  return handheldCall<T>(method, `${path}${sep}branch=${encodeURIComponent(branch)}`, {
    server: d.server,
    deviceId: d.deviceId,
    token: d.token,
    body,
    timeoutMs: 20_000,
  });
}

/** Fetches transfers for the working branch and caches them (with their items) in SQLite. Falls back to cache offline. */
export async function fetchTransfers(
  db: Db,
  branchId: string,
): Promise<{ transfers: HandheldTransfer[]; offline: boolean; fetchedAt: number }> {
  try {
    const res = await deviceCall<{ transfers: HandheldTransfer[] }>('GET', 'transfers');
    const now = Date.now();
    await db.transaction(async (tx) => {
      await tx.run('DELETE FROM transfer_cache WHERE branch_id = ?', [branchId]);
      for (const t of res.transfers) {
        const { items, ...meta } = t;
        await tx.run(
          'INSERT OR REPLACE INTO transfer_cache (transfer_id, branch_id, direction, status, data, items_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [t.id, branchId, t.direction, t.status, JSON.stringify(meta), JSON.stringify(items), now],
        );
      }
    });
    return { transfers: res.transfers, offline: false, fetchedAt: now };
  } catch {
    const cached = await loadCachedTransfers(db, branchId);
    return { transfers: cached.transfers, offline: true, fetchedAt: cached.fetchedAt };
  }
}

export async function loadCachedTransfers(db: Db, branchId: string): Promise<{ transfers: HandheldTransfer[]; fetchedAt: number }> {
  const rows = await db.all<{ data: string; items_json: string; fetched_at: number }>(
    'SELECT data, items_json, fetched_at FROM transfer_cache WHERE branch_id = ? ORDER BY fetched_at DESC',
    [branchId],
  );
  let latest = 0;
  const transfers: HandheldTransfer[] = [];
  for (const r of rows) {
    latest = Math.max(latest, Number(r.fetched_at));
    try {
      const meta = JSON.parse(r.data) as Omit<HandheldTransfer, 'items'>;
      const items = JSON.parse(r.items_json) as TransferItem[];
      transfers.push({ ...meta, items });
    } catch { /* ignore malformed */ }
  }
  return { transfers, fetchedAt: latest };
}

/** Loads one transfer detail (online first, falling back to local cache). */
export async function fetchTransferDetail(db: Db, branchId: string, transferId: string): Promise<HandheldTransfer | null> {
  try {
    const res = await deviceCall<{ transfer: HandheldTransfer }>('GET', `transfers/${encodeURIComponent(transferId)}`);
    const t = res.transfer;
    const { items, ...meta } = t;
    await db.run(
      'INSERT OR REPLACE INTO transfer_cache (transfer_id, branch_id, direction, status, data, items_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [t.id, branchId, t.direction, t.status, JSON.stringify(meta), JSON.stringify(items), Date.now()],
    );
    return t;
  } catch {
    const row = (await db.all<{ data: string; items_json: string }>('SELECT data, items_json FROM transfer_cache WHERE transfer_id = ?', [transferId]))[0];
    if (!row) return null;
    try {
      return { ...(JSON.parse(row.data) as Omit<HandheldTransfer, 'items'>), items: JSON.parse(row.items_json) as TransferItem[] };
    } catch {
      return null;
    }
  }
}

export async function saveTransferScan(db: Db, transferId: string, mode: TransferMode, scan: TransferScanState): Promise<void> {
  await db.run(
    'INSERT OR REPLACE INTO transfer_scans (transfer_id, mode, asset_id, epc, kind, damaged, scanned_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [transferId, mode, scan.assetId, scan.epc, 'matched', scan.damaged ? 1 : 0, scan.scannedAt],
  );
}

export async function deleteTransferScan(db: Db, transferId: string, mode: TransferMode, assetId: string): Promise<void> {
  await db.run('DELETE FROM transfer_scans WHERE transfer_id = ? AND mode = ? AND asset_id = ?', [transferId, mode, assetId]);
}

export async function loadTransferScans(db: Db, transferId: string, mode: TransferMode): Promise<TransferScanState[]> {
  const rows = await db.all<{ asset_id: string; epc: string | null; damaged: number; scanned_at: number }>(
    'SELECT asset_id, epc, damaged, scanned_at FROM transfer_scans WHERE transfer_id = ? AND mode = ? ORDER BY scanned_at DESC',
    [transferId, mode],
  );
  return rows.map((r) => ({ assetId: r.asset_id, epc: r.epc, damaged: r.damaged === 1, scannedAt: Number(r.scanned_at) }));
}

export async function clearTransferScans(db: Db, transferId: string, mode: TransferMode): Promise<void> {
  await db.run('DELETE FROM transfer_scans WHERE transfer_id = ? AND mode = ?', [transferId, mode]);
}

export async function countLocalScansByTransfer(db: Db): Promise<Map<string, number>> {
  const rows = await db.all<{ transfer_id: string; n: number }>('SELECT transfer_id, count(*) AS n FROM transfer_scans GROUP BY transfer_id');
  const map = new Map<string, number>();
  for (const r of rows) map.set(r.transfer_id, Number(r.n));
  return map;
}

/** Locally marks dispatched assets `in_transit`, updates cached transfer, clears local scans, and queues `transfer_dispatch`. */
export async function submitTransferDispatch(
  db: Db,
  input: {
    transferId: string;
    transferCode: string;
    epcs: string[];
    assetIds: string[];
    carrierNote?: string;
  },
): Promise<string> {
  const snap: Snapshot = await snapshot(db, input.assetIds);
  const nowIso = new Date().toISOString();
  await db.transaction(async (tx) => {
    for (const id of input.assetIds) {
      const row = (await tx.all<{ data: string }>('SELECT data FROM assets WHERE id = ?', [id]))[0];
      if (row) {
        const next = { ...JSON.parse(row.data), status: 'in_transit', last_seen_at: nowIso };
        await tx.run("UPDATE assets SET status = 'in_transit', last_seen_at = ?, data = ? WHERE id = ?", [nowIso, JSON.stringify(next), id]);
      }
    }
    await tx.run("UPDATE transfer_cache SET status = 'in_transit', direction = 'done' WHERE transfer_id = ?", [input.transferId]);
    await tx.run("DELETE FROM transfer_scans WHERE transfer_id = ? AND mode = 'dispatch'", [input.transferId]);
  });

  const outboxId = await enqueue(db, {
    kind: 'transfer_dispatch',
    entityId: input.transferId,
    payload: {
      label: `Dispatch ${input.transferCode}`,
      path: `transfers/${encodeURIComponent(input.transferId)}/dispatch`,
      body: {
        epcs: input.epcs,
        assetIds: input.assetIds,
        carrierNote: input.carrierNote?.trim() || undefined,
        scannedAt: nowIso,
      },
      snap,
    },
  });
  void flushOutbox();
  return outboxId;
}

/** Locally marks received assets in destination location, clears local scans, and queues `transfer_receive`. */
export async function submitTransferReceive(
  db: Db,
  input: {
    transferId: string;
    transferCode: string;
    epcs: string[];
    assetIds: string[];
    damagedEpcs: string[];
    damagedAssetIds: string[];
    toLocationId: string;
    partial: boolean;
  },
): Promise<string> {
  const snap: Snapshot = await snapshot(db, input.assetIds);
  const nowIso = new Date().toISOString();
  const damagedSet = new Set(input.damagedAssetIds);
  await db.transaction(async (tx) => {
    const loc = (await tx.all<{ path: string | null; name: string | null }>('SELECT path, name FROM locations WHERE id = ?', [input.toLocationId]))[0];
    for (const id of input.assetIds) {
      const row = (await tx.all<{ data: string }>('SELECT data FROM assets WHERE id = ?', [id]))[0];
      if (row) {
        const isDamaged = damagedSet.has(id);
        const next = {
          ...JSON.parse(row.data),
          status: 'in_use',
          location_id: input.toLocationId,
          location_path: loc?.path ?? null,
          location_name: loc?.name ?? null,
          last_seen_at: nowIso,
          ...(isDamaged ? { condition: 'damaged' } : {}),
        };
        await tx.run(
          `UPDATE assets SET status = 'in_use', location_id = ?, location_path = ?, last_seen_at = ?,
                  condition = CASE WHEN ? = 1 THEN 'damaged' ELSE condition END, data = ?
            WHERE id = ?`,
          [input.toLocationId, loc?.path ?? null, nowIso, isDamaged ? 1 : 0, JSON.stringify(next), id],
        );
      }
    }
    await tx.run(
      'UPDATE transfer_cache SET status = ?, direction = ? WHERE transfer_id = ?',
      [input.partial ? 'partially_received' : 'received', input.partial ? 'in' : 'done', input.transferId],
    );
    await tx.run("DELETE FROM transfer_scans WHERE transfer_id = ? AND mode = 'receive'", [input.transferId]);
  });

  const outboxId = await enqueue(db, {
    kind: 'transfer_receive',
    entityId: input.transferId,
    payload: {
      label: `Receive ${input.transferCode}`,
      path: `transfers/${encodeURIComponent(input.transferId)}/receive`,
      body: {
        epcs: input.epcs,
        assetIds: input.assetIds,
        damagedEpcs: input.damagedEpcs,
        damagedAssetIds: input.damagedAssetIds,
        toLocationId: input.toLocationId,
        scannedAt: nowIso,
      },
      snap,
    },
  });
  void flushOutbox();
  return outboxId;
}
