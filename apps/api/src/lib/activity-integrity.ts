import type { PoolClient } from 'pg';
import { holdersOf } from './event-notices.js';
import { notify } from './notify.js';

/** The integrity check of the activity log: runs the database function, and tells administrators if it finds a problem. */

export interface CheckResult { id: string; checkedAt: Date; fromSeq: string; toSeq: string; ok: boolean; problem: string | null; problemSeq: string | null; kind: string; durationMs: number | null }

export async function runChainCheck(client: PoolClient, companyId: string, kind: 'nightly' | 'weekly_full' | 'manual', full: boolean): Promise<CheckResult> {
  let from: string | null = null;
  if (!full) {
    const last = (await client.query<{ to_seq: string }>(`SELECT to_seq::text FROM app.activity_log_checks WHERE ok AND to_seq > 0 ORDER BY checked_at DESC LIMIT 1`)).rows[0];
    if (last) from = String(BigInt(last.to_seq) + 1n);
  }
  const r = (
    await client.query<{ id: string; checked_at: Date; from_seq: string; to_seq: string; ok: boolean; problem: string | null; problem_seq: string | null; kind: string; duration_ms: number | null }>(
      `SELECT * FROM app.verify_activity_log_chain($1, $2::bigint, $3)`, [companyId, from, kind],
    )
  ).rows[0];
  const result: CheckResult = { id: r.id, checkedAt: r.checked_at, fromSeq: r.from_seq, toSeq: r.to_seq, ok: r.ok, problem: r.problem, problemSeq: r.problem_seq, kind: r.kind, durationMs: r.duration_ms };
  if (!r.ok) {
    const people = await holdersOf(client, 'activity.export', null);
    const what = r.problem === 'gap' ? 'an entry is missing' : 'an entry was changed';
    await notify(client, companyId, 'activity_chain_broken', people, 'The activity log failed its integrity check', `Around event EV-${r.problem_seq}: ${what}. Ask whoever runs the database to look at it now.`, { link: '/activity', problemSeq: r.problem_seq }, { dedupeKey: `activity_chain_broken:${r.problem_seq}:${new Date().toISOString().slice(0, 10)}` });
  }
  return result;
}
