import { handheldCall } from '../api/client';
import type { Db } from '../data/db/types';
import { useDevice } from '../device/deviceStore';
import { restore, type Snapshot } from '../ops/store';
import { flushOutbox, refreshCounts, type OutboxRow } from '../outbox/outbox';
import { usePrefs } from '../state/prefsStore';
import { getMeta, setMeta } from './pull';

export type OutboxBucket = { key: string; label: string; waiting: number; failed: number };

export interface SyncOverview {
  waiting: number;
  failed: number;
  openConflicts: number;
  buckets: OutboxBucket[];
  storage: {
    assets: number;
    tags: number;
    locations: number;
    tasks: number;
    approxBytes: number;
  };
  cursors: Array<{ stream: string; lastPulledAt: number | null }>;
}

export interface QueueItemView {
  id: string;
  kind: string;
  kindLabel: string;
  title: string;
  entityId: string | null;
  createdAt: number;
  attempts: number;
  status: 'waiting' | 'sending' | 'failed';
  lastError: string | null;
  hasConflict: boolean;
}

export interface ConflictView {
  id: string;
  outboxId: string | null;
  kind: string;
  kindLabel: string;
  entityType: string;
  entityId: string;
  label: string;
  mineSummary: string;
  serverReason: string;
  status: 'open' | 'resolved';
  resolution: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export interface OfflinePackageView {
  locationId: string;
  name: string;
  path: string;
  reason: 'task' | 'manual';
  assetCount: number;
  downloadedAt: string | null;
}

const KIND_LABELS: Record<string, string> = {
  scan_session: 'Audit',
  issue_report: 'Issue report',
  asset_move: 'Move',
  checkout: 'Check out',
  checkin: 'Check in',
  tag_replace: 'Replace tag',
  sighting: 'Sighting',
  find_recover: 'Found asset',
  find_not_found: 'Search note',
  transfer_dispatch: 'Transfer scan out',
  transfer_receive: 'Transfer scan in',
  tag_job_create: 'Tagging job',
  tag_bind: 'Tag bind',
  tag_skip: 'Tag skip',
  tag_problem: 'Tag problem',
  tag_reset: 'Tag reset',
  tag_move: 'Move tag',
  tag_finish: 'Tag finish',
  unknown_tag: 'Unknown tag report',
  tag_link: 'Link tag',
  tag_link_undo: 'Undo tag link',
  labels_applied: 'Confirm printed labels',
  untagged_decision: 'Untagged audit decision',
  asset_verified: 'Asset verified',
};

function bucketOf(kind: string): { key: string; label: string } {
  if (kind === 'scan_session') return { key: 'audits', label: 'Audits' };
  if (kind.startsWith('tag_')) return { key: 'tagging', label: 'Tag binds & jobs' };
  if (kind.startsWith('find_') || kind === 'sighting') return { key: 'find', label: 'Find & recovery' };
  if (kind.startsWith('transfer_')) return { key: 'transfers', label: 'Transfers' };
  if (kind === 'issue_report') return { key: 'issues', label: 'Issue reports' };
  return { key: 'ops', label: 'Moves & custody' };
}

function summarizePayload(kind: string, raw: string): string {
  try {
    const p = JSON.parse(raw) as Record<string, any>;
    if (typeof p.label === 'string' && p.label) return p.label;
    if (kind === 'issue_report') return `Issue on ${p.assetCode ?? 'asset'} (${p.type ?? 'report'})`;
    if (kind === 'scan_session') return `Audit upload (${p.sessionId?.slice(0, 8) ?? ''})`;
    if (kind === 'tag_bind') return `Bind ${p.body?.epc ? `…${String(p.body.epc).slice(-6)}` : 'tag'}`;
    if (kind === 'tag_job_create') return 'Create tagging job';
    if (kind === 'tag_finish') return 'Finish tagging run';
    return KIND_LABELS[kind] ?? kind.replace(/_/g, ' ');
  } catch {
    return KIND_LABELS[kind] ?? kind;
  }
}

export async function loadWifiOnly(db: Db): Promise<boolean> {
  const v = (await getMeta(db, 'sync_wifi_only')) === '1';
  usePrefs.getState().set({ wifiOnly: v });
  return v;
}

export async function saveWifiOnly(db: Db, on: boolean): Promise<void> {
  await setMeta(db, 'sync_wifi_only', on ? '1' : '0');
  usePrefs.getState().set({ wifiOnly: on });
}

export async function readSyncOverview(db: Db, branchId: string): Promise<SyncOverview> {
  const rows = await db.all<OutboxRow>('SELECT * FROM outbox ORDER BY created_at ASC');
  let waiting = 0;
  let failed = 0;
  const bucketMap = new Map<string, OutboxBucket>();
  for (const r of rows) {
    const b = bucketOf(r.kind);
    let cur = bucketMap.get(b.key);
    if (!cur) { cur = { key: b.key, label: b.label, waiting: 0, failed: 0 }; bucketMap.set(b.key, cur); }
    if (r.status === 'failed') { failed++; cur.failed++; }
    else { waiting++; cur.waiting++; }
  }
  const openConflicts = Number((await db.all<{ n: number }>("SELECT count(*) AS n FROM sync_conflicts WHERE status = 'open'"))[0]?.n ?? 0);

  const countTbl = async (sql: string) => Number((await db.all<{ n: number }>(sql))[0]?.n ?? 0);
  const [assets, tags, locations, tasks, bytesA, bytesT, bytesL] = await Promise.all([
    countTbl('SELECT count(*) AS n FROM assets'),
    countTbl('SELECT count(*) AS n FROM asset_tags'),
    countTbl('SELECT count(*) AS n FROM locations'),
    countTbl('SELECT (SELECT count(*) FROM audit_tasks) + (SELECT count(*) FROM tagging_jobs) + (SELECT count(*) FROM transfers) AS n'),
    countTbl('SELECT coalesce(sum(length(data)), 0) AS n FROM assets'),
    countTbl('SELECT coalesce(sum(length(data)), 0) AS n FROM asset_tags'),
    countTbl('SELECT coalesce(sum(length(data)), 0) AS n FROM locations'),
  ]);

  const cursors = (await db.all<{ stream: string; last_pulled_at: number | null }>(
    'SELECT stream, last_pulled_at FROM sync_cursors WHERE branch_id = ? ORDER BY stream ASC',
    [branchId],
  )).map((c) => ({ stream: c.stream, lastPulledAt: c.last_pulled_at != null ? Number(c.last_pulled_at) : null }));

  return {
    waiting,
    failed,
    openConflicts,
    buckets: Array.from(bucketMap.values()),
    storage: { assets, tags, locations, tasks, approxBytes: bytesA + bytesT + bytesL },
    cursors,
  };
}

export async function readUploadQueue(db: Db): Promise<QueueItemView[]> {
  const rows = await db.all<OutboxRow>('SELECT * FROM outbox ORDER BY created_at ASC');
  const openCf = new Set(
    (await db.all<{ outbox_id: string | null }>("SELECT outbox_id FROM sync_conflicts WHERE status = 'open' AND outbox_id IS NOT NULL"))
      .map((r) => r.outbox_id!),
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    kindLabel: KIND_LABELS[r.kind] ?? r.kind.replace(/_/g, ' '),
    title: summarizePayload(r.kind, r.payload),
    entityId: r.entity_id,
    createdAt: Number(r.created_at),
    attempts: Number(r.attempts),
    status: (r.status === 'failed' ? 'failed' : r.status === 'sending' ? 'sending' : 'waiting'),
    lastError: r.last_error,
    hasConflict: openCf.has(r.id),
  }));
}

export async function retryOutboxItem(db: Db, id: string): Promise<void> {
  await db.run("UPDATE outbox SET status = 'waiting', last_error = NULL WHERE id = ?", [id]);
  await refreshCounts(db);
  void flushOutbox();
}

export async function retryAllFailed(db: Db): Promise<number> {
  const failed = await db.all<{ id: string }>("SELECT id FROM outbox WHERE status = 'failed'");
  if (failed.length === 0) return 0;
  await db.run("UPDATE outbox SET status = 'waiting', last_error = NULL WHERE status = 'failed'");
  await refreshCounts(db);
  void flushOutbox();
  return failed.length;
}

export async function discardOutboxItem(db: Db, id: string): Promise<void> {
  const row = (await db.all<OutboxRow>('SELECT * FROM outbox WHERE id = ?', [id]))[0];
  if (row) {
    try {
      const p = JSON.parse(row.payload) as { snap?: Snapshot | null };
      if (p.snap) await restore(db, p.snap);
    } catch { /* ignore */ }
  }
  await db.run('DELETE FROM outbox WHERE id = ?', [id]);
  await db.run("UPDATE sync_conflicts SET status = 'resolved', resolution = 'keep_server', resolved_at = ? WHERE outbox_id = ? AND status = 'open'", [Date.now(), id]);
  await refreshCounts(db);
}

export async function readConflicts(db: Db): Promise<ConflictView[]> {
  const rows = await db.all<{
    id: string; outbox_id: string | null; kind: string; entity_type: string; entity_id: string; label: string;
    mine_json: string; server_reason: string; status: string; resolution: string | null; created_at: number; resolved_at: number | null;
  }>('SELECT * FROM sync_conflicts ORDER BY CASE WHEN status = \'open\' THEN 0 ELSE 1 END, created_at DESC LIMIT 100');
  return rows.map((r) => ({
    id: r.id,
    outboxId: r.outbox_id,
    kind: r.kind,
    kindLabel: KIND_LABELS[r.kind] ?? r.kind.replace(/_/g, ' '),
    entityType: r.entity_type,
    entityId: r.entity_id,
    label: r.label,
    mineSummary: summarizePayload(r.kind, r.mine_json),
    serverReason: r.server_reason,
    status: r.status === 'resolved' ? 'resolved' : 'open',
    resolution: r.resolution,
    createdAt: Number(r.created_at),
    resolvedAt: r.resolved_at != null ? Number(r.resolved_at) : null,
  }));
}

export async function resolveConflict(
  db: Db,
  conflictId: string,
  choice: 'keep_mine' | 'keep_server' | 'send_to_admin',
  note?: string,
): Promise<{ reconflicted: boolean; reason?: string }> {
  const row = (await db.all<{
    id: string; outbox_id: string | null; kind: string; entity_type: string; entity_id: string; mine_json: string; server_reason: string;
  }>('SELECT id, outbox_id, kind, entity_type, entity_id, mine_json, server_reason FROM sync_conflicts WHERE id = ?', [conflictId]))[0];
  if (!row) return { reconflicted: false };

  // Report resolution to server (best-effort if online)
  const d = useDevice.getState();
  if (d.server && d.deviceId && d.token && d.workingBranch?.id) {
    let clientPayload: Record<string, unknown> = {};
    try { clientPayload = JSON.parse(row.mine_json) as Record<string, unknown>; } catch { /* ignore */ }
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const rawId = row.outbox_id && uuidRe.test(row.outbox_id) ? row.outbox_id : undefined;
    if (rawId && uuidRe.test(row.entity_id)) {
      await handheldCall('POST', `sync/conflicts?branch=${encodeURIComponent(d.workingBranch.id)}`, {
        server: d.server,
        deviceId: d.deviceId,
        token: d.token,
        body: {
          clientConflictId: rawId,
          entityType: row.entity_type,
          entityId: row.entity_id,
          kind: row.kind,
          clientPayload,
          serverReason: row.server_reason,
          resolution: choice,
          note: note?.trim() || undefined,
        },
      }).catch(() => {});
    }
  }

  const now = Date.now();
  await db.run("UPDATE sync_conflicts SET status = 'resolved', resolution = ?, resolved_at = ? WHERE id = ?", [choice, now, conflictId]);
  if (row.outbox_id) {
    if (choice === 'keep_mine') {
      const existingOutbox = (await db.all<{ id: string }>('SELECT id FROM outbox WHERE id = ?', [row.outbox_id]))[0];
      if (existingOutbox) {
        await db.run("UPDATE outbox SET status = 'waiting', last_error = NULL WHERE id = ?", [row.outbox_id]);
        // Wait for the resend to complete so SY-03 shows the real post-sync result (not a stale "Resolved")
        await flushOutbox().catch(() => {});
        const after = (await db.all<{ status: string; server_reason: string }>(
          "SELECT status, server_reason FROM sync_conflicts WHERE outbox_id = ? AND status = 'open' LIMIT 1",
          [row.outbox_id],
        ))[0];
        await refreshCounts(db);
        if (after) {
          return { reconflicted: true, reason: after.server_reason };
        }
        return { reconflicted: false };
      }
    } else {
      await discardOutboxItem(db, row.outbox_id);
      return { reconflicted: false };
    }
  }
  await refreshCounts(db);
  return { reconflicted: false };
}

/** Fetches offline packages from server (caching into `offline_locations`), falling back to local SQLite offline. */
export async function readOfflinePackages(db: Db, branchId: string): Promise<{ packages: OfflinePackageView[]; offline: boolean }> {
  const d = useDevice.getState();
  if (d.server && d.deviceId && d.token && branchId) {
    try {
      const res = await handheldCall<{ packages: OfflinePackageView[] }>('GET', `sync/packages?branch=${encodeURIComponent(branchId)}`, {
        server: d.server,
        deviceId: d.deviceId,
        token: d.token,
      });
      await db.transaction(async (tx) => {
        await tx.run('DELETE FROM offline_locations');
        for (const p of res.packages) {
          await tx.run(
            'INSERT OR REPLACE INTO offline_locations (location_id, reason, asset_count, downloaded_at) VALUES (?, ?, ?, ?)',
            [p.locationId, p.reason, p.assetCount, p.downloadedAt ? Date.parse(p.downloadedAt) : Date.now()],
          );
        }
      });
      return { packages: res.packages, offline: false };
    } catch { /* fall back to local cache */ }
  }
  const rows = await db.all<{ location_id: string; reason: string; asset_count: number; downloaded_at: number | null; name: string | null; path: string | null }>(
    `SELECT o.location_id, o.reason, o.asset_count, o.downloaded_at, l.name, l.path
       FROM offline_locations o LEFT JOIN locations l ON l.id = o.location_id
      ORDER BY o.reason ASC, l.path ASC`,
  );
  return {
    offline: true,
    packages: rows.map((r) => ({
      locationId: r.location_id,
      name: r.name ?? 'Location',
      path: r.path ?? '',
      reason: r.reason === 'task' ? 'task' : 'manual',
      assetCount: Number(r.asset_count ?? 0),
      downloadedAt: r.downloaded_at ? new Date(Number(r.downloaded_at)).toISOString() : null,
    })),
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
