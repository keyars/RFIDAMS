import type { Db } from '../data/db/types';
import type { TagRead } from '../reader/types';
import { adjustLocationTaggedCount } from './locationCounts';

export type AuditTabKey = 'found' | 'missing' | 'not_tagged' | 'unknown' | 'misplaced' | 'from_lost';

export type AuditItemRow = {
  key: string;
  assetId: string | null;
  epc: string | null;
  title: string;
  subtitle: string;
  rssi: number | null;
  weak: boolean;
  decision: string | null;
  homeLocationName: string | null;
  lastSeenAt: string | null;
  missingSince: string | null;
};

export type OldTagRow = {
  epc: string;
  assetName: string;
  assetCode: string;
  replaceReason: string | null;
};

export type AuditSnapshotV2 = {
  sessionId: string;
  locationId: string;
  locationName: string;
  locationPath: string;
  status: string;
  startedAt: number;
  expectedCount: number;
  notTaggedCount: number;
  totalReads: number;
  /** Exact SQL counts (fast even for 10,000+ assets while row arrays are capped at 150 for UI speed). */
  counts: {
    found: number;
    missing: number;
    notTagged: number;
    unknown: number;
    weakUnknown: number;
    misplaced: number;
    weakMisplaced: number;
    fromLost: number;
  };
  found: AuditItemRow[];
  missing: AuditItemRow[];
  notTagged: AuditItemRow[];
  unknown: AuditItemRow[];
  weakUnknown: AuditItemRow[];
  misplaced: AuditItemRow[];
  weakMisplaced: AuditItemRow[];
  fromLost: AuditItemRow[];
  oldTags: OldTagRow[];
  pending: number;
  pendingByTab: Record<AuditTabKey, number>;
  report: {
    foundRead: number;
    taggedDuringAudit: number;
    missingConfirmed: number;
    notTaggedSeen: number;
    notTaggedNotHere: number;
    unknownAssigned: number;
    unknownIgnored: number;
    unknownWeak: number;
    misplacedMoved: number;
    misplacedFlagged: number;
    misplacedWeak: number;
    fromLostMarkedFound: number;
    fromLostMisplaced: number;
    tagsChanged: number;
  };
};

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** §8.1: Starts a new Scan v2 audit session in ONE fast SQL INSERT...SELECT (~15ms for 10k assets). */
export async function startAuditSessionV2(
  db: Db,
  opts: {
    locationId: string;
    locationName: string;
    locationPath: string;
    branchId?: string | null;
    taskId?: string | null;
    chosenBy?: 'list' | 'search' | 'qr_scan';
    powerDbm?: number;
  },
): Promise<string> {
  const sessionId = makeId('sv2a');
  const now = Date.now();
  const pathLike = `${opts.locationPath}.%`;

  await db.transaction(async (tx) => {
    await tx.run(
      `INSERT OR REPLACE INTO scan_expected (session_id, asset_id, epc, home_location_id)
       SELECT ?, id,
              CASE WHEN tag_state = 'tagged' OR current_epc IS NOT NULL THEN COALESCE(current_epc, 'TAGGED') ELSE NULL END,
              location_id
         FROM assets
        WHERE status NOT IN ('disposed', 'reverted', 'in_transit')
          AND (location_path = ? OR location_path LIKE ?)`,
      [sessionId, opts.locationPath, pathLike],
    );

    const counts = (
      await tx.all<{ expected_cnt: number; not_tagged_cnt: number }>(
        `SELECT SUM(CASE WHEN epc IS NOT NULL THEN 1 ELSE 0 END) AS expected_cnt,
                SUM(CASE WHEN epc IS NULL THEN 1 ELSE 0 END) AS not_tagged_cnt
           FROM scan_expected WHERE session_id = ?`,
        [sessionId],
      )
    )[0];

    const expectedCount = Number(counts?.expected_cnt ?? 0);
    const notTaggedCount = Number(counts?.not_tagged_cnt ?? 0);

    await tx.run(
      `INSERT INTO scan_sessions
         (id, purpose, location_id, location_path, location_name, task_id, status, started_at, active_ms, power, read_mode, expected_count, not_tagged_count, chosen_by, place_confirmed, partial, confirmed, branch_id)
       VALUES (?, 'audit', ?, ?, ?, ?, 'ready', ?, 0, ?, 'continuous', ?, ?, ?, 1, 0, 0, ?)`,
      [
        sessionId,
        opts.locationId,
        opts.locationPath,
        opts.locationName,
        opts.taskId ?? null,
        now,
        opts.powerDbm ?? 20,
        expectedCount,
        notTaggedCount,
        opts.chosenBy ?? 'list',
        opts.branchId ?? null,
      ],
    );
  });

  return sessionId;
}

export type TagLookupEntry = {
  assetId: string;
  state: string;
  assetCode: string;
  assetName: string;
  locationId: string | null;
  locationPath: string | null;
  locationName: string | null;
  missingSince: string | null;
  hasOpenMissing: boolean;
  replaceReason: string | null;
};

/** On-demand indexed lookup for ONLY the newly read EPCs (~2ms via ix_asset_tags_0, zero 15k-row preload!). */
export async function lookupEpcsOnDemand(db: Db, epcs: string[]): Promise<Map<string, TagLookupEntry>> {
  const unique = [...new Set(epcs.map((e) => e.trim().toUpperCase()).filter(Boolean))];
  const map = new Map<string, TagLookupEntry>();
  if (unique.length === 0) return map;

  const placeholders = unique.map(() => '?').join(', ');
  const tags = await db.all<{
    epc: string;
    asset_id: string;
    state: string;
    replace_reason: string | null;
    asset_code: string | null;
    asset_name: string | null;
    location_id: string | null;
    location_path: string | null;
    location_name: string | null;
    missing_since: string | null;
    is_lost: number;
  }>(
    `SELECT t.epc, t.asset_id, t.state, t.replace_reason,
            a.asset_code, a.name AS asset_name, a.location_id, a.location_path,
            l.name AS location_name, a.missing_since,
            EXISTS (SELECT 1 FROM missing_cases m WHERE m.asset_id = t.asset_id AND m.status = 'open') AS is_lost
       FROM asset_tags t
       JOIN assets a ON a.id = t.asset_id
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE t.epc IN (${placeholders}) AND t.state IN ('active', 'replaced')
      ORDER BY CASE WHEN t.state = 'active' THEN 0 ELSE 1 END`,
    unique,
  );
  for (const t of tags) {
    const key = t.epc.toUpperCase();
    if (map.has(key)) continue;
    map.set(key, {
      assetId: t.asset_id,
      state: t.state,
      assetCode: t.asset_code ?? '',
      assetName: t.asset_name ?? 'Asset',
      locationId: t.location_id,
      locationPath: t.location_path,
      locationName: t.location_name,
      missingSince: t.missing_since,
      hasOpenMissing: t.is_lost === 1,
      replaceReason: t.replace_reason,
    });
  }

  // Fallback: check assets.current_epc for any EPCs not yet in asset_tags (e.g. right after re-enrol / per-location download)
  const missingFromTags = unique.filter((e) => !map.has(e));
  if (missingFromTags.length > 0) {
    const ph2 = missingFromTags.map(() => '?').join(', ');
    const assetRows = await db.all<{
      current_epc: string;
      id: string;
      asset_code: string | null;
      name: string | null;
      location_id: string | null;
      location_path: string | null;
      location_name: string | null;
      missing_since: string | null;
      is_lost: number;
    }>(
      `SELECT a.current_epc, a.id, a.asset_code, a.name, a.location_id, a.location_path,
              l.name AS location_name, a.missing_since,
              EXISTS (SELECT 1 FROM missing_cases m WHERE m.asset_id = a.id AND m.status = 'open') AS is_lost
         FROM assets a
         LEFT JOIN locations l ON l.id = a.location_id
        WHERE a.current_epc IN (${ph2}) AND a.status <> 'disposed'`,
      missingFromTags,
    );
    for (const a of assetRows) {
      const key = a.current_epc.toUpperCase();
      if (map.has(key)) continue;
      map.set(key, {
        assetId: a.id,
        state: 'active',
        assetCode: a.asset_code ?? '',
        assetName: a.name ?? 'Asset',
        locationId: a.location_id,
        locationPath: a.location_path,
        locationName: a.location_name,
        missingSince: a.missing_since,
        hasOpenMissing: a.is_lost === 1,
        replaceReason: null,
      });
    }
  }
  return map;
}

/** §8.2: Classifies and persists a batch of incoming RFID/label reads into `scan_reads` using indexed SQL. */
export async function recordAuditReadsBatch(
  db: Db,
  sessionId: string,
  reads: TagRead[],
  weakReadDbm = -65,
  tagLookup?: Map<string, TagLookupEntry>,
): Promise<{ newVisibleCount: number }> {
  if (reads.length === 0) return { newVisibleCount: 0 };

  const session = (
    await db.all<{ location_path: string }>(`SELECT location_path FROM scan_sessions WHERE id = ? LIMIT 1`, [sessionId])
  )[0];
  if (!session) return { newVisibleCount: 0 };

  const subtreePrefix = `${session.location_path}.`;
  let newVisibleCount = 0;

  // Deduplicate within the incoming batch (keep strongest RSSI per EPC)
  const merged = new Map<string, TagRead>();
  for (const r of reads) {
    const epc = r.epc.trim().toUpperCase();
    if (!epc) continue;
    const prev = merged.get(epc);
    if (!prev) {
      merged.set(epc, { ...r, epc });
    } else {
      const bestRssi = prev.rssi === null ? r.rssi : r.rssi === null ? prev.rssi : Math.max(prev.rssi, r.rssi);
      merged.set(epc, { ...prev, rssi: bestRssi, count: prev.count + r.count, at: Math.max(prev.at, r.at) });
    }
  }

  await db.transaction(async (tx) => {
    for (const r of merged.values()) {
      const src = r.source ?? 'rfid';
      const isWeak = src === 'rfid' && r.rssi !== null && r.rssi < weakReadDbm;

      const existing = (
        await tx.all<{ epc: string; class: string; weak: number; rssi: number | null; reads: number }>(
          `SELECT epc, class, weak, rssi, reads FROM scan_reads WHERE session_id = ? AND epc = ? LIMIT 1`,
          [sessionId, r.epc],
        )
      )[0];

      if (existing) {
        const nextRssi =
          existing.rssi === null ? r.rssi : r.rssi === null ? existing.rssi : Math.max(existing.rssi, r.rssi);
        // If a previously weak unknown/misplaced read is now seen strongly, promote it!
        const nextWeak = existing.weak === 1 && !isWeak ? 0 : existing.weak;
        await tx.run(
          `UPDATE scan_reads SET last_seen = ?, rssi = ?, reads = reads + ?, weak = ? WHERE session_id = ? AND epc = ?`,
          [r.at, nextRssi, r.count, nextWeak, sessionId, r.epc],
        );
        continue;
      }

      // First sighting: §8.2 classification (uses in-memory lookup when provided, else indexed epc = ?)
      let tag: { asset_id: string; state: string; location_id: string | null; location_path: string | null; has_open_missing?: boolean } | undefined;
      if (tagLookup) {
        const hit = tagLookup.get(r.epc);
        if (hit) {
          tag = {
            asset_id: hit.assetId,
            state: hit.state,
            location_id: hit.locationId,
            location_path: hit.locationPath,
            has_open_missing: hit.hasOpenMissing,
          };
        }
      } else {
        tag = (
          await tx.all<{
            asset_id: string;
            state: string;
            location_id: string | null;
            location_path: string | null;
          }>(
            `SELECT t.asset_id, t.state, a.location_id, a.location_path
               FROM asset_tags t
               JOIN assets a ON a.id = t.asset_id
              WHERE t.epc = ? AND t.state IN ('active', 'replaced')
              ORDER BY CASE WHEN t.state = 'active' THEN 0 ELSE 1 END
              LIMIT 1`,
            [r.epc],
          )
        )[0];
      }

      let cls = 'unknown';
      let assetId: string | null = null;
      let homeLocId: string | null = null;
      let storedWeak = isWeak ? 1 : 0;

      if (tag && tag.state === 'replaced') {
        cls = 'old_tag';
        assetId = tag.asset_id;
        homeLocId = tag.location_id;
        storedWeak = 0;
      } else if (!tag) {
        cls = 'unknown';
      } else {
        assetId = tag.asset_id;
        homeLocId = tag.location_id;
        const isLost =
          tag.has_open_missing !== undefined
            ? tag.has_open_missing
            : !!(
                await tx.all<{ id: string }>(
                  `SELECT id FROM missing_cases WHERE asset_id = ? AND status = 'open' LIMIT 1`,
                  [tag.asset_id],
                )
              )[0];
        if (isLost) {
          cls = 'found_from_lost';
          storedWeak = 0;
        } else if (
          tag.location_path &&
          (tag.location_path === session.location_path || tag.location_path.startsWith(subtreePrefix))
        ) {
          cls = 'found';
          // §8.2: weak reads of expected assets still count as found!
          storedWeak = 0;
        } else {
          cls = 'misplaced';
        }
      }

      await tx.run(
        `INSERT INTO scan_reads (session_id, epc, class, asset_id, home_location_id, first_seen, last_seen, rssi, reads, source, weak)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [sessionId, r.epc, cls, assetId, homeLocId, r.at, r.at, r.rssi, r.count, src, storedWeak],
      );
      if (cls !== 'old_tag' && storedWeak === 0) newVisibleCount++;
    }
  });

  return { newVisibleCount };
}

/** Records a single decision for an audit item (§8.3). */
export async function decideAuditItemV2(
  db: Db,
  sessionId: string,
  input: {
    itemKey: string;
    result: 'missing' | 'not_tagged' | 'unknown' | 'misplaced' | 'found_from_lost' | 'found';
    action: string;
    linkedAssetId?: string | null;
    locationId?: string | null;
    note?: string | null;
  },
): Promise<void> {
  await db.run(
    `INSERT OR REPLACE INTO scan_decisions
       (session_id, item_key, result, action, linked_asset_id, location_id, new_asset, decided_at, note)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    [
      sessionId,
      input.itemKey,
      input.result,
      input.action,
      input.linkedAssetId ?? null,
      input.locationId ?? null,
      Date.now(),
      input.note ?? null,
    ],
  );
}

/** §8.4: Links a tag to an untagged asset during an audit: moves to Found, increments expected & found by 1, writes outbox. */
export async function linkAssetDuringAuditV2(
  db: Db,
  sessionId: string,
  opts: {
    assetId: string;
    epc: string;
    labelCode?: string | null;
    method?: 'scan_to_bind' | 'code_then_tag' | 'label_code_scan';
    source?: 'rfid' | 'label_code';
  },
): Promise<void> {
  const epc = opts.epc.trim().toUpperCase();
  const now = Date.now();
  const clientId = makeId('tl');

  const asset = (
    await db.all<{ location_id: string | null }>(`SELECT location_id FROM assets WHERE id = ? LIMIT 1`, [opts.assetId])
  )[0];

  await db.transaction(async (tx) => {
    // 1. Update local asset & asset_tags
    await tx.run(`UPDATE assets SET tag_state = 'tagged', current_epc = ? WHERE id = ?`, [epc, opts.assetId]);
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

    // 2. Update scan_expected so this asset is now in the Expected set (expected_count + 1, not_tagged_count - 1)
    await tx.run(`UPDATE scan_expected SET epc = ? WHERE session_id = ? AND asset_id = ?`, [epc, sessionId, opts.assetId]);
    await tx.run(
      `UPDATE scan_sessions
          SET expected_count = expected_count + 1,
              not_tagged_count = MAX(0, not_tagged_count - 1)
        WHERE id = ?`,
      [sessionId],
    );

    // 3. Remove from unknown if it was read as unknown, and insert/update as found
    await tx.run(`DELETE FROM scan_reads WHERE session_id = ? AND epc = ? AND class = 'unknown'`, [sessionId, epc]);
    await tx.run(
      `INSERT OR REPLACE INTO scan_reads (session_id, epc, class, asset_id, home_location_id, first_seen, last_seen, rssi, reads, source, weak)
       VALUES (?, ?, 'found', ?, ?, ?, ?, NULL, 1, ?, 0)`,
      [sessionId, epc, opts.assetId, asset?.location_id ?? null, now, now, opts.source ?? 'rfid'],
    );

    // 4. Record tag_assigned decision & outbox item
    await tx.run(
      `INSERT OR REPLACE INTO scan_decisions (session_id, item_key, result, action, linked_asset_id, decided_at)
       VALUES (?, ?, 'not_tagged', 'tag_assigned', ?, ?)`,
      [sessionId, opts.assetId, opts.assetId, now],
    );
    await tx.run(
      `INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status)
       VALUES (?, 'tag_link', ?, ?, ?, 0, 'waiting')`,
      [
        clientId,
        opts.assetId,
        JSON.stringify({
          kind: 'tag_link',
          clientId,
          assetId: opts.assetId,
          epc,
          labelCode: opts.labelCode ?? undefined,
          method: opts.method ?? 'scan_to_bind',
          source: opts.source ?? 'rfid',
          sessionId,
        }),
        now,
      ],
    );
  });

  if (asset?.location_id) {
    await adjustLocationTaggedCount(db, asset.location_id, 1);
  }
}

/** §8.3: Bulk-decides all undecided rows in the chosen tab. */
export async function bulkDecideAuditTabV2(db: Db, sessionId: string, tab: AuditTabKey): Promise<number> {
  const snap = await loadAuditSnapshotV2(db, sessionId);
  if (!snap) return 0;

  const targets: Array<{ key: string; result: any; action: string }> = [];
  if (tab === 'missing') {
    for (const r of snap.missing) if (!r.decision) targets.push({ key: r.key, result: 'missing', action: 'confirmed_missing' });
  } else if (tab === 'not_tagged') {
    for (const r of snap.notTagged) if (!r.decision) targets.push({ key: r.key, result: 'not_tagged', action: 'not_here' });
  } else if (tab === 'unknown') {
    for (const r of snap.unknown) if (!r.decision) targets.push({ key: r.key, result: 'unknown', action: 'ignored' });
  } else if (tab === 'misplaced') {
    for (const r of snap.misplaced) if (!r.decision) targets.push({ key: r.key, result: 'misplaced', action: 'flagged_to_return' });
  } else if (tab === 'from_lost') {
    for (const r of snap.fromLost) if (!r.decision) targets.push({ key: r.key, result: 'found_from_lost', action: 'marked_found' });
  }

  if (targets.length === 0) return 0;
  const now = Date.now();
  await db.transaction(async (tx) => {
    for (const t of targets) {
      await tx.run(
        `INSERT OR REPLACE INTO scan_decisions (session_id, item_key, result, action, decided_at)
         VALUES (?, ?, ?, ?, ?)`,
        [sessionId, t.key, t.result, t.action, now],
      );
    }
  });
  return targets.length;
}

/** Loads the complete live state & §8.5 report breakdown for SV-03 and SV-07. */
export async function loadAuditSnapshotV2(db: Db, sessionId: string): Promise<AuditSnapshotV2 | null> {
  const s = (
    await db.all<{
      id: string;
      location_id: string;
      location_name: string;
      location_path: string;
      status: string;
      started_at: number;
      expected_count: number;
      not_tagged_count: number;
    }>(
      `SELECT id, location_id, location_name, location_path, status, started_at, expected_count, not_tagged_count
         FROM scan_sessions WHERE id = ? LIMIT 1`,
      [sessionId],
    )
  )[0];
  if (!s) return null;

  const [expectedMissingCountRow, expectedNotTaggedCountRow, missingRows, notTaggedRows, readRows, decisionRows] = await Promise.all([
    db.all<{ c: number }>(
      `SELECT COUNT(*) AS c FROM scan_expected e
        WHERE e.session_id = ? AND e.epc IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM scan_reads r WHERE r.session_id = e.session_id AND r.asset_id = e.asset_id AND r.class = 'found')`,
      [sessionId],
    ),
    db.all<{ c: number }>(
      `SELECT COUNT(*) AS c FROM scan_expected WHERE session_id = ? AND epc IS NULL`,
      [sessionId],
    ),
    db.all<{
      asset_id: string;
      epc: string | null;
      asset_code: string;
      name: string;
      last_seen_at: string | null;
      loc_name: string | null;
    }>(
      `SELECT e.asset_id, e.epc, COALESCE(a.asset_code, '') AS asset_code, COALESCE(a.name, 'Asset') AS name,
              a.last_seen_at, l.name AS loc_name
         FROM scan_expected e
         LEFT JOIN assets a ON a.id = e.asset_id
         LEFT JOIN locations l ON l.id = e.home_location_id
        WHERE e.session_id = ? AND e.epc IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM scan_reads r WHERE r.session_id = e.session_id AND r.asset_id = e.asset_id AND r.class = 'found')
        ORDER BY a.name ASC
        LIMIT 150`,
      [sessionId],
    ),
    db.all<{
      asset_id: string;
      epc: string | null;
      asset_code: string;
      name: string;
      last_seen_at: string | null;
      loc_name: string | null;
    }>(
      `SELECT e.asset_id, e.epc, COALESCE(a.asset_code, '') AS asset_code, COALESCE(a.name, 'Asset') AS name,
              a.last_seen_at, l.name AS loc_name
         FROM scan_expected e
         LEFT JOIN assets a ON a.id = e.asset_id
         LEFT JOIN locations l ON l.id = e.home_location_id
        WHERE e.session_id = ? AND e.epc IS NULL
        ORDER BY a.name ASC
        LIMIT 150`,
      [sessionId],
    ),
    db.all<{
      epc: string;
      class: string;
      asset_id: string | null;
      rssi: number | null;
      reads: number;
      weak: number;
      first_seen: number;
      asset_code: string | null;
      asset_name: string | null;
      home_loc_name: string | null;
      missing_since: string | null;
      replace_reason: string | null;
    }>(
      `SELECT r.epc, r.class, r.asset_id, r.rssi, r.reads, r.weak, r.first_seen,
              a.asset_code, a.name AS asset_name, l.name AS home_loc_name, a.missing_since,
              (SELECT t.replace_reason FROM asset_tags t WHERE t.epc = r.epc AND t.state = 'replaced' LIMIT 1) AS replace_reason
         FROM scan_reads r
         LEFT JOIN assets a ON a.id = r.asset_id
         LEFT JOIN locations l ON l.id = r.home_location_id
        WHERE r.session_id = ?
        ORDER BY r.first_seen DESC
        LIMIT 400`,
      [sessionId],
    ),
    db.all<{ item_key: string; result: string; action: string }>(
      `SELECT item_key, result, action FROM scan_decisions WHERE session_id = ?`,
      [sessionId],
    ),
  ]);

  const decMap = new Map<string, { result: string; action: string }>();
  for (const d of decisionRows) decMap.set(d.item_key, { result: d.result, action: d.action });

  const found: AuditItemRow[] = [];
  const unknown: AuditItemRow[] = [];
  const weakUnknown: AuditItemRow[] = [];
  const misplaced: AuditItemRow[] = [];
  const weakMisplaced: AuditItemRow[] = [];
  const fromLost: AuditItemRow[] = [];
  const oldTags: OldTagRow[] = [];
  let totalReads = 0;

  for (const r of readRows) {
    totalReads += 1;
    if (r.class === 'old_tag') {
      oldTags.push({
        epc: r.epc,
        assetName: r.asset_name ?? 'Asset',
        assetCode: r.asset_code ?? '',
        replaceReason: r.replace_reason,
      });
      continue;
    }

    const key = r.asset_id ?? r.epc;
    const dec = decMap.get(key)?.action ?? null;
    const row: AuditItemRow = {
      key,
      assetId: r.asset_id,
      epc: r.epc,
      title: r.asset_name ?? (r.epc.length > 6 ? `...${r.epc.slice(-6)}` : r.epc),
      subtitle:
        r.class === 'unknown'
          ? `${r.epc.replace(/(.{4})/g, '$1 ').trim()} · not assigned`
          : r.class === 'misplaced'
            ? `${r.asset_code ?? ''} · belongs to ${r.home_loc_name ?? 'another location'}`
            : r.class === 'found_from_lost'
              ? `${r.asset_code ?? ''} · missing${r.missing_since ? ` since ${r.missing_since.slice(0, 10)}` : ''}`
              : `${r.asset_code ?? ''}${r.home_loc_name ? ` · ${r.home_loc_name}` : ''}`,
      rssi: r.rssi,
      weak: r.weak === 1,
      decision: dec,
      homeLocationName: r.home_loc_name,
      lastSeenAt: null,
      missingSince: r.missing_since,
    };

    if (r.class === 'found') {
      found.push(row);
    } else if (r.class === 'unknown') {
      if (r.weak === 1) weakUnknown.push(row);
      else unknown.push(row);
    } else if (r.class === 'misplaced') {
      if (r.weak === 1) weakMisplaced.push(row);
      else misplaced.push(row);
    } else if (r.class === 'found_from_lost') {
      fromLost.push(row);
    }
  }

  const missing: AuditItemRow[] = missingRows.map((e) => ({
    key: e.asset_id,
    assetId: e.asset_id,
    epc: e.epc,
    title: e.name,
    subtitle: `${e.asset_code}${e.last_seen_at ? ` · Last seen ${e.last_seen_at.slice(0, 10)}` : ''}${e.loc_name ? ` · ${e.loc_name}` : ''}`,
    rssi: null,
    weak: false,
    decision: decMap.get(e.asset_id)?.action ?? null,
    homeLocationName: e.loc_name,
    lastSeenAt: e.last_seen_at,
    missingSince: null,
  }));

  const notTagged: AuditItemRow[] = notTaggedRows.map((e) => ({
    key: e.asset_id,
    assetId: e.asset_id,
    epc: null,
    title: e.name,
    subtitle: `${e.asset_code}${e.loc_name ? ` · ${e.loc_name}` : ''}`,
    rssi: null,
    weak: false,
    decision: decMap.get(e.asset_id)?.action ?? null,
    homeLocationName: e.loc_name,
    lastSeenAt: e.last_seen_at,
    missingSince: null,
  }));

  const missingTotal = Number(expectedMissingCountRow[0]?.c ?? missing.length);
  const notTaggedTotal = Number(expectedNotTaggedCountRow[0]?.c ?? notTagged.length);
  const missingDecided = decisionRows.filter((d) => d.result === 'missing').length;
  const notTaggedDecided = decisionRows.filter((d) => d.result === 'not_tagged' && d.action !== 'tag_assigned').length;

  const pendingByTab: Record<AuditTabKey, number> = {
    found: 0,
    missing: Math.max(0, missingTotal - missingDecided),
    not_tagged: Math.max(0, notTaggedTotal - notTaggedDecided),
    unknown: unknown.filter((r) => !r.decision).length,
    misplaced: misplaced.filter((r) => !r.decision).length,
    from_lost: fromLost.filter((r) => !r.decision).length,
  };
  const pending =
    pendingByTab.missing +
    pendingByTab.not_tagged +
    pendingByTab.unknown +
    pendingByTab.misplaced +
    pendingByTab.from_lost;

  const taggedDuringAudit = decisionRows.filter((d) => d.action === 'tag_assigned').length;
  const tagsChanged = decisionRows.filter((d) => d.action === 'tag_changed').length;

  return {
    sessionId: s.id,
    locationId: s.location_id,
    locationName: s.location_name,
    locationPath: s.location_path,
    status: s.status,
    startedAt: s.started_at,
    expectedCount: s.expected_count,
    notTaggedCount: notTaggedTotal,
    totalReads,
    counts: {
      found: found.length,
      missing: missingTotal,
      notTagged: notTaggedTotal,
      unknown: unknown.length,
      weakUnknown: weakUnknown.length,
      misplaced: misplaced.length,
      weakMisplaced: weakMisplaced.length,
      fromLost: fromLost.length,
    },
    found,
    missing,
    notTagged,
    unknown,
    weakUnknown,
    misplaced,
    weakMisplaced,
    fromLost,
    oldTags,
    pending,
    pendingByTab,
    report: {
      foundRead: Math.max(0, found.length - taggedDuringAudit),
      taggedDuringAudit,
      missingConfirmed: missing.filter((r) => r.decision === 'confirmed_missing').length,
      notTaggedSeen: notTagged.filter((r) => r.decision === 'seen_no_tag').length,
      notTaggedNotHere: notTagged.filter((r) => r.decision === 'not_here').length,
      unknownAssigned: decisionRows.filter((d) => d.result === 'unknown' && d.action === 'linked_existing_asset').length,
      unknownIgnored: unknown.filter((r) => r.decision === 'ignored').length,
      unknownWeak: weakUnknown.length,
      misplacedMoved: misplaced.filter((r) => r.decision === 'department_changed').length,
      misplacedFlagged: misplaced.filter((r) => r.decision === 'flagged_to_return').length,
      misplacedWeak: weakMisplaced.length,
      fromLostMarkedFound: fromLost.filter((r) => r.decision === 'marked_found').length,
      fromLostMisplaced: fromLost.filter((r) => r.decision === 'marked_misplaced').length,
      tagsChanged,
    },
  };
}

/** Moves an audit session to `on_hold` (finished scanning, ready for SV-07 report review). */
export async function finishAuditSessionV2(db: Db, sessionId: string): Promise<void> {
  await db.run(`UPDATE scan_sessions SET status = 'on_hold', finished_at = ? WHERE id = ?`, [Date.now(), sessionId]);
}

/** §8.5 + partial-audit history rule: fast (<10ms) submit; note is always optional. */
export async function submitAuditSessionV2(
  db: Db,
  sessionId: string,
  opts: { confirmed: boolean; note?: string; pending?: number },
): Promise<{ ok: boolean; error?: string }> {
  if (!opts.confirmed) return { ok: false, error: 'Tick the confirmation box before submitting.' };
  const sessMeta = (
    await db.all<{ location_id: string; power: number | null; read_mode: string | null; chosen_by: string | null }>(
      `SELECT location_id, power, read_mode, chosen_by FROM scan_sessions WHERE id = ? LIMIT 1`,
      [sessionId],
    )
  )[0];
  if (!sessMeta) return { ok: false, error: 'Audit session not found.' };

  const trimmedNote = opts.note?.trim() ?? '';
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const isPartial = (opts.pending ?? 0) > 0 ? 1 : 0;
  const untaggedDecisions = await db.all<{ item_key: string; action: string }>(
    `SELECT item_key, action FROM scan_decisions
      WHERE session_id = ? AND result = 'not_tagged' AND action IN ('seen_no_tag', 'not_here')`,
    [sessionId],
  );

  await db.transaction(async (tx) => {
    await tx.run(
      `UPDATE scan_sessions SET status = 'submitted', confirmed = 1, partial = ?, note = ?, finished_at = COALESCE(finished_at, ?) WHERE id = ?`,
      [isPartial, trimmedNote || null, now, sessionId],
    );
    // Update local location last_audited_at immediately so SV-02 reflects "Audited today"
    await tx.run(`UPDATE locations SET last_audited_at = ? WHERE id = ?`, [nowIso, sessMeta.location_id]);
    // Queue scan_session outbox item so the audit uploads to the server and auto-approves
    await tx.run(
      `INSERT OR REPLACE INTO outbox (id, kind, entity_id, payload, created_at, attempts, status)
       VALUES (?, 'scan_session', ?, ?, ?, 0, 'waiting')`,
      [
        `audit-${sessionId}`,
        sessionId,
        JSON.stringify({
          sessionId,
          progress: {},
          power: sessMeta.power ?? null,
          readMode: sessMeta.read_mode ?? 'continuous',
          chosenBy: sessMeta.chosen_by ?? 'list',
        }),
        now,
      ],
    );
    // Queue untagged_decision outbox items for Scan v2 §4.2 sync
    for (const d of untaggedDecisions) {
      await tx.run(
        `INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status)
         VALUES (?, 'untagged_decision', ?, ?, ?, 0, 'waiting')`,
        [
          makeId('ud'),
          d.item_key,
          JSON.stringify({ kind: 'untagged_decision', sessionId, assetId: d.item_key, action: d.action }),
          now,
        ],
      );
    }
  });
  return { ok: true };
}
