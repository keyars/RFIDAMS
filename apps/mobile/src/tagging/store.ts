import type { Db } from '../data/db/types';
import { getMeta, setMeta } from '../sync/pull';
import { newId } from '../util/id';
import { snapshot, type Snapshot } from '../ops/store';
import type { EpcHolder, NeededTagType, ProblemKind, RunCounts, RunItem, TagItemState, TagMethod, TagRunStatus } from './run';

export type ScopeKind = 'location' | 'category' | 'sub_category' | 'print_batch';

export interface TagRunRow {
  id: string;
  jobId: string | null;
  clientJobId: string;
  branchId: string;
  scopeKind: string;
  scopeId: string | null;
  scopeLabel: string;
  batchCode: string | null;
  method: TagMethod;
  status: TagRunStatus;
  startedAt: number;
  finishedAt: number | null;
  targetCount: number;
  doneCount: number;
  skippedCount: number;
  problemCount: number;
  dueDate: string | null;
  fromTask: boolean;
}

export interface ScopeOption {
  id: string;
  label: string;
  sub: string | null;
  need: number;
  total: number;
}

interface RawRun {
  id: string;
  job_id: string | null;
  client_job_id: string;
  branch_id: string;
  scope_kind: string;
  scope_id: string | null;
  scope_label: string;
  batch_code: string | null;
  method: string;
  status: string;
  started_at: number;
  finished_at: number | null;
  target_count: number;
  done_count: number;
  skipped_count: number;
  problem_count: number;
  due_date: string | null;
  from_task: number;
}

interface RawItem {
  run_id: string;
  asset_id: string;
  sequence: number;
  code: string;
  name: string;
  place: string | null;
  path: string | null;
  barcode: string | null;
  qr: string | null;
  planned_epc: string | null;
  print_batch_item_id: string | null;
  needed_tag_type_id: string | null;
  needed_tag_type_name: string | null;
  needed_tag_type_prefixes: string | null;
  state: string;
  epc: string | null;
  problem_kind: string | null;
  reason: string | null;
  note: string | null;
  updated_at: number | null;
  sent: number;
  outbox_id: string | null;
}

const mapRun = (r: RawRun): TagRunRow => ({
  id: r.id,
  jobId: r.job_id,
  clientJobId: r.client_job_id,
  branchId: r.branch_id,
  scopeKind: r.scope_kind,
  scopeId: r.scope_id,
  scopeLabel: r.scope_label,
  batchCode: r.batch_code,
  method: r.method as TagMethod,
  status: r.status as TagRunStatus,
  startedAt: Number(r.started_at),
  finishedAt: r.finished_at != null ? Number(r.finished_at) : null,
  targetCount: Number(r.target_count),
  doneCount: Number(r.done_count),
  skippedCount: Number(r.skipped_count),
  problemCount: Number(r.problem_count),
  dueDate: r.due_date,
  fromTask: r.from_task === 1,
});

const parsePrefixes = (s: string | null): string[] => {
  if (!s) return [];
  try {
    const arr = JSON.parse(s);
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
};

const mapItem = (r: RawItem): RunItem => {
  const neededTagType: NeededTagType | null = r.needed_tag_type_id
    ? { id: r.needed_tag_type_id, name: r.needed_tag_type_name ?? '', prefixes: parsePrefixes(r.needed_tag_type_prefixes) }
    : null;
  return {
    assetId: r.asset_id,
    sequence: Number(r.sequence),
    code: r.code,
    name: r.name,
    place: r.place,
    path: r.path,
    barcode: r.barcode,
    qr: r.qr,
    plannedEpc: r.planned_epc,
    printBatchItemId: r.print_batch_item_id,
    neededTagType,
    state: r.state as TagItemState,
    epc: r.epc,
    problemKind: (r.problem_kind as ProblemKind | null) ?? null,
    reason: r.reason,
    note: r.note,
    updatedAt: r.updated_at != null ? Number(r.updated_at) : null,
    sent: r.sent === 1,
    outboxId: r.outbox_id,
  };
};

export async function saveNewRun(db: Db, run: TagRunRow, items: RunItem[]): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.run(
      `INSERT OR REPLACE INTO tag_runs (
         id, job_id, client_job_id, branch_id, scope_kind, scope_id, scope_label, batch_code, method, status,
         started_at, finished_at, target_count, done_count, skipped_count, problem_count, due_date, from_task
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        run.id, run.jobId, run.clientJobId, run.branchId, run.scopeKind, run.scopeId, run.scopeLabel, run.batchCode,
        run.method, run.status, run.startedAt, run.finishedAt, run.targetCount, run.doneCount, run.skippedCount,
        run.problemCount, run.dueDate, run.fromTask ? 1 : 0,
      ],
    );
    await tx.run('DELETE FROM tag_run_items WHERE run_id = ?', [run.id]);
    for (const it of items) {
      await tx.run(
        `INSERT INTO tag_run_items (
           run_id, asset_id, sequence, code, name, place, path, barcode, qr, planned_epc, print_batch_item_id,
           needed_tag_type_id, needed_tag_type_name, needed_tag_type_prefixes, state, epc, problem_kind, reason,
           note, updated_at, sent, outbox_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          run.id, it.assetId, it.sequence, it.code, it.name, it.place, it.path, it.barcode, it.qr, it.plannedEpc,
          it.printBatchItemId, it.neededTagType?.id ?? null, it.neededTagType?.name ?? null,
          it.neededTagType ? JSON.stringify(it.neededTagType.prefixes) : null,
          it.state, it.epc, it.problemKind, it.reason, it.note, it.updatedAt, it.sent ? 1 : 0, it.outboxId,
        ],
      );
    }
  });
}

export async function saveRunItem(db: Db, runId: string, it: RunItem): Promise<void> {
  await db.run(
    `UPDATE tag_run_items
        SET state = ?, epc = ?, problem_kind = ?, reason = ?, note = ?, updated_at = ?, sent = ?, outbox_id = ?
      WHERE run_id = ? AND asset_id = ?`,
    [it.state, it.epc, it.problemKind, it.reason, it.note, it.updatedAt, it.sent ? 1 : 0, it.outboxId, runId, it.assetId],
  );
}

export async function saveRunProgress(db: Db, runId: string, status: TagRunStatus, counts: RunCounts, finishedAt?: number | null): Promise<void> {
  await db.run(
    `UPDATE tag_runs
        SET status = ?, target_count = ?, done_count = ?, skipped_count = ?, problem_count = ?,
            finished_at = COALESCE(?, finished_at)
      WHERE id = ?`,
    [status, counts.total, counts.done, counts.skipped, counts.problem, finishedAt ?? null, runId],
  );
}

export async function recountSavedRun(db: Db, runId: string): Promise<void> {
  const r = (await db.all<{ total: number; done: number; skipped: number; problem: number }>(
    `SELECT count(*) AS total,
            sum(CASE WHEN state = 'done' THEN 1 ELSE 0 END) AS done,
            sum(CASE WHEN state = 'skipped' THEN 1 ELSE 0 END) AS skipped,
            sum(CASE WHEN state = 'problem' THEN 1 ELSE 0 END) AS problem
       FROM tag_run_items WHERE run_id = ?`,
    [runId],
  ))[0];
  if (!r) return;
  await db.run(
    'UPDATE tag_runs SET target_count = ?, done_count = ?, skipped_count = ?, problem_count = ? WHERE id = ?',
    [Number(r.total ?? 0), Number(r.done ?? 0), Number(r.skipped ?? 0), Number(r.problem ?? 0), runId],
  );
}

export async function loadRun(db: Db, runId: string): Promise<{ run: TagRunRow; items: RunItem[] } | null> {
  const r = (await db.all<RawRun>('SELECT * FROM tag_runs WHERE id = ?', [runId]))[0];
  if (!r) return null;
  const items = (await db.all<RawItem>('SELECT * FROM tag_run_items WHERE run_id = ? ORDER BY sequence', [runId])).map(mapItem);
  return { run: mapRun(r), items };
}

export async function loadRunForJob(db: Db, jobId: string): Promise<TagRunRow | null> {
  const r = (await db.all<RawRun>('SELECT * FROM tag_runs WHERE job_id = ? OR client_job_id = ? ORDER BY started_at DESC LIMIT 1', [jobId, jobId]))[0];
  return r ? mapRun(r) : null;
}

export async function loadActiveRun(db: Db, branchId: string): Promise<TagRunRow | null> {
  const r = (await db.all<RawRun>("SELECT * FROM tag_runs WHERE branch_id = ? AND status IN ('ready', 'tagging', 'paused') ORDER BY started_at DESC LIMIT 1", [branchId]))[0];
  return r ? mapRun(r) : null;
}

/** Local active EPCs for offline "Already used" detection. */
export async function loadLocalActiveTags(db: Db): Promise<Map<string, EpcHolder>> {
  const rows = await db.all<{ epc: string; asset_id: string; asset_code: string | null; name: string | null; loc_name: string | null }>(
    `SELECT t.epc, t.asset_id, a.asset_code, a.name, l.name AS loc_name
       FROM asset_tags t
       JOIN assets a ON a.id = t.asset_id
       LEFT JOIN locations l ON l.id = a.location_id
      WHERE t.state = 'active' AND t.epc IS NOT NULL`,
  );
  const map = new Map<string, EpcHolder>();
  for (const r of rows) {
    map.set(r.epc.trim().toUpperCase(), {
      assetId: r.asset_id,
      code: r.asset_code ?? '',
      name: r.name ?? '',
      place: r.loc_name ?? null,
    });
  }
  return map;
}

/** Updates local `assets` + `asset_tags` immediately after a bind; returns a Snapshot for undo/refusal restore. */
export async function applyLocalBind(db: Db, assetId: string, epc: string): Promise<Snapshot> {
  const snap = await snapshot(db, [assetId]);
  const tagId = `local-tag-${newId()}`;
  const up = epc.trim().toUpperCase();
  await db.transaction(async (tx) => {
    await tx.run("UPDATE asset_tags SET state = 'replaced' WHERE asset_id = ? AND state = 'active'", [assetId]);
    await tx.run(
      'INSERT OR REPLACE INTO asset_tags (id, asset_id, epc, state, data) VALUES (?, ?, ?, ?, ?)',
      [tagId, assetId, up, 'active', JSON.stringify({ id: tagId, asset_id: assetId, epc: up, state: 'active' })],
    );
    const row = (await tx.all<{ data: string }>('SELECT data FROM assets WHERE id = ?', [assetId]))[0];
    if (row) {
      const next = { ...JSON.parse(row.data), tag_state: 'tagged', current_epc: up };
      await tx.run('UPDATE assets SET tag_state = ?, current_epc = ?, data = ? WHERE id = ?', ['tagged', up, JSON.stringify(next), assetId]);
    }
  });
  return snap;
}

/** Updates both assets locally on a "Move this tag" action; returns a Snapshot of both for refusal restore. */
export async function applyLocalMove(db: Db, fromAssetId: string, toAssetId: string, epc: string): Promise<Snapshot> {
  const snap = await snapshot(db, [fromAssetId, toAssetId]);
  const tagId = `local-tag-${newId()}`;
  const up = epc.trim().toUpperCase();
  await db.transaction(async (tx) => {
    await tx.run("UPDATE asset_tags SET state = 'replaced' WHERE asset_id = ? AND state = 'active'", [fromAssetId]);
    const fromRow = (await tx.all<{ data: string }>('SELECT data FROM assets WHERE id = ?', [fromAssetId]))[0];
    if (fromRow) {
      const next = { ...JSON.parse(fromRow.data), tag_state: 'not_tagged', current_epc: null };
      await tx.run('UPDATE assets SET tag_state = ?, current_epc = NULL, data = ? WHERE id = ?', ['not_tagged', JSON.stringify(next), fromAssetId]);
    }
    await tx.run("UPDATE asset_tags SET state = 'replaced' WHERE asset_id = ? AND state = 'active'", [toAssetId]);
    await tx.run(
      'INSERT OR REPLACE INTO asset_tags (id, asset_id, epc, state, data) VALUES (?, ?, ?, ?, ?)',
      [tagId, toAssetId, up, 'active', JSON.stringify({ id: tagId, asset_id: toAssetId, epc: up, state: 'active' })],
    );
    const toRow = (await tx.all<{ data: string }>('SELECT data FROM assets WHERE id = ?', [toAssetId]))[0];
    if (toRow) {
      const next = { ...JSON.parse(toRow.data), tag_state: 'tagged', current_epc: up };
      await tx.run('UPDATE assets SET tag_state = ?, current_epc = ?, data = ? WHERE id = ?', ['tagged', up, JSON.stringify(next), toAssetId]);
    }
  });
  return snap;
}

export async function saveScopeCache(db: Db, branchId: string, kind: ScopeKind, options: ScopeOption[], savedAt = Date.now()): Promise<void> {
  await setMeta(db, `tag_scopes:${branchId}:${kind}`, JSON.stringify({ savedAt, options }));
}

export async function loadScopeCache(db: Db, branchId: string, kind: ScopeKind): Promise<{ savedAt: number; options: ScopeOption[] } | null> {
  const raw = await getMeta(db, `tag_scopes:${branchId}:${kind}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as { savedAt: number; options: ScopeOption[] };
  } catch {
    return null;
  }
}

export async function countUnsentTagOps(db: Db, runId?: string): Promise<number> {
  const rows = runId
    ? await db.all<{ n: number }>("SELECT count(*) AS n FROM outbox WHERE kind LIKE 'tag_%' AND status IN ('waiting', 'sending') AND json_extract(payload, '$.runId') = ?", [runId])
    : await db.all<{ n: number }>("SELECT count(*) AS n FROM outbox WHERE kind LIKE 'tag_%' AND status IN ('waiting', 'sending')");
  return Number(rows[0]?.n ?? 0);
}
