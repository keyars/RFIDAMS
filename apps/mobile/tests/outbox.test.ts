import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';

const state = vi.hoisted(() => ({ db: null as unknown, calls: [] as Array<{ method: string; path: string; body: any }>, script: [] as Array<(path: string, body: any) => unknown> }));

vi.mock('../src/data/db/open', () => ({ openDb: async () => state.db }));
vi.mock('../src/device/deviceStore', () => ({ useDevice: { getState: () => ({ server: 'http://x', deviceId: 'D', token: 'T', workingBranch: { id: 'B' } }) } }));
vi.mock('../src/api/client', () => {
  class ApiError extends Error { constructor(public status: number, message: string) { super(message); } get network() { return this.status === 0; } }
  return {
    ApiError,
    handheldCall: async (method: string, path: string, o: { body?: any }) => {
      state.calls.push({ method, path, body: o.body });
      const step = state.script.shift();
      if (!step) throw new Error('unexpected call');
      return step(path, o.body);
    },
  };
});

import { enqueue, flushOutbox, useOutbox } from '../src/outbox/outbox';
import { ApiError } from '../src/api/client';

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
const payload = (n: number) => ({ assetId: 'A1', assetCode: 'AST-1', type: 'damaged', note: 'cracked', photos: Array.from({ length: n }, (_, i) => ({ name: `p${i}.jpg`, base64: `QUJD${i}` })) });
const rows = (db: Db) => db.all<{ id: string; status: string; attempts: number; last_error: string | null; payload: string }>('SELECT * FROM outbox ORDER BY created_at');

describe('outbox', () => {
  let db: Db;
  beforeEach(() => { db = memoryDb(); state.db = db; state.calls = []; state.script = []; });

  it('uploads photos first, then sends the report with the row id as its own reference, then clears the row', async () => {
    const id = await enqueue(db, { kind: 'issue_report', entityId: 'A1', payload: payload(2) });
    expect(useOutbox.getState().waiting).toBe(1);
    state.script = [() => ({ id: 'F1' }), () => ({ id: 'F2' }), () => ({ id: 'I1', code: 'ISS-1' })];
    await flushOutbox();
    expect(state.calls.map((c) => c.path.split('?')[0])).toEqual(['files', 'files', 'asset-issues']);
    expect(state.calls[2]!.body).toMatchObject({ clientRef: id, assetId: 'A1', type: 'damaged', note: 'cracked', photoFileIds: ['F1', 'F2'] });
    expect(await rows(db)).toHaveLength(0);
    expect(useOutbox.getState().waiting).toBe(0);
  });

  it('keeps the report and stops when there is no connection, then carries on later without re-sending photos', async () => {
    const id = await enqueue(db, { kind: 'issue_report', entityId: 'A1', payload: payload(2) });
    state.script = [() => ({ id: 'F1' }), () => { throw new ApiError(0, 'Cannot reach the server.'); }];
    await flushOutbox();
    let [r] = await rows(db);
    expect(r!.status).toBe('waiting');
    expect(r!.last_error).toMatch(/Cannot reach/);
    expect(JSON.parse(r!.payload).fileIds).toEqual(['F1']);
    expect(useOutbox.getState().waiting).toBe(1);
    state.calls = [];
    state.script = [() => ({ id: 'F2' }), () => ({ id: 'I1' })];
    await flushOutbox();
    expect(state.calls.map((c) => c.path.split('?')[0])).toEqual(['files', 'asset-issues']);
    expect(state.calls[1]!.body.photoFileIds).toEqual(['F1', 'F2']);
    expect(state.calls[1]!.body.clientRef).toBe(id);
    expect(await rows(db)).toHaveLength(0);
  });

  it('marks a report the server refused as failed and goes on to the next one', async () => {
    await enqueue(db, { kind: 'issue_report', entityId: 'A1', payload: payload(0) });
    await new Promise((r) => setTimeout(r, 3));
    await enqueue(db, { kind: 'issue_report', entityId: 'A2', payload: { ...payload(0), assetId: 'A2' } });
    state.script = [() => { throw new ApiError(404, 'This asset is not available to you.'); }, () => ({ id: 'I2' })];
    await flushOutbox();
    const left = await rows(db);
    expect(left).toHaveLength(1);
    expect(left[0]!.status).toBe('failed');
    expect(left[0]!.last_error).toMatch(/not available/);
    expect(useOutbox.getState()).toMatchObject({ waiting: 0, failed: 1 });
    // A failed row is not sent again by itself
    state.calls = [];
    await flushOutbox();
    expect(state.calls).toHaveLength(0);
  });

  it('treats a server error as temporary and a rate limit as temporary', async () => {
    await enqueue(db, { kind: 'issue_report', entityId: 'A1', payload: payload(0) });
    state.script = [() => { throw new ApiError(500, 'Server error'); }];
    await flushOutbox();
    expect((await rows(db))[0]!.status).toBe('waiting');
    state.script = [() => { throw new ApiError(429, 'Slow down'); }];
    await flushOutbox();
    expect((await rows(db))[0]!.status).toBe('waiting');
    expect((await rows(db))[0]!.attempts).toBe(2);
  });

  it('picks up a row left "sending" by a kill and never runs two sends at once', async () => {
    const id = await enqueue(db, { kind: 'issue_report', entityId: 'A1', payload: payload(0) });
    await db.run("UPDATE outbox SET status = 'sending' WHERE id = ?", [id]);
    let release: (v: unknown) => void = () => {};
    state.script = [() => new Promise((r) => { release = r; })];
    const first = flushOutbox();
    const second = flushOutbox();
    expect(second).toBe(first);
    await new Promise((r) => setTimeout(r, 5));
    release({ id: 'I1' });
    await first;
    expect(state.calls).toHaveLength(1);
    expect(await rows(db)).toHaveLength(0);
  });

  it('sends an action in order, and on a final refusal puts the phone back as it was', async () => {
    await db.run("INSERT INTO locations (id, path, name, data) VALUES ('IT', 'it', 'IT', '{}'), ('R4', 'r4', 'R4', '{}')");
    await db.run("INSERT INTO assets (id, asset_code, name, location_id, status, data) VALUES ('A1', 'AST-1', 'x', 'IT', 'in_use', '{\"location_id\":\"IT\"}')");
    const { submitMove } = await import('../src/ops/submit');
    state.script = [() => { throw new ApiError(409, 'AST-1 is locked by a transfer.'); }];
    await submitMove(db, { assetIds: ['A1'], toLocationId: 'R4', placeName: 'R4' });
    const where = async () => (await db.all<{ location_id: string }>("SELECT location_id FROM assets WHERE id = 'A1'"))[0]!.location_id;
    await flushOutbox();
    expect(state.calls.map((c) => c.path.split('?')[0])).toContain('moves');
    expect(await where()).toBe('IT');
    const r = await rows(db);
    expect(r[0]).toMatchObject({ status: 'failed', last_error: 'AST-1 is locked by a transfer.' });
  });

  it('keeps an action and its local change when the connection drops', async () => {
    await db.run("INSERT INTO locations (id, path, name, data) VALUES ('IT', 'it', 'IT', '{}'), ('R4', 'r4', 'R4', '{}')");
    await db.run("INSERT INTO assets (id, asset_code, name, location_id, status, data) VALUES ('A1', 'AST-1', 'x', 'IT', 'in_use', '{}')");
    const { submitMove } = await import('../src/ops/submit');
    state.script = [() => { throw new ApiError(0, 'offline'); }];
    await submitMove(db, { assetIds: ['A1'], toLocationId: 'R4', placeName: 'R4' });
    await flushOutbox();
    expect((await rows(db))[0]).toMatchObject({ status: 'waiting' });
    expect((await db.all<{ location_id: string }>("SELECT location_id FROM assets WHERE id = 'A1'"))[0]!.location_id).toBe('R4');
    state.script = [() => ({ moved: 1, unknown: [] })];
    await flushOutbox();
    expect(await rows(db)).toHaveLength(0);
  });
});
