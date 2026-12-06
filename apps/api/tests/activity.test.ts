import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pool, withTenantContext } from '../src/db.js';
import { actionLabel, logActivity, redact } from '../src/lib/activity.js';
import { runActivityChainJob } from '../src/jobs.js';
import { runChainCheck } from '../src/lib/activity-integrity.js';
import { operationsContext, type OperationsContext } from './operations-helpers.js';

/** Runs against the live dev database. The log cannot be cleaned, so the entries these tests write carry a stamp; anything done to the chain is put back exactly. */
describe('RFIDAMS Activity log API', () => {
  let t: OperationsContext;
  let dxb: string;
  const stamp = randomUUID().slice(0, 8);
  const ok = async (res: { statusCode: number; body: string; json: () => any }, status = 200) => {
    expect(res.statusCode, res.body.slice(0, 400)).toBe(status);
    return res.json();
  };
  const post = (url: string, payload?: object, cookie = t.sara) => t.app.inject({ method: 'POST', url, headers: { cookie }, payload });
  const ctx = () => ({ companyId: t.companyId, scopeAll: true });
  const write = (e: Parameters<typeof logActivity>[2]) => withTenantContext(ctx(), (c) => logActivity(c, { companyId: t.companyId, userId: t.userId, ip: '203.0.113.9' }, e));
  const ageExports = () => pool.query(`UPDATE app.exports SET created_at = now() - interval '3 hours' WHERE kind = 'activity_log' AND created_at > now() - interval '2 hours'`);
  /** Changes a row the way only a database administrator could (triggers off for this one connection), and returns how to put it back. */
  async function asAdministrator<T>(fn: (c: import('pg').PoolClient) => Promise<T>) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL session_replication_role = replica`);
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  async function waitExport(id: string, cookie = t.sara) {
    for (let i = 0; i < 60; i++) {
      const items = (await ok(await t.get('/api/activity/exports', cookie))).items;
      const e = items.find((x: any) => x.id === id);
      if (e && e.status !== 'queued' && e.status !== 'running') return e;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('Export did not finish');
  }
  beforeAll(async () => {
    t = await operationsContext();
    dxb = t.lookups.branches.find((b: { code: string }) => b.code === 'DXB').id;
    await ageExports();
  }, 90_000);

  afterAll(async () => {
    await ageExports();
    await pool.query(`DELETE FROM app.notifications WHERE event_key = 'activity_chain_broken' AND created_at >= now() - interval '1 hour'`);
    await t.close();
  }, 90_000);

  it('lets only people with the permission in, and gives a branch manager only their branches and their own entries', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/activity' })).statusCode).toBe(401);
    // Finance loses the permission for a moment: the page and the export are refused
    const finance = (await pool.query(`SELECT r.id FROM app.roles r WHERE r.name = 'Finance'`)).rows[0].id;
    const saved = (await pool.query(`DELETE FROM app.role_permissions WHERE role_id = $1 AND permission_key = 'activity.read' RETURNING *`, [finance])).rows[0];
    try {
      expect((await t.get('/api/activity', t.leena)).statusCode).toBe(403);
      expect((await t.get('/api/activity/integrity', t.leena)).statusCode).toBe(403);
    } finally {
      await pool.query(`INSERT INTO app.role_permissions (role_id, permission_key, company_id, level) VALUES ($1, 'activity.read', $2, $3) ON CONFLICT DO NOTHING`, [finance, saved.company_id, saved.level]);
    }
    await write({ category: 'data', module: 'settings', action: 'settings.data', entityType: 'settings', summary: `Company-wide change ${stamp}` });

    const sara = await ok(await t.get('/api/activity?limit=100'));
    const omar = await ok(await t.get('/api/activity?limit=100', t.omar));
    const fin = await ok(await t.get('/api/activity?limit=5', t.leena));
    expect(fin.items.length).toBeGreaterThan(0);
    expect(omar.counts.all).toBeLessThan(sara.counts.all);
    const omarId = (await pool.query(`SELECT id FROM app.users WHERE email = 'omar.haddad@company.example'`)).rows[0].id;
    for (const i of omar.items) expect(i.branch?.id === dxb || i.who.id === omarId, `${i.label} ${i.branch?.name}`).toBe(true);
    expect(omar.items.some((i: any) => i.summary.includes(stamp))).toBe(false);
    expect(sara.items.some((i: any) => i.summary.includes(stamp))).toBe(true);
    // Asking for another branch does not widen what he sees
    const other = t.lookups.branches.find((b: { id: string }) => b.id !== dxb).id;
    const asked = await ok(await t.get(`/api/activity?branch=${other}&limit=50`, t.omar));
    for (const i of asked.items) expect(i.who.id).toBe(omarId);
    expect((await t.get(`/api/activity/${sara.items.find((i: any) => i.summary.includes(stamp)).id}`, t.omar)).statusCode).toBe(404);
  }, 60_000);

  it('filters, counts and pages without repeating or skipping', async () => {
    const all = await ok(await t.get('/api/activity?limit=100'));
    expect(all.counts.all).toBeGreaterThanOrEqual(all.counts.sec);
    expect(all.counts.all).toBeGreaterThanOrEqual(all.counts.data);
    expect(all.retentionMonths).toBeGreaterThanOrEqual(12);
    const sec = await ok(await t.get('/api/activity?tab=sec&limit=100'));
    for (const i of sec.items) expect(['security', 'sign_in', 'export']).toContain(i.category);
    expect(sec.counts.all).toBe(all.counts.all); // counts do not follow the tab
    const data = await ok(await t.get('/api/activity?tab=data&limit=100'));
    for (const i of data.items) expect(['data', 'settings', 'device']).toContain(i.category);

    const mod = await ok(await t.get('/api/activity?module=settings&limit=100'));
    expect(mod.items.length).toBeGreaterThan(0);
    for (const i of mod.items) expect(i.module).toBe('settings');
    const found = await ok(await t.get(`/api/activity?q=${stamp}`));
    expect(found.items.length).toBeGreaterThanOrEqual(1);
    expect(found.items.some((i: any) => i.summary.includes(stamp))).toBe(true);
    expect((await ok(await t.get(`/api/activity?q=${stamp}zzzz`))).items).toHaveLength(0);
    const byIp = await ok(await t.get('/api/activity?q=203.0.113.9&limit=5'));
    expect(byIp.items.length).toBeGreaterThan(0);
    const by = await ok(await t.get(`/api/activity?user=${t.userId}&period=7d&limit=5`));
    for (const i of by.items) expect(i.who.id).toBe(t.userId);
    const failed = await ok(await t.get('/api/activity?failed=1&limit=50'));
    for (const i of failed.items) expect(i.action).toMatch(/failed|locked|rejected/);
    expect((await t.get('/api/activity?period=bogus')).statusCode).toBe(400);

    // Paging: new entries arrive between pages; nothing repeats and nothing is skipped
    const first = await ok(await t.get('/api/activity?limit=20'));
    await write({ category: 'data', module: 'settings', action: 'settings.data', entityType: 'settings', summary: `Arrived mid-way ${stamp}` });
    const second = await ok(await t.get(`/api/activity?limit=20&cursor=${first.nextCursor}`));
    const ids = [...first.items, ...second.items].map((i: any) => BigInt(i.id));
    expect(new Set(ids.map(String)).size).toBe(ids.length);
    for (let i = 1; i < ids.length; i++) expect(ids[i] < ids[i - 1]).toBe(true);
    expect(ids[19] - ids[20]).toBe(1n);
  });

  it('shows what changed, hides secrets, and links only to records that still exist', async () => {
    const asset = (await pool.query(`SELECT id, asset_code FROM app.assets LIMIT 1`)).rows[0];
    const ghost = randomUUID();
    await write({ category: 'data', module: 'assets', action: 'asset.update', entityType: 'asset', entityId: asset.id, summary: `Edited ${asset.asset_code} ${stamp}`, before: { name: 'Old', password: 'p1', nested: { token: 't1', passwordMinLength: 8 } }, after: { name: 'New', password: 'p2', nested: { token: 't2', passwordMinLength: 12 } } });
    await write({ category: 'data', module: 'assets', action: 'asset.update', entityType: 'asset', entityId: ghost, summary: `Edited a removed asset ${stamp}` });

    const rows = (await ok(await t.get(`/api/activity?q=${stamp}&limit=20`))).items;
    const edited = rows.find((r: any) => r.summary.startsWith('Edited AST'));
    const removed = rows.find((r: any) => r.summary.includes('removed asset'));
    expect(edited.record.link).toBe(`/assets/${asset.id}`);
    expect(removed.record.link).toBeNull();
    expect(edited.label).toBe('Asset edited');

    const d = await ok(await t.get(`/api/activity/${edited.id}`));
    const fields = Object.fromEntries(d.changes.map((c: any) => [c.field, c]));
    expect(fields['Name']).toMatchObject({ before: 'Old', after: 'New' });
    expect(fields['Password']).toBeUndefined(); // hidden on both sides, so there is nothing to show
    expect(fields['Nested › Token']).toBeUndefined(); // hidden on both sides, so no change to show
    expect(fields['Nested › Password minimum length']).toMatchObject({ before: '8', after: '12' }); // a policy name is not a secret
    expect(d.integrity.position).toBe(Number(edited.id));
    expect(d.occurredAtIso).toMatch(/Z$/);

    // Stored hidden, before the chain is made, so no secret sits in the table
    const stored = (await pool.query(`SELECT before::text AS b FROM app.activity_log WHERE seq = $1 AND company_id = $2`, [edited.id, t.companyId])).rows[0].b;
    expect(stored).not.toContain('p1');
    expect(stored).not.toContain('t1');
    expect(stored).toContain('[hidden]');
    expect(redact({ a: { Password: 'x', passwordMinLength: 8 }, list: [{ token: 'y' }] })).toEqual({ a: { Password: '[hidden]', passwordMinLength: 8 }, list: [{ token: '[hidden]' }] });
    const leaked = await pool.query(
      `SELECT count(*)::int AS n FROM app.activity_log WHERE (before::text ~* '"(password|password_hash|totp_secret|signing_secret|smtp_password|api_key|key_hash|recovery_codes)": *"(?!\\[hidden\\])' OR after::text ~* '"(password|password_hash|totp_secret|signing_secret|smtp_password|api_key|key_hash|recovery_codes)": *"(?!\\[hidden\\])') AND company_id = $1`,
      [t.companyId],
    );
    expect(leaked.rows[0].n).toBe(0);
    expect((await t.get('/api/activity/abc')).statusCode).toBe(400);
    expect((await t.get('/api/activity/999999999999')).statusCode).toBe(404);
  });

  it('cannot be edited or deleted, and every action has a plain-words name', async () => {
    await expect(withTenantContext(ctx(), (c) => c.query(`UPDATE app.activity_log SET summary = 'x' WHERE company_id = $1`, [t.companyId]))).rejects.toThrow();
    await expect(withTenantContext(ctx(), (c) => c.query(`DELETE FROM app.activity_log WHERE company_id = $1`, [t.companyId]))).rejects.toThrow();
    const actions = (await pool.query(`SELECT DISTINCT action, module FROM app.activity_log`)).rows;
    for (const a of actions) {
      const label = actionLabel(a.action, a.module);
      expect(label, a.action).not.toMatch(/[._]/);
      expect(label[0], a.action).toBe(label[0].toUpperCase());
    }
    expect(actionLabel('master.categories.create')).toBe('Category added');
  });

  it('checks the chain: green when clean, red with the entry number when one is changed or removed, and green again once put back', async () => {
    const before = await ok(await t.get('/api/activity/integrity'));
    expect(['green', 'amber', 'never']).toContain(before.state);
    expect(before.canCheck).toBe(true);
    expect((await ok(await t.get('/api/activity/integrity', t.omar))).canCheck).toBe(false);
    expect((await post('/api/activity/integrity/check', {}, t.omar)).statusCode).toBe(403);

    // Throttle first: a manual check a moment ago blocks another
    await withTenantContext(ctx(), (c) => runChainCheck(c, t.companyId, 'weekly_full', true));
    const manual = await post('/api/activity/integrity/check', {});
    if (manual.statusCode === 429) await new Promise((r) => setTimeout(r, 61_000));
    const run = manual.statusCode === 429 ? await post('/api/activity/integrity/check', {}) : manual;
    expect((await ok(run)).ok).toBe(true);
    expect((await post('/api/activity/integrity/check', {})).statusCode).toBe(429);
    const green = await ok(await t.get('/api/activity/integrity'));
    expect(green.state).toBe('green');
    expect(green.checks[0]).toMatchObject({ ok: true, kind: 'manual' });
    expect((await ok(await t.get(`/api/activity?q=${encodeURIComponent('Checked the activity log')}&limit=1`))).items[0].action).toBe('activity.integrity_checked');

    // An entry is changed behind the system's back
    const victim = (await pool.query(`SELECT seq::text AS seq, summary FROM app.activity_log WHERE company_id = $1 AND summary LIKE $2`, [t.companyId, `Arrived mid-way ${stamp}`])).rows[0]
      ?? (await pool.query(`SELECT seq::text AS seq, summary FROM app.activity_log WHERE company_id = $1 ORDER BY seq DESC LIMIT 1 OFFSET 3`, [t.companyId])).rows[0];
    await asAdministrator((c) => c.query(`UPDATE app.activity_log SET summary = 'tampered' WHERE company_id = $1 AND seq = $2`, [t.companyId, victim.seq]));
    try {
      const bad = await withTenantContext(ctx(), (c) => runChainCheck(c, t.companyId, 'manual', true));
      expect(bad).toMatchObject({ ok: false, problem: 'hash_mismatch', problemSeq: victim.seq });
      const red = await ok(await t.get('/api/activity/integrity'));
      expect(red.state).toBe('red');
      expect(red.problem).toEqual({ kind: 'hash_mismatch', event: `EV-${victim.seq}` });
      const told = (await pool.query(`SELECT count(*)::int AS n FROM app.notifications WHERE event_key = 'activity_chain_broken' AND user_id = $1 AND created_at >= now() - interval '5 minutes'`, [t.userId])).rows[0].n;
      expect(told).toBe(1);
    } finally {
      await asAdministrator((c) => c.query(`UPDATE app.activity_log SET summary = $3 WHERE company_id = $1 AND seq = $2`, [t.companyId, victim.seq, victim.summary]));
    }

    // An entry is removed
    const gone = (await pool.query(`SELECT row_to_json(a)::text AS j, seq::text AS seq FROM app.activity_log a WHERE company_id = $1 ORDER BY seq DESC LIMIT 1 OFFSET 5`, [t.companyId])).rows[0];
    await asAdministrator((c) => c.query(`DELETE FROM app.activity_log WHERE company_id = $1 AND seq = $2`, [t.companyId, gone.seq]));
    try {
      const bad = await withTenantContext(ctx(), (c) => runChainCheck(c, t.companyId, 'manual', true));
      expect(bad).toMatchObject({ ok: false, problem: 'gap', problemSeq: gone.seq });
    } finally {
      await asAdministrator((c) => c.query(`INSERT INTO app.activity_log SELECT * FROM jsonb_populate_record(NULL::app.activity_log, $1::jsonb)`, [gone.j]));
    }

    const again = await withTenantContext(ctx(), (c) => runChainCheck(c, t.companyId, 'manual', true));
    expect(again.ok).toBe(true);
    expect((await ok(await t.get('/api/activity/integrity'))).state).toBe('green');
  }, 180_000);

  it('checks only what is new, and finds the entry before the first live one in the archive', async () => {
    await write({ category: 'data', module: 'settings', action: 'settings.data', entityType: 'settings', summary: `After the last check ${stamp}` });
    const r = await withTenantContext(ctx(), (c) => runChainCheck(c, t.companyId, 'nightly', false));
    expect(r.ok).toBe(true);
    expect(BigInt(r.toSeq)).toBeGreaterThan(0n);
    expect(BigInt(r.toSeq) - BigInt(r.fromSeq)).toBeLessThan(500n);
    const job = await runActivityChainJob(false);
    expect(job.problems).toBe(0);
    expect(job.checked).toBeGreaterThanOrEqual(1);

    // Pretend an old month was archived: the live table lacks entry S but the archive holds it
    const s = (await pool.query(`SELECT row_to_json(a)::text AS j, seq::text AS seq, hash FROM app.activity_log a WHERE company_id = $1 ORDER BY seq DESC LIMIT 1 OFFSET 8`, [t.companyId])).rows[0];
    const table = `activity_log_test_${stamp}`;
    await pool.query(`CREATE TABLE archive.${table} (LIKE app.activity_log)`);
    try {
      await pool.query(`INSERT INTO archive.${table} SELECT * FROM jsonb_populate_record(NULL::app.activity_log, $1::jsonb)`, [s.j]);
      await asAdministrator((c) => c.query(`DELETE FROM app.activity_log WHERE company_id = $1 AND seq = $2`, [t.companyId, s.seq]));
      try {
        const hash = await withTenantContext(ctx(), async (c) => (await c.query(`SELECT app.activity_hash_of($1, $2::bigint) AS h`, [t.companyId, s.seq])).rows[0].h);
        expect(hash).toBe(s.hash);
        // And the entry after it still checks out against that archived hash
        const next = BigInt(s.seq) + 1n;
        const c1 = await withTenantContext(ctx(), async (c) => (await c.query(`SELECT * FROM app.verify_activity_log_chain($1, $2::bigint, 'manual')`, [t.companyId, next.toString()])).rows[0]);
        expect(c1.ok).toBe(true);
      } finally {
        await asAdministrator((c) => c.query(`INSERT INTO app.activity_log SELECT * FROM jsonb_populate_record(NULL::app.activity_log, $1::jsonb)`, [s.j]));
      }
    } finally {
      await pool.query(`DROP TABLE archive.${table}`);
    }
    expect((await withTenantContext(ctx(), (c) => runChainCheck(c, t.companyId, 'manual', true))).ok).toBe(true);
  }, 120_000);

  it('exports CSV, Excel and JSON, logs asking and downloading, and a JSON export can be checked with no help from us', async () => {
    await write({ category: 'data', module: 'settings', action: 'settings.data', entityType: 'settings', summary: `Export me ${stamp}`, before: { a: 1 }, after: { a: 2 } });
    expect((await post('/api/activity/export', { format: 'csv', filters: {} }, t.omar)).statusCode).toBe(403);
    expect((await post('/api/activity/export', { format: 'pdf', filters: {} })).statusCode).toBe(400);
    expect((await post('/api/activity/export', { format: 'csv', filters: { q: `${stamp}zzzz` } })).statusCode).toBe(400);

    // CSV, without IPs
    const csvId = (await ok(await post('/api/activity/export', { format: 'csv', includeIps: false, includeChanges: true, filters: { q: stamp } }), 202)).id;
    const csv = await waitExport(csvId);
    expect(csv.status).toBe('completed');
    const csvText = (await t.get(`/api/activity/exports/${csvId}/download`)).body;
    expect(csvText).toContain('Previous hash');
    expect(csvText).not.toContain('From');
    expect(csvText).not.toContain('203.0.113.9');
    expect(csvText).toContain(`Export me ${stamp}`);
    expect(csvText).toContain('A: 1 → 2');

    // Excel
    const xlsxId = (await ok(await post('/api/activity/export', { format: 'xlsx', filters: { q: stamp } }), 202)).id;
    expect((await waitExport(xlsxId)).status).toBe('completed');
    const xlsx = await t.get(`/api/activity/exports/${xlsxId}/download`);
    expect(xlsx.rawPayload.subarray(0, 2).toString()).toBe('PK');

    // JSON with the chain, checked by a separate program that uses only Node's crypto
    const jsonId = (await ok(await post('/api/activity/export', { format: 'json', includeChanges: true, includeIps: true, filters: { period: '7d' } }), 202)).id;
    expect((await waitExport(jsonId)).status).toBe('completed');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'activity-'));
    const full = path.join(dir, 'full.json');
    writeFileSync(full, (await t.get(`/api/activity/exports/${jsonId}/download`)).body);
    const script = path.resolve(import.meta.dirname, '../scripts/verify-activity-export.mjs');
    expect(execFileSync('node', [script, full]).toString()).toContain('OK');
    // The same file with one word changed no longer verifies
    const doc = JSON.parse((await t.get(`/api/activity/exports/${jsonId}/download`)).body);
    doc.entries[Math.floor(doc.entries.length / 2)].summary += ' (edited)';
    const bent = path.join(dir, 'bent.json');
    writeFileSync(bent, JSON.stringify(doc));
    expect(() => execFileSync('node', [script, bent], { stdio: 'pipe' })).toThrow();
    expect(doc.proof.canonicalRule).toContain('sha256');


    // Both the request and the download are in the log
    const log = (await ok(await t.get(`/api/activity?module=activity&limit=50`))).items.map((i: any) => i.action);
    expect(log).toContain('activity.export_requested');
    expect(log).toContain('activity.export_downloaded');
    // Somebody else cannot fetch this export
    expect((await t.get(`/api/activity/exports/${csvId}/download`, t.omar)).statusCode).toBe(403);
  }, 120_000);

  it('limits exports to five an hour per person', async () => {
    await ageExports();
    for (let i = 0; i < 5; i++) await ok(await post('/api/activity/export', { format: 'csv', filters: { q: stamp } }), 202);
    const sixth = await post('/api/activity/export', { format: 'csv', filters: { q: stamp } });
    expect(sixth.statusCode).toBe(429);
    await new Promise((r) => setTimeout(r, 1500));
  }, 60_000);
});
