import type { Db } from '../data/db/types';

export type ImagerMatch =
  | {
      kind: 'tag_label' | 'tag_epc' | 'old_tag';
      epc: string;
      tagId: string;
      assetId: string;
      assetCode: string;
      assetName: string;
      locationId: string | null;
      locationName: string | null;
      replaceReason?: string | null;
    }
  | {
      kind: 'print_label';
      epc: string;
      printBatchId: string;
      itemId: string;
      assetId: string;
      assetCode: string;
      assetName: string;
      state: string;
    }
  | {
      kind: 'asset_label';
      assetId: string;
      assetCode: string;
      assetName: string;
      tagState: string | null;
      currentEpc: string | null;
      locationId: string | null;
      locationName: string | null;
    }
  | {
      kind: 'location_qr';
      locationId: string;
      branchId: string | null;
      code: string | null;
      name: string;
      path: string;
      wrongBranch: boolean;
    }
  | {
      kind: 'unassigned_epc';
      epc: string;
    }
  | {
      kind: 'none';
      raw: string;
    };

const HEX_EPC_RE = /^[0-9A-F]{8,64}$/;

/**
 * Matches a 2D imager scan (QR or barcode) locally in SQLite using §6's exact 5-step priority order:
 *  1. asset_tags.label_qr / label_barcode
 *  2. print_batch_items.label_qr / label_barcode / epc_planned
 *  3. asset_tags.epc (exact EPC)
 *  4. assets.barcode_value / qr_value / asset_code
 *  5. locations.location_tag_qr / code
 */
export async function matchImagerCode(
  db: Db,
  rawCode: string,
  currentBranchId?: string | null,
): Promise<ImagerMatch> {
  const trimmed = rawCode.trim();
  if (!trimmed) return { kind: 'none', raw: rawCode };
  const upper = trimmed.toUpperCase();

  // 1. asset_tags.label_qr / label_barcode (active first, then replaced)
  const tagByLabel = (await db.all<{
    id: string;
    epc: string;
    state: string;
    asset_id: string;
    asset_code: string;
    asset_name: string;
    location_id: string | null;
    location_name: string | null;
    tag_data: string;
  }>(
    `SELECT t.id, t.epc, t.state, t.asset_id, a.asset_code, a.name AS asset_name,
            a.location_id, l.name AS location_name, t.data AS tag_data
       FROM asset_tags t
       JOIN assets a ON a.id = t.asset_id
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE t.state IN ('active', 'replaced')
        AND (
          UPPER(COALESCE(json_extract(t.data, '$.label_qr'), '')) = ?
          OR UPPER(COALESCE(json_extract(t.data, '$.label_barcode'), '')) = ?
        )
      ORDER BY CASE WHEN t.state = 'active' THEN 0 ELSE 1 END
      LIMIT 1`,
    [upper, upper],
  ))[0];
  if (tagByLabel) {
    let replaceReason: string | null = null;
    try {
      replaceReason = (JSON.parse(tagByLabel.tag_data) as { replace_reason?: string | null }).replace_reason ?? null;
    } catch { /* ignore */ }
    return {
      kind: tagByLabel.state === 'replaced' ? 'old_tag' : 'tag_label',
      epc: tagByLabel.epc,
      tagId: tagByLabel.id,
      assetId: tagByLabel.asset_id,
      assetCode: tagByLabel.asset_code,
      assetName: tagByLabel.asset_name,
      locationId: tagByLabel.location_id,
      locationName: tagByLabel.location_name,
      replaceReason,
    };
  }

  // 2. print_batch_items (present after Migration 8; safely ignored if table does not exist yet)
  try {
    const pbi = (await db.all<{
      id: string;
      print_batch_id: string;
      asset_id: string;
      epc_planned: string;
      state: string;
      asset_code: string;
      asset_name: string;
    }>(
      `SELECT p.id, p.print_batch_id, p.asset_id, p.epc_planned, p.state,
              COALESCE(a.asset_code, '') AS asset_code, COALESCE(a.name, '') AS asset_name
         FROM print_batch_items p
         LEFT JOIN assets a ON a.id = p.asset_id
        WHERE UPPER(COALESCE(p.label_qr, '')) = ?
           OR UPPER(COALESCE(p.label_barcode, '')) = ?
           OR UPPER(COALESCE(p.epc_planned, '')) = ?
        LIMIT 1`,
      [upper, upper, upper],
    ))[0];
    if (pbi) {
      return {
        kind: 'print_label',
        epc: pbi.epc_planned,
        printBatchId: pbi.print_batch_id,
        itemId: pbi.id,
        assetId: pbi.asset_id,
        assetCode: pbi.asset_code,
        assetName: pbi.asset_name,
        state: pbi.state,
      };
    }
  } catch {
    // print_batch_items table not created yet (added in S4 Migration 8)
  }

  // 3. asset_tags.epc (exact EPC)
  const tagByEpc = (await db.all<{
    id: string;
    epc: string;
    state: string;
    asset_id: string;
    asset_code: string;
    asset_name: string;
    location_id: string | null;
    location_name: string | null;
    tag_data: string;
  }>(
    `SELECT t.id, t.epc, t.state, t.asset_id, a.asset_code, a.name AS asset_name,
            a.location_id, l.name AS location_name, t.data AS tag_data
       FROM asset_tags t
       JOIN assets a ON a.id = t.asset_id
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE t.state IN ('active', 'replaced') AND UPPER(t.epc) = ?
      ORDER BY CASE WHEN t.state = 'active' THEN 0 ELSE 1 END
      LIMIT 1`,
    [upper],
  ))[0];
  if (tagByEpc) {
    let replaceReason: string | null = null;
    try {
      replaceReason = (JSON.parse(tagByEpc.tag_data) as { replace_reason?: string | null }).replace_reason ?? null;
    } catch { /* ignore */ }
    return {
      kind: tagByEpc.state === 'replaced' ? 'old_tag' : 'tag_epc',
      epc: tagByEpc.epc,
      tagId: tagByEpc.id,
      assetId: tagByEpc.asset_id,
      assetCode: tagByEpc.asset_code,
      assetName: tagByEpc.asset_name,
      locationId: tagByEpc.location_id,
      locationName: tagByEpc.location_name,
      replaceReason,
    };
  }

  // 4. assets.barcode_value / qr_value / asset_code
  const asset = (await db.all<{
    id: string;
    asset_code: string;
    name: string;
    tag_state: string | null;
    current_epc: string | null;
    location_id: string | null;
    location_name: string | null;
  }>(
    `SELECT a.id, a.asset_code, a.name, a.tag_state, a.current_epc, a.location_id, l.name AS location_name
       FROM assets a
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE UPPER(COALESCE(a.barcode_value, '')) = ?
         OR UPPER(COALESCE(json_extract(a.data, '$.qr_value'), '')) = ?
         OR UPPER(COALESCE(a.asset_code, '')) = ?
      LIMIT 1`,
    [upper, upper, upper],
  ))[0];
  if (asset) {
    return {
      kind: 'asset_label',
      assetId: asset.id,
      assetCode: asset.asset_code,
      assetName: asset.name,
      tagState: asset.tag_state,
      currentEpc: asset.current_epc,
      locationId: asset.location_id,
      locationName: asset.location_name,
    };
  }

  // 5. locations.location_tag_qr / code
  const loc = (await db.all<{
    id: string;
    name: string;
    path: string;
    data: string;
  }>(
    `SELECT id, name, path, data
       FROM locations
      WHERE UPPER(COALESCE(json_extract(data, '$.location_tag_qr'), '')) = ?
         OR UPPER(COALESCE(json_extract(data, '$.code'), '')) = ?
      LIMIT 1`,
    [upper, upper],
  ))[0];
  if (loc) {
    let code: string | null = null;
    let branchId: string | null = null;
    try {
      const parsed = JSON.parse(loc.data) as { code?: string | null; branch_id?: string | null };
      code = parsed.code ?? null;
      branchId = parsed.branch_id ?? null;
    } catch { /* ignore */ }
    const wrongBranch = !!(currentBranchId && branchId && branchId !== currentBranchId);
    return {
      kind: 'location_qr',
      locationId: loc.id,
      branchId,
      code,
      name: loc.name,
      path: loc.path,
      wrongBranch,
    };
  }

  // 6. Unassigned raw hex EPC vs unknown string
  if (HEX_EPC_RE.test(upper)) {
    return { kind: 'unassigned_epc', epc: upper };
  }
  return { kind: 'none', raw: trimmed };
}
