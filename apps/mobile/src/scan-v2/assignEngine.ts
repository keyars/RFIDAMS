import type { Db } from '../data/db/types';
import { adjustLocationTaggedCount } from './locationCounts';

export type OpenPrintBatch = {
  id: string;
  batchCode: string;
  totalItems: number;
  appliedItems: number;
  createdAt: string | null;
};

export type AssignAssetItem = {
  id: string;
  assetCode: string;
  name: string;
  categoryName: string | null;
  locationId: string | null;
  locationName: string | null;
  locationPath: string | null;
  currentEpc: string | null;
  tagState: string | null;
};

export type SweepRackGroup = {
  rackName: string;
  count: number;
  items: Array<{ id: string; assetId: string; epcPlanned: string; assetName: string; assetCode: string }>;
};

export type SweepSnapshot = {
  batchId: string;
  batchCode: string;
  totalCount: number;
  appliedCount: number;
  notReadCount: number;
  notReadGroups: SweepRackGroup[];
  plannedEpcSet: Set<string>;
  appliedEpcSet: Set<string>;
};

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Finds an open print batch covering the chosen location path (for SV-04 Method). */
export async function findOpenPrintBatchForLocation(db: Db, locationPath: string): Promise<OpenPrintBatch | null> {
  const pathLike = `${locationPath}.%`;
  const row = (
    await db.all<{
      id: string;
      batch_code: string;
      total_items: number;
      applied_items: number;
      created_at: string | null;
    }>(
      `SELECT b.id, b.batch_code, b.total_items, b.applied_items, b.created_at
         FROM print_batches b
        WHERE b.status IN ('ready', 'printed', 'partially_applied')
          AND EXISTS (
            SELECT 1 FROM print_batch_items i
            JOIN assets a ON a.id = i.asset_id
           WHERE i.print_batch_id = b.id
             AND (a.location_path = ? OR a.location_path LIKE ?)
          )
        ORDER BY b.created_at DESC
        LIMIT 1`,
      [locationPath, pathLike],
    )
  )[0];
  if (!row) return null;
  return {
    id: row.id,
    batchCode: row.batch_code,
    totalItems: row.total_items,
    appliedItems: row.applied_items,
    createdAt: row.created_at,
  };
}

/** Loads untagged and tagged asset slices for SV-04 Assign (list), capped per §7. */
export async function loadAssignListSnapshot(
  db: Db,
  locationPath: string,
): Promise<{
  total: number;
  taggedCount: number;
  notTaggedCount: number;
  notTagged: AssignAssetItem[];
  tagged: AssignAssetItem[];
}> {
  const pathLike = `${locationPath}.%`;
  const [counts, untaggedRows, taggedRows] = await Promise.all([
    db.all<{ total: number; tagged: number }>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN tag_state = 'tagged' OR current_epc IS NOT NULL THEN 1 ELSE 0 END) AS tagged
         FROM assets
        WHERE status NOT IN ('disposed', 'reverted')
          AND (location_path = ? OR location_path LIKE ?)`,
      [locationPath, pathLike],
    ),
    db.all<{
      id: string; asset_code: string; name: string; category_name: string | null;
      location_id: string | null; location_name: string | null; location_path: string | null;
      current_epc: string | null; tag_state: string | null;
    }>(
      `SELECT a.id, a.asset_code, a.name, c.name AS category_name, a.location_id, l.name AS location_name,
              a.location_path, a.current_epc, a.tag_state
         FROM assets a
         LEFT JOIN categories c ON c.id = a.category_id
         LEFT JOIN locations l ON l.id = a.location_id
        WHERE a.status NOT IN ('disposed', 'reverted')
          AND (a.location_path = ? OR a.location_path LIKE ?)
          AND (a.tag_state IS NULL OR a.tag_state <> 'tagged')
          AND a.current_epc IS NULL
        ORDER BY a.location_path ASC, a.asset_code ASC
        LIMIT 200`,
      [locationPath, pathLike],
    ),
    db.all<{
      id: string; asset_code: string; name: string; category_name: string | null;
      location_id: string | null; location_name: string | null; location_path: string | null;
      current_epc: string | null; tag_state: string | null;
    }>(
      `SELECT a.id, a.asset_code, a.name, c.name AS category_name, a.location_id, l.name AS location_name,
              a.location_path, a.current_epc, a.tag_state
         FROM assets a
         LEFT JOIN categories c ON c.id = a.category_id
         LEFT JOIN locations l ON l.id = a.location_id
        WHERE a.status NOT IN ('disposed', 'reverted')
          AND (a.location_path = ? OR a.location_path LIKE ?)
          AND (a.tag_state = 'tagged' OR a.current_epc IS NOT NULL)
        ORDER BY a.name ASC
        LIMIT 200`,
      [locationPath, pathLike],
    ),
  ]);

  const total = Number(counts[0]?.total ?? 0);
  const taggedCount = Number(counts[0]?.tagged ?? 0);
  const mapRow = (r: (typeof untaggedRows)[number]): AssignAssetItem => ({
    id: r.id,
    assetCode: r.asset_code,
    name: r.name,
    categoryName: r.category_name,
    locationId: r.location_id,
    locationName: r.location_name,
    locationPath: r.location_path,
    currentEpc: r.current_epc,
    tagState: r.tag_state,
  });

  return {
    total,
    taggedCount,
    notTaggedCount: Math.max(0, total - taggedCount),
    notTagged: untaggedRows.map(mapRow),
    tagged: taggedRows.map(mapRow),
  };
}

/** Loads sweep progress & rack-grouped unread labels (biggest gaps first, §9 SV-04 Sweep). */
export async function loadSweepSnapshot(db: Db, printBatchId: string): Promise<SweepSnapshot | null> {
  const b = (
    await db.all<{ id: string; batch_code: string }>(`SELECT id, batch_code FROM print_batches WHERE id = ? LIMIT 1`, [printBatchId])
  )[0];
  if (!b) return null;

  const items = await db.all<{
    id: string;
    asset_id: string;
    epc_planned: string;
    state: string;
    location_name: string | null;
    asset_name: string | null;
    asset_code: string | null;
  }>(
    `SELECT i.id, i.asset_id, i.epc_planned, i.state, i.location_name,
            COALESCE(a.name, 'Asset') AS asset_name, COALESCE(a.asset_code, '') AS asset_code
       FROM print_batch_items i
       LEFT JOIN assets a ON a.id = i.asset_id
      WHERE i.print_batch_id = ? AND i.state <> 'voided'`,
    [printBatchId],
  );

  const plannedEpcSet = new Set<string>();
  const appliedEpcSet = new Set<string>();
  const byRack = new Map<string, SweepRackGroup>();

  for (const it of items) {
    const epc = it.epc_planned.toUpperCase();
    plannedEpcSet.add(epc);
    if (it.state === 'applied') {
      appliedEpcSet.add(epc);
    } else {
      const rack = it.location_name || 'Unassigned rack';
      if (!byRack.has(rack)) byRack.set(rack, { rackName: rack, count: 0, items: [] });
      const g = byRack.get(rack)!;
      g.count++;
      if (g.items.length < 50) {
        g.items.push({
          id: it.id,
          assetId: it.asset_id,
          epcPlanned: epc,
          assetName: it.asset_name ?? 'Asset',
          assetCode: it.asset_code ?? '',
        });
      }
    }
  }

  const notReadGroups = [...byRack.values()].sort((a, b) => b.count - a.count);
  return {
    batchId: b.id,
    batchCode: b.batch_code,
    totalCount: items.length,
    appliedCount: appliedEpcSet.size,
    notReadCount: Math.max(0, items.length - appliedEpcSet.size),
    notReadGroups,
    plannedEpcSet,
    appliedEpcSet,
  };
}

/**
 * §7 Sweep rule: flushes up to 500 applied EPCs in one SQLite transaction + one `labels_applied` outbox item.
 */
export async function flushSweepAppliedBatch(db: Db, printBatchId: string, epcs: string[]): Promise<number> {
  const unique = [...new Set(epcs.map((e) => e.trim().toUpperCase()).filter(Boolean))].slice(0, 500);
  if (unique.length === 0) return 0;

  const placeholders = unique.map(() => '?').join(', ');
  const matched = await db.all<{ id: string; asset_id: string; epc_planned: string; location_id: string | null }>(
    `SELECT i.id, i.asset_id, i.epc_planned, a.location_id
       FROM print_batch_items i
       LEFT JOIN assets a ON a.id = i.asset_id
      WHERE i.print_batch_id = ? AND UPPER(i.epc_planned) IN (${placeholders}) AND i.state = 'printed'`,
    [printBatchId, ...unique],
  );
  if (matched.length === 0) return 0;

  const now = Date.now();
  const locDeltas = new Map<string, number>();

  await db.transaction(async (tx) => {
    for (const m of matched) {
      await tx.run(`UPDATE print_batch_items SET state = 'applied' WHERE id = ?`, [m.id]);
      await tx.run(`UPDATE assets SET tag_state = 'tagged', current_epc = ? WHERE id = ?`, [m.epc_planned, m.asset_id]);
      await tx.run(
        `INSERT OR REPLACE INTO asset_tags (id, asset_id, epc, state, data) VALUES (?, ?, ?, 'active', ?)`,
        [makeId('tag'), m.asset_id, m.epc_planned, JSON.stringify({ epc: m.epc_planned, state: 'active' })],
      );
      if (m.location_id) locDeltas.set(m.location_id, (locDeltas.get(m.location_id) ?? 0) + 1);
    }
    await tx.run(
      `UPDATE print_batches
          SET applied_items = (SELECT COUNT(*) FROM print_batch_items WHERE print_batch_id = ? AND state = 'applied')
        WHERE id = ?`,
      [printBatchId, printBatchId],
    );
    await tx.run(
      `INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status)
       VALUES (?, 'labels_applied', ?, ?, ?, 0, 'waiting')`,
      [
        makeId('la'),
        printBatchId,
        JSON.stringify({ kind: 'labels_applied', printBatchId, epcs: matched.map((m) => m.epc_planned.toUpperCase()) }),
        now,
      ],
    );
  });

  for (const [locId, delta] of locDeltas) {
    await adjustLocationTaggedCount(db, locId, delta);
  }
  return matched.length;
}

/** §7 Keypad search: fast suffix match on `code_suffix` or ends-with on `asset_code`. */
export async function searchByCodeSuffix(
  db: Db,
  digits: string,
  locationPath?: string | null,
): Promise<Array<{ id: string; name: string; code: string; subline: string; currentEpc: string | null }>> {
  const clean = digits.trim().toUpperCase();
  if (!clean) return [];
  const params: string[] = [`%${clean}`, `%${clean}%`];
  let where = `a.status NOT IN ('disposed', 'reverted') AND (UPPER(a.asset_code) LIKE ? OR UPPER(COALESCE(a.code_suffix, '')) LIKE ?)`;
  if (locationPath) {
    where += ` AND (a.location_path = ? OR a.location_path LIKE ?)`;
    params.push(locationPath, `${locationPath}.%`);
  }
  const rows = await db.all<{ id: string; name: string; asset_code: string; loc_name: string | null; current_epc: string | null }>(
    `SELECT a.id, a.name, a.asset_code, l.name AS loc_name, a.current_epc
       FROM assets a
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE ${where}
      ORDER BY a.asset_code ASC
      LIMIT 20`,
    params,
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    code: r.asset_code,
    subline: r.loc_name ?? 'No location',
    currentEpc: r.current_epc,
  }));
}

/** Loads untagged assets in walk order (`location_path ASC, asset_code ASC`) for SV-04 Queue. */
export async function loadWalkQueue(db: Db, locationPath: string): Promise<AssignAssetItem[]> {
  const pathLike = `${locationPath}.%`;
  const rows = await db.all<{
    id: string; asset_code: string; name: string; category_name: string | null;
    location_id: string | null; location_name: string | null; location_path: string | null;
    current_epc: string | null; tag_state: string | null;
  }>(
    `SELECT a.id, a.asset_code, a.name, c.name AS category_name, a.location_id, l.name AS location_name,
            a.location_path, a.current_epc, a.tag_state
       FROM assets a
       LEFT JOIN categories c ON c.id = a.category_id
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE a.status NOT IN ('disposed', 'reverted')
        AND (a.location_path = ? OR a.location_path LIKE ?)
        AND (a.tag_state IS NULL OR a.tag_state <> 'tagged')
        AND a.current_epc IS NULL
      ORDER BY a.location_path ASC, a.asset_code ASC
      LIMIT 500`,
    [locationPath, pathLike],
  );
  return rows.map((r) => ({
    id: r.id,
    assetCode: r.asset_code,
    name: r.name,
    categoryName: r.category_name,
    locationId: r.location_id,
    locationName: r.location_name,
    locationPath: r.location_path,
    currentEpc: r.current_epc,
    tagState: r.tag_state,
  }));
}
