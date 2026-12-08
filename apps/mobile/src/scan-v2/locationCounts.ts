import type { Db } from '../data/db/types';

export type ScanV2Mode = 'audit' | 'assign';
export type LocationFilter = 'all' | 'tasks' | 'overdue' | 'untagged';

export type PickerLocation = {
  id: string;
  parentId: string | null;
  path: string;
  code: string | null;
  name: string;
  parentBreadcrumb: string;
  hasChildren: boolean;
  total: number;
  tagged: number;
  notTagged: number;
  lastAuditedAt: string | null;
  daysSinceAudit: number | null;
  overdue30: boolean;
  taskLabel: string | null;
  taskId: string | null;
  offlineReady: boolean;
  estimatedMb: number;
};

export type LocationGroup = {
  parentId: string | null;
  parentPath: string;
  title: string;
  locationCount: number;
  totalAssets: number;
  taggedAssets: number;
  notTaggedAssets: number;
  parentRow: PickerLocation | null;
  items: PickerLocation[];
};

export type PickerData = {
  taskLocations: PickerLocation[];
  groups: LocationGroup[];
  allById: Map<string, PickerLocation>;
};

/**
 * Rebuilds the local `location_counts` rollup table (§7) from server counts in `locations.data`
 * (or local `assets` when server counts aren't present). Runs fast and avoids per-render counting.
 */
export async function rebuildLocationCounts(db: Db, nowMs: number = Date.now()): Promise<void> {
  const locs = await db.all<{ id: string; path: string; expected_asset_count: number | null; data: string }>(
    `SELECT id, path, expected_asset_count, data FROM locations`,
  );
  if (locs.length === 0) return;

  const localBuckets = await db.all<{ location_path: string | null; total: number; tagged: number }>(
    `SELECT location_path,
            COUNT(*) AS total,
            SUM(CASE WHEN tag_state = 'tagged' OR current_epc IS NOT NULL THEN 1 ELSE 0 END) AS tagged
       FROM assets
      WHERE status <> 'disposed'
      GROUP BY location_path`,
  );

  await db.transaction(async (tx) => {
    for (const l of locs) {
      let total: number | null = null;
      let tagged: number | null = null;
      let notTagged: number | null = null;
      try {
        const parsed = JSON.parse(l.data) as {
          asset_count?: number;
          tagged_count?: number;
          not_tagged_count?: number;
        };
        if (typeof parsed.asset_count === 'number') {
          total = parsed.asset_count;
          tagged = typeof parsed.tagged_count === 'number' ? parsed.tagged_count : 0;
          notTagged = typeof parsed.not_tagged_count === 'number' ? parsed.not_tagged_count : Math.max(0, total - tagged);
        }
      } catch { /* fallback to local buckets */ }

      if (total === null) {
        let sumTotal = 0;
        let sumTagged = 0;
        const prefix = `${l.path}.`;
        for (const b of localBuckets) {
          if (b.location_path && (b.location_path === l.path || b.location_path.startsWith(prefix))) {
            sumTotal += Number(b.total) || 0;
            sumTagged += Number(b.tagged) || 0;
          }
        }
        total = Math.max(sumTotal, l.expected_asset_count ?? 0);
        tagged = Math.min(total, sumTagged);
        notTagged = Math.max(0, total - tagged);
      }

      await tx.run(
        `INSERT INTO location_counts (location_id, total, tagged, not_tagged, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(location_id) DO UPDATE SET
           total = excluded.total,
           tagged = excluded.tagged,
           not_tagged = excluded.not_tagged,
           updated_at = excluded.updated_at`,
        [l.id, total, tagged ?? 0, notTagged ?? 0, nowMs],
      );
    }
  });
}

/** Updates `location_counts` for a location and every ancestor along its ltree path on tag link/unlink. */
export async function adjustLocationTaggedCount(db: Db, locationId: string, deltaTagged: number): Promise<void> {
  if (!locationId || deltaTagged === 0) return;
  const target = (await db.all<{ path: string }>(`SELECT path FROM locations WHERE id = ? LIMIT 1`, [locationId]))[0];
  if (!target) return;

  const segments = target.path.split('.');
  const paths: string[] = [];
  for (let i = 1; i <= segments.length; i++) {
    paths.push(segments.slice(0, i).join('.'));
  }
  const placeholders = paths.map(() => '?').join(', ');
  const ancestors = await db.all<{ id: string }>(`SELECT id FROM locations WHERE path IN (${placeholders})`, paths);

  const nowMs = Date.now();
  await db.transaction(async (tx) => {
    for (const a of ancestors) {
      await tx.run(
        `UPDATE location_counts
            SET tagged = MAX(0, MIN(total, tagged + ?)),
                not_tagged = MAX(0, total - MAX(0, MIN(total, tagged + ?))),
                updated_at = ?
          WHERE location_id = ?`,
        [deltaTagged, deltaTagged, nowMs, a.id],
      );
    }
  });
}

function computeDaysAgo(iso: string | null, nowMs: number): number | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, Math.floor((nowMs - ts) / 86_400_000));
}

/**
 * Loads locations for SV-02 from `locations` + `location_counts` + `audit_tasks` + `offline_locations`.
 * Respects §7's 10,000-row rule: caps returned rows to 200 per query/search and never counts assets at render time.
 */
export async function loadLocationsForPicker(
  db: Db,
  opts: {
    mode: ScanV2Mode;
    filter: LocationFilter;
    search: string;
    drillParentId?: string | null;
    nowMs?: number;
  },
): Promise<PickerData> {
  const nowMs = opts.nowMs ?? Date.now();
  const q = opts.search.trim().toLowerCase();

  // Ensure location_counts is populated at least once
  const countCheck = (await db.all<{ c: number }>(`SELECT COUNT(*) AS c FROM location_counts`))[0]?.c ?? 0;
  if (countCheck === 0) {
    await rebuildLocationCounts(db, nowMs);
  }

  const [rawLocs, tasks, offlineRows, liveOfflineCounts] = await Promise.all([
    db.all<{
      id: string;
      parent_id: string | null;
      path: string;
      name: string;
      last_audited_at: string | null;
      has_children: number | null;
      data: string;
      total: number | null;
      tagged: number | null;
      not_tagged: number | null;
    }>(
      `SELECT l.id, l.parent_id, l.path, l.name, l.last_audited_at, l.has_children, l.data,
              c.total, c.tagged, c.not_tagged
         FROM locations l
         LEFT JOIN location_counts c ON c.location_id = l.id
        ORDER BY l.path ASC
        LIMIT 2500`,
    ),
    db.all<{ id: string; location_id: string; due_date: string | null; status: string }>(
      `SELECT id, location_id, due_date, status FROM audit_tasks WHERE status IN ('not_started', 'in_progress', 'on_hold')`,
    ),
    db.all<{ location_id: string }>(`SELECT location_id FROM offline_locations`),
    db.all<{ location_id: string; total: number; tagged: number }>(
      `SELECT a.location_id,
              COUNT(*) AS total,
              SUM(CASE WHEN a.tag_state = 'tagged' OR a.current_epc IS NOT NULL THEN 1 ELSE 0 END) AS tagged
         FROM assets a
        WHERE a.location_id IN (SELECT location_id FROM offline_locations)
          AND a.status NOT IN ('disposed', 'reverted', 'in_transit')
        GROUP BY a.location_id`,
    ),
  ]);

  const offlineSet = new Set(offlineRows.map((r) => r.location_id));
  const liveByLoc = new Map(liveOfflineCounts.map((r) => [r.location_id, { total: Number(r.total ?? 0), tagged: Number(r.tagged ?? 0) }]));
  const hasAnyOfflineTracking = offlineSet.size > 0;
  const taskByLoc = new Map<string, { id: string; label: string }>();
  for (const t of tasks) {
    const label =
      t.status === 'in_progress' || t.status === 'on_hold'
        ? 'Task · in progress'
        : t.due_date
          ? `Task · due ${t.due_date.slice(5)}`
          : 'Task';
    if (!taskByLoc.has(t.location_id)) taskByLoc.set(t.location_id, { id: t.id, label });
  }

  const nameById = new Map<string, { name: string; parentId: string | null }>();
  const childCountByParent = new Map<string, number>();
  for (const l of rawLocs) {
    nameById.set(l.id, { name: l.name, parentId: l.parent_id });
    if (l.parent_id) childCountByParent.set(l.parent_id, (childCountByParent.get(l.parent_id) ?? 0) + 1);
  }

  const breadcrumbFor = (parentId: string | null): string => {
    const parts: string[] = [];
    let cur = parentId;
    let guard = 0;
    while (cur && guard++ < 6) {
      const node = nameById.get(cur);
      if (!node) break;
      parts.unshift(node.name);
      cur = node.parentId;
    }
    return parts.join(' › ');
  };

  const allById = new Map<string, PickerLocation>();
  for (const l of rawLocs) {
    let code: string | null = null;
    try {
      code = (JSON.parse(l.data) as { code?: string | null }).code ?? null;
    } catch { /* ignore */ }
    const live = liveByLoc.get(l.id);
    const total = live ? live.total : Number(l.total ?? 0);
    const tagged = live ? live.tagged : Number(l.tagged ?? 0);
    const notTagged = live ? Math.max(0, live.total - live.tagged) : Number(l.not_tagged ?? Math.max(0, total - tagged));
    const days = computeDaysAgo(l.last_audited_at, nowMs);
    const task = taskByLoc.get(l.id);
    const hasChildren = Boolean(l.has_children) || (childCountByParent.get(l.id) ?? 0) > 0;
    const offlineReady = !hasAnyOfflineTracking || offlineSet.has(l.id) || !!task;
    const estimatedMb = Math.max(1, Math.round((total * 4) / 1024));

    allById.set(l.id, {
      id: l.id,
      parentId: l.parent_id,
      path: l.path,
      code,
      name: l.name,
      parentBreadcrumb: breadcrumbFor(l.parent_id),
      hasChildren,
      total,
      tagged,
      notTagged,
      lastAuditedAt: l.last_audited_at,
      daysSinceAudit: days,
      overdue30: days === null || days >= 30,
      taskLabel: task?.label ?? null,
      taskId: task?.id ?? null,
      offlineReady,
      estimatedMb,
    });
  }

  const matchesFilter = (loc: PickerLocation): boolean => {
    // Only show leaf locations that actually hold assets (hide Branch / parent container nodes like "Abu Dhabi")
    if (loc.hasChildren) return false;
    if (loc.total <= 0) return false;
    if (opts.drillParentId && loc.parentId !== opts.drillParentId) return false;
    if (q) {
      const hay = `${loc.name} ${loc.code ?? ''} ${loc.parentBreadcrumb}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (opts.filter === 'tasks' && !loc.taskLabel) return false;
    if (opts.filter === 'overdue' && !loc.overdue30) return false;
    if (opts.filter === 'untagged' && loc.notTagged <= 0) return false;
    return true;
  };

  const filtered = [...allById.values()].filter(matchesFilter).slice(0, 200);
  const taskLocations = filtered.filter((l) => !!l.taskLabel);

  // Group leaf / child rows under their parent breadcrumb (or top-level group)
  const groupMap = new Map<string, LocationGroup>();
  for (const loc of filtered) {
    // If drilling into a parent, show all direct children in one flat group
    const groupKey = opts.drillParentId
      ? opts.drillParentId
      : loc.parentId ?? '__root__';
    const parentRow = loc.parentId ? allById.get(loc.parentId) ?? null : null;
    if (!groupMap.has(groupKey)) {
      groupMap.set(groupKey, {
        parentId: loc.parentId,
        parentPath: parentRow?.path ?? loc.path,
        title: parentRow
          ? (parentRow.parentBreadcrumb ? `${parentRow.parentBreadcrumb} › ${parentRow.name}` : parentRow.name)
          : 'Top-level locations',
        locationCount: 0,
        totalAssets: 0,
        taggedAssets: 0,
        notTaggedAssets: 0,
        parentRow,
        items: [],
      });
    }
    const g = groupMap.get(groupKey)!;
    g.items.push(loc);
    g.locationCount++;
    g.totalAssets += loc.total;
    g.taggedAssets += loc.tagged;
    g.notTaggedAssets += loc.notTagged;
  }

  return {
    taskLocations,
    groups: [...groupMap.values()],
    allById,
  };
}
