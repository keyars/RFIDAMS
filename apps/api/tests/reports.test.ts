import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';
import { pool } from '../src/db.js';
import { storedPath } from '../src/lib/files.js';
import { cleanUpExports, drainExportQueue } from '../src/reports/exports.js';
import { nextRunDate, runDueSchedules } from '../src/reports/schedules.js';
import { REPORTS } from '../src/reports/registry.js';
import { DEV_ACCOUNTS } from '../src/seed-dev-auth.js';
import { operationsContext, type OperationsContext, type TestSite } from './operations-helpers.js';

/** Runs against the live dev database. Everything it creates is removed again. */
describe('RFIDAMS Reports', () => {
  let t: OperationsContext;
  let dxb: TestSite;
  let omarId: string;
  const startedAt = new Date();
  const savedIds: string[] = [];

  beforeAll(async () => {
    process.env.REPORT_EXPORTS_PER_MINUTE = '10000';
    t = await operationsContext();
    dxb = await t.site('DXB');
    await t.taggedAsset(dxb, { name: '=HYPERLINK("x") Ünïcode عربى' });
    omarId = (await pool.query<{ id: string }>(`SELECT id FROM app.users WHERE email = $1`, [DEV_ACCOUNTS[1].email])).rows[0].id;
  }, 90_000);

  afterAll(async () => {
    const files = (await pool.query<{ id: string; object_key: string }>(`SELECT f.id, f.object_key FROM app.exports e JOIN app.files f ON f.id = e.file_id WHERE e.scope_snapshot IS NOT NULL AND e.created_at >= $1`, [startedAt])).rows;
    await pool.query(`DELETE FROM app.exports WHERE scope_snapshot IS NOT NULL AND created_at >= $1`, [startedAt]);
    await pool.query(`DELETE FROM app.files WHERE id = ANY($1::uuid[])`, [files.map((f) => f.id)]);
    for (const f of files) await import('node:fs/promises').then((fs) => fs.rm(storedPath(f.object_key), { force: true }));
    await pool.query(`DELETE FROM app.report_schedules WHERE saved_report_id = ANY($1::uuid[])`, [savedIds]);
    await pool.query(`DELETE FROM app.saved_reports WHERE id = ANY($1::uuid[])`, [savedIds]);
    await pool.query(`DELETE FROM app.notifications WHERE event_key = 'report.ready' AND created_at >= $1`, [startedAt]);
    await t.close();
  }, 60_000);

  const ok = async (url: string, cookie?: string) => {
    const r = await t.get(url, cookie);
    expect(r.statusCode, `${url} ${r.body.slice(0, 300)}`).toBe(200);
    return r.json();
  };
  const del = (url: string, cookie = t.sara) => t.app.inject({ method: 'DELETE', url, headers: { cookie } });
  const one = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0];

  /** Requests an export, waits for the queue if needed, and returns the downloaded bytes. */
  async function exportFile(key: string, format: 'csv' | 'xlsx' | 'pdf', filters: Record<string, string> = {}, cookie = t.sara, extra: Record<string, unknown> = {}) {
    const r = await t.post(`/api/reports/${key}/export`, { format, filters, ...extra }, cookie);
    expect([201, 202], `${key} ${format} ${r.body}`).toContain(r.statusCode);
    const { id, status } = r.json();
    if (status === 'queued') await drainExportQueue();
    const row = async () => (await ok('/api/reports/exports', cookie)).exports.find((e: { id: string }) => e.id === id);
    let mine = await row();
    // A running app server shares the queue and may have claimed this job first
    for (let i = 0; i < 240 && (mine.status === 'queued' || mine.status === 'running'); i++) {
      await new Promise((r) => setTimeout(r, 250));
      if (mine.status === 'queued') await drainExportQueue();
      mine = await row();
    }
    expect(mine.status, `${key} ${format}: ${mine.error}`).toBe('completed');
    const link = await t.post(`/api/reports/exports/${id}/link`, {}, cookie);
    expect(link.statusCode, link.body).toBe(200);
    const file = await t.get(link.json().url, cookie);
    expect(file.statusCode).toBe(200);
    return { id: id as string, url: link.json().url as string, body: file.rawPayload, rows: mine.rows as number, queued: status === 'queued' };
  }

  async function workbook(body: Buffer) {
    const book = new ExcelJS.Workbook();
    const stream = new PassThrough();
    stream.end(body);
    await book.xlsx.read(stream);
    return book;
  }

  it('lists the reports each role may open', async () => {
    const keys = async (cookie: string) => (await ok('/api/reports', cookie)).groups.flatMap((g: any) => g.reports.map((r: any) => r.key));
    const sara = await keys(t.sara);
    expect(sara).toHaveLength(28);
    expect(new Set(sara)).toEqual(new Set(REPORTS.keys()));
    const omar = await keys(t.omar);
    expect(omar).toHaveLength(25);
    expect(omar).not.toContain('depreciation_schedule');
    const leena = await keys(t.leena);
    expect(leena).toContain('book_value_by_gl');
    expect(leena).not.toContain('tagging_progress');
    expect(leena).not.toContain('handheld_usage');

    expect((await t.app.inject({ method: 'GET', url: '/api/reports' })).statusCode).toBe(401);
    expect((await t.get('/api/reports/depreciation_schedule/summary', t.omar)).statusCode).toBe(403);
    expect((await t.get('/api/reports/tagging_progress/rows', t.leena)).statusCode).toBe(403);
    expect((await t.get('/api/reports/no_such_report/summary')).statusCode).toBe(404);
  });

  it('runs every report, with rows that match its columns and pages that do not overlap', async () => {
    for (const [key, report] of REPORTS) {
      const def = await ok(`/api/reports/${key}`);
      if (report.detail) {
        const { options } = await ok(`/api/reports/${key}/subjects?q=`);
        expect(options.length, key).toBeGreaterThan(0);
        const d = await ok(`/api/reports/${key}/detail?subject=${options[0].value}`);
        expect(d.title, key).toBeTruthy();
        for (const s of d.sections) for (const row of s.rows.slice(0, 3)) for (const c of s.columns) expect(row, `${key} ${c.key}`).toHaveProperty(c.key);
        expect((await t.get(`/api/reports/${key}/detail?subject=${randomUUID()}`)).statusCode).toBe(404);
        continue;
      }
      const s = await ok(`/api/reports/${key}/summary?refresh=1`);
      expect(s.kpis?.length || s.tables?.length, key).toBeTruthy();
      for (const table of s.tables ?? []) for (const row of table.rows.slice(0, 3)) for (const c of table.columns) expect(row, `${key} ${c.key}`).toHaveProperty(c.key);
      for (const chart of s.charts ?? []) for (const row of chart.data.slice(0, 3)) for (const series of chart.series) expect(row, `${key} chart ${series.key}`).toHaveProperty(series.key);
      if (!def.columns) continue;
      const first = await ok(`/api/reports/${key}/rows`);
      for (const row of first.rows.slice(0, 3)) for (const c of def.columns) expect(row, `${key} ${c.key}`).toHaveProperty(c.key);
      if (s.total <= 100) expect(first.rows.length, key).toBe(s.total);
      for (const c of def.columns.filter((c: any) => c.sortable !== false)) {
        for (const dir of ['asc', 'desc']) {
          const a = await ok(`/api/reports/${key}/rows?sort=${c.key}&dir=${dir}`);
          if (!a.next) continue;
          const b = await ok(`/api/reports/${key}/rows?sort=${c.key}&dir=${dir}&after=${a.next}`);
          const seen = new Set(a.rows.map((r: any) => r.rid));
          expect(b.rows.filter((r: any) => seen.has(r.rid)), `${key} ${c.key} ${dir}`).toEqual([]);
        }
      }
    }
  }, 600_000);

  it('agrees with direct counts of the same data', async () => {
    const live = `a.is_active AND a.status <> 'disposed'`;
    const total = async (key: string, query = '') => (await ok(`/api/reports/${key}/summary?refresh=1${query}`)).total;
    expect(await total('asset_register')).toBe((await one(`SELECT count(*)::int n FROM app.assets a WHERE ${live}`)).n);
    expect(await total('untagged_assets')).toBe((await one(`SELECT count(*)::int n FROM app.assets a WHERE ${live} AND tag_state NOT IN ('tagged','verified')`)).n);
    expect(await total('missing_assets_aging')).toBe((await one(`SELECT count(*)::int n FROM app.missing_cases WHERE status IN ('missing','watching','write_off_requested')`)).n);
    expect(await total('checkouts_overdue')).toBe((await one(`SELECT count(*)::int n FROM app.checkouts WHERE checked_in_at IS NULL AND status <> 'lost'`)).n);

    const gl = await ok('/api/reports/book_value_by_gl/summary?refresh=1');
    const book = (await one(`SELECT sum(book_value)::float8 v FROM app.assets a WHERE ${live}`)).v;
    expect(gl.tables[0].total.book_value).toBeCloseTo(book, 0);

    // The age chart adds up to the list beneath it
    const aging = await ok('/api/reports/missing_assets_aging/summary?refresh=1');
    expect(aging.tables[0].total.assets).toBe(aging.total);

    const branches = await ok('/api/reports/tagging_progress/summary?refresh=1');
    expect(branches.tables[0].total.assets).toBe(await total('asset_register'));

    // Each month closes at opening + additions - depreciation
    const dep = await ok('/api/reports/depreciation_schedule/summary?refresh=1');
    for (const m of dep.tables[0].rows) expect(m.closing).toBeCloseTo(m.opening + m.additions - m.depreciation, 0);
  }, 60_000);

  it('splits tagging into tagged and not tagged, and locations apart from branches', async () => {
    const tagging = (await ok('/api/reports/tagging_progress/summary?refresh=1')).tables[0].total;
    expect(tagging.tagged + tagging.not_tagged).toBe(tagging.assets);
    expect(tagging.printed + tagging.no_label).toBe(tagging.not_tagged);
    expect(tagging.not_tagged).toBe((await ok('/api/reports/untagged_assets/summary?refresh=1')).total);

    const places = (await ok(`/api/reports/assets_by_location/summary?refresh=1&branch=${dxb.branchId}`)).tables[0];
    expect(places.title).toBe('By location');
    expect(places.columns.map((c: { key: string }) => c.key)).toEqual(expect.arrayContaining(['location', 'branch']));
    expect(places.rows.length).toBeGreaterThan(1);
    expect(new Set(places.rows.map((r: { branch: string }) => r.branch)).size).toBe(1);
    const byBranch = (await ok('/api/reports/assets_by_location/summary?refresh=1&level=branch')).tables[0];
    expect(byBranch.title).toBe('By branch');
    expect(byBranch.columns.map((c: { key: string }) => c.key)).not.toContain('location');
  }, 60_000);

  it('narrows Missing, Operations, audit plans and the sidebar to the picked branch', async () => {
    const b = dxb.branchId;
    const live = `a.is_active AND a.branch_id = $1`;
    const missing = await ok(`/api/missing/summary?branchId=${b}`);
    const open = (await one(`SELECT count(*)::int n FROM app.missing_cases m JOIN app.assets a ON a.id = m.asset_id WHERE m.status IN ('missing','watching','write_off_requested') AND a.branch_id = $1`, [b])).n;
    expect(missing.tabs.workbench).toBe(open);
    expect(missing.byBranch.every((r: { id: string }) => r.id === b)).toBe(true);
    expect((await ok(`/api/shell/stats?branch=${b}`)).missingCount).toBe(open);
    expect(missing.tabs.writeOffs).toBe((await ok(`/api/missing/writeoffs?branchId=${b}`)).items.length);

    const counts = (await ok(`/api/operations/summary?branchId=${b}`)).counts;
    const out = (await one(`SELECT count(*)::int n FROM app.checkouts c JOIN app.assets a ON a.id = c.asset_id WHERE c.checked_in_at IS NULL AND c.status <> 'lost' AND a.branch_id = $1`, [b])).n;
    expect(counts.checkouts).toBe(out);
    expect((await ok(`/api/operations/checkouts?branchId=${b}`)).kpis.checkedOut).toBe((await one(`SELECT count(*)::int n FROM app.checkouts c JOIN app.assets a ON a.id = c.asset_id AND ${live} WHERE c.checked_in_at IS NULL AND c.status = 'checked_out'`, [b])).n);
    expect((await ok(`/api/operations/maintenance?branchId=${b}`)).kpis.away).toBe((await one(`SELECT count(*)::int n FROM app.maintenance_logs m JOIN app.assets a ON a.id = m.asset_id AND ${live} WHERE m.state = 'open'`, [b])).n);

    const all = (await ok('/api/audits/plans')).items.length;
    expect((await ok(`/api/audits/plans?branch=${b}`)).items.length).toBeLessThanOrEqual(all);
    const board = await ok(`/api/audits/board?branch=${b}`);
    expect(board.branches.every((r: { branchId: string }) => r.branchId === b)).toBe(true);

    // Asking for a branch outside your own shows nothing, never someone else's rows
    const other = (await one(`SELECT id FROM app.branches WHERE code = 'FJR'`)).id;
    const omar = (await ok(`/api/operations/summary?branchId=${other}`, t.omar)).counts;
    expect([omar.checkouts, omar.maintenance, omar.disposals]).toEqual([0, 0, 0]);
  }, 60_000);

  it('shows the same figures on the Dashboard, Assets, Locations, Masters and Reports', async () => {
    const count = (s: string) => Number(s.replace(/,/g, ''));
    for (const branch of ['', dxb.branchId]) {
      const q = branch ? `&branch=${branch}` : '';
      const dashboard = await ok(`/api/dashboard?branch=${branch || 'all'}`);
      const assets = await ok(`/api/assets?pageSize=1${q}`);
      const register = (await ok(`/api/reports/asset_register/summary?refresh=1${q}`)).total;
      const untagged = (await ok(`/api/reports/untagged_assets/summary?refresh=1${q}`)).total;

      expect(count(dashboard.kpis[0].value)).toBe(register);
      expect(assets.counts.all).toBe(register);
      expect(assets.total).toBe(register);
      expect(assets.counts.untagged).toBe(untagged);
      expect((await ok(`/api/assets?view=untagged&pageSize=1${q}`)).total).toBe(untagged);

      // The four donut slices add up to the register; the last two are what is not tagged
      const slices = dashboard.tagSegments.map((x: { display: string }) => count(x.display));
      expect(slices.reduce((a: number, b: number) => a + b, 0)).toBe(register);
      expect(slices[2] + slices[3]).toBe(untagged);
      expect((await ok(`/api/assets?tagState=not_tagged,voided&pageSize=1${q}`)).total).toBe(slices[3]);
      expect(dashboard.categories.reduce((n: number, c: { count: number }) => n + c.count, 0)).toBe(register);
    }

    // A disposed asset is still on record: by status filter and by its code
    const gone = await one(`SELECT asset_code FROM app.assets WHERE is_active AND status = 'disposed' LIMIT 1`);
    const disposed = (await one(`SELECT count(*)::int n FROM app.assets WHERE is_active AND status = 'disposed'`)).n;
    const filtered = await ok('/api/assets?status=disposed&pageSize=1');
    expect(filtered.total).toBe(disposed);
    expect(filtered.facets.statuses.find((x: { value: string }) => x.value === 'disposed').count).toBe(disposed);
    expect((await ok(`/api/assets?q=${gone.asset_code}`)).total).toBe(1);
  }, 120_000);

  it('keeps a branch user inside their branches', async () => {
    const lookups = (await ok('/api/assets/lookups')) as any;
    const other = lookups.branches.find((b: any) => b.code === 'AUH').id;
    for (const key of ['asset_register', 'untagged_assets', 'checkouts_overdue', 'maintenance_due', 'missing_assets_aging', 'warranty_expiry']) {
      const { rows } = await ok(`/api/reports/${key}/rows`, t.omar);
      expect(rows.filter((r: any) => r.branch !== 'Dubai HQ'), key).toEqual([]);
      expect((await t.get(`/api/reports/${key}/rows?branch=${other}`, t.omar)).statusCode, key).toBe(403);
      expect((await t.get(`/api/reports/${key}/summary?branch=${other}`, t.omar)).statusCode, key).toBe(403);
    }
    for (const row of (await ok('/api/reports/tagging_progress/summary?refresh=1', t.omar)).tables[0].rows) expect(row.branch).toBe('Dubai HQ');
    expect((await t.post('/api/reports/asset_register/export', { format: 'csv', filters: { branch: other } }, t.omar)).statusCode).toBe(403);

    const mine = (await ok('/api/reports/asset_register/summary?refresh=1', t.omar)).total;
    const all = (await ok('/api/reports/asset_register/summary?refresh=1')).total;
    expect(mine).toBeLessThan(all);

    // A record in another branch looks like it does not exist
    const foreign = (await one(`SELECT id FROM app.assets WHERE branch_id = $1 AND is_active LIMIT 1`, [other])).id;
    expect((await t.get(`/api/reports/asset_history/detail?subject=${foreign}`, t.omar)).statusCode).toBe(404);
  }, 60_000);

  it('never sends money to someone without financial access', async () => {
    const moneyKeys = /"(cost|book_value|value|missing_value|sale_value|accumulated|added_cost|disposed_value|gain)":/;
    for (const [key, report] of REPORTS) {
      if (['depreciation_schedule', 'book_value_by_gl', 'additions_disposals'].includes(key)) continue;
      const url = `/api/reports/${key}`;
      if (report.detail) {
        const { options } = await ok(`${url}/subjects?q=`, t.omar);
        if (!options.length) continue;
        const d = await ok(`${url}/detail?subject=${options[0].value}`, t.omar);
        expect(JSON.stringify(d.sections.map((x: any) => [x.columns, x.rows, x.total])), key).not.toMatch(moneyKeys);
        expect(d.facts.filter((f: any) => f.money || f.type === 'money' || /cost|value/i.test(f.label)), key).toEqual([]);
        continue;
      }
      const def = await ok(url, t.omar);
      expect(def.columns?.some((c: any) => c.money) ?? false, key).toBe(false);
      const s = await ok(`${url}/summary?refresh=1`, t.omar);
      // Tiles all have a `value` field, so rows and chart data are checked apart from them
      const data = [(s.tables ?? []).map((x: any) => [x.rows, x.total]), (s.charts ?? []).map((x: any) => x.data)];
      expect(JSON.stringify(data), key).not.toMatch(moneyKeys);
      expect((s.kpis ?? []).filter((k: any) => k.money || k.type === 'money'), key).toEqual([]);
      expect(JSON.stringify(s), key).not.toContain('"type":"money"');
      if (def.columns) expect(JSON.stringify((await ok(`${url}/rows`, t.omar)).rows), key).not.toMatch(moneyKeys);
    }
    expect((await t.get('/api/reports/asset_register/rows?sort=cost', t.omar)).statusCode).toBe(400);
    expect((await t.get('/api/reports/missing_assets_aging/summary?minValue=5000', t.omar)).statusCode).toBe(403);

    const csv = (await exportFile('asset_register', 'csv', { location: dxb.roomId }, t.omar)).body.toString('utf8');
    expect(csv.split('\r\n')[0]).not.toMatch(/Cost|Book value/);
    const sara = (await exportFile('asset_register', 'csv', { location: dxb.roomId })).body.toString('utf8');
    expect(sara.split('\r\n')[0]).toContain('Cost (AED)');
  }, 120_000);

  it('rejects bad input', async () => {
    for (const url of [
      '/api/reports/asset_register/rows?category=1%27%20OR%201=1',
      '/api/reports/asset_register/rows?status=nope',
      '/api/reports/asset_register/rows?sort=name%3BDROP',
      '/api/reports/asset_register/rows?after=garbage',
      '/api/reports/recovered_assets/summary?period=forever',
      '/api/reports/recovered_assets/summary?period=custom&from=2026-02-31&to=2026-03-01',
      '/api/reports/recovered_assets/summary?branch=abc',
    ]) {
      expect((await t.get(url)).statusCode, url).toBe(400);
    }
    expect((await t.get(`/api/reports/asset_history/subjects?q=%25%27%3B--`)).statusCode).toBe(200);
    expect((await t.post('/api/reports/asset_register/export', { format: 'zip' })).statusCode).toBe(400);
  });

  it('exports every report as CSV, Excel and PDF', async () => {
    for (const [key, report] of REPORTS) {
      let filters: Record<string, string> = {};
      if (report.detail) filters = { subject: (await ok(`/api/reports/${key}/subjects?q=`)).options[0].value };
      for (const format of ['csv', 'xlsx', 'pdf'] as const) {
        const started = Date.now();
        const file = await exportFile(key, format, filters);
        const took = Date.now() - started;
        if (file.queued) console.log(`background ${key} ${format}: ${file.rows} rows, ${(took / 1000).toFixed(1)} s, ${Math.round(file.body.length / 1024)} KB`);
        expect(took, `${key} ${format}`).toBeLessThan(format === 'xlsx' ? 90_000 : 45_000);
        if (format === 'pdf') expect(file.body.subarray(0, 5).toString()).toBe('%PDF-');
        else if (format === 'xlsx') {
          const book = await workbook(file.body);
          expect(book.getWorksheet('About'), `${key} xlsx`).toBeTruthy();
        } else expect(file.body.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
      }
    }
  }, 900_000);

  it('keeps formulas as text and puts the same rows in every format', async () => {
    const filters = { location: dxb.roomId };
    const screen = (await ok(`/api/reports/asset_register/rows?location=${dxb.roomId}`)).rows;
    const csv = (await exportFile('asset_register', 'csv', filters)).body.toString('utf8').trim().split('\r\n');
    expect(csv).toHaveLength(screen.length + 1);
    expect(csv.join('\n')).toContain(`"'=HYPERLINK(""x"") Ünïcode عربى"`);

    const sheet = (await workbook((await exportFile('asset_register', 'xlsx', filters)).body)).getWorksheet('Assets')!;
    expect(sheet.rowCount).toBe(screen.length + 1);
    const names = sheet.getColumn(2).values as unknown[];
    expect(names).toContain('=HYPERLINK("x") Ünïcode عربى');
    sheet.eachRow((row) => row.eachCell((cell) => expect(cell.formula).toBeFalsy()));

    const print = await ok(`/api/reports/asset_register/print?location=${dxb.roomId}`);
    expect(print.list.rows).toHaveLength(screen.length);
    const big = await ok('/api/reports/asset_register/print');
    expect(big.list.rows).toHaveLength(2000);
    expect(big.list.more).toBe(true);
  }, 90_000);

  it('gives each download link once, to its owner, for as long as access lasts', async () => {
    const filters = { location: dxb.roomId };
    const mine = await exportFile('asset_register', 'csv', filters, t.omar);
    // Used already
    expect((await t.get(mine.url, t.omar)).statusCode).toBe(410);
    const link = async () => (await t.post(`/api/reports/exports/${mine.id}/link`, {}, t.omar)).json().url as string;
    // Another user: neither the export nor the link
    expect((await t.post(`/api/reports/exports/${mine.id}/link`, {})).statusCode).toBe(404);
    expect((await t.get(await link())).statusCode).toBe(404);
    expect((await del(`/api/reports/exports/${mine.id}`)).statusCode).toBe(404);
    expect((await ok('/api/reports/exports')).exports.map((e: any) => e.id)).not.toContain(mine.id);
    // Expired link
    const old = await link();
    await pool.query(`UPDATE app.export_downloads SET expires_at = now() - interval '1 second' WHERE export_id = $1 AND downloaded_at IS NULL`, [mine.id]);
    expect((await t.get(old, t.omar)).statusCode).toBe(410);
    // The file holds a branch the user no longer has
    const pending = await link();
    const auh = (await one(`SELECT id FROM app.branches WHERE code = 'AUH'`)).id;
    const snapshot = (await one(`SELECT scope_snapshot s FROM app.exports WHERE id = $1`, [mine.id])).s;
    await pool.query(`UPDATE app.exports SET scope_snapshot = $2 WHERE id = $1`, [mine.id, JSON.stringify({ ...snapshot, branchIds: [auh] })]);
    expect((await t.get(pending, t.omar)).statusCode).toBe(403);
    expect((await t.post(`/api/reports/exports/${mine.id}/link`, {}, t.omar)).statusCode).toBe(403);
    // Money the user may not see
    await pool.query(`UPDATE app.exports SET scope_snapshot = $2 WHERE id = $1`, [mine.id, JSON.stringify({ ...snapshot, money: true })]);
    expect((await t.post(`/api/reports/exports/${mine.id}/link`, {}, t.omar)).statusCode).toBe(403);

    const log = await one(`SELECT count(*)::int n FROM app.activity_log WHERE module = 'reports' AND action = 'report.downloaded' AND entity_id = $1`, [mine.id]);
    expect(log.n).toBe(1);
  }, 60_000);

  it('expires old files, retries failed ones and lets the owner delete', async () => {
    const file = await exportFile('asset_register', 'csv', { location: dxb.roomId });
    const key = (await one(`SELECT f.object_key k FROM app.exports e JOIN app.files f ON f.id = e.file_id WHERE e.id = $1`, [file.id])).k;
    expect(existsSync(storedPath(key))).toBe(true);
    await pool.query(`UPDATE app.exports SET expires_at = now() - interval '1 second' WHERE id = $1`, [file.id]);
    expect((await t.post(`/api/reports/exports/${file.id}/link`, {})).statusCode).toBe(410);
    await cleanUpExports();
    expect((await one(`SELECT status, file_id FROM app.exports WHERE id = $1`, [file.id]))).toEqual({ status: 'expired', file_id: null });
    expect(existsSync(storedPath(key))).toBe(false);

    expect((await t.post(`/api/reports/exports/${file.id}/retry`, {})).statusCode).toBe(409);
    await pool.query(`UPDATE app.exports SET status = 'failed', expires_at = now() + interval '1 day' WHERE id = $1`, [file.id]);
    expect((await t.post(`/api/reports/exports/${file.id}/retry`, {})).statusCode).toBe(200);
    await drainExportQueue();
    expect((await one(`SELECT status FROM app.exports WHERE id = $1`, [file.id])).status).toBe('completed');
    expect((await del(`/api/reports/exports/${file.id}`)).statusCode).toBe(200);
    expect((await t.post(`/api/reports/exports/${file.id}/link`, {})).statusCode).toBe(404);
  }, 60_000);

  it('limits how many exports one person can stack up', async () => {
    process.env.REPORT_EXPORTS_PER_MINUTE = '1';
    try {
      const r = await t.post('/api/reports/asset_register/export', { format: 'csv', filters: { location: dxb.roomId } });
      expect(r.statusCode).toBe(429);
    } finally {
      process.env.REPORT_EXPORTS_PER_MINUTE = '10000';
    }
  });

  it('works out the next run date', () => {
    expect(nextRunDate('daily', null, '07:00', '2026-12-05', '06:00')).toBe('2026-12-05');
    expect(nextRunDate('daily', null, '07:00', '2026-12-05', '07:00')).toBe('2026-12-06');
    // 5 Dec 2026 is a Saturday
    expect(nextRunDate('weekly', 1, '07:00', '2026-12-05', '09:00')).toBe('2026-12-07');
    // 1 Aug 2027 is a Sunday, so the first working day is the 2nd
    expect(nextRunDate('monthly', null, '07:00', '2027-07-15', '09:00')).toBe('2027-08-02');
    expect(nextRunDate('monthly', null, '07:00', '2026-12-31', '09:00')).toBe('2027-01-01');
    expect(nextRunDate('quarterly', null, '07:00', '2026-12-05', '09:00')).toBe('2027-01-01');
  });

  it('saves views and sends each recipient their own branches', async () => {
    const create = await t.post('/api/reports/saved', { name: `Test view ${randomUUID().slice(0, 6)}`, reportKey: 'tagging_progress', filters: {} });
    expect(create.statusCode, create.body).toBe(201);
    const id = create.json().id as string;
    savedIds.push(id);

    // Private until shared; only the owner may change it
    const listed = async (cookie: string) => (await ok('/api/reports/saved', cookie)).saved.find((s: any) => s.id === id);
    expect(await listed(t.omar)).toBeUndefined();
    expect((await t.app.inject({ method: 'PATCH', url: `/api/reports/saved/${id}`, headers: { cookie: t.omar }, payload: { name: 'x' } })).statusCode).toBe(404);
    expect((await del(`/api/reports/saved/${id}`, t.omar)).statusCode).toBe(404);
    const omarRole = (await one(`SELECT role_id r FROM app.users WHERE id = $1`, [omarId])).r;
    expect((await t.app.inject({ method: 'PATCH', url: `/api/reports/saved/${id}`, headers: { cookie: t.sara }, payload: { sharedRoleIds: [omarRole] } })).statusCode).toBe(200);
    expect(await listed(t.omar)).toMatchObject({ mine: false, sentTo: null });

    const schedule = { frequency: 'daily', time: '07:00', format: 'csv', period: 'saved' };
    expect((await t.put(`/api/reports/saved/${id}/schedule`, schedule)).statusCode).toBe(400);
    expect((await t.put(`/api/reports/saved/${id}/schedule`, { ...schedule, userIds: [randomUUID()] })).statusCode).toBe(400);
    expect((await t.put(`/api/reports/saved/${id}/schedule`, { ...schedule, userIds: [omarId] }, t.omar)).statusCode).toBe(404);
    const leenaId = (await one(`SELECT id FROM app.users WHERE email = $1`, [DEV_ACCOUNTS[2].email])).id;
    const saved = await t.put(`/api/reports/saved/${id}/schedule`, { ...schedule, userIds: [omarId, leenaId] });
    expect(saved.statusCode, saved.body).toBe(200);

    await pool.query(`UPDATE app.report_schedules SET next_run_at = now() - interval '1 minute' WHERE saved_report_id = $1`, [id]);
    expect(await runDueSchedules()).toBe(1);
    await drainExportQueue();
    // Omar receives only Dubai; Leena has no tagging access, so nothing was built for her
    const sent = (await pool.query(`SELECT requested_by, status, id, scope_snapshot FROM app.exports WHERE saved_report_id = $1`, [id])).rows;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ requested_by: omarId, status: 'completed' });
    expect(sent[0].scope_snapshot.scopeAll).toBe(false);
    const link = (await t.post(`/api/reports/exports/${sent[0].id}/link`, {}, t.omar)).json().url;
    const csv = (await t.get(link, t.omar)).rawPayload.toString('utf8');
    expect(csv).toContain('Dubai HQ');
    expect(csv).not.toContain('Abu Dhabi');
    expect((await one(`SELECT count(*)::int n FROM app.notifications WHERE user_id = $1 AND payload->>'exportId' = $2`, [omarId, sent[0].id])).n).toBe(1);

    const after = await listed(t.sara);
    expect(after.lastError).toContain('do not have access');
    expect(after.lastSentAt).toBeTruthy();
    expect(new Date(after.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    // Already sent: a second pass does nothing
    expect(await runDueSchedules()).toBe(0);

    expect((await del(`/api/reports/saved/${id}/schedule`)).statusCode).toBe(200);
    expect((await del(`/api/reports/saved/${id}`)).statusCode).toBe(200);
    expect(await listed(t.sara)).toBeUndefined();
  }, 60_000);

  it('answers branch users within the same time limits', async () => {
    const slow: string[] = [];
    for (const [key, report] of REPORTS) {
      if (report.detail) continue;
      const def = await t.get(`/api/reports/${key}`, t.omar);
      if (def.statusCode === 403) continue;
      for (const [url, limit] of [[`/api/reports/${key}/summary?refresh=1`, 1500], [def.json().columns ? `/api/reports/${key}/rows` : '', 1000]] as const) {
        if (!url) continue;
        const start = Date.now();
        await ok(url, t.omar);
        const ms = Date.now() - start;
        if (ms > limit / 2) console.log(`branch user ${ms} ms ${url}`);
        if (ms > limit) slow.push(`${ms} ms ${url}`);
      }
    }
    expect(slow).toEqual([]);
  }, 300_000);

});
