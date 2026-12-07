import type { Db } from '../data/db/types';

export type AuditHistoryItem = {
  id: string;
  code: string;
  status: string;
  locationId: string | null;
  locationName: string;
  locationPath: string | null;
  startedAt: string | null;
  submittedAt: string | null;
  expected: number;
  found: number;
  missing: number;
  foundPct: number | null;
  comment: string | null;
  reviewer: string | null;
  localOnly?: boolean;
};

export type SessionResultItem = {
  id: string;
  result: string;
  assetId: string | null;
  epc: string | null;
  action: string | null;
  assetCode: string | null;
  assetName: string | null;
};

export type TaggingBreakdownRow = {
  id: string;
  name: string;
  sub: string | null;
  total: number;
  tagged: number;
  untagged: number;
  pct: number;
};

export type TaggingJobSummary = {
  id: string;
  title: string;
  status: string;
  done: number;
  target: number;
  dueDate: string | null;
  localRunId?: string;
};

export type TaggingReport = {
  totalAssets: number;
  taggedCount: number;
  untaggedCount: number;
  taggedPct: number;
  byLocation: TaggingBreakdownRow[];
  byCategory: TaggingBreakdownRow[];
  jobs: TaggingJobSummary[];
};

export type ReportsHubSummary = {
  coveragePct: number | null;
  locationsOnTime: number;
  locationsTotal: number;
  missingTotal: number;
  taggedPct: number;
  untaggedCount: number;
  totalAssets: number;
  auditsCount: number;
  scans7d: number | null;
};

export async function readTaggingReport(db: Db): Promise<TaggingReport> {
  const totals = (await db.all<{ total: number; tagged: number }>(
    `SELECT count(*) AS total,
            sum(CASE WHEN coalesce(tag_state, '') = 'tagged' OR (current_epc IS NOT NULL AND current_epc != '') THEN 1 ELSE 0 END) AS tagged
       FROM assets`,
  ))[0];
  const totalAssets = Number(totals?.total ?? 0);
  const taggedCount = Number(totals?.tagged ?? 0);
  const untaggedCount = Math.max(0, totalAssets - taggedCount);
  const taggedPct = totalAssets > 0 ? Math.round((taggedCount / totalAssets) * 100) : 0;

  const locRows = await db.all<{ id: string; name: string | null; path: string | null; total: number; tagged: number }>(
    `SELECT coalesce(a.location_id, '__none__') AS id,
            coalesce(l.name, 'Unassigned location') AS name,
            l.path,
            count(*) AS total,
            sum(CASE WHEN coalesce(a.tag_state, '') = 'tagged' OR (a.current_epc IS NOT NULL AND a.current_epc != '') THEN 1 ELSE 0 END) AS tagged
       FROM assets a LEFT JOIN locations l ON l.id = a.location_id
      GROUP BY coalesce(a.location_id, '__none__')
      ORDER BY (count(*) - sum(CASE WHEN coalesce(a.tag_state, '') = 'tagged' OR (a.current_epc IS NOT NULL AND a.current_epc != '') THEN 1 ELSE 0 END)) DESC, count(*) DESC
      LIMIT 40`,
  );
  const byLocation: TaggingBreakdownRow[] = locRows.map((r) => {
    const total = Number(r.total);
    const tagged = Number(r.tagged);
    return {
      id: r.id,
      name: r.name ?? 'Location',
      sub: r.path && r.path !== r.name ? r.path : null,
      total,
      tagged,
      untagged: Math.max(0, total - tagged),
      pct: total > 0 ? Math.round((tagged / total) * 100) : 0,
    };
  });

  const catRows = await db.all<{ id: string; name: string | null; total: number; tagged: number }>(
    `SELECT coalesce(a.category_id, '__none__') AS id,
            coalesce(c.name, 'Uncategorized') AS name,
            count(*) AS total,
            sum(CASE WHEN coalesce(a.tag_state, '') = 'tagged' OR (a.current_epc IS NOT NULL AND a.current_epc != '') THEN 1 ELSE 0 END) AS tagged
       FROM assets a LEFT JOIN categories c ON c.id = a.category_id
      GROUP BY coalesce(a.category_id, '__none__')
      ORDER BY (count(*) - sum(CASE WHEN coalesce(a.tag_state, '') = 'tagged' OR (a.current_epc IS NOT NULL AND a.current_epc != '') THEN 1 ELSE 0 END)) DESC, count(*) DESC
      LIMIT 40`,
  );
  const byCategory: TaggingBreakdownRow[] = catRows.map((r) => {
    const total = Number(r.total);
    const tagged = Number(r.tagged);
    return {
      id: r.id,
      name: r.name ?? 'Category',
      sub: null,
      total,
      tagged,
      untagged: Math.max(0, total - tagged),
      pct: total > 0 ? Math.round((tagged / total) * 100) : 0,
    };
  });

  const rawJobs = await db.all<{ id: string; due_date: string | null; status: string | null; data: string }>(
    'SELECT id, due_date, status, data FROM tagging_jobs ORDER BY due_date ASC LIMIT 30',
  );
  const localRuns = await db.all<{ id: string; job_id: string | null; client_job_id: string; status: string; done_count: number; target_count: number }>(
    'SELECT id, job_id, client_job_id, status, done_count, target_count FROM tag_runs ORDER BY started_at DESC',
  );
  const jobs: TaggingJobSummary[] = rawJobs.map((j) => {
    let parsed: Record<string, any> = {};
    try { parsed = JSON.parse(j.data); } catch { /* ignore */ }
    const lr = localRuns.find((r) => r.job_id === j.id || r.client_job_id === j.id);
    const done = Math.max(Number(parsed.done_count ?? 0), Number(lr?.done_count ?? 0));
    const target = Math.max(Number(parsed.target_count ?? 0), Number(lr?.target_count ?? 0));
    return {
      id: j.id,
      title: parsed.scope_label ?? parsed.title ?? parsed.job_code ?? 'Tagging job',
      status: lr && lr.status !== 'finished' && done > 0 ? 'in_progress' : (j.status ?? 'open'),
      done,
      target,
      dueDate: j.due_date,
      localRunId: lr && lr.status !== 'finished' ? lr.id : undefined,
    };
  });

  return { totalAssets, taggedCount, untaggedCount, taggedPct, byLocation, byCategory, jobs };
}

export async function readReportsHubSummary(db: Db, branchId: string): Promise<ReportsHubSummary> {
  const tagging = await readTaggingReport(db);
  const snaps = await db.all<{ key: string; json: string }>(
    "SELECT key, json FROM dashboard_snapshots WHERE branch_id = ? AND key IN ('summary:month', 'missing', 'perf:7')",
    [branchId],
  );
  const byKey = new Map<string, any>();
  for (const s of snaps) {
    try { byKey.set(s.key, JSON.parse(s.json)); } catch { /* ignore */ }
  }
  const sumMonth = byKey.get('summary:month');
  const missingSnap = byKey.get('missing');
  const perf7 = byKey.get('perf:7');

  const localMissing = Number((await db.all<{ n: number }>("SELECT count(*) AS n FROM missing_cases WHERE status IN ('missing', 'watching', 'write_off_requested')"))[0]?.n ?? 0);
  const localAudits = Number((await db.all<{ n: number }>('SELECT count(*) AS n FROM scan_sessions'))[0]?.n ?? 0);

  return {
    coveragePct: typeof sumMonth?.coverage?.pct === 'number' ? sumMonth.coverage.pct : null,
    locationsOnTime: Number(sumMonth?.coverage?.onTime ?? 0),
    locationsTotal: Number(sumMonth?.coverage?.total ?? 0),
    missingTotal: typeof missingSnap?.missingTotal === 'number' ? missingSnap.missingTotal : localMissing,
    taggedPct: tagging.taggedPct,
    untaggedCount: tagging.untaggedCount,
    totalAssets: tagging.totalAssets,
    auditsCount: localAudits,
    scans7d: typeof perf7?.itemsScanned === 'number' ? perf7.itemsScanned : null,
  };
}

export type AuditHistoryTab = 'all' | 'approved' | 'waiting' | 'rejected';

export function filterAuditHistory(rows: AuditHistoryItem[], tab: AuditHistoryTab, query: string): AuditHistoryItem[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => {
    const st = r.status.toLowerCase();
    if (tab === 'approved' && st !== 'approved') return false;
    if (tab === 'waiting' && st !== 'to_review' && st !== 'submitted' && st !== 'queued') return false;
    if (tab === 'rejected' && st !== 'rejected' && st !== 're_audit') return false;
    if (q) {
      const hay = `${r.code} ${r.locationName} ${r.locationPath ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export type SessionResultTab = 'all' | 'missing' | 'misplaced' | 'found' | 'unknown';

export function groupSessionItems(items: SessionResultItem[], tab: SessionResultTab): {
  visible: SessionResultItem[];
  counts: Record<SessionResultTab, number>;
} {
  const counts: Record<SessionResultTab, number> = { all: items.length, missing: 0, misplaced: 0, found: 0, unknown: 0 };
  for (const it of items) {
    if (it.result === 'missing') counts.missing++;
    else if (it.result === 'misplaced') counts.misplaced++;
    else if (it.result === 'unknown') counts.unknown++;
    else counts.found++;
  }
  const visible = items.filter((it) => {
    if (tab === 'all') return true;
    if (tab === 'missing') return it.result === 'missing';
    if (tab === 'misplaced') return it.result === 'misplaced';
    if (tab === 'unknown') return it.result === 'unknown';
    return it.result !== 'missing' && it.result !== 'misplaced' && it.result !== 'unknown';
  });
  return { visible, counts };
}
