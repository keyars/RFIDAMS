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

export type ParsedQr = {
  raw: string;
  upper: string;
  hintKind: 'AST' | 'LOC' | null;
  extractedCode: string | null;
  extractedUpper: string | null;
};

/**
 * Extracts the underlying asset or location code from printed QR payloads:
 *  - Public-link URLs: https://<host>/q/<company>/AST/<assetCode> or /q/<company>/LOC/<locationCode>
 *  - Plain location QR: LOC:<locationCode>
 *  - Generic URL with ?code=... or trailing path segment
 */
export function parseScannedQr(rawCode: string): ParsedQr {
  const raw = rawCode.trim();
  const upper = raw.toUpperCase();
  if (!raw) return { raw, upper, hintKind: null, extractedCode: null, extractedUpper: null };

  const qMatch = raw.match(/\/q\/[^/]+\/(AST|LOC)\/([^/?#]+)/i);
  if (qMatch) {
    const hintKind = qMatch[1]!.toUpperCase() as 'AST' | 'LOC';
    let code = qMatch[2]!;
    try { code = decodeURIComponent(code); } catch { /* keep raw */ }
    code = code.trim();
    return { raw, upper, hintKind, extractedCode: code || null, extractedUpper: code ? code.toUpperCase() : null };
  }

  const locPrefix = raw.match(/^LOC:(.+)$/i);
  if (locPrefix) {
    const code = locPrefix[1]!.trim();
    return { raw, upper, hintKind: 'LOC', extractedCode: code || null, extractedUpper: code ? code.toUpperCase() : null };
  }

  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      const qp = u.searchParams.get('code') ?? u.searchParams.get('assetCode') ?? u.searchParams.get('asset_code');
      const seg = qp ?? u.pathname.split('/').filter(Boolean).pop() ?? null;
      if (seg) {
        let code = seg;
        try { code = decodeURIComponent(code); } catch { /* keep raw */ }
        code = code.trim();
        return { raw, upper, hintKind: null, extractedCode: code || null, extractedUpper: code ? code.toUpperCase() : null };
      }
    } catch { /* ignore malformed URL */ }
  }

  return { raw, upper, hintKind: null, extractedCode: null, extractedUpper: null };
}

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
  const parsed = parseScannedQr(rawCode);
  const trimmed = parsed.raw;
  if (!trimmed) return { kind: 'none', raw: rawCode };
  const upper = parsed.upper;
  const upperCandidates = parsed.extractedUpper && parsed.extractedUpper !== upper ? [upper, parsed.extractedUpper] : [upper];
  const rawCandidates = parsed.extractedCode && parsed.extractedCode !== trimmed ? [trimmed, parsed.extractedCode] : [trimmed];
  const ph = upperCandidates.map(() => '?').join(', ');
  const rawPh = rawCandidates.map(() => '?').join(', ');

  // Fast path for explicit location public-link / LOC: QR codes
  if (parsed.hintKind === 'LOC') {
    const loc = (await db.all<{ id: string; name: string; path: string; data: string }>(
      `SELECT id, name, path, data
         FROM locations
        WHERE UPPER(COALESCE(json_extract(data, '$.location_tag_qr'), '')) IN (${ph})
           OR UPPER(COALESCE(json_extract(data, '$.code'), '')) IN (${ph})
        LIMIT 1`,
      [...upperCandidates, ...upperCandidates],
    ))[0];
    if (loc) {
      let code: string | null = null;
      let branchId: string | null = null;
      try {
        const p = JSON.parse(loc.data) as { code?: string | null; branch_id?: string | null };
        code = p.code ?? null;
        branchId = p.branch_id ?? null;
      } catch { /* ignore */ }
      const wrongBranch = !!(currentBranchId && branchId && branchId !== currentBranchId);
      return { kind: 'location_qr', locationId: loc.id, branchId, code, name: loc.name, path: loc.path, wrongBranch };
    }
  }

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
          UPPER(COALESCE(json_extract(t.data, '$.label_qr'), '')) IN (${ph})
          OR UPPER(COALESCE(json_extract(t.data, '$.label_barcode'), '')) IN (${ph})
        )
      ORDER BY CASE WHEN t.state = 'active' THEN 0 ELSE 1 END
      LIMIT 1`,
    [...upperCandidates, ...upperCandidates],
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
        WHERE UPPER(COALESCE(p.label_qr, '')) IN (${ph})
           OR UPPER(COALESCE(p.label_barcode, '')) IN (${ph})
           OR UPPER(COALESCE(p.epc_planned, '')) IN (${ph})
        LIMIT 1`,
      [...upperCandidates, ...upperCandidates, ...upperCandidates],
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
      WHERE t.state IN ('active', 'replaced') AND t.epc IN (${ph})
      ORDER BY CASE WHEN t.state = 'active' THEN 0 ELSE 1 END
      LIMIT 1`,
    upperCandidates,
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

  // 4. assets.barcode_value / qr_value / asset_code (indexed exact check first, then case-insensitive fallback)
  let asset = (await db.all<{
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
      WHERE a.asset_code IN (${rawPh})
         OR a.barcode_value IN (${rawPh})
         OR a.asset_code IN (${ph})
      LIMIT 1`,
    [...rawCandidates, ...rawCandidates, ...upperCandidates],
  ))[0];
  if (!asset) {
    asset = (await db.all<{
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
        WHERE UPPER(COALESCE(a.barcode_value, '')) IN (${ph})
           OR UPPER(COALESCE(json_extract(a.data, '$.qr_value'), '')) IN (${ph})
           OR UPPER(COALESCE(a.asset_code, '')) IN (${ph})
        LIMIT 1`,
      [...upperCandidates, ...upperCandidates, ...upperCandidates],
    ))[0];
  }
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
      WHERE UPPER(COALESCE(json_extract(data, '$.location_tag_qr'), '')) IN (${ph})
         OR UPPER(COALESCE(json_extract(data, '$.code'), '')) IN (${ph})
      LIMIT 1`,
    [...upperCandidates, ...upperCandidates],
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
