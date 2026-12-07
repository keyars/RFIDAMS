import { handheldCall } from '../api/client';
import type { Db } from '../data/db/types';
import { useDevice } from '../device/deviceStore';
import { enqueue } from '../outbox/outbox';
import { newId } from '../util/id';
import type { EpcHolder, NeededTagType, RunItem, TagMethod } from './run';
import {
  loadRun,
  loadRunForJob,
  loadScopeCache,
  saveNewRun,
  saveScopeCache,
  type ScopeKind,
  type ScopeOption,
  type TagRunRow,
} from './store';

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

interface ServerJobAsset {
  assetId: string;
  sequence: number;
  code: string;
  name: string;
  locationId: string | null;
  place: string | null;
  path: string | null;
  barcode: string | null;
  qr: string | null;
  neededTagType: NeededTagType | null;
  printBatchItemId: string | null;
  plannedEpc: string | null;
  state: string;
  problemKind: string | null;
  reason: string | null;
  note: string | null;
  epc: string | null;
}

interface ServerJobReply {
  job: {
    id: string;
    code: string;
    clientJobId: string | null;
    status: string;
    method: TagMethod;
    scopeKind: string | null;
    scopeLabel: string | null;
    dueDate: string | null;
    batchCode: string | null;
    targetCount: number;
    doneCount: number;
    skippedCount: number;
    problemCount: number;
  };
  assets: ServerJobAsset[];
}

function mapServerAsset(a: ServerJobAsset): RunItem {
  return {
    assetId: a.assetId,
    sequence: a.sequence,
    code: a.code,
    name: a.name,
    place: a.place,
    path: a.path,
    barcode: a.barcode,
    qr: a.qr,
    plannedEpc: a.plannedEpc,
    printBatchItemId: a.printBatchItemId,
    neededTagType: a.neededTagType,
    state: (a.state === 'done' || a.state === 'skipped' || a.state === 'problem' ? a.state : 'pending'),
    epc: a.epc,
    problemKind: (a.problemKind as RunItem['problemKind']) ?? null,
    reason: a.reason,
    note: a.note,
    updatedAt: null,
    sent: a.state !== 'pending',
    outboxId: null,
  };
}

/** Fetches TA-01 scope choices from server, falling back to last cached copy when offline. */
export async function fetchScopes(
  db: Db,
  branchId: string,
  kind: ScopeKind,
): Promise<{ options: ScopeOption[]; offline: boolean; savedAt: number }> {
  try {
    const res = await deviceCall<{ options: ScopeOption[] }>('GET', `tagging/scopes?kind=${kind}`);
    const now = Date.now();
    await saveScopeCache(db, branchId, kind, res.options, now);
    return { options: res.options, offline: false, savedAt: now };
  } catch {
    const cached = await loadScopeCache(db, branchId, kind);
    if (cached) return { options: cached.options, offline: true, savedAt: cached.savedAt };
    return { options: [], offline: true, savedAt: 0 };
  }
}

export async function fetchScopeCount(kind: ScopeKind, id: string): Promise<{ need: number; total: number; label: string } | null> {
  try {
    return await deviceCall<{ need: number; total: number; label: string }>('GET', `tagging/count?kind=${kind}&id=${encodeURIComponent(id)}`);
  } catch {
    return null;
  }
}

export async function lookupTagOnline(epc: string): Promise<EpcHolder | null> {
  try {
    const res = await deviceCall<{ holder: EpcHolder | null }>('GET', `tags/lookup?epc=${encodeURIComponent(epc)}`);
    return res.holder ?? null;
  } catch {
    return null;
  }
}

/** Builds a local offline RunItem list from synced `assets` when creating a free tagging run without connection. */
async function buildLocalScopeItems(db: Db, kind: ScopeKind, id: string): Promise<RunItem[]> {
  let rows: Array<{ id: string; asset_code: string; name: string; location_path: string | null; barcode_value: string | null; data: string }> = [];
  if (kind === 'location') {
    const loc = (await db.all<{ path: string }>('SELECT path FROM locations WHERE id = ?', [id]))[0];
    if (loc?.path) {
      rows = await db.all(
        `SELECT id, asset_code, name, location_path, barcode_value, data FROM assets
          WHERE status <> 'disposed' AND coalesce(tag_state, 'not_tagged') IN ('not_tagged', 'printed')
            AND (location_path = ? OR location_path LIKE ?)
          ORDER BY location_path, asset_code LIMIT 5000`,
        [loc.path, `${loc.path}.%`],
      );
    }
  } else if (kind === 'category') {
    rows = await db.all(
      `SELECT id, asset_code, name, location_path, barcode_value, data FROM assets
        WHERE status <> 'disposed' AND coalesce(tag_state, 'not_tagged') IN ('not_tagged', 'printed') AND category_id = ?
        ORDER BY location_path, asset_code LIMIT 5000`,
      [id],
    );
  } else if (kind === 'sub_category') {
    rows = await db.all(
      `SELECT id, asset_code, name, location_path, barcode_value, data FROM assets
        WHERE status <> 'disposed' AND coalesce(tag_state, 'not_tagged') IN ('not_tagged', 'printed') AND sub_category_id = ?
        ORDER BY location_path, asset_code LIMIT 5000`,
      [id],
    );
  }
  return rows.map((r, i) => {
    let parsed: Record<string, any> = {};
    try { parsed = JSON.parse(r.data); } catch { /* ignore */ }
    return {
      assetId: r.id,
      sequence: i + 1,
      code: r.asset_code ?? '',
      name: r.name ?? '',
      place: parsed.location_name ?? null,
      path: r.location_path,
      barcode: r.barcode_value,
      qr: parsed.qr_value ?? null,
      plannedEpc: null,
      printBatchItemId: null,
      neededTagType: null,
      state: 'pending',
      epc: null,
      problemKind: null,
      reason: null,
      note: null,
      updatedAt: null,
      sent: false,
      outboxId: null,
    };
  });
}

/** Starts or resumes a tagging run from an existing server tagging job (T-01 / T-02). */
export async function startRunFromJob(
  db: Db,
  branchId: string,
  jobId: string,
  methodOverride?: TagMethod,
): Promise<{ run: TagRunRow; items: RunItem[]; resumed: boolean }> {
  const existing = await loadRunForJob(db, jobId);
  if (existing) {
    const full = await loadRun(db, existing.id);
    if (full) return { ...full, resumed: true };
  }
  const reply = await deviceCall<ServerJobReply>('GET', `tagging-jobs/${encodeURIComponent(jobId)}/assets`);
  const items = reply.assets.map(mapServerAsset);
  const method = methodOverride ?? reply.job.method ?? 'guided_queue';
  const run: TagRunRow = {
    id: newId(),
    jobId: reply.job.id,
    clientJobId: reply.job.clientJobId ?? reply.job.id,
    branchId,
    scopeKind: reply.job.scopeKind ?? 'selection',
    scopeId: null,
    scopeLabel: reply.job.scopeLabel ?? reply.job.code,
    batchCode: reply.job.batchCode,
    method,
    status: 'ready',
    startedAt: Date.now(),
    finishedAt: null,
    targetCount: items.length,
    doneCount: items.filter((i) => i.state === 'done').length,
    skippedCount: items.filter((i) => i.state === 'skipped').length,
    problemCount: items.filter((i) => i.state === 'problem').length,
    dueDate: reply.job.dueDate,
    fromTask: true,
  };
  await saveNewRun(db, run, items);
  return { run, items, resumed: false };
}

/** Starts a free tagging run from TA-01 + TA-02. Creates a server job online, or queues `tag_job_create` offline. */
export async function startRunFromScope(
  db: Db,
  branchId: string,
  scope: { kind: ScopeKind; id: string; label: string; batchCode?: string | null },
  method: TagMethod,
): Promise<{ run: TagRunRow; items: RunItem[] }> {
  const clientJobId = newId();
  const runId = newId();
  try {
    const reply = await deviceCall<ServerJobReply>('POST', 'tagging-jobs', {
      clientJobId,
      scope: { kind: scope.kind, id: scope.id },
      method,
    });
    const items = reply.assets.map(mapServerAsset);
    const run: TagRunRow = {
      id: runId,
      jobId: reply.job.id,
      clientJobId,
      branchId,
      scopeKind: scope.kind,
      scopeId: scope.id,
      scopeLabel: reply.job.scopeLabel ?? scope.label,
      batchCode: reply.job.batchCode ?? scope.batchCode ?? null,
      method,
      status: 'ready',
      startedAt: Date.now(),
      finishedAt: null,
      targetCount: items.length,
      doneCount: items.filter((i) => i.state === 'done').length,
      skippedCount: items.filter((i) => i.state === 'skipped').length,
      problemCount: items.filter((i) => i.state === 'problem').length,
      dueDate: reply.job.dueDate,
      fromTask: false,
    };
    await saveNewRun(db, run, items);
    return { run, items };
  } catch {
    // Offline fallback: freeze from local SQLite and queue job creation first in outbox
    const items = await buildLocalScopeItems(db, scope.kind, scope.id);
    if (items.length === 0) throw new Error('No untagged assets for this choice are saved offline on this handheld.');
    const run: TagRunRow = {
      id: runId,
      jobId: null,
      clientJobId,
      branchId,
      scopeKind: scope.kind,
      scopeId: scope.id,
      scopeLabel: scope.label,
      batchCode: scope.batchCode ?? null,
      method,
      status: 'ready',
      startedAt: Date.now(),
      finishedAt: null,
      targetCount: items.length,
      doneCount: 0,
      skippedCount: 0,
      problemCount: 0,
      dueDate: null,
      fromTask: false,
    };
    await saveNewRun(db, run, items);
    await enqueue(db, {
      kind: 'tag_job_create',
      entityId: clientJobId,
      payload: {
        runId,
        clientJobId,
        path: 'tagging-jobs',
        body: { clientJobId, scope: { kind: scope.kind, id: scope.id }, method },
      },
    });
    return { run, items };
  }
}
