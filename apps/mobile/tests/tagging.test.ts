import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import {
  SKIP_REASONS,
  TagRunEngine,
  computePercent,
  type EpcHolder,
  type RunItem,
} from '../src/tagging/run';
import {
  applyLocalBind,
  applyLocalMove,
  countUnsentTagOps,
  loadLocalActiveTags,
  loadRun,
  loadScopeCache,
  saveNewRun,
  saveRunItem,
  saveRunProgress,
  saveScopeCache,
} from '../src/tagging/store';

const state = vi.hoisted(() => ({
  db: null as unknown,
  calls: [] as Array<{ method: string; path: string; body: any }>,
  script: [] as Array<(path: string, body: any) => unknown>,
}));

vi.mock('../src/data/db/open', () => ({ openDb: async () => state.db }));
vi.mock('../src/device/deviceStore', () => ({
  useDevice: { getState: () => ({ server: 'http://x', deviceId: 'D1', token: 'T1', workingBranch: { id: 'B1' } }) },
}));
vi.mock('../src/api/client', () => {
  class ApiError extends Error {
    constructor(public status: number, message: string) {
      super(message);
    }
    get network() {
      return this.status === 0;
    }
  }
  return {
    ApiError,
    handheldCall: async (method: string, path: string, o: { body?: any }) => {
      state.calls.push({ method, path, body: o.body });
      const step = state.script.shift();
      if (!step) throw new Error(`unexpected call: ${method} ${path}`);
      return step(path, o.body);
    },
  };
});

import { cancelOutboxItem, enqueue, flushOutbox } from '../src/outbox/outbox';
import { ApiError } from '../src/api/client';

function memoryDb(): Db {
  const raw = new DatabaseSync(':memory:');
  const make = (): Db => ({
    run: async (sql, params = []) => {
      raw.prepare(sql).run(...(params as SqlValue[]));
    },
    all: async <T,>(sql: string, params: SqlValue[] = []) => raw.prepare(sql).all(...params) as T[],
    transaction: async (fn) => {
      raw.exec('BEGIN');
      try {
        const out = await fn(make());
        raw.exec('COMMIT');
        return out;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
  });
  for (const m of MIGRATIONS) for (const s of m) raw.exec(s);
  return make();
}

function makeItem(i: number, overrides: Partial<RunItem> = {}): RunItem {
  return {
    assetId: `A${i}`,
    sequence: i,
    code: `AST-${String(i).padStart(6, '0')}`,
    name: `Asset ${i}`,
    place: 'Floor 3 · IT Store',
    path: `DXB.F3.S${String(i % 10).padStart(2, '0')}`,
    barcode: `BC-${i}`,
    qr: `QR-${i}`,
    plannedEpc: null,
    printBatchItemId: null,
    neededTagType: null,
    state: 'pending',
    epc: null,
    problemKind: null,
    reason: null,
    note: null,
    updatedAt: null,
    sent: false,
    outboxId: null,
    ...overrides,
  };
}

describe('TagRunEngine — read rules, boundaries, actions, and 5k performance', () => {
  it('enforces read rules at exact boundaries (6 dB margin, -70 dBm weak limit) and in exact priority order', () => {
    const local = new Map<string, EpcHolder>([
      ['E280USED0000000000000001', { assetId: 'EXT-1', code: 'AST-999', name: 'Existing Laptop', place: 'Floor 1' }],
    ]);
    const items = [
      makeItem(1, {
        plannedEpc: 'E280AA000000000000000001',
        neededTagType: { id: 'TT1', name: 'On-metal', prefixes: ['E280AA'] },
      }),
      makeItem(2, {
        plannedEpc: 'E280AA000000000000000002',
        neededTagType: { id: 'TT1', name: 'On-metal', prefixes: ['E280AA'] },
      }),
    ];
    const eng = new TagRunEngine(items, { method: 'batch_confirm', weakLimitDbm: -70, localActiveTags: local });

    // 1. No tag
    expect(eng.handleReads([])).toMatchObject({ kind: 'no_tag' });

    // 2. Multiple tags: 5 dB apart rejected, exactly 6 dB apart accepted
    expect(
      eng.handleReads([
        { epc: 'E280AA000000000000000001', rssi: -55 },
        { epc: 'E280AA000000000000000002', rssi: -60 },
      ]),
    ).toMatchObject({ kind: 'multiple_tags', count: 2 });

    // 3. Weak read: -71 dBm is weak (checked BEFORE already_used), -70 dBm is OK
    expect(eng.handleReads([{ epc: 'E280USED0000000000000001', rssi: -71 }])).toMatchObject({
      kind: 'problem',
      problem: 'weak_read',
      weakLimitDbm: -70,
    });

    // 4. Already used at -70 dBm (not weak!) -> already_used with holder
    expect(eng.handleReads([{ epc: 'E280USED0000000000000001', rssi: -70 }])).toMatchObject({
      kind: 'problem',
      problem: 'already_used',
      holder: { assetId: 'EXT-1', code: 'AST-999' },
    });

    // 5. Label for another asset when locked to A1 via barcode
    eng.selectByBarcode('BC-1');
    expect(eng.handleReads([{ epc: 'E280AA000000000000000002', rssi: -50 }])).toMatchObject({
      kind: 'problem',
      problem: 'other_label',
      otherAsset: { assetId: 'A2', code: 'AST-000002' },
    });

    // 6. Wrong tag type (in guided_queue so other_label doesn't intercept)
    const guided = new TagRunEngine(
      [makeItem(1, { neededTagType: { id: 'TT1', name: 'On-metal', prefixes: ['E280AA'] } })],
      { method: 'guided_queue', weakLimitDbm: -70 },
    );
    expect(guided.handleReads([{ epc: 'E280BB000000000000000001', rssi: -55 }])).toMatchObject({
      kind: 'problem',
      problem: 'wrong_type',
      neededTagType: 'On-metal',
    });
    // Use it anyway bypasses wrong_type
    expect(guided.handleReads([{ epc: 'E280BB000000000000000001', rssi: -55 }], { allowWrongType: true })).toMatchObject({
      kind: 'assigned',
    });

    // Exactly 6 dB apart AND -70 dBm succeeds on batch_confirm
    const ok = eng.handleReads([
      { epc: 'E280AA000000000000000001', rssi: -70 },
      { epc: 'E280AA000000000000000002', rssi: -76 },
    ]);
    expect(ok).toMatchObject({ kind: 'assigned', epc: 'E280AA000000000000000001' });

    // Double pull of same tag on same asset is ignored
    expect(eng.handleReads([{ epc: 'E280AA000000000000000001', rssi: -50 }])).toMatchObject({
      kind: 'duplicate_ignore',
      assetId: 'A1',
    });
  });

  it('supports every skip reason, reset, undo before/after sending, moveTag, and percent never 100 until all bound', () => {
    expect(computePercent(0, 100)).toBe(0);
    expect(computePercent(999, 1000)).toBe(99);
    expect(computePercent(1000, 1000)).toBe(100);

    const items = SKIP_REASONS.map((_, idx) => makeItem(idx + 1));
    const eng = new TagRunEngine(items, { method: 'guided_queue' });

    // Skip each with each standard reason
    SKIP_REASONS.forEach((reason, idx) => {
      eng.skip(`A${idx + 1}`, reason, reason === 'Other' ? 'Locked cabinet' : null, 1000 + idx);
    });
    expect(eng.getCounts()).toMatchObject({ total: 5, done: 0, skipped: 5, problem: 0, pending: 0, percent: 0 });
    expect(eng.listByState('skipped')).toHaveLength(5);

    // Reset A1 ("Tag now") -> back to pending & current
    eng.reset('A1');
    expect(eng.getCurrent()?.assetId).toBe('A1');
    expect(eng.getCounts()).toMatchObject({ skipped: 4, pending: 1 });

    // Assign A1 then undo before sent
    eng.assign('A1', 'E28000000000000000000001', 2000, 'OB-1');
    expect(eng.getCounts().done).toBe(1);
    const u1 = eng.undo('A1');
    expect(u1).toMatchObject({ ok: true, outboxId: 'OB-1' });
    expect(eng.getCounts().done).toBe(0);

    // Assign A1, mark sent -> undo refused
    eng.assign('A1', 'E28000000000000000000001', 2100, 'OB-2');
    eng.markSent('A1');
    expect(eng.undo('A1')).toMatchObject({ ok: false, message: 'Use Replace tag to change it.' });

    // Move EPC from A1 to A2 -> A1 returns to pending, A2 becomes done
    eng.reset('A2');
    eng.moveTag('E28000000000000000000001', 'A1', 'A2', 2200, 'OB-3');
    expect(eng.getItem('A1')?.state).toBe('pending');
    expect(eng.getItem('A2')?.state).toBe('done');
    expect(eng.getItem('A2')?.epc).toBe('E28000000000000000000001');

    // Counts always equal list lengths
    const c = eng.getCounts();
    expect(c.done).toBe(eng.listByState('done').length);
    expect(c.skipped).toBe(eng.listByState('skipped').length);
    expect(c.problem).toBe(eng.listByState('problem').length);
    expect(c.pending).toBe(eng.listByState('pending').length);
    expect(c.done + c.skipped + c.problem + c.pending).toBe(c.total);
  });

  it('handles a 5,000-item run well under 50 ms per read', () => {
    const items = Array.from({ length: 5000 }, (_, i) => makeItem(i + 1));
    const eng = new TagRunEngine(items, { method: 'guided_queue' });
    const start = performance.now();
    for (let i = 0; i < 200; i++) {
      const epc = `E28050000000000000${String(i).padStart(6, '0')}`;
      const res = eng.handleReads([{ epc, rssi: -52 }], { now: 10_000 + i });
      expect(res.kind).toBe('assigned');
    }
    const perReadMs = (performance.now() - start) / 200;
    expect(perReadMs).toBeLessThan(50);
    expect(eng.getCounts()).toMatchObject({ total: 5000, done: 200, pending: 4800 });
  });
});

describe('Tagging store, local apply, resume after restart, and outbox sync', () => {
  let db: Db;

  beforeEach(async () => {
    db = memoryDb();
    state.db = db;
    state.calls = [];
    state.script = [];
    await db.run(
      `INSERT INTO assets (id, asset_code, name, location_id, status, tag_state, current_epc, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ['A1', 'AST-000001', 'Monitor 1', 'L1', 'in_use', 'not_tagged', null, JSON.stringify({ id: 'A1', asset_code: 'AST-000001', name: 'Monitor 1', tag_state: 'not_tagged', current_epc: null })],
    );
    await db.run(
      `INSERT INTO assets (id, asset_code, name, location_id, status, tag_state, current_epc, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ['A2', 'AST-000002', 'Monitor 2', 'L1', 'in_use', 'not_tagged', null, JSON.stringify({ id: 'A2', asset_code: 'AST-000002', name: 'Monitor 2', tag_state: 'not_tagged', current_epc: null })],
    );
  });

  it('persists a run across restart, queues offline job + bind, syncs in order, and updates local assets', async () => {
    const items = [makeItem(1), makeItem(2)];
    await saveNewRun(
      db,
      {
        id: 'RUN-1',
        jobId: null,
        clientJobId: 'CJ-1',
        branchId: 'B1',
        scopeKind: 'location',
        scopeId: 'L1',
        scopeLabel: 'Floor 3 · IT Store',
        batchCode: null,
        method: 'guided_queue',
        status: 'tagging',
        startedAt: 1000,
        finishedAt: null,
        targetCount: 2,
        doneCount: 0,
        skippedCount: 0,
        problemCount: 0,
        dueDate: null,
        fromTask: false,
      },
      items,
    );

    // Offline: enqueue job create, bind A1 locally + enqueue bind
    await enqueue(db, {
      kind: 'tag_job_create',
      entityId: 'CJ-1',
      payload: { runId: 'RUN-1', clientJobId: 'CJ-1', path: 'tagging-jobs', body: { clientJobId: 'CJ-1', scope: { kind: 'location', id: 'L1' }, method: 'guided_queue' } },
    });
    const snap = await applyLocalBind(db, 'A1', 'E28011111111111111111111');
    const bindOutboxId = await enqueue(db, {
      kind: 'tag_bind',
      entityId: 'A1',
      payload: { runId: 'RUN-1', assetId: 'A1', path: 'tags/bind', body: { assetId: 'A1', epc: 'E28011111111111111111111', method: 'guided_queue', jobId: 'CJ-1' }, snap },
    });

    // Save item & counts to survive app restart
    const eng = new TagRunEngine(items, { method: 'guided_queue' });
    const assigned = eng.assign('A1', 'E28011111111111111111111', 2000, bindOutboxId);
    await saveRunItem(db, 'RUN-1', assigned);
    await saveRunProgress(db, 'RUN-1', 'tagging', eng.getCounts());

    // Local DB sees A1 as tagged immediately
    const activeTags = await loadLocalActiveTags(db);
    expect(activeTags.get('E28011111111111111111111')).toMatchObject({ assetId: 'A1', code: 'AST-000001' });
    expect(await countUnsentTagOps(db, 'RUN-1')).toBe(2);

    // Simulate restart: reload run from SQLite
    const reloaded = await loadRun(db, 'RUN-1');
    expect(reloaded?.run.doneCount).toBe(1);
    expect(reloaded?.items.find((x) => x.assetId === 'A1')).toMatchObject({ state: 'done', epc: 'E28011111111111111111111', sent: false });

    // Come online and flush outbox: job create first, then bind
    state.script = [
      () => ({ created: true, job: { id: 'SRV-JOB-1' } }),
      () => ({ tagId: 'TAG-1', assetCode: 'AST-000001' }),
    ];
    await flushOutbox();
    expect(state.calls.map((c) => c.path.split('?')[0])).toEqual(['tagging-jobs', 'tags/bind']);
    expect(state.calls[1]!.body.clientOpId).toBe(bindOutboxId);
    expect(await countUnsentTagOps(db, 'RUN-1')).toBe(0);

    const afterSync = await loadRun(db, 'RUN-1');
    expect(afterSync?.run.jobId).toBe('SRV-JOB-1');
    expect(afterSync?.items.find((x) => x.assetId === 'A1')?.sent).toBe(true);
  });

  it('moves a refused bind to Problems and restores local asset state (never silently lost), and supports Undo before sync', async () => {
    const items = [makeItem(1), makeItem(2)];
    await saveNewRun(
      db,
      {
        id: 'RUN-2',
        jobId: 'J2',
        clientJobId: 'CJ-2',
        branchId: 'B1',
        scopeKind: 'location',
        scopeId: 'L1',
        scopeLabel: 'IT Store',
        batchCode: null,
        method: 'guided_queue',
        status: 'tagging',
        startedAt: 1000,
        finishedAt: null,
        targetCount: 2,
        doneCount: 1,
        skippedCount: 0,
        problemCount: 0,
        dueDate: null,
        fromTask: true,
      },
      items,
    );

    // Undo before sync cancels waiting outbox row
    const snap2 = await applyLocalBind(db, 'A2', 'E28022222222222222222222');
    const ob2 = await enqueue(db, {
      kind: 'tag_bind',
      entityId: 'A2',
      payload: { runId: 'RUN-2', assetId: 'A2', path: 'tags/bind', body: { assetId: 'A2', epc: 'E28022222222222222222222' }, snap: snap2 },
    });
    expect(await cancelOutboxItem(db, ob2)).toBe(true);
    expect(await cancelOutboxItem(db, ob2)).toBe(false);

    // Bind A1 -> server refuses with 409 -> local asset restored AND item moved to Problems
    const snap1 = await applyLocalBind(db, 'A1', 'E28033333333333333333333');
    const ob1 = await enqueue(db, {
      kind: 'tag_bind',
      entityId: 'A1',
      payload: { runId: 'RUN-2', assetId: 'A1', path: 'tags/bind', body: { assetId: 'A1', epc: 'E28033333333333333333333' }, snap: snap1 },
    });
    await saveRunItem(db, 'RUN-2', { ...items[0]!, state: 'done', epc: 'E28033333333333333333333', updatedAt: 1234, outboxId: ob1 });

    state.script = [
      () => {
        throw new ApiError(409, 'This EPC is already active on AST-000999.');
      },
    ];
    await flushOutbox();

    const a1Row = (await db.all<{ tag_state: string; current_epc: string | null }>('SELECT tag_state, current_epc FROM assets WHERE id = ?', ['A1']))[0]!;
    expect(a1Row).toEqual({ tag_state: 'not_tagged', current_epc: null });

    const runAfter = await loadRun(db, 'RUN-2');
    expect(runAfter?.run).toMatchObject({ doneCount: 0, problemCount: 1 });
    expect(runAfter?.items.find((x) => x.assetId === 'A1')).toMatchObject({
      state: 'problem',
      reason: 'This EPC is already active on AST-000999.',
    });

    // Local move updates both assets and scope cache round-trips
    await applyLocalBind(db, 'A1', 'E28044444444444444444444');
    await applyLocalMove(db, 'A1', 'A2', 'E28044444444444444444444');
    const both = await db.all<{ id: string; tag_state: string; current_epc: string | null }>('SELECT id, tag_state, current_epc FROM assets ORDER BY id');
    expect(both).toEqual([
      { id: 'A1', tag_state: 'not_tagged', current_epc: null },
      { id: 'A2', tag_state: 'tagged', current_epc: 'E28044444444444444444444' },
    ]);

    await saveScopeCache(db, 'B1', 'location', [{ id: 'L1', label: 'IT Store', sub: 'DXB.F3', need: 12, total: 50 }], 5555);
    expect(await loadScopeCache(db, 'B1', 'location')).toEqual({
      savedAt: 5555,
      options: [{ id: 'L1', label: 'IT Store', sub: 'DXB.F3', need: 12, total: 50 }],
    });
  });
});
