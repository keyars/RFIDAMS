import type { PoolClient } from 'pg';

/**
 * Tagging jobs (M6 Tag assign). One job = a frozen list of assets in `tagging_job_assets`; every count of a job is
 * worked out from those rows, so the handheld, the web and the summary always agree.
 */

export const MAX_JOB_ASSETS = 5000;
export type ScopeKind = 'location' | 'category' | 'sub_category' | 'print_batch';
export const SCOPE_KINDS: ScopeKind[] = ['location', 'category', 'sub_category', 'print_batch'];

/** An asset that still needs a tag: active, not disposed, no label confirmed on it yet. */
export const NEEDS_TAG = `a.is_active AND a.status <> 'disposed' AND a.tag_state IN ('not_tagged', 'printed')`;
const IN_SCOPE_ACTIVE = `a.is_active AND a.status <> 'disposed'`;

export class TaggingError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}

/** SQL (on `app.assets a`) for the assets of a scope in a branch. $1 = branch, $2 = the scope's id. */
function scopeSql(kind: ScopeKind): string {
  switch (kind) {
    case 'location': return `a.branch_id = $1 AND a.location_path <@ (SELECT l.path FROM app.locations l WHERE l.id = $2 AND l.branch_id = $1)`;
    case 'category': return `a.branch_id = $1 AND a.category_id = $2`;
    case 'sub_category': return `a.branch_id = $1 AND a.sub_category_id = $2`;
    case 'print_batch': return `a.branch_id = $1 AND a.id IN (SELECT i.asset_id FROM app.print_batch_items i WHERE i.print_batch_id = $2 AND i.state <> 'voided')`;
  }
}

/** "120 assets need a tag · 980 in total" for one scope, and its label. */
export async function scopeCount(client: PoolClient, branchId: string, kind: ScopeKind, id: string) {
  const r = (await client.query<{ need: number; total: number }>(
    `SELECT count(*) FILTER (WHERE ${NEEDS_TAG})::int AS need, count(*) FILTER (WHERE ${IN_SCOPE_ACTIVE})::int AS total FROM app.assets a WHERE ${scopeSql(kind)}`,
    [branchId, id],
  )).rows[0]!;
  return { need: r.need, total: r.total, label: await scopeLabel(client, kind, id) };
}

export async function scopeLabel(client: PoolClient, kind: ScopeKind, id: string): Promise<string> {
  const one = async (sql: string) => (await client.query<{ n: string | null }>(sql, [id])).rows[0]?.n ?? null;
  switch (kind) {
    case 'location': return (await one(`SELECT concat_ws(' · ', p.name, l.name) AS n FROM app.locations l LEFT JOIN app.locations p ON p.id = l.parent_id WHERE l.id = $1`)) ?? 'Place';
    case 'category': return (await one(`SELECT name AS n FROM app.categories WHERE id = $1`)) ?? 'Category';
    case 'sub_category': return (await one(`SELECT concat_ws(' · ', c.name, s.name) AS n FROM app.sub_categories s JOIN app.categories c ON c.id = s.category_id WHERE s.id = $1`)) ?? 'Sub-category';
    case 'print_batch': return (await one(`SELECT batch_code AS n FROM app.print_batches WHERE id = $1`)) ?? 'Print batch';
  }
}

export type ScopeOption = { id: string; label: string; sub: string | null; need: number; total: number };

/** The choices of TA-01 for one kind, those with something to tag first. */
export async function listScopes(client: PoolClient, branchId: string, kind: ScopeKind): Promise<ScopeOption[]> {
  switch (kind) {
    case 'location': {
      // Counts include everything below the place, so a floor shows its rooms' assets too
      const rows = (await client.query<{ id: string; name: string; parent: string | null; path: string; need: number; total: number }>(
        `SELECT l.id, l.name, p.name AS parent, l.path::text AS path,
                count(*) FILTER (WHERE ${NEEDS_TAG})::int AS need, count(*)::int AS total
           FROM app.locations l
           LEFT JOIN app.locations p ON p.id = l.parent_id
           JOIN app.assets a ON a.location_path <@ l.path AND a.branch_id = $1 AND ${IN_SCOPE_ACTIVE}
          WHERE l.branch_id = $1 AND l.is_active
          GROUP BY l.id, l.name, p.name, l.path
         HAVING count(*) FILTER (WHERE ${NEEDS_TAG}) > 0
          ORDER BY nlevel(l.path) DESC, need DESC, l.path
          LIMIT 300`, [branchId])).rows;
      return rows.map((r) => ({ id: r.id, label: [r.parent, r.name].filter(Boolean).join(' · '), sub: r.path, need: r.need, total: r.total }));
    }
    case 'category': {
      const rows = (await client.query<{ id: string; name: string; need: number; total: number }>(
        `SELECT c.id, c.name, count(*) FILTER (WHERE ${NEEDS_TAG})::int AS need, count(*)::int AS total
           FROM app.categories c JOIN app.assets a ON a.category_id = c.id AND a.branch_id = $1 AND ${IN_SCOPE_ACTIVE}
          GROUP BY c.id, c.name HAVING count(*) FILTER (WHERE ${NEEDS_TAG}) > 0 ORDER BY need DESC, c.name LIMIT 300`, [branchId])).rows;
      return rows.map((r) => ({ id: r.id, label: r.name, sub: null, need: r.need, total: r.total }));
    }
    case 'sub_category': {
      const rows = (await client.query<{ id: string; name: string; cat: string; need: number; total: number }>(
        `SELECT s.id, s.name, c.name AS cat, count(*) FILTER (WHERE ${NEEDS_TAG})::int AS need, count(*)::int AS total
           FROM app.sub_categories s JOIN app.categories c ON c.id = s.category_id
           JOIN app.assets a ON a.sub_category_id = s.id AND a.branch_id = $1 AND ${IN_SCOPE_ACTIVE}
          GROUP BY s.id, s.name, c.name HAVING count(*) FILTER (WHERE ${NEEDS_TAG}) > 0 ORDER BY need DESC, c.name, s.name LIMIT 300`, [branchId])).rows;
      return rows.map((r) => ({ id: r.id, label: r.name, sub: r.cat, need: r.need, total: r.total }));
    }
    case 'print_batch': {
      const rows = (await client.query<{ id: string; code: string; scope: string | null; need: number; total: number }>(
        `SELECT pb.id, pb.batch_code AS code, pb.scope_label AS scope,
                count(*) FILTER (WHERE i.state = 'printed' AND ${NEEDS_TAG})::int AS need, count(*)::int AS total
           FROM app.print_batches pb
           JOIN app.print_batch_items i ON i.print_batch_id = pb.id AND i.state <> 'voided'
           JOIN app.assets a ON a.id = i.asset_id
          WHERE pb.branch_id = $1 AND pb.status = 'ready'
          GROUP BY pb.id, pb.batch_code, pb.scope_label
         HAVING count(*) FILTER (WHERE i.state = 'printed' AND ${NEEDS_TAG}) > 0
          ORDER BY pb.batch_code DESC LIMIT 100`, [branchId])).rows;
      return rows.map((r) => ({ id: r.id, label: r.code, sub: r.scope, need: r.need, total: r.total }));
    }
  }
}

/** Fills a job's frozen list. Print-batch jobs follow the label order; others walk the building (place, then code). */
export async function fillJobAssets(client: PoolClient, jobId: string, source: { kind: ScopeKind; id: string; branchId: string } | { assetIds: string[] }) {
  if ('assetIds' in source) {
    await client.query(
      `INSERT INTO app.tagging_job_assets (company_id, job_id, asset_id, sequence, print_batch_item_id)
       SELECT a.company_id, $1, a.id, row_number() OVER (ORDER BY a.location_path, a.asset_code), pi.id
         FROM app.assets a
         LEFT JOIN LATERAL (SELECT i.id FROM app.print_batch_items i WHERE i.asset_id = a.id AND i.state = 'printed' ORDER BY i.created_at DESC LIMIT 1) pi ON true
        WHERE a.id = ANY($2::uuid[])
       ON CONFLICT (job_id, asset_id) DO NOTHING`, [jobId, source.assetIds]);
    return;
  }
  if (source.kind === 'print_batch') {
    await client.query(
      `INSERT INTO app.tagging_job_assets (company_id, job_id, asset_id, sequence, print_batch_item_id)
       SELECT a.company_id, $3, a.id, row_number() OVER (ORDER BY i.sequence), i.id
         FROM app.print_batch_items i JOIN app.assets a ON a.id = i.asset_id
        WHERE i.print_batch_id = $2 AND i.state = 'printed' AND a.branch_id = $1 AND ${NEEDS_TAG}
       ON CONFLICT (job_id, asset_id) DO NOTHING`, [source.branchId, source.id, jobId]);
    return;
  }
  await client.query(
    `INSERT INTO app.tagging_job_assets (company_id, job_id, asset_id, sequence, print_batch_item_id)
     SELECT a.company_id, $3, a.id, row_number() OVER (ORDER BY a.location_path, a.asset_code), pi.id
       FROM app.assets a
       LEFT JOIN LATERAL (SELECT i.id FROM app.print_batch_items i WHERE i.asset_id = a.id AND i.state = 'printed' ORDER BY i.created_at DESC LIMIT 1) pi ON true
      WHERE ${scopeSql(source.kind)} AND ${NEEDS_TAG}
     ON CONFLICT (job_id, asset_id) DO NOTHING`, [source.branchId, source.id, jobId]);
}

/**
 * Works a job's numbers out again from its rows. Assets tagged some other way meanwhile count as done.
 * The job is completed when every asset in it is tagged; it starts when anything happened.
 */
export async function recountJob(client: PoolClient, jobId: string) {
  await client.query(
    `UPDATE app.tagging_job_assets ja SET state = 'done', epc = coalesce(ja.epc, a.current_epc), done_at = coalesce(ja.done_at, now()), updated_at = now()
       FROM app.assets a
      WHERE ja.job_id = $1 AND a.id = ja.asset_id AND ja.state <> 'done' AND a.tag_state IN ('tagged', 'verified')`, [jobId]);
  const r = (await client.query<{ status: string; target: number; done: number; skipped: number; problem: number }>(
    `UPDATE app.tagging_jobs j
        SET target_count = s.total, done_count = s.done, skipped_count = s.skipped, problem_count = s.problem,
            status = CASE WHEN j.status IN ('cancelled', 'completed') THEN j.status
                          WHEN s.total > 0 AND s.done >= s.total THEN 'completed'::app.tagging_job_status
                          WHEN s.done + s.skipped + s.problem > 0 THEN 'in_progress'::app.tagging_job_status
                          ELSE j.status END,
            finished_at = CASE WHEN j.status NOT IN ('cancelled', 'completed') AND s.total > 0 AND s.done >= s.total THEN now()
                               ELSE j.finished_at END
       FROM (SELECT count(*)::int AS total, count(*) FILTER (WHERE state = 'done')::int AS done,
                    count(*) FILTER (WHERE state = 'skipped')::int AS skipped, count(*) FILTER (WHERE state = 'problem')::int AS problem
               FROM app.tagging_job_assets WHERE job_id = $1) s
      WHERE j.id = $1
      RETURNING j.status::text AS status, j.target_count AS target, j.done_count AS done, j.skipped_count AS skipped, j.problem_count AS problem`, [jobId])).rows[0];
  return r ?? null;
}

/** After a bind: the asset is done in every open job that holds it (this one and any other). */
export async function assetTagged(client: PoolClient, assetId: string, by: { userId: string; deviceId: string; epc: string }) {
  const jobs = (await client.query<{ job_id: string }>(
    `UPDATE app.tagging_job_assets ja SET state = 'done', epc = $2, done_at = now(), done_by = $3, device_id = $4, problem_kind = NULL, updated_at = now()
       FROM app.tagging_jobs j
      WHERE ja.asset_id = $1 AND j.id = ja.job_id AND j.status IN ('open', 'in_progress') AND ja.state <> 'done'
      RETURNING ja.job_id`, [assetId, by.epc, by.userId, by.deviceId])).rows;
  for (const j of new Set(jobs.map((x) => x.job_id))) await recountJob(client, j);
}

/** Once per operation id: returns the earlier answer when the handheld sends the same thing again. */
export async function onceOp<T>(client: PoolClient, companyId: string, opId: string | undefined, kind: string, fn: () => Promise<T>): Promise<T> {
  if (!opId) return fn();
  const seen = (await client.query<{ result: T }>(`SELECT result FROM app.tagging_ops WHERE company_id = $1 AND op_id = $2`, [companyId, opId])).rows[0];
  if (seen) return seen.result;
  const out = await fn();
  await client.query(`INSERT INTO app.tagging_ops (company_id, op_id, kind, result) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT DO NOTHING`, [companyId, opId, kind, JSON.stringify(out ?? {})]);
  return out;
}

export type JobAsset = {
  assetId: string; sequence: number; code: string; name: string; locationId: string | null; place: string | null; path: string | null;
  barcode: string | null; qr: string | null; neededTagType: { id: string; name: string; prefixes: string[] } | null;
  printBatchItemId: string | null; plannedEpc: string | null; state: string; problemKind: string | null; reason: string | null; note: string | null; epc: string | null;
};

/** Everything the handheld needs to tag a job offline. */
export async function jobAssets(client: PoolClient, jobId: string): Promise<JobAsset[]> {
  const rows = (await client.query<{
    asset_id: string; sequence: number; asset_code: string; name: string; location_id: string | null; place: string | null; path: string | null; barcode_value: string | null; qr_value: string | null;
    tt_id: string | null; tt_name: string | null; tt_prefixes: string[] | null; item_id: string | null; epc_planned: string | null; state: string; problem_kind: string | null; reason: string | null; note: string | null; epc: string | null;
  }>(
    `SELECT ja.asset_id, ja.sequence, a.asset_code, a.name, a.location_id, concat_ws(' · ', p.name, l.name) AS place, a.location_path::text AS path, a.barcode_value, a.qr_value,
            tt.id AS tt_id, tt.name AS tt_name, tt.epc_prefixes AS tt_prefixes,
            i.id AS item_id, i.epc_planned, ja.state, ja.problem_kind, ja.reason, ja.note, coalesce(ja.epc, CASE WHEN ja.state = 'done' THEN a.current_epc END) AS epc
       FROM app.tagging_job_assets ja
       JOIN app.assets a ON a.id = ja.asset_id
       LEFT JOIN app.locations l ON l.id = a.location_id
       LEFT JOIN app.locations p ON p.id = l.parent_id
       LEFT JOIN app.categories c ON c.id = a.category_id
       LEFT JOIN app.sub_categories s ON s.id = a.sub_category_id
       LEFT JOIN app.tag_types tt ON tt.id = coalesce(s.tag_type_id, c.default_tag_type_id)
       LEFT JOIN app.print_batch_items i ON i.id = ja.print_batch_item_id AND i.state = 'printed'
      WHERE ja.job_id = $1
      ORDER BY ja.sequence`, [jobId])).rows;
  return rows.map((r) => ({
    assetId: r.asset_id, sequence: r.sequence, code: r.asset_code, name: r.name, locationId: r.location_id, place: r.place || null, path: r.path,
    barcode: r.barcode_value, qr: r.qr_value, neededTagType: r.tt_id ? { id: r.tt_id, name: r.tt_name ?? '', prefixes: r.tt_prefixes ?? [] } : null,
    printBatchItemId: r.item_id, plannedEpc: r.epc_planned, state: r.state, problemKind: r.problem_kind, reason: r.reason, note: r.note, epc: r.epc,
  }));
}
