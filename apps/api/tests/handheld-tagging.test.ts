import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';
import { signHandheldCalls } from './handheld-helpers.js';

/** M6 Tag assign (bulk): scopes, frozen jobs, bind + 409 holder, skip/problem/reset idempotency, move, lookup, finish, branch isolation, and web jobs. */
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

describe('RFIDAMS M6 Tag assign (handheld + web tagging jobs)', () => {
  let app: FastifyInstance;
  let restore: () => Promise<void>;
  let sara = '';
  let dxbId = '';
  let auhId = '';
  let deviceId = '';
  let saraId = '';
  let roomId = '';
  let catId = '';
  const createdAssets: string[] = [];
  const createdJobs: string[] = [];

  const hh = () => ({ cookie: sara, 'x-device-id': deviceId });
  const hget = (url: string) => app.inject({ method: 'GET', url, headers: hh() });
  const hpost = (url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, payload: payload as object, headers: hh() });
  const wget = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: sara } });
  const wpost = (url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, payload: payload as object, headers: { cookie: sara } });
  const wpatch = (url: string, payload: unknown = {}) => app.inject({ method: 'PATCH', url, payload: payload as object, headers: { cookie: sara } });

  const makeAsset = async (suffix: string) => {
    const r = await wpost('/api/assets', {
      name: `Tag Assign Test ${suffix}`,
      categoryId: catId,
      branchId: dxbId,
      locationId: roomId,
      status: 'in_use',
    });
    expect(r.statusCode, r.body).toBe(201);
    const id = r.json().asset.id as string;
    createdAssets.push(id);
    return { id, code: r.json().asset.assetCode as string };
  };

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restore = signHandheldCalls(app);
    sara = await login(app, DEV_ACCOUNTS[0]);
    const lk = (await wget('/api/assets/lookups')).json();
    dxbId = lk.branches.find((b: { code: string }) => b.code === 'DXB').id;
    auhId = lk.branches.find((b: { code: string }) => b.code !== 'DXB').id;
    catId = lk.categories[0].id;
    const root = lk.locations.find((l: { branchId: string; path: string }) => l.branchId === dxbId && !l.path.includes('.'));
    const code = `TAG-${Date.now().toString(36).toUpperCase()}`;
    const r = await wpost('/api/locations', { parentId: root.id, type: 'room', code, name: `Tagging Test ${code}`, createTag: false });
    expect(r.statusCode).toBe(201);
    roomId = r.json().location.id;
    deviceId = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' AND branch_id = $1 ORDER BY name LIMIT 1`, [dxbId])).rows[0]!.id;
    await pool.query(`UPDATE app.devices SET settings_override = settings_override - 'allowedBranchIds' WHERE id = $1`, [deviceId]);
    saraId = (await pool.query<{ id: string }>(`SELECT id FROM app.users WHERE email = $1`, [DEV_ACCOUNTS[0].email])).rows[0]!.id;
  }, 120_000);

  afterAll(async () => {
    if (createdJobs.length) {
      await pool.query(`DELETE FROM app.tagging_job_assets WHERE job_id = ANY($1::uuid[])`, [createdJobs]).catch(() => {});
      await pool.query(`DELETE FROM app.tagging_jobs WHERE id = ANY($1::uuid[])`, [createdJobs]).catch(() => {});
    }
    if (createdAssets.length) {
      await pool.query(`DELETE FROM app.asset_tags WHERE asset_id = ANY($1::uuid[])`, [createdAssets]).catch(() => {});
      await pool.query(`UPDATE app.assets SET is_active = false, tag_state = 'not_tagged', current_epc = NULL WHERE id = ANY($1::uuid[])`, [createdAssets]).catch(() => {});
    }
    if (roomId) await pool.query(`UPDATE app.locations SET is_active = false WHERE id = $1`, [roomId]).catch(() => {});
    await restore();
    await app.close();
  });

  it('lists scopes and exact counts for a location, creates an idempotent job, and freezes its asset list', async () => {
    const a1 = await makeAsset('A1');
    const a2 = await makeAsset('A2');
    const a3 = await makeAsset('A3');

    const scopesRes = await hget(`/api/handheld/tagging/scopes?branch=${dxbId}&kind=location`);
    expect(scopesRes.statusCode, scopesRes.body).toBe(200);
    const opt = scopesRes.json().options.find((o: { id: string }) => o.id === roomId);
    expect(opt).toBeTruthy();
    expect(opt.need).toBe(3);
    expect(opt.total).toBe(3);

    const countRes = await hget(`/api/handheld/tagging/count?branch=${dxbId}&kind=location&id=${roomId}`);
    expect(countRes.statusCode).toBe(200);
    expect(countRes.json()).toMatchObject({ need: 3, total: 3 });

    // Create job from handheld — idempotent on clientJobId
    const clientJobId = randomUUID();
    const c1 = await hpost(`/api/handheld/tagging-jobs?branch=${dxbId}`, {
      clientJobId,
      scope: { kind: 'location', id: roomId },
      method: 'guided_queue',
    });
    expect(c1.statusCode, c1.body).toBe(201);
    const jobId = c1.json().job.id as string;
    createdJobs.push(jobId);
    expect(c1.json().created).toBe(true);
    expect(c1.json().job.targetCount).toBe(3);
    expect(c1.json().assets.map((x: { assetId: string }) => x.assetId).sort()).toEqual([a1.id, a2.id, a3.id].sort());

    const c2 = await hpost(`/api/handheld/tagging-jobs?branch=${dxbId}`, {
      clientJobId,
      scope: { kind: 'location', id: roomId },
      method: 'guided_queue',
    });
    expect(c2.statusCode).toBe(200);
    expect(c2.json().created).toBe(false);
    expect(c2.json().job.id).toBe(jobId);

    // Bind a1 with clientOpId, verify recount and idempotent retry
    const epc1 = `E28099${Date.now().toString(16).toUpperCase().padStart(18, '0').slice(-18)}`;
    const bindOp = randomUUID();
    const b1 = await hpost('/api/handheld/tags/bind', { assetId: a1.id, epc: epc1, method: 'guided_queue', jobId, clientOpId: bindOp });
    expect(b1.statusCode, b1.body).toBe(201);
    expect(b1.json().job).toMatchObject({ target: 3, done: 1, status: 'in_progress' });

    const b1Retry = await hpost('/api/handheld/tags/bind', { assetId: a1.id, epc: epc1, method: 'guided_queue', jobId, clientOpId: bindOp });
    expect([200, 201]).toContain(b1Retry.statusCode);

    // Binding epc1 on a2 returns 409 WITH holder details
    const conflict = await hpost('/api/handheld/tags/bind', { assetId: a2.id, epc: epc1, method: 'guided_queue', jobId });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().holder).toMatchObject({ assetId: a1.id, code: a1.code });

    // Lookup returns the same holder, and null for an unused EPC
    const lk1 = await hget(`/api/handheld/tags/lookup?branch=${dxbId}&epc=${epc1}`);
    expect(lk1.statusCode).toBe(200);
    expect(lk1.json().holder).toMatchObject({ assetId: a1.id, code: a1.code });
    const lkEmpty = await hget(`/api/handheld/tags/lookup?branch=${dxbId}&epc=E28000000000000000000099`);
    expect(lkEmpty.statusCode).toBe(200);
    expect(lkEmpty.json().holder).toBeNull();

    // Skip a2 twice with same clientOpId → counted once
    const skipOp = randomUUID();
    const s1 = await hpost(`/api/handheld/tagging-jobs/${jobId}/assets/${a2.id}/skip?branch=${dxbId}`, { reason: 'Not found here', clientOpId: skipOp });
    expect(s1.statusCode, s1.body).toBe(200);
    expect(s1.json().job).toMatchObject({ done: 1, skipped: 1, problem: 0 });
    const s2 = await hpost(`/api/handheld/tagging-jobs/${jobId}/assets/${a2.id}/skip?branch=${dxbId}`, { reason: 'Not found here', clientOpId: skipOp });
    expect(s2.statusCode).toBe(200);
    expect(s2.json().job).toMatchObject({ done: 1, skipped: 1, problem: 0 });

    // Problem on a3, then reset a2 back to pending
    const p1 = await hpost(`/api/handheld/tagging-jobs/${jobId}/assets/${a3.id}/problem?branch=${dxbId}`, { kind: 'weak_read', reason: 'Weak signal', clientOpId: randomUUID() });
    expect(p1.statusCode).toBe(200);
    expect(p1.json().job).toMatchObject({ done: 1, skipped: 1, problem: 1 });

    const r2 = await hpost(`/api/handheld/tagging-jobs/${jobId}/assets/${a2.id}/reset?branch=${dxbId}`, { clientOpId: randomUUID() });
    expect(r2.statusCode).toBe(200);
    expect(r2.json().job).toMatchObject({ done: 1, skipped: 0, problem: 1 });

    // Finish records finished_at and keeps job in_progress because a2 & a3 are not done
    const fin = await hpost(`/api/handheld/tagging-jobs/${jobId}/finish?branch=${dxbId}`, {});
    expect(fin.statusCode).toBe(200);
    expect(fin.json().job.status).toBe('in_progress');

    // Bind a2 and a3 → job completes automatically
    const epc2 = `E28098${Date.now().toString(16).toUpperCase().padStart(18, '0').slice(-18)}`;
    const epc3 = `E28097${Date.now().toString(16).toUpperCase().padStart(18, '0').slice(-18)}`;
    expect((await hpost('/api/handheld/tags/bind', { assetId: a2.id, epc: epc2, method: 'guided_queue', jobId })).statusCode).toBe(201);
    const last = await hpost('/api/handheld/tags/bind', { assetId: a3.id, epc: epc3, method: 'guided_queue', jobId });
    expect(last.statusCode).toBe(201);
    expect(last.json().job).toMatchObject({ target: 3, done: 3, status: 'completed' });

    // Move epc1 from a1 to a4 → a1 becomes not_tagged, a4 becomes tagged, and the completed job re-opens to in_progress
    const a4 = await makeAsset('A4');
    const mv = await hpost(`/api/handheld/tags/move?branch=${dxbId}`, { epc: epc1, toAssetId: a4.id, reason: 'Put on wrong box', clientOpId: randomUUID() });
    expect(mv.statusCode, mv.body).toBe(201);
    expect(mv.json()).toMatchObject({ ok: true, fromAssetId: a1.id, toCode: a4.code });
    const states = (await pool.query<{ id: string; tag_state: string; current_epc: string | null }>(`SELECT id, tag_state::text, current_epc FROM app.assets WHERE id = ANY($1::uuid[])`, [[a1.id, a4.id]])).rows;
    expect(states.find((x) => x.id === a1.id)).toMatchObject({ tag_state: 'not_tagged', current_epc: null });
    expect(states.find((x) => x.id === a4.id)).toMatchObject({ tag_state: 'tagged', current_epc: epc1 });
    const reopened = (await pool.query<{ status: string; done_count: number }>(`SELECT status::text, done_count FROM app.tagging_jobs WHERE id = $1`, [jobId])).rows[0];
    expect(reopened).toMatchObject({ status: 'in_progress', done_count: 2 });
  });

  it('gives web no-label tagging jobs an asset list, enforces branch isolation in sync/tasks, and supports web assign/detail/cancel', async () => {
    const a5 = await makeAsset('W1');
    const a6 = await makeAsset('W2');

    // Create a web tagging job with no labels
    const createRes = await wpost('/api/tags/tagging-jobs', { ids: [a5.id, a6.id], dueDate: '2026-12-31' });
    expect(createRes.statusCode, createRes.body).toBe(201);
    const jobId = createRes.json().id as string;
    createdJobs.push(jobId);

    // Web job detail lists both assets and assignable users/devices
    const det = await wget(`/api/tags/tagging-jobs/${jobId}`);
    expect(det.statusCode, det.body).toBe(200);
    expect(det.json().job).toMatchObject({ id: jobId, targetCount: 2, doneCount: 0, branchId: dxbId });
    expect(det.json().items.length).toBe(2);
    expect(det.json().assignable.users.length).toBeGreaterThan(0);

    // Web assign to Sara + due date
    const patch = await wpatch(`/api/tags/tagging-jobs/${jobId}`, { assignedUserId: saraId, dueDate: '2027-01-15' });
    expect(patch.statusCode, patch.body).toBe(200);
    expect(patch.json()).toMatchObject({ assignedUserId: saraId, dueDate: '2027-01-15' });

    // Handheld sync/tasks sees it in DXB, NOT in AUH
    const dxbSync = (await hget(`/api/handheld/sync/tasks?branch=${dxbId}`)).json();
    expect(dxbSync.taggingJobs.some((j: { id: string }) => j.id === jobId)).toBe(true);
    const auhSync = (await hget(`/api/handheld/sync/tasks?branch=${auhId}`)).json();
    expect(auhSync.taggingJobs.some((j: { id: string }) => j.id === jobId)).toBe(false);

    // GET /api/handheld/tagging-jobs includes pending assets for this no-label job
    const hhJobs = (await hget('/api/handheld/tagging-jobs')).json();
    const found = hhJobs.jobs.find((j: { id: string }) => j.id === jobId);
    expect(found).toBeTruthy();
    expect(found.pending.length).toBe(2);

    // Legacy problem route still works and respects clientOpId
    const legOp = randomUUID();
    const lp1 = await hpost(`/api/handheld/tagging-jobs/${jobId}/problem`, { assetId: a5.id, reason: 'Cannot reach', skipped: true, clientOpId: legOp });
    expect(lp1.statusCode, lp1.body).toBe(200);
    expect(lp1.json()).toMatchObject({ ok: true, skippedCount: 1 });
    const lp2 = await hpost(`/api/handheld/tagging-jobs/${jobId}/problem`, { assetId: a5.id, reason: 'Cannot reach', skipped: true, clientOpId: legOp });
    expect(lp2.statusCode).toBe(200);
    expect(lp2.json()).toMatchObject({ ok: true, skippedCount: 1 });

    // Cancel from web
    const cancel = await wpost(`/api/tags/tagging-jobs/${jobId}/cancel`, {});
    expect(cancel.statusCode).toBe(200);
    expect(cancel.json().status).toBe('cancelled');
  });
});
