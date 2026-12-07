import type { Db } from '../data/db/types';
import type { Fetcher } from '../sync/pull';
import { dateInZone, formatDate, timeInZone } from '../dashboard/dates';
import { int } from '../dashboard/format';

/** One audit this person ran, from the server (any handheld) and from this handheld (not yet sent). */
export type MyAudit = {
  key: string; sessionId: string; localId: string | null; taskId: string | null; locationId: string | null; place: string; status: 'on_hold' | 'in_progress' | 'sending' | 'failed' | 'waiting' | 'approved' | 'rejected';
  startedAt: string | null; submittedAt: string | null; found: number; expected: number; comment: string | null; reviewer: string | null; canReAudit: boolean; onThisDevice: boolean; deviceName: string | null; error: string | null;
};
export type ServerSession = { id: string; status: string; taskId: string | null; locationId?: string | null; locationName: string; startedAt: string; submittedAt: string | null; expected: number; found: number; comment: string | null; reviewer: string | null; canReAudit: boolean; onThisDevice: boolean; deviceName: string | null };

/** Saves the server's list (replaces the old one). */
export async function pullMyAudits(db: Db, fetch: Fetcher) {
  const r = (await fetch('audit-sessions', { mine: '1', days: '90' })) as { sessions: ServerSession[] };
  await db.transaction(async (tx) => {
    await tx.run('DELETE FROM my_audits');
    for (const s of r.sessions ?? []) await tx.run('INSERT OR REPLACE INTO my_audits (id, task_id, status, started_at, submitted_at, data, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [s.id, s.taskId, s.status, s.startedAt, s.submittedAt, JSON.stringify(s), Date.now()]);
  });
}

type LocalRow = { id: string; task_id: string | null; location_id: string | null; location_name: string; status: string; started_at: number; expected_count: number | null; found: number; server_id: string | null; error: string | null; failed: number };

export async function readLocalAudits(db: Db): Promise<LocalRow[]> {
  const rows = await db.all<Omit<LocalRow, 'server_id' | 'error' | 'failed' | 'found'> & { found: number | null }>(
    `SELECT s.id, s.task_id, s.location_id, s.location_name, s.status, s.started_at, s.expected_count,
            (SELECT count(DISTINCT r.asset_id) FROM scan_reads r WHERE r.session_id = s.id AND r.class IN ('found', 'found_from_lost')) AS found
       FROM scan_sessions s WHERE s.purpose = 'audit' AND s.status IN ('scanning', 'paused', 'on_hold', 'queued')`,
  );
  const out: LocalRow[] = [];
  for (const r of rows) {
    const ob = (await db.all<{ payload: string; status: string; last_error: string | null }>("SELECT payload, status, last_error FROM outbox WHERE kind = 'scan_session' AND entity_id = ? ORDER BY created_at DESC LIMIT 1", [r.id]))[0];
    let serverId: string | null = null;
    try { serverId = ob ? (JSON.parse(ob.payload).progress?.serverId ?? null) : null; } catch { serverId = null; }
    out.push({ ...r, found: Number(r.found ?? 0), server_id: serverId, error: ob?.last_error ?? null, failed: ob?.status === 'failed' ? 1 : 0 });
  }
  return out;
}

export function mergeMyAudits(local: LocalRow[], server: ServerSession[]): MyAudit[] {
  const out: MyAudit[] = [];
  const taken = new Set<string>();
  for (const l of local) {
    if (l.server_id) taken.add(l.server_id);
    const status: MyAudit['status'] = l.failed ? 'failed' : l.status === 'queued' ? 'sending' : l.status === 'on_hold' ? 'on_hold' : 'in_progress';
    out.push({ key: `local:${l.id}`, sessionId: l.server_id ?? l.id, localId: l.id, taskId: l.task_id, locationId: l.location_id, place: l.location_name, status, startedAt: new Date(l.started_at).toISOString(), submittedAt: null, found: l.found, expected: Number(l.expected_count ?? 0), comment: null, reviewer: null, canReAudit: false, onThisDevice: true, deviceName: null, error: l.error });
  }
  for (const s of server) {
    if (taken.has(s.id)) continue;
    const status: MyAudit['status'] = s.status === 'approved' ? 'approved' : s.status === 'rejected' ? 'rejected' : s.status === 'submitted' ? 'waiting' : s.status === 'on_hold' || s.status === 'finished' ? 'on_hold' : 'in_progress';
    out.push({ key: `server:${s.id}`, sessionId: s.id, localId: null, taskId: s.taskId, locationId: s.locationId ?? null, place: s.locationName, status, startedAt: s.startedAt, submittedAt: s.submittedAt, found: s.found, expected: s.expected, comment: s.comment, reviewer: s.reviewer, canReAudit: s.canReAudit, onThisDevice: s.onThisDevice, deviceName: s.deviceName, error: null });
  }
  return out.sort((a, b) => ((b.submittedAt ?? b.startedAt ?? '') > (a.submittedAt ?? a.startedAt ?? '') ? 1 : -1));
}

export async function readMyAudits(db: Db): Promise<MyAudit[]> {
  const server = (await db.all<{ data: string }>('SELECT data FROM my_audits')).flatMap((r) => { try { return [JSON.parse(r.data) as ServerSession]; } catch { return []; } });
  return mergeMyAudits(await readLocalAudits(db), server);
}

export type AuditFilter = 'all' | 'on_hold' | 'waiting' | 'approved' | 'rejected';
export const filterOf = (a: MyAudit): Exclude<AuditFilter, 'all'> => (a.status === 'on_hold' || a.status === 'in_progress' ? 'on_hold' : a.status === 'approved' ? 'approved' : a.status === 'rejected' ? 'rejected' : 'waiting');

/** "97%" below 99, "99.6%" from 99 up, so a near-perfect count does not read as 100%. */
export function pctText(found: number, expected: number): string {
  if (!expected) return '—';
  const p = (found / expected) * 100;
  if (p >= 100) return '100%';
  return p >= 99 ? `${Math.floor(p * 10) / 10}%` : `${Math.round(p)}%`;
}

/** The grey line under the place on an A-07 card, from the design. */
export function auditLine(a: MyAudit, today: string, tz: string, fmt: string): string {
  const day = (iso: string) => { const d = dateInZone(iso, tz); return d === today ? 'today' : formatDate(d, fmt, false); };
  const counted = `${int(a.found)} of ${int(a.expected)} found`;
  switch (a.status) {
    case 'on_hold': return `Started ${a.startedAt ? `${day(a.startedAt)} ${timeInZone(a.startedAt, tz)}` : ''} · ${counted} · report not confirmed`;
    case 'in_progress': return `Started ${a.startedAt ? `${day(a.startedAt)} ${timeInZone(a.startedAt, tz)}` : ''} · ${counted}${a.onThisDevice ? '' : ` · on ${a.deviceName ?? 'another handheld'}`}`;
    case 'sending': return `Confirmed on this handheld · ${counted} (${pctText(a.found, a.expected)}) · waiting to sync`;
    case 'failed': return `Could not be sent · ${a.error ?? 'open it to see why'}`;
    default: {
      const when = a.submittedAt ? `${day(a.submittedAt)}${dateInZone(a.submittedAt, tz) === today ? ` ${timeInZone(a.submittedAt, tz)}` : ''}` : '';
      return `Submitted ${when} · ${counted} (${pctText(a.found, a.expected)})`;
    }
  }
}
