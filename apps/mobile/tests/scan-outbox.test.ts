import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';

const state = vi.hoisted(() => ({ calls: [] as Array<{ method: string; path: string; body: any }>, handler: (_m: string, _p: string, _b: any): unknown => ({}), db: null as unknown }));
vi.mock('../src/data/db/open', () => ({ openDb: async () => state.db }));
vi.mock('../src/device/deviceStore', () => ({ useDevice: { getState: () => ({ server: 'http://x', deviceId: 'D', token: 'T', workingBranch: { id: 'B' } }) } }));
vi.mock('../src/api/client', () => {
  class ApiError extends Error { constructor(public status: number, message: string) { super(message); } get network() { return this.status === 0; } }
  return { ApiError, handheldCall: async (method: string, path: string, o: { body?: any }) => { state.calls.push({ method, path, body: o.body }); return state.handler(method, path, o.body); } };
});
import { useOutbox } from '../src/outbox/outbox';
import { flushOutbox } from '../src/outbox/outbox';
import { ApiError } from '../src/api/client';
import { AuditSession } from '../src/scan/audit';
import { sqlLookup } from '../src/scan/lookup';
import { submitAudit } from '../src/scan/submit';

function memoryDb(): Db {
  const raw = new DatabaseSync(':memory:');
  const make = (): Db => ({
    run: async (sql, params = []) => { raw.prepare(sql).run(...(params as SqlValue[])); },
    all: async <T,>(sql: string, params: SqlValue[] = []) => raw.prepare(sql).all(...params) as T[],
    transaction: async (fn) => { raw.exec('BEGIN'); try { const out = await fn(make()); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; } },
  });
  for (const m of MIGRATIONS) for (const s of m) raw.exec(s);
  return make();
}
const SID = '11111111-1111-4111-8111-111111111111';
const epc = (n: number) => `E2${String(n).padStart(10, '0')}`;
const ok = { status: 'submitted', expected: 3, found: 1, missing: 2, misplaced: 0, unknown: 0, foundFromLost: 0, pendingDecisions: 0, foundPct: 33.33 };

async function readyAudit(db: Db) {
  await db.run("INSERT INTO locations (id, path, name, data) VALUES ('L','a','Room','{}')");
  for (let i = 0; i < 3; i++) {
    await db.run('INSERT INTO assets (id, asset_code, name, location_id, location_path, status, current_epc, data) VALUES (?,?,?,?,?,?,?,?)', [`A${i}`, `AST-${i}`, `Asset ${i}`, 'L', 'a', 'in_use', epc(i), '{}']);
    await db.run("INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES (?,?,?,'active','{}')", [`T${i}`, `A${i}`, epc(i)]);
  }
  const s = await AuditSession.start(db, { id: SID, locationId: 'L', locationPath: 'a', locationName: 'Room', now: 1000 });
  await s.ingest([{ epc: epc(0), rssi: -50 }], await sqlLookup(db), 2000);
  await s.finish(3000);
  return s;
}
let confirmed = false;
const server = (path: string, body: any, extra: Record<string, unknown> = {}): unknown => {
  if (path.startsWith('audit-sessions?') ) return { id: 'SRV' };
  if (path.includes('/reads')) return { accepted: body.reads.length };
  if (path.includes('/finish')) return { status: 'on_hold' };
  if (path.includes('/results')) return { rows: [{ id: 'R1', result: 'missing', asset_id: 'A1', epc: null, action: 'none', linked_asset_id: null }, { id: 'R2', result: 'missing', asset_id: 'A2', epc: null, action: 'none', linked_asset_id: null }] };
  if (path.includes('/resolve')) return { updated: body.items.length };
  if (path.includes('/confirm')) { confirmed = true; return { status: 'submitted' }; }
  if (path.includes('/result')) return { ...ok, status: confirmed ? 'submitted' : 'on_hold', ...extra };
  throw new Error(`unexpected ${path}`);
};

describe('audit upload through the outbox', () => {
  beforeEach(() => { confirmed = false; state.calls = []; state.db = memoryDb(); useOutbox.getState().set(0, 0); });

  it('will not queue an audit that is not ready, and says why', async () => {
    const db = state.db as Db;
    const s = await readyAudit(db);
    expect(await submitAudit(db, s, false)).toMatch(/Tick the box/);
    expect(await submitAudit(db, s, true)).toMatch(/2 items still need a decision/);
    const open = await AuditSession.start(db, { id: 'OTHER', locationId: 'L', locationPath: 'a', locationName: 'Room', now: 1 });
    expect(await submitAudit(db, open, true)).toMatch(/Finish the audit first/);
    expect((await db.all('SELECT * FROM outbox')).length).toBe(0);
  });

  it('sends the steps in order, once, and marks the audit uploaded', async () => {
    const db = state.db as Db;
    const s = await readyAudit(db);
    await s.decideAll('missing', 'confirmed_missing');
    state.handler = (_m, p, b) => server(p, b);
    expect(await submitAudit(db, s, true)).toBeNull();
    await flushOutbox();
    const order = state.calls.map((c) => `${c.method} ${c.path.split('?')[0]}`);
    expect(order).toEqual(['POST audit-sessions', 'POST audit-sessions/SRV/reads', 'POST audit-sessions/SRV/finish', 'GET audit-sessions/SRV/results', 'POST audit-sessions/SRV/resolve', 'GET audit-sessions/SRV/result', 'POST audit-sessions/SRV/confirm', 'GET audit-sessions/SRV/result']);
    expect(state.calls[0]!.body).toMatchObject({ clientSessionId: SID, locationId: 'L', startedAt: new Date(1000).toISOString() });
    expect(state.calls[1]!.body.reads).toEqual([{ epc: epc(0), rssi: -50, readCount: 1, seenAt: new Date(2000).toISOString() }]);
    expect(state.calls[2]!.body).toEqual({ durationSeconds: 2 });
    expect(state.calls[4]!.body.items).toEqual([{ resultId: 'R1', action: 'confirmed_missing' }, { resultId: 'R2', action: 'confirmed_missing' }]);
    expect((await db.all<{ status: string; server_result: string }>('SELECT status, server_result FROM scan_sessions'))[0]).toMatchObject({ status: 'uploaded' });
    expect((await db.all('SELECT * FROM outbox')).length).toBe(0);
    expect(useOutbox.getState().waiting).toBe(0);
  });

  it('continues where it stopped after a lost connection, and does not send the reads again', async () => {
    const db = state.db as Db;
    const s = await readyAudit(db);
    await s.decideAll('missing', 'ignored');
    let down = true;
    state.handler = (_m, p, b) => { if (p.includes('/finish') && down) { down = false; throw new ApiError(0, 'offline'); } return server(p, b); };
    await submitAudit(db, s, true);
    await flushOutbox();
    expect((await db.all<{ status: string; attempts: number }>('SELECT status, attempts FROM outbox'))[0]).toMatchObject({ status: 'waiting', attempts: 1 });
    expect(useOutbox.getState().waiting).toBe(1);
    state.calls = [];
    await flushOutbox();
    const order = state.calls.map((c) => c.path.split('?')[0]!);
    expect(order[0]).toBe('audit-sessions/SRV/finish'); // no new start, no reads again
    expect(order.filter((p) => p.endsWith('/reads'))).toHaveLength(0);
    expect((await db.all('SELECT * FROM outbox')).length).toBe(0);
  });

  it('keeps an audit the server will not take, with the reason, and does not retry it forever', async () => {
    const db = state.db as Db;
    const s = await readyAudit(db);
    await s.decideAll('missing', 'ignored');
    state.handler = (_m, p, b) => { if (p === 'audit-sessions?branch=B') throw new ApiError(409, 'This task already has an open session on a handheld.'); return server(p, b); };
    await submitAudit(db, s, true);
    await flushOutbox();
    const row = (await db.all<{ status: string; last_error: string }>('SELECT * FROM outbox'))[0]!;
    expect(row).toMatchObject({ status: 'failed', last_error: 'This task already has an open session on a handheld.' });
    expect(useOutbox.getState()).toMatchObject({ waiting: 0, failed: 1 });
    expect((await db.all<{ status: string }>('SELECT status FROM scan_sessions'))[0]!.status).toBe('queued');
  });

  it('when the server sees a tag differently and still wants a decision, it stops and shows the server numbers', async () => {
    const db = state.db as Db;
    const s = await readyAudit(db);
    await s.decideAll('missing', 'ignored');
    state.handler = (_m, p, b) => (p.includes('/result?') ? { ...ok, status: 'on_hold', pendingDecisions: 1, unknown: 1 } : server(p, b));
    await submitAudit(db, s, true);
    await flushOutbox();
    expect((await db.all<{ status: string; last_error: string }>('SELECT * FROM outbox'))[0]).toMatchObject({ status: 'failed' });
    expect(state.calls.some((c) => c.path.includes('/confirm'))).toBe(false);
    expect(JSON.parse((await db.all<{ server_result: string }>('SELECT server_result FROM scan_sessions'))[0]!.server_result).pendingDecisions).toBe(1);
  });
});
