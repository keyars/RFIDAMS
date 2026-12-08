import type { Db } from '../data/db/types';
import { adjustLocationTaggedCount } from './locationCounts';

export type ReplaceReason = 'damaged' | 'lost' | 'wrong_tag' | 'other';

export type LinkCheckResult =
  | { status: 'ok'; epc: string }
  | { status: 'already_same'; epc: string }
  | {
      status: 'blocked_on_other';
      epc: string;
      otherAssetId: string;
      otherAssetCode: string;
      otherAssetName: string;
      otherLocationName: string | null;
    }
  | { status: 'asset_has_tag'; epc: string; currentEpc: string }
  | { status: 'old_replaced_tag'; epc: string; prevAssetName: string };

export type LinkableAsset = {
  id: string;
  assetCode: string;
  name: string;
  categoryName: string | null;
  locationId: string | null;
  locationName: string | null;
  tagState: string | null;
  currentEpc: string | null;
};

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Runs all pre-link safety checks from SCAN_V2_PROCESS.md ("Checks before any link"):
 *  1. Is the EPC already active on this same asset?
 *  2. Is the EPC already active on another asset? -> Blocked (requires explicit Move + 2nd confirm)
 *  3. Does the target asset already have an active tag? -> Requires Change Tag + replace_reason
 *  4. Was the EPC previously replaced? -> Warn as old tag
 */
export async function checkBeforeLink(
  db: Db,
  opts: { assetId: string; epc: string; allowReplace?: boolean },
): Promise<LinkCheckResult> {
  const epc = opts.epc.trim().toUpperCase();

  // 1 & 2: Check active holder of this EPC
  const holder = (
    await db.all<{
      asset_id: string;
      asset_code: string;
      asset_name: string;
      location_name: string | null;
    }>(
      `SELECT t.asset_id, a.asset_code, a.name AS asset_name, l.name AS location_name
         FROM asset_tags t
         JOIN assets a ON a.id = t.asset_id
         LEFT JOIN locations l ON l.id = a.location_id
        WHERE UPPER(t.epc) = ? AND t.state = 'active'
        LIMIT 1`,
      [epc],
    )
  )[0];

  if (holder) {
    if (holder.asset_id === opts.assetId) {
      return { status: 'already_same', epc };
    }
    return {
      status: 'blocked_on_other',
      epc,
      otherAssetId: holder.asset_id,
      otherAssetCode: holder.asset_code,
      otherAssetName: holder.asset_name,
      otherLocationName: holder.location_name,
    };
  }

  // 3: Check if target asset already has an active tag
  if (!opts.allowReplace) {
    const existing = (
      await db.all<{ epc: string }>(
        `SELECT epc FROM asset_tags WHERE asset_id = ? AND state = 'active' LIMIT 1`,
        [opts.assetId],
      )
    )[0];
    if (existing) {
      return { status: 'asset_has_tag', epc, currentEpc: existing.epc };
    }
  }

  // 4: Check if EPC was previously replaced
  const oldTag = (
    await db.all<{ asset_name: string }>(
      `SELECT COALESCE(a.name, 'an asset') AS asset_name
         FROM asset_tags t
         LEFT JOIN assets a ON a.id = t.asset_id
        WHERE UPPER(t.epc) = ? AND t.state = 'replaced'
        LIMIT 1`,
      [epc],
    )
  )[0];
  if (oldTag) {
    return { status: 'old_replaced_tag', epc, prevAssetName: oldTag.asset_name };
  }

  return { status: 'ok', epc };
}

/** Searches local assets for Tag-first mode: grey untagged first, then tagged ("Will be replaced"). */
export async function searchAssetsForLink(
  db: Db,
  opts: { locationPath?: string | null; query?: string },
): Promise<{ untagged: LinkableAsset[]; tagged: LinkableAsset[] }> {
  const q = (opts.query ?? '').trim().toLowerCase();
  const params: string[] = [];
  let where = `a.status NOT IN ('disposed', 'reverted')`;

  if (q) {
    const like = `%${q}%`;
    where += ` AND (LOWER(a.name) LIKE ? OR LOWER(a.asset_code) LIKE ? OR LOWER(COALESCE(a.code_suffix, '')) LIKE ?)`;
    params.push(like, like, like);
  } else if (opts.locationPath) {
    where += ` AND (a.location_path = ? OR a.location_path LIKE ?)`;
    params.push(opts.locationPath, `${opts.locationPath}.%`);
  }

  const rows = await db.all<{
    id: string;
    asset_code: string;
    name: string;
    category_name: string | null;
    location_id: string | null;
    location_name: string | null;
    tag_state: string | null;
    current_epc: string | null;
  }>(
    `SELECT a.id, a.asset_code, a.name, c.name AS category_name, a.location_id, l.name AS location_name,
            a.tag_state, a.current_epc
       FROM assets a
       LEFT JOIN categories c ON c.id = a.category_id
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE ${where}
      ORDER BY CASE WHEN a.tag_state = 'tagged' OR a.current_epc IS NOT NULL THEN 1 ELSE 0 END, a.name ASC
      LIMIT 60`,
    params,
  );

  const untagged: LinkableAsset[] = [];
  const tagged: LinkableAsset[] = [];
  for (const r of rows) {
    const item: LinkableAsset = {
      id: r.id,
      assetCode: r.asset_code,
      name: r.name,
      categoryName: r.category_name,
      locationId: r.location_id,
      locationName: r.location_name,
      tagState: r.tag_state,
      currentEpc: r.current_epc,
    };
    if (r.tag_state === 'tagged' || r.current_epc) tagged.push(item);
    else untagged.push(item);
  }
  return { untagged, tagged };
}

/** Executes a fresh link, tag replace, or tag move atomically in SQLite + outbox + location_counts. */
export async function executeTagLinkV2(
  db: Db,
  opts: {
    assetId: string;
    epc: string;
    labelCode?: string | null;
    method?: 'scan_to_bind' | 'code_then_tag' | 'label_code_scan' | 'guided_queue';
    source?: 'rfid' | 'label_code';
    sessionId?: string | null;
    replaceReason?: ReplaceReason;
    replaceNote?: string | null;
    moveFromAssetId?: string | null;
  },
): Promise<{ clientId: string }> {
  const epc = opts.epc.trim().toUpperCase();
  const now = Date.now();
  const clientId = makeId('tl');

  const targetAsset = (
    await db.all<{ location_id: string | null; tag_state: string | null; current_epc: string | null }>(
      `SELECT location_id, tag_state, current_epc FROM assets WHERE id = ? LIMIT 1`,
      [opts.assetId],
    )
  )[0];
  const wasUntagged = !(targetAsset?.tag_state === 'tagged' || targetAsset?.current_epc);

  let fromLocationId: string | null = null;
  if (opts.moveFromAssetId) {
    fromLocationId =
      (await db.all<{ location_id: string | null }>(`SELECT location_id FROM assets WHERE id = ? LIMIT 1`, [opts.moveFromAssetId]))[0]
        ?.location_id ?? null;
  }

  await db.transaction(async (tx) => {
    // If moving from another asset, retire the tag on that asset
    if (opts.moveFromAssetId) {
      await tx.run(
        `UPDATE asset_tags SET state = 'replaced', replace_reason = 'wrong_tag', replace_note = 'Moved to another asset'
          WHERE asset_id = ? AND UPPER(epc) = ? AND state = 'active'`,
        [opts.moveFromAssetId, epc],
      );
      await tx.run(`UPDATE assets SET tag_state = 'not_tagged', current_epc = NULL WHERE id = ?`, [opts.moveFromAssetId]);
    }

    // If replacing an existing tag on the target asset, retire it with reason
    if (opts.replaceReason) {
      await tx.run(
        `UPDATE asset_tags SET state = 'replaced', replace_reason = ?, replace_note = ?
          WHERE asset_id = ? AND state = 'active'`,
        [opts.replaceReason, opts.replaceNote ?? null, opts.assetId],
      );
    }

    // Insert the new active tag and update asset
    await tx.run(
      `INSERT OR REPLACE INTO asset_tags (id, asset_id, epc, state, label_barcode, label_qr, data)
       VALUES (?, ?, ?, 'active', ?, ?, ?)`,
      [
        makeId('tag'),
        opts.assetId,
        epc,
        opts.labelCode ?? null,
        opts.labelCode ?? null,
        JSON.stringify({ epc, state: 'active', label_barcode: opts.labelCode ?? null, label_qr: opts.labelCode ?? null }),
      ],
    );
    await tx.run(`UPDATE assets SET tag_state = 'tagged', current_epc = ? WHERE id = ?`, [epc, opts.assetId]);

    // If done during an active audit session (§8.4), update session tables too
    if (opts.sessionId) {
      if (wasUntagged) {
        await tx.run(`UPDATE scan_expected SET epc = ? WHERE session_id = ? AND asset_id = ?`, [epc, opts.sessionId, opts.assetId]);
        await tx.run(
          `UPDATE scan_sessions
              SET expected_count = expected_count + 1,
                  not_tagged_count = MAX(0, not_tagged_count - 1)
            WHERE id = ?`,
          [opts.sessionId],
        );
      }
      await tx.run(`DELETE FROM scan_reads WHERE session_id = ? AND epc = ? AND class = 'unknown'`, [opts.sessionId, epc]);
      await tx.run(
        `INSERT OR REPLACE INTO scan_reads (session_id, epc, class, asset_id, home_location_id, first_seen, last_seen, rssi, reads, source, weak)
         VALUES (?, ?, 'found', ?, ?, ?, ?, NULL, 1, ?, 0)`,
        [opts.sessionId, epc, opts.assetId, targetAsset?.location_id ?? null, now, now, opts.source ?? 'rfid'],
      );
      await tx.run(
        `INSERT OR REPLACE INTO scan_decisions (session_id, item_key, result, action, linked_asset_id, decided_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          opts.sessionId,
          opts.assetId,
          opts.replaceReason ? 'found' : 'not_tagged',
          opts.replaceReason ? 'tag_changed' : 'tag_assigned',
          opts.assetId,
          now,
        ],
      );
    }

    // Write the matching §4.2 outbox payload
    const outboxKind = opts.moveFromAssetId
      ? 'tag_move'
      : opts.replaceReason
        ? 'tag_replace'
        : 'tag_link';
    const payload =
      outboxKind === 'tag_move'
        ? { kind: 'tag_move', clientId, epc, fromAssetId: opts.moveFromAssetId, toAssetId: opts.assetId }
        : outboxKind === 'tag_replace'
          ? {
              kind: 'tag_replace',
              clientId,
              assetId: opts.assetId,
              epc,
              labelCode: opts.labelCode ?? undefined,
              reason: opts.replaceReason,
              note: opts.replaceNote ?? undefined,
            }
          : {
              kind: 'tag_link',
              clientId,
              assetId: opts.assetId,
              epc,
              labelCode: opts.labelCode ?? undefined,
              method: opts.method ?? 'scan_to_bind',
              source: opts.source ?? 'rfid',
              sessionId: opts.sessionId ?? undefined,
            };

    await tx.run(
      `INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status)
       VALUES (?, ?, ?, ?, ?, 0, 'waiting')`,
      [clientId, outboxKind, opts.assetId, JSON.stringify(payload), now],
    );
  });

  if (wasUntagged && targetAsset?.location_id) {
    await adjustLocationTaggedCount(db, targetAsset.location_id, 1);
  }
  if (fromLocationId) {
    await adjustLocationTaggedCount(db, fromLocationId, -1);
  }

  return { clientId };
}

/** Undoes a fresh tag link made in the current session (§4.2 `tag_link_undo`). */
export async function undoTagLinkV2(
  db: Db,
  opts: { tagLinkClientId: string; assetId: string; epc: string; sessionId?: string | null },
): Promise<void> {
  const epc = opts.epc.trim().toUpperCase();
  const now = Date.now();
  const asset = (await db.all<{ location_id: string | null }>(`SELECT location_id FROM assets WHERE id = ? LIMIT 1`, [opts.assetId]))[0];

  await db.transaction(async (tx) => {
    await tx.run(
      `UPDATE asset_tags SET state = 'replaced', replace_note = 'Undo in session'
        WHERE asset_id = ? AND UPPER(epc) = ? AND state = 'active'`,
      [opts.assetId, epc],
    );
    await tx.run(`UPDATE assets SET tag_state = 'not_tagged', current_epc = NULL WHERE id = ?`, [opts.assetId]);
    await tx.run(
      `INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status)
       VALUES (?, 'tag_link_undo', ?, ?, ?, 0, 'waiting')`,
      [
        makeId('tlu'),
        opts.assetId,
        JSON.stringify({ kind: 'tag_link_undo', tagLinkClientId: opts.tagLinkClientId, sessionId: opts.sessionId ?? undefined }),
        now,
      ],
    );
  });

  if (asset?.location_id) {
    await adjustLocationTaggedCount(db, asset.location_id, -1);
  }
}
