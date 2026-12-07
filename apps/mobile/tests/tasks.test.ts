import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import { buildTasks, dueLabel, groupByPlace, monthGrid, shiftMonth, tabOf, view, type Inputs } from '../src/tasks/model';
import { auditLine, filterOf, mergeMyAudits, pctText, readMyAudits, type ServerSession } from '../src/tasks/myAudits';
import { readTasks } from '../src/tasks/load';
import { pullReplaceStream } from '../src/sync/pull';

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
const TODAY = '2026-12-07';
const audit = (id: string, due: string, status: string, extra: Record<string, unknown> = {}) => ({ id, task_code: `AT-${id}`, location_id: `L${id}`, location_name: `Room ${id}`, location_path: 'f3.r', due_date: due, status, expected_count: 980, progress_pct: 74, plan_name: 'Daily cycle count', ...extra });
const base = (over: Partial<Inputs> = {}): Inputs => ({
  today: TODAY, timeZone: 'Asia/Dubai', branchId: 'B1', audits: [], tagging: [], transfers: [], checkouts: [], missing: null, local: [],
  trail: (p) => (p === 'f3.r' ? ['Floor 3', 'IT Store', 'Room'] : []), ...over,
});

describe('tasks model', () => {
  it('puts each task under the right tab, at the day boundaries', () => {
    const rows = buildTasks(base({ audits: [audit('1', '2026-12-06', 'not_started'), audit('2', TODAY, 'in_progress'), audit('3', '2026-12-08', 'not_started'), audit('4', '2026-12-01', 'approved'), audit('5', '2026-12-01', 'to_review'), audit('6', '2026-12-05', 're_audit')] }));
    expect(Object.fromEntries(rows.map((r) => [r.id, tabOf(r, TODAY)]))).toEqual({ 1: 'overdue', 2: 'today', 3: 'upcoming', 4: 'done', 5: 'done', 6: 'overdue' });
    const noDate = buildTasks(base({ tagging: [{ id: 'j', job_code: 'TJ-1', status: 'open', target_count: 5, done_count: 0, skipped_count: 0, due_date: null }] }))[0]!;
    expect(tabOf(noDate, TODAY)).toBe('upcoming');
  });
  it('words audit rows as designed, and the server progress shows while in progress', () => {
    const [r] = buildTasks(base({ audits: [audit('2', TODAY, 'in_progress')] }));
    expect(r).toMatchObject({ title: 'Audit · Room 2', sub: 'Daily cycle count · 980 assets · Floor 3 · IT Store', chip: null, progress: 74 });
    expect(buildTasks(base({ audits: [audit('1', TODAY, 'not_started')] }))[0]!.chip).toEqual({ label: 'Not started', tone: 'neutral' });
    expect(buildTasks(base({ audits: [audit('1', TODAY, 're_audit', { plan_name: null, re_audit_of_task_id: 'x' })] }))[0]).toMatchObject({ chip: { label: 'Re-audit' }, sub: expect.stringMatching(/^Re-audit · /) });
    expect(buildTasks(base({ audits: [audit('1', TODAY, 'cancelled')] }))).toEqual([]);
  });
  it('lets the handheld state win until the audit is uploaded', () => {
    const a = [audit('1', TODAY, 'in_progress')];
    const local = (status: string, failed = false) => [{ sessionId: 's', taskId: '1', status, found: 490, expected: 980, savedAt: 1, failed }];
    expect(buildTasks(base({ audits: a, local: local('scanning') }))[0]!.progress).toBe(50);
    expect(buildTasks(base({ audits: a, local: local('on_hold') }))[0]).toMatchObject({ chip: { label: 'On hold' }, done: false });
    expect(buildTasks(base({ audits: a, local: local('queued') }))[0]!.chip!.label).toBe('Sending…');
    expect(buildTasks(base({ audits: a, local: local('queued', true) }))[0]!.chip!.label).toBe('Could not send');
    expect(buildTasks(base({ audits: [audit('1', TODAY, 'to_review')], local: local('uploaded') }))[0]).toMatchObject({ chip: { label: 'Waiting for review' }, done: true });
  });
  it('builds transfer, return, tagging and find rows from their own data', () => {
    const rows = buildTasks(base({
      transfers: [{ id: 't1', transfer_code: 'TR-121', status: 'approved', from_branch_id: 'B1', to_branch_id: 'B2', to_branch_name: 'Abu Dhabi', from_branch_name: 'Dubai', item_count: 48, needed_by: TODAY },
        { id: 't2', transfer_code: 'TR-122', status: 'in_transit', from_branch_id: 'B2', to_branch_id: 'B1', from_branch_name: 'Abu Dhabi', item_count: 3, needed_by: TODAY }],
      checkouts: [{ id: 'c1', asset_name: 'iPhone 15', asset_code: 'AST-002210', employee_name: 'Omar Faris', due_at: '2026-12-07T19:59:59Z' }, { id: 'c2', asset_name: 'Dell', asset_code: 'AST-1', employee_name: 'X', due_at: '2026-12-04T10:00:00Z' }],
      tagging: [{ id: 'j1', job_code: 'TJ-7', status: 'in_progress', target_count: 10, done_count: 4, skipped_count: 1, due_date: TODAY, location_name: 'Store' }],
      missing: { total: 8, places: [{ locationId: 'L1', name: 'IT Store', count: 6, oldest: null, fromWatchlist: true }, { locationId: 'L2', name: 'Room 304', count: 2, oldest: null, fromWatchlist: false }] },
    }));
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(by['transfer:t1']).toMatchObject({ title: 'Scan out · TR-121', sub: 'To Abu Dhabi · 48 assets', chip: { label: 'Approved' }, done: false });
    expect(by['transfer:t2']).toMatchObject({ title: 'Scan in · TR-122', sub: 'From Abu Dhabi · 3 assets', chip: { label: 'In transit' }, done: false });
    expect(by['return:c1']).toMatchObject({ title: 'Return due · iPhone 15', sub: 'Omar Faris · AST-002210', due: TODAY, chip: { label: 'Due today', tone: 'warning' } });
    expect(by['return:c2']!.chip).toEqual({ label: 'Overdue 3 days', tone: 'danger' });
    expect(by['tagging:j1']).toMatchObject({ title: 'Tag 5 assets · Store', progress: 50 });
    expect(by['find:branch']).toMatchObject({ title: 'Find 8 missing', sub: 'From audits and watchlists · IT Store, Room 304', due: TODAY, locationId: null });
    expect(buildTasks(base({ missing: { total: 0, places: [] } }))).toEqual([]);
  });
  it('counts equal the rows shown, for every filter and tab', () => {
    const rows = buildTasks(base({ audits: [audit('1', TODAY, 'not_started'), audit('2', '2026-12-01', 'not_started'), audit('3', '2026-12-09', 'approved')], checkouts: [{ id: 'c', asset_name: 'A', due_at: '2026-12-07T10:00:00Z' }] }));
    for (const f of ['all', 'audit', 'return', 'find'] as const) for (const tab of ['today', 'upcoming', 'overdue', 'done'] as const) {
      const v = view(rows, TODAY, tab, f);
      expect(v.rows.length).toBe(v.counts[tab]);
    }
    expect(view(rows, TODAY, 'today', 'all').counts).toEqual({ today: 2, upcoming: 0, overdue: 1, done: 1 });
    expect(view(rows, TODAY, 'today', 'all').kinds).toEqual(['audit', 'return']);
    expect(view(rows, TODAY, 'today', 'all').rows.map((r) => r.kind)).toEqual(['audit', 'return']);
  });
  it('groups by place and words the due date', () => {
    const rows = buildTasks(base({ audits: [audit('1', TODAY, 'not_started'), audit('2', '2026-12-08', 'not_started')], checkouts: [{ id: 'c', asset_name: 'A', due_at: '2026-12-07T10:00:00Z' }] }));
    expect(groupByPlace(rows).map((g) => g.title)).toEqual(['Room 1', 'Room 2', 'No single place']);
    const f = 'DD MMM YYYY';
    expect(dueLabel(rows[0]!, TODAY, f)).toEqual({ text: 'Today', late: false });
    expect(dueLabel(rows[1]!, TODAY, f).text).toBe('Tomorrow');
    expect(dueLabel({ ...rows[1]!, due: '2026-12-14' }, TODAY, f).text).toMatch(/^Mon /);
    expect(dueLabel({ ...rows[1]!, due: '2026-12-04' }, TODAY, f)).toEqual({ text: 'Overdue 3 days', late: true });
    expect(dueLabel({ ...rows[1]!, due: null }, TODAY, f).text).toBe('No date');
  });
  it('draws the month Monday first, with dots, today and late days', () => {
    const rows = buildTasks(base({ audits: [audit('1', '2026-12-03', 'not_started'), audit('2', '2026-12-03', 'not_started')], checkouts: [{ id: 'c', asset_name: 'A', due_at: '2026-12-03T10:00:00Z' }] }));
    const g = monthGrid(2026, 12, rows, TODAY);
    expect(g[0]!.map((d) => d.day)).toEqual([30, 1, 2, 3, 4, 5, 6]);
    expect(g[0]![0]!.inMonth).toBe(false);
    const d3 = g[0]![3]!;
    expect(d3).toMatchObject({ date: '2026-12-03', dots: ['audit', 'return'], count: 3, late: true });
    expect(g.flat().find((d) => d.today)!.date).toBe(TODAY);
    expect(g.length).toBe(5);
    expect(g.flat().filter((d) => d.inMonth).length).toBe(31);
    // Every month: all its days, Monday first, no empty trailing week
    for (let m = 1; m <= 12; m++) for (const y of [2027, 2028]) {
      const w = monthGrid(y, m, [], TODAY);
      const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
      expect(w.flat().filter((d) => d.inMonth).length).toBe(days);
      expect(new Date(`${w[0]![0]!.date}T00:00:00Z`).getUTCDay()).toBe(1);
      expect(w[w.length - 1]!.some((d) => d.inMonth)).toBe(true);
    }
    expect(monthGrid(2028, 2, [], TODAY).flat().filter((d) => d.inMonth).length).toBe(29);
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
  });
  it('builds 500 tasks and all their tabs quickly', () => {
    const audits = Array.from({ length: 500 }, (_, i) => audit(String(i), `2026-12-${String((i % 28) + 1).padStart(2, '0')}`, i % 5 === 0 ? 'approved' : 'not_started'));
    const t0 = performance.now();
    const rows = buildTasks(base({ audits }));
    for (const tab of ['today', 'upcoming', 'overdue', 'done'] as const) view(rows, TODAY, tab, 'all');
    monthGrid(2026, 12, rows, TODAY);
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

describe('my audits', () => {
  const srv = (id: string, status: string, extra: Partial<ServerSession> = {}): ServerSession => ({ id, status, taskId: 'T', locationName: `Room ${id}`, startedAt: '2026-12-07T05:10:00Z', submittedAt: status === 'scanning' ? null : '2026-12-07T14:56:00Z', expected: 980, found: 950, comment: null, reviewer: null, canReAudit: false, onThisDevice: true, deviceName: 'HH-01', ...extra });
  it('shows a near-perfect count with one decimal, never as 100%', () => {
    expect(pctText(950, 980)).toBe('97%');
    expect(pctText(1265, 1270)).toBe('99.6%');
    expect(pctText(1269, 1270)).toBe('99.9%');
    expect(pctText(1191, 1191)).toBe('100%');
    expect(pctText(732, 1031)).toBe('71%');
    expect(pctText(1, 0)).toBe('—');
  });
  it('merges this handheld and the server without counting one audit twice', () => {
    const local = [{ id: 'L1', task_id: 'T', location_id: 'L3', location_name: 'Room 304', status: 'on_hold', started_at: Date.parse('2026-12-07T05:10:00Z'), expected_count: 486, found: 471, server_id: 'S1', error: null, failed: 0 }];
    const m = mergeMyAudits(local, [srv('S1', 'on_hold'), srv('S2', 'approved'), srv('S3', 'rejected', { comment: 'Cabinet 4 was locked.', reviewer: 'Aisha Khan', canReAudit: true })]);
    expect(m.map((a) => [a.key, a.status])).toEqual(expect.arrayContaining([['local:L1', 'on_hold'], ['server:S2', 'approved'], ['server:S3', 'rejected']]));
    expect(m).toHaveLength(3);
    expect(m.map(filterOf).sort()).toEqual(['approved', 'on_hold', 'rejected']);
  });
  it('words each card as designed, in the company time zone', () => {
    const tz = 'Asia/Dubai', f = 'DD MMM YYYY';
    const [held] = mergeMyAudits([{ id: 'L', task_id: null, location_id: 'L3', location_name: 'Room 304', status: 'on_hold', started_at: Date.parse('2026-12-07T05:10:00Z'), expected_count: 486, found: 471, server_id: null, error: null, failed: 0 }], []);
    expect(auditLine(held!, TODAY, tz, f)).toBe('Started today 09:10 · 471 of 486 found · report not confirmed');
    const [w] = mergeMyAudits([], [srv('S', 'submitted')]);
    expect(auditLine(w!, TODAY, tz, f)).toBe('Submitted today 18:56 · 950 of 980 found (97%)');
    const [old] = mergeMyAudits([], [srv('S', 'approved', { submittedAt: '2026-11-30T08:00:00Z', found: 1265, expected: 1270 })]);
    expect(auditLine(old!, TODAY, tz, f)).toMatch(/^Submitted 30 Nov( 2026)? · 1,265 of 1,270 found \(99\.6%\)$/);
  });
  it('reads both sources from the database, with the upload position', async () => {
    const db = memoryDb();
    await db.run("INSERT INTO scan_sessions (id, purpose, location_id, location_path, location_name, task_id, status, started_at, expected_count) VALUES ('L1', 'audit', 'X', 'x', 'Room 304', 'T', 'queued', 1, 10)");
    await db.run("INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status) VALUES ('o', 'scan_session', 'L1', ?, 1, 0, 'waiting')", [JSON.stringify({ progress: { serverId: 'S1' } })]);
    await db.run('INSERT INTO my_audits (id, task_id, status, started_at, submitted_at, data, fetched_at) VALUES (?,?,?,?,?,?,?)', ['S1', 'T', 'scanning', 'x', null, JSON.stringify(srv('S1', 'scanning')), 1]);
    await db.run('INSERT INTO my_audits (id, task_id, status, started_at, submitted_at, data, fetched_at) VALUES (?,?,?,?,?,?,?)', ['S2', 'T', 'approved', 'x', null, JSON.stringify(srv('S2', 'approved')), 1]);
    const m = await readMyAudits(db);
    expect(m.map((a) => a.status)).toEqual(expect.arrayContaining(['sending', 'approved']));
    expect(m).toHaveLength(2);
  });
});

describe('tasks from the database', () => {
  it('reads every type, the find summary and place names', async () => {
    const db = memoryDb();
    await db.run("INSERT INTO locations (id, parent_id, path, name, data) VALUES ('F', NULL, 'f3', 'Floor 3', '{}'), ('I', 'F', 'f3.it', 'IT Store', '{}')");
    await db.run('INSERT INTO audit_tasks (id, location_id, due_date, status, data) VALUES (?,?,?,?,?)', ['A', 'I', TODAY, 'not_started', JSON.stringify({ ...audit('A', TODAY, 'not_started'), location_path: 'f3.it', location_name: 'IT Store' })]);
    await db.run('INSERT INTO checkouts (id, due_at, status, data) VALUES (?,?,?,?)', ['C', '2026-12-07T10:00:00Z', 'checked_out', JSON.stringify({ id: 'C', asset_name: 'iPhone', asset_code: 'AST-1', employee_name: 'Omar', due_at: '2026-12-07T10:00:00Z' })]);
    await db.run('INSERT INTO checkouts (id, due_at, status, data) VALUES (?,?,?,?)', ['local-x-1', null, 'checked_out', JSON.stringify({ id: 'local-x-1', asset_id: '1' })]);
    await db.run("INSERT INTO dashboard_snapshots (key, branch_id, fetched_at, json) VALUES ('missing-summary', 'B1', 1, ?)", [JSON.stringify({ total: 2, places: [{ locationId: 'I', name: 'IT Store', count: 2, oldest: null, fromWatchlist: false }] })]);
    const rows = await readTasks(db, { today: TODAY, timeZone: 'UTC', branchId: 'B1' });
    expect(rows.map((r) => r.key).sort()).toEqual(['audit:A', 'find:branch', 'return:C']);
    expect(rows.find((r) => r.kind === 'audit')!.sub).toBe('Daily cycle count · 980 assets · Floor 3');
    expect(rows.find((r) => r.kind === 'find')).toMatchObject({ locationId: 'I', place: 'IT Store' });
  });
  it('keeps an unsent check-out made here when the tasks list is replaced', async () => {
    const db = memoryDb();
    await db.run('INSERT INTO checkouts (id, due_at, status, data) VALUES (?,?,?,?)', ['local-r-A1', null, 'checked_out', JSON.stringify({ asset_id: 'A1' })]);
    await db.run('INSERT INTO checkouts (id, due_at, status, data) VALUES (?,?,?,?)', ['local-r-A2', null, 'checked_out', JSON.stringify({ asset_id: 'A2' })]);
    await db.run('INSERT INTO checkouts (id, due_at, status, data) VALUES (?,?,?,?)', ['local-r-A3', null, 'checked_out', JSON.stringify({ asset_id: 'A3' })]);
    await db.run('INSERT INTO checkouts (id, due_at, status, data) VALUES (?,?,?,?)', ['OLD', null, 'checked_out', JSON.stringify({ asset_id: 'Z' })]);
    await db.run("INSERT INTO outbox (id, kind, entity_id, payload, created_at, attempts, status) VALUES ('o1', 'checkout', 'r', ?, 1, 0, 'waiting')", [JSON.stringify({ body: { assetIds: ['A1', 'A2'] } })]);
    const fetch = async () => ({ replace: true, serverTime: 'now', auditTasks: [], taggingJobs: [], transfers: [], checkouts: [{ id: 'S-A2', asset_id: 'A2', due_at: null, status: 'checked_out' }] });
    await pullReplaceStream(db, fetch as never, 'sync/tasks', 'B1', ['auditTasks', 'taggingJobs', 'transfers', 'checkouts']);
    expect((await db.all<{ id: string }>('SELECT id FROM checkouts ORDER BY id')).map((r) => r.id)).toEqual(['S-A2', 'local-r-A1']);
  });
});

// ---- M6 Tasks: what Start / Continue does, barcode labels, remembered choices, size --------------------------
import { taskAction } from '../src/tasks/actions';
import { codeMatches } from '../src/scan/codes';
import { readTaskPrefs, saveTaskPrefs } from '../src/tasks/prefs';

describe('task actions (plan 1.4)', () => {
  const one = (over: Partial<Inputs>) => buildTasks(base(over))[0]!;
  it('starts, continues, re-audits and reads only, by audit status', () => {
    expect(taskAction(one({ audits: [audit('1', TODAY, 'not_started')] }))).toEqual({ label: 'Start audit', route: 'SC-03', params: { locationId: 'L1', taskId: '1', chosenBy: 'task' }, scanner: true });
    expect(taskAction(one({ audits: [audit('1', TODAY, 're_audit')] }))).toMatchObject({ label: 'Start re-audit', route: 'SC-03' });
    expect(taskAction(one({ audits: [audit('1', TODAY, 'in_progress')] }))).toMatchObject({ label: 'Continue audit', route: 'SC-03', params: { taskId: '1' } });
    expect(taskAction(one({ audits: [audit('1', TODAY, 'to_review')] }))).toBeNull();
    expect(taskAction(one({ audits: [audit('1', TODAY, 'approved')] }))).toBeNull();
  });
  it('uses the session on this handheld first: continue while counting, the report when on hold or sending', () => {
    const a = [audit('1', TODAY, 'in_progress')];
    const l = (status: string) => [{ sessionId: 'S9', taskId: '1', status, found: 1, expected: 2, savedAt: 1, failed: false }];
    expect(taskAction(one({ audits: a, local: l('paused') }))).toEqual({ label: 'Continue audit', route: 'SC-03', params: { sessionId: 'S9' }, scanner: true });
    expect(taskAction(one({ audits: a, local: l('on_hold') }))).toEqual({ label: 'Open report', route: 'SC-10', params: { sessionId: 'S9' }, scanner: false });
    expect(taskAction(one({ audits: a, local: l('queued') }))).toMatchObject({ route: 'SC-10' });
  });
  it('does not let a second handheld take over a running audit', () => {
    expect(taskAction(one({ audits: [audit('1', TODAY, 'in_progress', { session_on_other_device: true, session_is_mine: true })] }))).toEqual({ blocked: 'You started this audit on another handheld. Finish it there.' });
    expect(taskAction(one({ audits: [audit('1', TODAY, 'in_progress', { session_on_other_device: true, session_is_mine: false })] }))).toMatchObject({ blocked: expect.stringMatching(/Someone else/) });
    expect(taskAction(one({ audits: [audit('1', TODAY, 'on_hold')] }))).toEqual({ blocked: 'The report is not on this handheld.' });
  });
  it('opens the right place for the other four types', () => {
    expect(taskAction(one({ tagging: [{ id: 'j', status: 'open', target_count: 2, done_count: 0, skipped_count: 0, due_date: TODAY }] }))).toMatchObject({ label: 'Start tagging', route: 'TA-02', params: { jobId: 'j' }, scanner: true });
    expect(taskAction(one({ tagging: [{ id: 'j', status: 'in_progress', target_count: 2, done_count: 1, skipped_count: 0, due_date: TODAY, localRunId: 'RUN-9' }] }))).toMatchObject({ label: 'Continue tagging', route: 'SC-04', params: { runId: 'RUN-9' }, scanner: true });
    expect(taskAction(one({ tagging: [{ id: 'j', status: 'completed', target_count: 2, done_count: 2, skipped_count: 0, due_date: TODAY }] }))).toBeNull();
    const tr = (status: string, from: string) => one({ transfers: [{ id: 't', transfer_code: 'TR-1', status, from_branch_id: from, to_branch_id: from === 'B1' ? 'B2' : 'B1', item_count: 1 }] });
    expect(taskAction(tr('approved', 'B1'))).toMatchObject({ label: 'Scan out', route: 'TR-02' });
    expect(taskAction(tr('dispatched', 'B1'))).toBeNull();
    expect(taskAction(tr('in_transit', 'B2'))).toMatchObject({ label: 'Scan in', route: 'TR-03' });
    expect(taskAction(tr('received', 'B2'))).toBeNull();
    expect(taskAction(one({ checkouts: [{ id: 'c', asset_id: 'A1', asset_name: 'X', due_at: null }] }))).toEqual({ label: 'Check in', route: 'CO-02', params: { assetId: 'A1' }, scanner: false });
    expect(taskAction(one({ missing: { total: 3, places: [{ locationId: 'L1', name: 'Store', count: 3, oldest: null, fromWatchlist: false }] } }))).toMatchObject({ route: 'SC-08', params: { locationId: 'L1' } });
    expect(taskAction(one({ missing: { total: 3, places: [{ locationId: 'L1', name: 'A', count: 1, oldest: null, fromWatchlist: false }, { locationId: 'L2', name: 'B', count: 2, oldest: null, fromWatchlist: false }] } }))).toMatchObject({ params: {} });
  });
});

describe('barcode and QR labels (A-03)', () => {
  it('accepts the asset own barcode or code, in any case, and a link ending in the code', () => {
    const a = { asset_code: 'AST-000441', barcode_value: '8901234567' };
    expect(codeMatches(' 8901234567 ', a)).toBe(true);
    expect(codeMatches('ast-000441', a)).toBe(true);
    expect(codeMatches('https://x.example/a/AST-000441', a)).toBe(true);
    expect(codeMatches('AST-000442', a)).toBe(false);
    expect(codeMatches('', a)).toBe(false);
    expect(codeMatches('ANY', { asset_code: null, barcode_value: null })).toBe(false);
    expect(codeMatches('/', { asset_code: '', barcode_value: null })).toBe(false);
  });
});

describe('remembered choices (question 7)', () => {
  it('keeps List or Calendar, the tab and grouping per person, and falls back safely', async () => {
    const db = memoryDb();
    expect(await readTaskPrefs(db, 'sara')).toEqual({ mode: 'list', tab: 'today', grouped: false });
    await saveTaskPrefs(db, 'sara', { mode: 'calendar', tab: 'overdue', grouped: true });
    expect(await readTaskPrefs(db, 'sara')).toEqual({ mode: 'calendar', tab: 'overdue', grouped: true });
    expect(await readTaskPrefs(db, 'omar')).toEqual({ mode: 'list', tab: 'today', grouped: false });
    await db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('tasks.prefs.bad', '{not json')");
    expect(await readTaskPrefs(db, 'bad')).toEqual({ mode: 'list', tab: 'today', grouped: false });
    await db.run(`INSERT OR REPLACE INTO meta (key, value) VALUES ('tasks.prefs.odd', '{"mode":"grid","tab":"later"}')`);
    expect(await readTaskPrefs(db, 'odd')).toEqual({ mode: 'list', tab: 'today', grouped: false });
  });
});

describe('size', () => {
  it('builds and splits 500 tasks of every type quickly, and the counts always equal the rows', () => {
    const days = ['2026-12-01', '2026-12-06', TODAY, '2026-12-08', '2026-12-20', null];
    const audits = Array.from({ length: 300 }, (_, i) => audit(`a${i}`, days[i % 6] ?? '', ['not_started', 'in_progress', 'to_review', 're_audit', 'approved'][i % 5]!));
    const tagging = Array.from({ length: 100 }, (_, i) => ({ id: `j${i}`, status: i % 3 ? 'open' : 'completed', target_count: 5, done_count: i % 3 ? 0 : 5, skipped_count: 0, due_date: days[i % 6] }));
    const checkouts = Array.from({ length: 100 }, (_, i) => ({ id: `c${i}`, asset_id: `A${i}`, asset_name: `A${i}`, due_at: i % 2 ? '2026-12-03T10:00:00Z' : '2026-12-09T10:00:00Z' }));
    const t0 = performance.now();
    const rows = buildTasks(base({ audits, tagging, checkouts }));
    let total = 0;
    for (const f of ['all', 'audit', 'tagging', 'return'] as const) {
      for (const tab of ['today', 'upcoming', 'overdue', 'done'] as const) {
        const v = view(rows, TODAY, tab, f);
        expect(v.counts[tab]).toBe(v.rows.length);
        if (f === 'all') total += v.rows.length;
      }
    }
    monthGrid(2026, 12, rows, TODAY);
    expect(total).toBe(rows.length);
    expect(rows).toHaveLength(500);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
