import { ApiError, handheldCall } from '../api/client';
import { openDb } from '../data/db/open';
import type { Db } from '../data/db/types';
import { useDevice } from '../device/deviceStore';
import { create } from 'zustand';
import { newId } from '../util/id';
import { restore, type Snapshot } from '../ops/store';
import { AuditSession } from '../scan/audit';
import { NeedsDecisions, uploadAudit, type Progress } from '../scan/upload';
import { recountSavedRun } from '../tagging/store';

/**
 * Things done on the handheld that wait here until the server has them (MOBILE_APP.md section 7.3).
 * One write path: a row is added in the same breath as the person's action, and sent when there is a connection.
 * Every send carries the row's own id, so sending twice (a lost answer) never makes two records.
 */
export type IssuePayload = { assetId: string; assetCode: string; type: string; note: string | null; photos: Array<{ name: string; base64: string }>; fileIds?: string[] };
export type ScanPayload = { sessionId: string; progress: Progress; power?: number | null; readMode?: string | null; chosenBy?: string };
/** A plain call to the server (move, check-out, check-in, tag replace, sighting) with the undo for what the phone showed straight away. */
export type OpPayload = { label: string; path: string; body: unknown; snap: Snapshot | null };
export const OP_KINDS = ['asset_move', 'checkout', 'checkin', 'tag_replace', 'sighting', 'find_recover', 'find_not_found', 'transfer_dispatch', 'transfer_receive', 'unknown_tag'] as const;
export type OpKind = (typeof OP_KINDS)[number];
export const TAG_KINDS = ['tag_job_create', 'tag_bind', 'tag_skip', 'tag_problem', 'tag_reset', 'tag_move', 'tag_finish'] as const;
export type TagOutboxKind = (typeof TAG_KINDS)[number];
export const SCAN_V2_KINDS = ['tag_link', 'tag_replace', 'tag_link_undo', 'tag_move', 'labels_applied', 'untagged_decision', 'asset_verified'] as const;
export type TagOutboxPayload = {
  runId: string;
  assetId?: string;
  clientJobId?: string;
  path: string;
  body: Record<string, unknown>;
  snap?: Snapshot | null;
};
export type OutboxRow = { id: string; kind: string; entity_id: string | null; payload: string; created_at: number; attempts: number; status: string; last_error: string | null };

/** How many items are waiting, failed, or in conflict, for the sync dot and Sync centre. */
export const useOutbox = create<{ waiting: number; failed: number; conflicts: number; set: (w: number, f: number, c?: number) => void }>((set) => ({
  waiting: 0,
  failed: 0,
  conflicts: 0,
  set: (waiting, failed, conflicts = 0) => set({ waiting, failed, conflicts }),
}));

export { newId };

export async function refreshCounts(db: Db) {
  const r = (await db.all<{ status: string; n: number }>('SELECT status, count(*) AS n FROM outbox GROUP BY status'));
  const n = (s: string) => Number(r.find((x) => x.status === s)?.n ?? 0);
  let conflicts = 0;
  try {
    conflicts = Number((await db.all<{ n: number }>("SELECT count(*) AS n FROM sync_conflicts WHERE status = 'open'"))[0]?.n ?? 0);
  } catch { /* older db in unit tests */ }
  useOutbox.getState().set(n('waiting') + n('sending'), n('failed'), conflicts);
}

export async function enqueue(
  db: Db,
  row: { id?: string; kind: 'issue_report' | 'scan_session' | OpKind | TagOutboxKind; entityId: string; payload: IssuePayload | ScanPayload | OpPayload | TagOutboxPayload },
): Promise<string> {
  const id = row.id ?? newId();
  await db.run('INSERT OR REPLACE INTO outbox (id, kind, entity_id, payload, created_at, attempts, status) VALUES (?, ?, ?, ?, ?, 0, ?)', [id, row.kind, row.entityId, JSON.stringify(row.payload), Date.now(), 'waiting']);
  await refreshCounts(db);
  return id;
}

/** Cancels a waiting outbox item (used by Tag assign Undo before the bind is sent). Returns false if already sending/sent. */
export async function cancelOutboxItem(db: Db, id: string): Promise<boolean> {
  const found = (await db.all<{ id: string }>("SELECT id FROM outbox WHERE id = ? AND status = 'waiting'", [id]))[0];
  if (!found) return false;
  await db.run("DELETE FROM outbox WHERE id = ? AND status = 'waiting'", [id]);
  await refreshCounts(db);
  return true;
}

/** Errors that will not get better by trying again (the server understood and said no). */
const final = (e: unknown) => e instanceof NeedsDecisions || e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429 && e.status !== 401;

let flushing: Promise<void> | null = null;
/** Sends what is waiting, oldest first. Stops at the first connection problem. Safe to call at any time. */
export function flushOutbox(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    const d = useDevice.getState();
    if (!d.server || !d.deviceId || !d.token) return;
    const db = await openDb();
    const call = <T,>(method: 'GET' | 'POST', path: string, body?: unknown) => handheldCall<T>(method, `${path}${path.includes('?') ? '&' : '?'}branch=${d.workingBranch?.id ?? ''}`, { server: d.server!, deviceId: d.deviceId, token: d.token, body, timeoutMs: 30000 });
    const rows = await db.all<OutboxRow>("SELECT * FROM outbox WHERE status IN ('waiting', 'sending') ORDER BY created_at");
    for (const row of rows) {
      await db.run("UPDATE outbox SET status = 'sending', attempts = attempts + 1 WHERE id = ?", [row.id]);
      try {
        if (row.kind === 'issue_report') {
          const p = JSON.parse(row.payload) as IssuePayload;
          const fileIds = [...(p.fileIds ?? [])];
          for (let i = fileIds.length; i < p.photos.length; i++) {
            const up = await call<{ id: string }>('POST', 'files', { name: p.photos[i]!.name, dataBase64: p.photos[i]!.base64 });
            fileIds.push(up.id);
            // Remember each upload, so a failure later does not send the photos again
            await db.run('UPDATE outbox SET payload = ? WHERE id = ?', [JSON.stringify({ ...p, fileIds }), row.id]);
          }
          await call('POST', 'asset-issues', { clientRef: row.id, assetId: p.assetId, type: p.type, note: p.note ?? undefined, photoFileIds: fileIds });
        }
        if (row.kind === 'scan_session') {
          const p = JSON.parse(row.payload) as ScanPayload;
          const session = await AuditSession.resume(db, p.sessionId);
          if (!session) throw Object.assign(new Error('The saved audit is gone.'), { status: 404 });
          try {
            const result = await uploadAudit(call, session, p.progress, async (progress) => { p.progress = progress; await db.run('UPDATE outbox SET payload = ? WHERE id = ?', [JSON.stringify(p), row.id]); }, newId, { powerDbm: p.power, readMode: p.readMode, chosenBy: p.chosenBy });
            await db.run("UPDATE scan_sessions SET status = 'uploaded', server_result = ? WHERE id = ?", [JSON.stringify(result), p.sessionId]);
          } catch (e) {
            if (e instanceof NeedsDecisions) await db.run('UPDATE scan_sessions SET server_result = ? WHERE id = ?', [JSON.stringify(e.result), p.sessionId]);
            throw e;
          }
        }
        const parsedRaw = (() => { try { return JSON.parse(row.payload) as Record<string, unknown>; } catch { return null; } })();
        if ((SCAN_V2_KINDS as readonly string[]).includes(row.kind) && parsedRaw && typeof parsedRaw.path !== 'string') {
          const clientBatchId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.id) ? row.id : newId();
          const res = await call<{ applied: number; conflicts: number; results?: Array<{ status: string; reason?: string }> }>('POST', 'sync/batches', {
            clientBatchId,
            items: [parsedRaw],
          });
          if (res.conflicts > 0) {
            const reason = res.results?.[0]?.reason ?? 'Conflict detected on server.';
            await db.run(
              `INSERT OR REPLACE INTO sync_conflicts (id, outbox_id, kind, entity_type, entity_id, label, mine_json, server_reason, status, created_at)
               VALUES (?, ?, ?, 'asset', ?, ?, ?, ?, 'open', ?)`,
              [newId(), row.id, row.kind, row.entity_id ?? '', row.kind.replace(/_/g, ' '), row.payload, reason, Date.now()],
            );
          }
        } else if ((OP_KINDS as readonly string[]).includes(row.kind)) {
          const p = JSON.parse(row.payload) as OpPayload;
          const body = p.body && typeof p.body === 'object' && !Array.isArray(p.body)
            ? { ...(p.body as Record<string, unknown>), clientOpId: (p.body as Record<string, unknown>).clientOpId ?? row.id }
            : p.body;
          await call('POST', p.path, body);
        }
        if ((TAG_KINDS as readonly string[]).includes(row.kind)) {
          const p = JSON.parse(row.payload) as TagOutboxPayload;
          const body = row.kind === 'tag_job_create' ? p.body : { ...p.body, clientOpId: row.id };
          const res = await call<{ job?: { id?: string } }>('POST', p.path, body);
          if (row.kind === 'tag_job_create' && res?.job?.id) {
            await db.run('UPDATE tag_runs SET job_id = ? WHERE id = ?', [res.job.id, p.runId]);
          }
          if (p.assetId) {
            await db.run('UPDATE tag_run_items SET sent = 1, outbox_id = NULL WHERE run_id = ? AND asset_id = ?', [p.runId, p.assetId]);
          }
        }
        await db.run('DELETE FROM outbox WHERE id = ?', [row.id]);
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Could not send.';
        if (final(e)) {
          await db.run("UPDATE outbox SET status = 'failed', last_error = ? WHERE id = ?", [message, row.id]);
          // Capture 409 Conflicts for SY-03 so the user can choose Keep mine / Keep server / Send to admin
          if (e instanceof ApiError && e.status === 409) {
            try {
              const parsed = JSON.parse(row.payload) as Record<string, unknown>;
              const label = typeof parsed.label === 'string' && parsed.label ? parsed.label : `${row.kind.replace(/_/g, ' ')}`;
              const entityType = row.kind.startsWith('transfer_') ? 'transfer' : row.kind === 'scan_session' ? 'audit' : 'asset';
              await db.run(
                `INSERT OR REPLACE INTO sync_conflicts (id, outbox_id, kind, entity_type, entity_id, label, mine_json, server_reason, server_json, status, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
                [
                  `cf-${row.id}`, row.id, row.kind, entityType, row.entity_id ?? row.id, label,
                  row.payload, message, JSON.stringify(e.extra ?? {}), Date.now(),
                ],
              );
            } catch { /* ignore if table unavailable */ }
          }
          // The server said no: put the phone back as it was, so it never shows something that did not happen
          const parsedRaw = (() => { try { return JSON.parse(row.payload) as Record<string, unknown>; } catch { return null; } })();
        if ((SCAN_V2_KINDS as readonly string[]).includes(row.kind) && parsedRaw && typeof parsedRaw.path !== 'string') {
          const clientBatchId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.id) ? row.id : newId();
          const res = await call<{ applied: number; conflicts: number; results?: Array<{ status: string; reason?: string }> }>('POST', 'sync/batches', {
            clientBatchId,
            items: [parsedRaw],
          });
          if (res.conflicts > 0) {
            const reason = res.results?.[0]?.reason ?? 'Conflict detected on server.';
            await db.run(
              `INSERT OR REPLACE INTO sync_conflicts (id, outbox_id, kind, entity_type, entity_id, label, mine_json, server_reason, status, created_at)
               VALUES (?, ?, ?, 'asset', ?, ?, ?, ?, 'open', ?)`,
              [newId(), row.id, row.kind, row.entity_id ?? '', row.kind.replace(/_/g, ' '), row.payload, reason, Date.now()],
            );
          }
        } else if ((OP_KINDS as readonly string[]).includes(row.kind)) { try { const p = JSON.parse(row.payload) as OpPayload; if (p.snap) await restore(db, p.snap); } catch { /* keep the failed row for the person to read */ } }
          if ((TAG_KINDS as readonly string[]).includes(row.kind)) {
            try {
              const p = JSON.parse(row.payload) as TagOutboxPayload;
              if (p.snap) await restore(db, p.snap);
              if (p.assetId && (row.kind === 'tag_bind' || row.kind === 'tag_move')) {
                await db.run(
                  "UPDATE tag_run_items SET state = 'problem', problem_kind = 'other', reason = ?, sent = 0, outbox_id = NULL, updated_at = ? WHERE run_id = ? AND asset_id = ?",
                  [message.slice(0, 200), Date.now(), p.runId, p.assetId],
                );
                await recountSavedRun(db, p.runId);
              }
            } catch { /* keep the failed row for the person to read */ }
          }
        }
        else { await db.run("UPDATE outbox SET status = 'waiting', last_error = ? WHERE id = ?", [message, row.id]); await refreshCounts(db); break; }
      }
    }
    await refreshCounts(db);
  })().catch(() => {}).finally(() => { flushing = null; });
  return flushing;
}
