import type { Db } from '../data/db/types';

export type VerifiedAssetInfo = {
  id: string;
  assetCode: string;
  name: string;
  categoryName: string | null;
  status: string;
  homeLocationId: string | null;
  homeLocationName: string | null;
  homeLocationPath: string | null;
  custodianName: string | null;
  lastSeenAt: string | null;
  epc: string | null;
};

export type VerifyRoom = {
  id: string;
  name: string;
  path: string;
};

export type VerifyResolution =
  | { kind: 'verified'; asset: VerifiedAssetInfo; needsLocationQuestion: boolean }
  | { kind: 'elsewhere'; asset: VerifiedAssetInfo; currentRoom: VerifyRoom }
  | { kind: 'not_assigned'; epc: string }
  | { kind: 'old_tag'; epc: string; assetName: string; replaceReason: string | null };

export type VerifiedTodayRow = {
  id: string;
  assetId: string;
  assetName: string;
  assetCode: string;
  locationName: string | null;
  at: number;
};

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function fetchAssetInfo(db: Db, assetId: string): Promise<VerifiedAssetInfo | null> {
  const row = (
    await db.all<{
      id: string;
      asset_code: string;
      name: string;
      category_name: string | null;
      status: string;
      location_id: string | null;
      location_name: string | null;
      location_path: string | null;
      custodian_name: string | null;
      last_seen_at: string | null;
      current_epc: string | null;
    }>(
      `SELECT a.id, a.asset_code, a.name, c.name AS category_name, a.status,
              a.location_id, l.name AS location_name, a.location_path,
              e.full_name AS custodian_name, a.last_seen_at, a.current_epc
         FROM assets a
         LEFT JOIN categories c ON c.id = a.category_id
         LEFT JOIN locations l ON l.id = a.location_id
         LEFT JOIN employees e ON e.id = a.custodian_employee_id
        WHERE a.id = ?
        LIMIT 1`,
      [assetId],
    )
  )[0];
  if (!row) return null;
  return {
    id: row.id,
    assetCode: row.asset_code,
    name: row.name,
    categoryName: row.category_name,
    status: row.status,
    homeLocationId: row.location_id,
    homeLocationName: row.location_name,
    homeLocationPath: row.location_path,
    custodianName: row.custodian_name,
    lastSeenAt: row.last_seen_at,
    epc: row.current_epc,
  };
}

/** Resolves an EPC (or known assetId from barcode/QR) against local SQLite + optional current room QR. */
export async function resolveVerifyTarget(
  db: Db,
  input: { epc?: string; assetId?: string },
  currentRoom: VerifyRoom | null,
): Promise<VerifyResolution> {
  let asset: VerifiedAssetInfo | null = null;
  const epcUpper = input.epc?.trim().toUpperCase();

  if (input.assetId) {
    asset = await fetchAssetInfo(db, input.assetId);
  } else if (epcUpper) {
    const tag = (
      await db.all<{ asset_id: string; state: string; replace_reason: string | null; asset_name: string | null }>(
        `SELECT t.asset_id, t.state, t.replace_reason, a.name AS asset_name
           FROM asset_tags t
           LEFT JOIN assets a ON a.id = t.asset_id
          WHERE UPPER(t.epc) = ? AND t.state IN ('active', 'replaced')
          ORDER BY CASE WHEN t.state = 'active' THEN 0 ELSE 1 END
          LIMIT 1`,
        [epcUpper],
      )
    )[0];

    if (!tag) {
      return { kind: 'not_assigned', epc: epcUpper };
    }
    if (tag.state === 'replaced') {
      return {
        kind: 'old_tag',
        epc: epcUpper,
        assetName: tag.asset_name ?? 'an asset',
        replaceReason: tag.replace_reason,
      };
    }
    asset = await fetchAssetInfo(db, tag.asset_id);
  }

  if (!asset) {
    return { kind: 'not_assigned', epc: epcUpper ?? '' };
  }

  if (!currentRoom) {
    return { kind: 'verified', asset, needsLocationQuestion: true };
  }

  const inRoom =
    asset.homeLocationId === currentRoom.id ||
    (!!asset.homeLocationPath &&
      (asset.homeLocationPath === currentRoom.path || asset.homeLocationPath.startsWith(`${currentRoom.path}.`)));

  if (inRoom) {
    return { kind: 'verified', asset, needsLocationQuestion: false };
  }
  return { kind: 'elsewhere', asset, currentRoom };
}

/** Writes an `asset_verified` event to the outbox (§4.2) and updates local `last_seen_at`. */
export async function recordAssetVerifiedV2(
  db: Db,
  opts: {
    assetId: string;
    locationId?: string | null;
    source: 'rfid' | 'label_code' | 'asset_code';
  },
): Promise<string> {
  const id = makeId('av');
  const now = Date.now();
  const iso = new Date(now).toISOString();

  await db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status)
       VALUES (?, 'asset_verified', ?, ?, ?, 0, 'waiting')`,
      [
        id,
        opts.assetId,
        JSON.stringify({
          kind: 'asset_verified',
          assetId: opts.assetId,
          locationId: opts.locationId ?? undefined,
          source: opts.source,
          at: iso,
        }),
        now,
      ],
    );
    if (opts.locationId) {
      await tx.run(`UPDATE assets SET last_seen_at = ?, last_seen_location_id = ? WHERE id = ?`, [iso, opts.locationId, opts.assetId]);
    } else {
      await tx.run(`UPDATE assets SET last_seen_at = ? WHERE id = ?`, [iso, opts.assetId]);
    }
  });
  return id;
}

/** Loads today's verified assets from the local outbox for the VERIFIED TODAY section. */
export async function loadVerifiedToday(db: Db): Promise<VerifiedTodayRow[]> {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const rows = await db.all<{
    id: string;
    entity_id: string;
    created_at: number;
    asset_name: string | null;
    asset_code: string | null;
    loc_name: string | null;
  }>(
    `SELECT o.id, o.entity_id, o.created_at,
            COALESCE(a.name, 'Asset') AS asset_name,
            COALESCE(a.asset_code, '') AS asset_code,
            l.name AS loc_name
       FROM outbox o
       LEFT JOIN assets a ON a.id = o.entity_id
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE o.kind = 'asset_verified' AND o.created_at >= ?
      ORDER BY o.created_at DESC
      LIMIT 20`,
    [startOfDay.getTime()],
  );
  return rows.map((r) => ({
    id: r.id,
    assetId: r.entity_id,
    assetName: r.asset_name ?? 'Asset',
    assetCode: r.asset_code ?? '',
    locationName: r.loc_name,
    at: r.created_at,
  }));
}
