import type { AuditSession } from './audit';
import type { Decision } from './types';

/**
 * Sends a finished audit to the server, one step at a time (MOBILE_APP.md section 7.3):
 * start, reads, finish, create and link tags, decisions, confirm. Each step is safe to repeat on the server, and what is done
 * is remembered in `progress`, so a connection that drops half way continues where it stopped and sends nothing twice.
 */
export type Call = <T>(method: 'GET' | 'POST', path: string, body?: unknown) => Promise<T>;
export type Progress = { clientId?: string; serverId?: string; reads?: number; finished?: boolean; refs?: Record<string, string>; assets?: Record<string, string>; bound?: Record<string, boolean>; resolved?: boolean; confirmed?: boolean };
export type ServerResult = { status: string; expected: number; found: number; missing: number; misplaced: number; unknown: number; foundFromLost: number; pendingDecisions: number; foundPct: number };
type Row = { id: string; result: string; asset_id: string | null; epc: string | null; action: string; linked_asset_id: string | null };

/** The server is waiting for decisions the phone did not know about (it classified a tag differently). */
export class NeedsDecisions extends Error {
  constructor(readonly pending: number, readonly result: ServerResult) { super(`${pending} item(s) need a decision on the web before this audit can be submitted.`); }
}

const CHUNK = 2000;
const status = (e: unknown) => (e as { status?: number } | null)?.status;
const iso = (ms: number) => new Date(ms).toISOString();
const clampRssi = (n: number | null) => (n === null ? undefined : Math.max(-127, Math.min(20, Math.round(n))));

export async function uploadAudit(call: Call, s: AuditSession, progress: Progress, save: (p: Progress) => Promise<void>, newRef: () => string, opts: { powerDbm?: number | null; readMode?: string | null; chosenBy?: string } = {}): Promise<ServerResult> {
  const p: Progress = { ...progress, refs: { ...progress.refs }, assets: { ...progress.assets }, bound: { ...progress.bound } };
  const step = async (patch: Partial<Progress>) => { Object.assign(p, patch); await save(p); };

  if (!p.serverId) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.id);
    const clientSessionId = isUuid ? s.id : (p.clientId ?? newRef());
    if (!isUuid && !p.clientId) await step({ clientId: clientSessionId });
    const body: Record<string, unknown> = { clientSessionId, readMode: opts.readMode === 'single' ? 'single' : 'continuous', locationChosenBy: opts.chosenBy === 'search' || opts.chosenBy === 'location_tag_scan' ? opts.chosenBy : 'list', startedAt: iso(s.report().startedAt) };
    if (s.taskId) body.taskId = s.taskId; else body.locationId = s.locationId;
    if (opts.powerDbm) body.powerDbm = opts.powerDbm;
    const r = await call<{ id: string }>('POST', 'audit-sessions', body);
    await step({ serverId: r.id });
  }
  const sid = p.serverId!;

  if (!p.finished) {
    const reads = s.reads();
    for (let i = p.reads ?? 0; i < reads.length; i += CHUNK) {
      const part = reads.slice(i, i + CHUNK).map((r) => ({ epc: r.epc, rssi: clampRssi(r.rssi), readCount: Math.max(1, Math.min(100000, r.count)), seenAt: iso(r.at), ...(r.barcode ? { barcode: r.barcode } : {}) }));
      await call('POST', `audit-sessions/${sid}/reads`, { reads: part });
      await step({ reads: Math.min(reads.length, i + CHUNK) });
    }
    try { await call('POST', `audit-sessions/${sid}/finish`, { durationSeconds: Math.round(s.report().durationMs / 1000) }); } catch (e) { if (status(e) !== 409) throw e; /* a lost answer: it is already finished */ }
    await step({ finished: true });
  }

  const decisions = s.allDecisions();
  // Assets the person created or linked from an unknown tag must exist before the decision that names them.
  for (const d of decisions) {
    if (d.result !== 'unknown') continue;
    if (d.action === 'created_new_asset' && d.newAsset && !p.assets![d.key]) {
      const ref = p.refs![d.key] ?? newRef();
      if (!p.refs![d.key]) { p.refs![d.key] = ref; await save(p); }
      const r = await call<{ id: string }>('POST', 'assets', { clientRef: ref, name: d.newAsset.name.trim(), categoryId: d.newAsset.categoryId, locationId: d.newAsset.locationId, epc: d.key, scanSessionId: sid });
      p.assets![d.key] = r.id; await save(p);
    }
    if (d.action === 'linked_existing_asset' && d.linkedAssetId && !p.bound![d.key]) {
      await call('POST', 'tags/bind', { assetId: d.linkedAssetId, epc: d.key, method: 'scan_to_bind', scanSessionId: sid });
      p.bound![d.key] = true; await save(p);
    }
  }

  if (!p.resolved) {
    const rows = (await call<{ rows: Row[] }>('GET', `audit-sessions/${sid}/results`)).rows;
    const byEpc = new Map(rows.filter((r) => r.result === 'unknown' && r.epc).map((r) => [r.epc!, r]));
    const byAsset = new Map(rows.filter((r) => r.asset_id).map((r) => [`${r.result}:${r.asset_id}`, r]));
    const items: Array<{ resultId: string; action: string; linkedAssetId?: string; actionLocationId?: string; note?: string }> = [];
    for (const d of decisions) {
      const row = d.result === 'unknown' ? byEpc.get(d.key) : byAsset.get(`${d.result}:${d.key}`);
      if (!row || row.action !== 'none') continue; // the server sees it differently, or it is already decided
      items.push(toItem(row.id, d, p.assets![d.key]));
    }
    for (let i = 0; i < items.length; i += 5000) await call('POST', `audit-sessions/${sid}/resolve`, { items: items.slice(i, i + 5000) });
    await step({ resolved: true });
  }

  if (!p.confirmed) {
    const before = await call<ServerResult>('GET', `audit-sessions/${sid}/result`);
    if (before.status === 'on_hold') {
      const note = s.note?.trim() || undefined;
      if (before.pendingDecisions > 0 && !note) throw new NeedsDecisions(before.pendingDecisions, before);
      await call('POST', `audit-sessions/${sid}/confirm`, { note });
    }
    await step({ confirmed: true });
  }
  return call<ServerResult>('GET', `audit-sessions/${sid}/result`);
}

function toItem(resultId: string, d: Decision, createdAssetId?: string) {
  const out: { resultId: string; action: string; linkedAssetId?: string; actionLocationId?: string; note?: string } = { resultId, action: d.action };
  if (d.note) out.note = d.note;
  const linked = d.action === 'created_new_asset' ? createdAssetId : d.linkedAssetId ?? undefined;
  if (linked) out.linkedAssetId = linked;
  if (d.locationId) out.actionLocationId = d.locationId;
  return out;
}
