import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool, withTenantContext } from '../src/db.js';
import { saveFile } from '../src/lib/files.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';
import { signHandheldCalls } from './handheld-helpers.js';

/** M6: what the Tasks tab reads (code, note, attachments, assigned by, activity, missing summary) and My audits with a re-audit. */
const jar = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return arr.map((l) => String(l).split(';')[0]).filter((p) => !p.endsWith('=')).join('; ');
};
const login = async (app: FastifyInstance, a: (typeof DEV_ACCOUNTS)[number]) => {
  const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: a.email, password: DEV_PASSWORD } });
  const r2 = await app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { cookie: jar(r1) }, payload: { code: generateTotpCode(a.totpSecret!) } });
  return jar(r2);
};

describe('handheld tasks and my audits', () => {
  let app: FastifyInstance;
  let restore: () => Promise<void>;
  let sara = '', omar = '', deviceId = '', branchId = '', companyId = '', saraId = '', omarId = '', room = '';
  const tasks: string[] = [];
  const sessions: string[] = [];
  const assets: string[] = [];

  const hh = () => ({ cookie: sara, 'x-device-id': deviceId });
  const hget = (url: string) => app.inject({ method: 'GET', url, headers: hh() });
  const hpost = (url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, payload: payload as object, headers: hh() });
  const syncTasks = async () => (await hget(`/api/handheld/sync/tasks?branch=${branchId}`)).json();
  const today = async () => (await pool.query<{ d: string }>(`SELECT (now() AT TIME ZONE 'UTC')::date::text AS d`)).rows[0]!.d;
  const task = async (extra: { assigned?: string | null; status?: string; updatedDaysAgo?: number; createdBy?: string } = {}) => {
    const r = await pool.query<{ id: string }>(
      `INSERT INTO app.audit_tasks (company_id, location_id, location_path, due_date, assigned_user_id, status, expected_count, created_by, updated_at)
       SELECT l.company_id, l.id, l.path, current_date, $2, $3::app.audit_task_status, 0, $4, now() - make_interval(days => $5) FROM app.locations l WHERE l.id = $1 RETURNING id`,
      [room, extra.assigned === undefined ? saraId : extra.assigned, extra.status ?? 'not_started', extra.createdBy ?? omarId, extra.updatedDaysAgo ?? 0],
    );
    tasks.push(r.rows[0]!.id);
    return r.rows[0]!.id;
  };

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restore = signHandheldCalls(app);
    sara = await login(app, DEV_ACCOUNTS[0]);
    omar = await login(app, DEV_ACCOUNTS[1]);
    const lk = (await app.inject({ method: 'GET', url: '/api/assets/lookups', headers: { cookie: sara } })).json();
    const dxb = lk.branches.find((b: { code: string }) => b.code === 'DXB');
    branchId = dxb.id;
    const root = lk.locations.find((l: { branchId: string; path: string }) => l.branchId === dxb.id && !l.path.includes('.'));
    const code = `TSK-${Date.now().toString(36).toUpperCase()}`;
    const r = await app.inject({ method: 'POST', url: '/api/locations', headers: { cookie: sara }, payload: { parentId: root.id, type: 'room', code, name: `Tasks test ${code}`, createTag: false } });
    expect(r.statusCode).toBe(201);
    room = r.json().location.id;
    deviceId = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' AND branch_id = $1 ORDER BY name LIMIT 1`, [branchId])).rows[0]!.id;
    await pool.query(`UPDATE app.devices SET settings_override = settings_override - 'allowedBranchIds' WHERE id = $1`, [deviceId]);
    const u = (await pool.query<{ id: string; email: string; company_id: string }>(`SELECT id, email::text, company_id FROM app.users WHERE email = ANY($1::citext[])`, [[DEV_ACCOUNTS[0].email, DEV_ACCOUNTS[1].email]])).rows;
    saraId = u.find((x) => x.email === DEV_ACCOUNTS[0].email)!.id;
    omarId = u.find((x) => x.email === DEV_ACCOUNTS[1].email)!.id;
    companyId = u[0]!.company_id;
  }, 120_000);

  afterAll(async () => {
    await pool.query(`UPDATE app.audit_tasks SET latest_session_id = NULL WHERE id = ANY($1::uuid[])`, [tasks]).catch(() => {});
    await pool.query(`UPDATE app.scan_sessions SET status = 'abandoned' WHERE id = ANY($1::uuid[]) AND status NOT IN ('approved', 'rejected', 'submitted')`, [sessions]).catch(() => {});
    await pool.query(`DELETE FROM app.missing_cases WHERE asset_id = ANY($1::uuid[])`, [assets]).catch(() => {});
    await pool.query(`DELETE FROM app.audit_task_files WHERE task_id = ANY($1::uuid[])`, [tasks]).catch(() => {});
    await restore();
    await app.close();
  });

  it('gives each task a stable code, and carries who assigned it, the note, attachments and activity', async () => {
    const id = await task();
    const code = (await pool.query<{ task_code: string }>(`SELECT task_code FROM app.audit_tasks WHERE id = $1`, [id])).rows[0]!.task_code;
    expect(code).toMatch(/^AT-\d{4,}$/);
    const again = await task();
    const code2 = (await pool.query<{ task_code: string }>(`SELECT task_code FROM app.audit_tasks WHERE id = $1`, [again])).rows[0]!.task_code;
    expect(code2).not.toBe(code);

    let t = (await syncTasks()).auditTasks.find((x: { id: string }) => x.id === id);
    expect(t).toMatchObject({ task_code: code, assigner_note: null, assigned_to_me: true, category_names: [], files: [] });
    expect(t.assigned_by_name).toBeTruthy();
    expect(t.assigned_by_role).toBeTruthy();
    expect(t.activity[0]).toMatchObject({ what: 'assigned' });

    // The web adds a note (too long is refused) and an attachment
    expect((await app.inject({ method: 'PATCH', url: `/api/audits/tasks/${id}`, headers: { cookie: sara }, payload: { note: 'x'.repeat(1001) } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: `/api/audits/tasks/${id}`, headers: { cookie: sara }, payload: { note: '  Cabinet 4 key is at the front desk.  ' } })).statusCode).toBe(200);
    const file = await withTenantContext({ companyId, userId: saraId, scopeAll: true }, (c) => saveFile(c, { companyId, userId: saraId, ip: null } as never, { data: Buffer.from('%PDF-1.4 floor plan'), name: 'Floor plan.pdf' }));
    expect((await app.inject({ method: 'POST', url: `/api/audits/tasks/${id}/files`, headers: { cookie: sara }, payload: { fileId: file.id } })).statusCode).toBe(201);
    const web = (await app.inject({ method: 'GET', url: `/api/audits/tasks/${id}`, headers: { cookie: sara } })).json();
    expect(web).toMatchObject({ taskCode: code, note: 'Cabinet 4 key is at the front desk.' });
    expect(web.files).toHaveLength(1);

    t = (await syncTasks()).auditTasks.find((x: { id: string }) => x.id === id);
    expect(t.assigner_note).toBe('Cabinet 4 key is at the front desk.');
    expect(t.files[0]).toMatchObject({ fileId: file.id, name: 'Floor plan.pdf' });
    const dl = await hget(`/api/handheld/audit-tasks/${id}/files/${file.id}?branch=${branchId}`);
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toContain('floor plan');
    expect((await hget(`/api/handheld/audit-tasks/${again}/files/${file.id}?branch=${branchId}`)).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/audits/tasks/${id}/files/${file.id}`, headers: { cookie: sara } })).statusCode).toBe(200);
    expect((await syncTasks()).auditTasks.find((x: { id: string }) => x.id === id).files).toEqual([]);
  }, 60_000);

  it('shows only my tasks, and finished ones for 30 days', async () => {
    const theirs = await task({ assigned: omarId });
    const recent = await task({ status: 'approved', updatedDaysAgo: 29 });
    const old = await task({ status: 'approved', updatedDaysAgo: 31 });
    const ids = (await syncTasks()).auditTasks.map((x: { id: string }) => x.id);
    expect(ids).not.toContain(theirs);
    expect(ids).toContain(recent);
    expect(ids).not.toContain(old);
  }, 60_000);

  it('sums missing assets per place for the Find task', async () => {
    // An existing asset of the branch outside the audited room (no new asset: assets cannot be deleted, so tests must not leave any)
    const a = (await pool.query<{ id: string; location_id: string }>(
      `SELECT a.id, a.location_id FROM app.assets a JOIN app.locations l ON l.id = a.location_id JOIN app.locations r ON r.id = $2
        WHERE a.branch_id = $1 AND a.is_active AND a.status <> 'disposed' AND NOT (l.path <@ r.path)
          AND NOT EXISTS (SELECT 1 FROM app.missing_cases m WHERE m.asset_id = a.id) ORDER BY a.asset_code LIMIT 1`, [branchId, room])).rows[0]!;
    assets.push(a.id);
    await pool.query(`INSERT INTO app.missing_cases (company_id, asset_id, missing_since, status) SELECT company_id, id, now() - interval '3 days', 'missing' FROM app.assets WHERE id = $1`, [a.id]);
    try {
      const s = (await syncTasks()).missingSummary;
      const place = s.places.find((p: { locationId: string }) => p.locationId === a.location_id);
      expect(place?.count).toBeGreaterThanOrEqual(1);
      expect(place?.fromWatchlist).toBeTypeOf('boolean');
      expect(s.total).toBe(s.places.reduce((n: number, p: { count: number }) => n + p.count, 0));
    } finally {
      await pool.query(`DELETE FROM app.missing_cases WHERE asset_id = $1`, [a.id]);
    }
  }, 60_000);

  it('lists my audits with the reviewer comment, and a rejected task can be audited again', async () => {
    expect((await hget('/api/handheld/audit-sessions?mine=0')).statusCode).toBe(400);
    const id = await task();
    const start = await hpost(`/api/handheld/audit-sessions?branch=${branchId}`, { taskId: id, clientSessionId: randomUUID() });
    expect(start.statusCode).toBe(201);
    const sid = start.json().id as string;
    sessions.push(sid);
    const fin = await hpost(`/api/handheld/audit-sessions/${sid}/finish`, { durationSeconds: 60 });
    expect(fin.statusCode).toBe(200);
    const conf = await hpost(`/api/handheld/audit-sessions/${sid}/confirm`, {});
    expect(conf.statusCode).toBe(200);
    let mine = (await hget('/api/handheld/audit-sessions?mine=1')).json().sessions.find((x: { id: string }) => x.id === sid);
    expect(mine).toMatchObject({ status: 'submitted', taskId: id, onThisDevice: true, canReAudit: false });

    const rej = await app.inject({ method: 'POST', url: `/api/audits/sessions/${sid}/reject`, headers: { cookie: omar }, payload: { comment: 'Cabinet 4 was locked. Get the key and count again.' } });
    expect(rej.statusCode).toBe(200);
    mine = (await hget('/api/handheld/audit-sessions?mine=1')).json().sessions.find((x: { id: string }) => x.id === sid);
    expect(mine).toMatchObject({ status: 'rejected', comment: 'Cabinet 4 was locked. Get the key and count again.', canReAudit: true });
    expect(mine.reviewer).toBeTruthy();
    const t = (await syncTasks()).auditTasks.find((x: { id: string }) => x.id === id);
    expect(t).toMatchObject({ status: 're_audit', review_comment: 'Cabinet 4 was locked. Get the key and count again.', session_is_mine: true });
    expect(t.activity.map((a: { what: string }) => a.what)).toEqual(expect.arrayContaining(['rejected', 'submitted', 'started', 'assigned']));

    const again = await hpost(`/api/handheld/audit-sessions?branch=${branchId}`, { taskId: id, clientSessionId: randomUUID() });
    expect(again.statusCode).toBe(201);
    sessions.push(again.json().id);
    expect((await pool.query<{ audit_task_id: string }>(`SELECT audit_task_id FROM app.scan_sessions WHERE id = $1`, [again.json().id])).rows[0]!.audit_task_id).toBe(id);
    expect((await pool.query<{ status: string; latest_session_id: string }>(`SELECT status::text, latest_session_id FROM app.audit_tasks WHERE id = $1`, [id])).rows[0]).toMatchObject({ status: 'in_progress', latest_session_id: again.json().id });
  }, 60_000);
});
