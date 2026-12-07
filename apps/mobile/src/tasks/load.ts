import type { Db } from '../data/db/types';
import { readLocalAudits } from './myAudits';
import { buildTasks, type Inputs, type LocalAudit, type TaskRow } from './model';

const json = <T,>(rows: Array<{ data: string }>): T[] => rows.flatMap((r) => { try { return [JSON.parse(r.data) as T]; } catch { return []; } });

/** Names of every place on the handheld by path, so a row can say "Floor 3 · IT Store". */
export async function trailFn(db: Db): Promise<(path: string | null | undefined) => string[]> {
  const rows = await db.all<{ path: string | null; name: string | null }>('SELECT path, name FROM locations');
  const byPath = new Map(rows.filter((r) => r.path).map((r) => [r.path!, r.name?.trim() || '']));
  return (path) => {
    if (!path) return [];
    const parts = path.split('.');
    return parts.map((_, i) => byPath.get(parts.slice(0, i + 1).join('.')) ?? '').filter(Boolean);
  };
}

export async function readLocalForTasks(db: Db): Promise<LocalAudit[]> {
  const rows = await readLocalAudits(db);
  const done = await db.all<{ id: string; task_id: string | null; started_at: number }>("SELECT id, task_id, started_at FROM scan_sessions WHERE purpose = 'audit' AND status = 'uploaded' AND task_id IS NOT NULL");
  return [
    ...rows.map((r) => ({ sessionId: r.id, taskId: r.task_id, status: r.status, found: r.found, expected: Number(r.expected_count ?? 0), savedAt: r.started_at, failed: !!r.failed })),
    ...done.map((r) => ({ sessionId: r.id, taskId: r.task_id, status: 'uploaded', found: 0, expected: 0, savedAt: r.started_at, failed: false })),
  ];
}

export async function readInputs(db: Db, base: Pick<Inputs, 'today' | 'timeZone' | 'branchId'>): Promise<Inputs> {
  const snap = (await db.all<{ json: string }>("SELECT json FROM dashboard_snapshots WHERE key = 'missing-summary' AND branch_id = ?", [base.branchId ?? '']))[0];
  let missing: Inputs['missing'] = null;
  try { missing = snap ? JSON.parse(snap.json) : null; } catch { missing = null; }
  const rawTagging = json<Record<string, any>>(await db.all('SELECT data FROM tagging_jobs'));
  const localRuns = await db.all<{ id: string; job_id: string | null; client_job_id: string; status: string; done_count: number; skipped_count: number; problem_count: number; target_count: number }>(
    'SELECT id, job_id, client_job_id, status, done_count, skipped_count, problem_count, target_count FROM tag_runs ORDER BY started_at DESC',
  );
  const tagging = rawTagging.map((j) => {
    const lr = localRuns.find((r) => r.job_id === j.id || r.client_job_id === j.id);
    if (!lr) return j;
    const done = Math.max(Number(j.done_count ?? 0), Number(lr.done_count ?? 0));
    return {
      ...j,
      done_count: done,
      skipped_count: Math.max(Number(j.skipped_count ?? 0), Number(lr.skipped_count ?? 0)),
      problem_count: Math.max(Number(j.problem_count ?? 0), Number(lr.problem_count ?? 0)),
      status: done > 0 && j.status === 'open' ? 'in_progress' : j.status,
      localRunId: lr.status !== 'finished' ? lr.id : undefined,
    };
  });
  return {
    ...base,
    audits: json(await db.all('SELECT data FROM audit_tasks')),
    tagging,
    transfers: json(await db.all('SELECT data FROM transfers')),
    checkouts: json(await db.all("SELECT data FROM checkouts WHERE id NOT LIKE 'local-%'")),
    missing,
    local: await readLocalForTasks(db),
    trail: await trailFn(db),
  };
}

export async function readTasks(db: Db, base: Pick<Inputs, 'today' | 'timeZone' | 'branchId'>): Promise<TaskRow[]> {
  return buildTasks(await readInputs(db, base));
}
