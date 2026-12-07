import { ApiError, handheldCall } from '../api/client';
import type { Db } from '../data/db/types';
import { useDevice } from '../device/deviceStore';
import { enqueue } from '../outbox/outbox';
import type { TagRead } from '../reader/types';
import { newId } from '../util/id';

export type AssetCandidate = {
  kind: 'asset';
  epc: string;
  rssi: number | null;
  count: number;
  assetId: string;
  code: string;
  name: string;
  status: string;
  locationPath: string | null;
  lost: boolean;
};

export type RemoteAssetCandidate = {
  kind: 'remote_asset';
  epc: string;
  rssi: number | null;
  count: number;
  assetId: string;
  code: string;
  name: string;
  place: string | null;
};

export type LocationCandidate = {
  kind: 'location';
  epc: string;
  rssi: number | null;
  count: number;
  locationId: string;
  name: string;
  path: string;
};

export type UnknownCandidate = {
  kind: 'unknown';
  epc: string;
  rssi: number | null;
  count: number;
};

export type LookupCandidate = AssetCandidate | RemoteAssetCandidate | LocationCandidate | UnknownCandidate;

export type LookupOutcome =
  | { action: 'empty' }
  | { action: 'single'; candidate: LookupCandidate }
  | { action: 'multiple'; candidates: LookupCandidate[] };

export function formatEpc(epc: string): string {
  const clean = epc.trim().toUpperCase();
  return clean.replace(/(.{4})(?=.)/g, '$1 ');
}

function mergeReads(reads: TagRead[]): Array<{ epc: string; rssi: number | null; count: number }> {
  const map = new Map<string, { epc: string; rssi: number | null; count: number }>();
  for (const r of reads) {
    const epc = r.epc.trim().toUpperCase();
    if (!epc) continue;
    const cur = map.get(epc);
    if (!cur) {
      map.set(epc, { epc, rssi: r.rssi, count: r.count });
    } else {
      cur.count += r.count;
      if (r.rssi !== null && (cur.rssi === null || r.rssi > cur.rssi)) cur.rssi = r.rssi;
    }
  }
  return Array.from(map.values()).sort((a, b) => {
    if (a.rssi === null && b.rssi === null) return b.count - a.count;
    if (a.rssi === null) return 1;
    if (b.rssi === null) return -1;
    return b.rssi - a.rssi;
  });
}

type RemoteHolder = { assetId: string; code: string; name: string; place?: string | null };

/**
 * Resolves a burst of UHF RFID reads offline-first against SQLite, with an optional
 * online server fallback (`GET tags/lookup?epc=`) for tags not downloaded locally.
 */
export async function resolveScannedTags(
  db: Db,
  reads: TagRead[],
  opts: { allowServerFallback?: boolean } = {},
): Promise<LookupCandidate[]> {
  const merged = mergeReads(reads);
  if (merged.length === 0) return [];
  const epcs = merged.map((m) => m.epc);

  // 1. Location tags
  const locRows = await db.all<{ id: string; name: string | null; path: string | null; epc: string | null }>(
    "SELECT id, name, path, upper(json_extract(data, '$.location_tag_epc')) AS epc FROM locations WHERE json_extract(data, '$.location_tag_epc') IS NOT NULL",
  );
  const locByEpc = new Map<string, { id: string; name: string; path: string }>();
  for (const l of locRows) {
    if (l.epc) locByEpc.set(l.epc, { id: l.id, name: l.name ?? 'Location', path: l.path ?? l.name ?? '' });
  }

  // 2. Local assets via asset_tags OR assets.current_epc
  const marks = epcs.map(() => '?').join(',');
  const tagAssets = await db.all<{
    epc: string; id: string; asset_code: string | null; name: string | null; status: string | null; location_path: string | null;
  }>(
    `SELECT upper(t.epc) AS epc, a.id, a.asset_code, a.name, a.status, a.location_path
       FROM asset_tags t JOIN assets a ON a.id = t.asset_id
      WHERE t.state = 'active' AND upper(t.epc) IN (${marks})`,
    epcs,
  );
  const directAssets = await db.all<{
    epc: string; id: string; asset_code: string | null; name: string | null; status: string | null; location_path: string | null;
  }>(
    `SELECT upper(current_epc) AS epc, id, asset_code, name, status, location_path
       FROM assets
      WHERE current_epc IS NOT NULL AND upper(current_epc) IN (${marks})`,
    epcs,
  );
  const lostSet = new Set(
    (await db.all<{ asset_id: string }>("SELECT asset_id FROM missing_cases WHERE status IN ('missing', 'watching', 'write_off_requested')"))
      .map((r) => r.asset_id),
  );
  const assetByEpc = new Map<string, Omit<AssetCandidate, 'kind' | 'rssi' | 'count'>>();
  for (const a of [...directAssets, ...tagAssets]) {
    assetByEpc.set(a.epc, {
      epc: a.epc,
      assetId: a.id,
      code: a.asset_code ?? 'Asset',
      name: a.name ?? a.asset_code ?? 'Unnamed asset',
      status: a.status ?? 'active',
      locationPath: a.location_path,
      lost: a.status === 'missing' || lostSet.has(a.id),
    });
  }

  // 3. Server fallback for unknown EPCs (capped at 6 to keep lookup snappy)
  const remoteByEpc = new Map<string, RemoteHolder>();
  const d = useDevice.getState();
  if (opts.allowServerFallback !== false && d.server && d.deviceId && d.token) {
    const unknownEpcs = epcs.filter((e) => !locByEpc.has(e) && !assetByEpc.has(e)).slice(0, 6);
    await Promise.all(
      unknownEpcs.map(async (epc) => {
        try {
          const res = await handheldCall<{ holder: RemoteHolder | null }>(
            'GET',
            `tags/lookup?epc=${encodeURIComponent(epc)}`,
            { server: d.server!, deviceId: d.deviceId!, token: d.token!, timeoutMs: 4000 },
          );
          if (res?.holder?.assetId) remoteByEpc.set(epc, res.holder);
        } catch { /* offline or not permitted */ }
      }),
    );
  }

  return merged.map((m): LookupCandidate => {
    const loc = locByEpc.get(m.epc);
    if (loc) return { kind: 'location', epc: m.epc, rssi: m.rssi, count: m.count, locationId: loc.id, name: loc.name, path: loc.path };
    const local = assetByEpc.get(m.epc);
    if (local) return { kind: 'asset', ...local, rssi: m.rssi, count: m.count };
    const remote = remoteByEpc.get(m.epc);
    if (remote) {
      return {
        kind: 'remote_asset',
        epc: m.epc,
        rssi: m.rssi,
        count: m.count,
        assetId: remote.assetId,
        code: remote.code,
        name: remote.name,
        place: remote.place ?? null,
      };
    }
    return { kind: 'unknown', epc: m.epc, rssi: m.rssi, count: m.count };
  });
}

/** Resolves a scanned barcode/QR string or manually typed code/serial/EPC against local SQLite. */
export async function resolveBarcodeOrText(db: Db, raw: string): Promise<LookupCandidate[]> {
  const q = raw.trim();
  if (!q) return [];
  const upper = q.toUpperCase();
  const rows = await db.all<{
    id: string; asset_code: string | null; name: string | null; status: string | null; location_path: string | null; current_epc: string | null;
  }>(
    `SELECT id, asset_code, name, status, location_path, current_epc
       FROM assets
      WHERE upper(coalesce(barcode_value, '')) = ?
         OR upper(coalesce(current_epc, '')) = ?
         OR upper(coalesce(asset_code, '')) = ?
         OR upper(coalesce(serial_number, '')) = ?
         OR id IN (SELECT asset_id FROM asset_tags WHERE state = 'active' AND upper(epc) = ?)
      ORDER BY asset_code ASC LIMIT 10`,
    [upper, upper, upper, upper, upper],
  );
  if (rows.length > 0) {
    const lostSet = new Set(
      (await db.all<{ asset_id: string }>("SELECT asset_id FROM missing_cases WHERE status IN ('missing', 'watching', 'write_off_requested')"))
        .map((r) => r.asset_id),
    );
    return rows.map((a) => ({
      kind: 'asset',
      epc: a.current_epc?.toUpperCase() ?? upper,
      rssi: null,
      count: 1,
      assetId: a.id,
      code: a.asset_code ?? 'Asset',
      name: a.name ?? a.asset_code ?? 'Unnamed asset',
      status: a.status ?? 'active',
      locationPath: a.location_path,
      lost: a.status === 'missing' || lostSet.has(a.id),
    }));
  }
  // If it looks like a hex EPC (8–64 hex chars), also try resolveScannedTags (with server fallback)
  if (/^[0-9A-F]{8,64}$/.test(upper)) {
    return resolveScannedTags(db, [{ epc: upper, rssi: null, count: 1, at: Date.now() }]);
  }
  return [];
}

export function classifyLookupOutcome(candidates: LookupCandidate[]): LookupOutcome {
  if (candidates.length === 0) return { action: 'empty' };
  if (candidates.length === 1) return { action: 'single', candidate: candidates[0]! };
  return { action: 'multiple', candidates };
}

/** Reports an unknown tag to the office online, or queues it in the outbox if offline. */
export async function reportUnknownTag(
  db: Db,
  input: { epc: string; locationId?: string | null; note?: string | null },
): Promise<{ queued: boolean; id?: string }> {
  const epc = input.epc.trim().toUpperCase();
  const body = {
    epc,
    locationId: input.locationId || undefined,
    note: input.note?.trim() || undefined,
    seenAt: new Date().toISOString(),
  };
  const d = useDevice.getState();
  if (d.server && d.deviceId && d.token) {
    try {
      const q = d.workingBranch?.id ? `?branch=${encodeURIComponent(d.workingBranch.id)}` : '';
      const res = await handheldCall<{ id: string }>('POST', `unknown-tags${q}`, {
        server: d.server,
        deviceId: d.deviceId,
        token: d.token,
        body,
      });
      return { queued: false, id: res.id };
    } catch (e) {
      if (!(e instanceof ApiError && e.network)) throw e;
    }
  }
  const outboxId = await enqueue(db, {
    kind: 'unknown_tag',
    entityId: epc,
    payload: { label: `Unknown tag …${epc.slice(-6)}`, path: 'unknown-tags', body, snap: null },
  });
  return { queued: true, id: outboxId };
}

/** Records a best-effort lookup sighting when online. Never throws. */
export async function recordLookupSighting(epc: string, rssi: number | null): Promise<void> {
  const d = useDevice.getState();
  if (!d.server || !d.deviceId || !d.token || !d.workingBranch?.id) return;
  try {
    await handheldCall('POST', `sightings?branch=${encodeURIComponent(d.workingBranch.id)}`, {
      server: d.server,
      deviceId: d.deviceId,
      token: d.token,
      body: {
        source: 'lookup',
        reads: [{ epc: epc.trim().toUpperCase(), rssi: rssi ?? undefined, seenAt: new Date().toISOString() }],
      },
      timeoutMs: 4000,
    });
  } catch { /* best-effort only */ }
}

/** Binds an unknown EPC to an untagged asset on the server and updates local SQLite immediately. */
export async function bindUnknownTagToAsset(
  db: Db,
  input: { epc: string; assetId: string },
): Promise<void> {
  const epc = input.epc.trim().toUpperCase();
  const d = useDevice.getState();
  if (!d.server || !d.deviceId || !d.token || !d.workingBranch?.id) {
    throw new Error('Connect to the server to assign a tag to an asset.');
  }
  await handheldCall('POST', `tags/bind?branch=${encodeURIComponent(d.workingBranch.id)}`, {
    server: d.server,
    deviceId: d.deviceId,
    token: d.token,
    body: { assetId: input.assetId, epc, clientOpId: newId() },
  });
  await db.run("UPDATE assets SET current_epc = ?, tag_state = 'tagged' WHERE id = ?", [epc, input.assetId]);
  await db.run(
    "INSERT OR REPLACE INTO asset_tags (id, asset_id, epc, state, data) VALUES (?, ?, ?, 'active', ?)",
    [newId(), input.assetId, epc, JSON.stringify({ asset_id: input.assetId, epc, state: 'active' })],
  );
}
