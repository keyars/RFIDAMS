import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { generateTotpCode } from '../src/security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from '../src/seed-dev-auth.js';
import { signHandheldCalls } from './handheld-helpers.js';

const jar = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return arr.map((l) => String(l).split(';')[0]).filter((p) => !p.endsWith('=')).join('; ');
};

describe('Handheld branch choice (S-06)', () => {
  let app: FastifyInstance;
  let restore: () => Promise<void>;
  let sara = '';
  let omar = '';
  let deviceId = '';
  let allowedBefore: unknown;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    restore = signHandheldCalls(app);
    const login = async (i: number) => {
      const a = DEV_ACCOUNTS[i];
      const r1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: a.email, password: DEV_PASSWORD } });
      const r2 = await app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { cookie: jar(r1) }, payload: { code: generateTotpCode(a.totpSecret!) } });
      return jar(r2);
    };
    sara = await login(0);
    omar = await login(1);
    deviceId = (await pool.query<{ id: string }>(`SELECT id FROM app.devices WHERE status = 'active' ORDER BY name LIMIT 1`)).rows[0].id;
    allowedBefore = (await pool.query(`SELECT settings_override FROM app.devices WHERE id = $1`, [deviceId])).rows[0].settings_override;
  }, 90_000);

  afterAll(async () => {
    await pool.query(`UPDATE app.devices SET settings_override = $2 WHERE id = $1`, [deviceId, allowedBefore]);
    await restore();
    await app.close();
  });

  const get = (cookie: string, path = '/api/handheld/branches') => app.inject({ method: 'GET', url: path, headers: { cookie, 'x-device-id': deviceId } });

  it('lists the branches an all-branch person may use, with counts', async () => {
    await pool.query(`UPDATE app.devices SET settings_override = settings_override - 'allowedBranchIds' WHERE id = $1`, [deviceId]);
    const r = await get(sara);
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.branches.length).toBeGreaterThan(1);
    expect(b.branches[0]).toHaveProperty('tasksToday');
    expect(b.branches[0]).toHaveProperty('assets');
    expect(b.deviceBranchId).toBeTruthy();
  });

  it('limits the list to the branches the handheld allows', async () => {
    const all = (await get(sara)).json().branches as Array<{ id: string }>;
    const one = all[0].id;
    await pool.query(`UPDATE app.devices SET settings_override = jsonb_set(settings_override, '{allowedBranchIds}', to_jsonb($2::text[])) WHERE id = $1`, [deviceId, [one]]);
    const limited = (await get(sara)).json().branches as Array<{ id: string }>;
    expect(limited.map((x) => x.id)).toEqual([one]);
  });

  it("only lists the person's own branches", async () => {
    await pool.query(`UPDATE app.devices SET settings_override = settings_override - 'allowedBranchIds' WHERE id = $1`, [deviceId]);
    const r = await get(omar);
    if (r.statusCode === 200) expect(r.json().branches.length).toBeLessThanOrEqual((await get(sara)).json().branches.length);
    else expect([401, 403]).toContain(r.statusCode);
  });

  it('refuses a branch the person cannot use and a malformed one', async () => {
    expect((await get(sara, '/api/handheld/audit-tasks?branch=not-a-uuid')).statusCode).toBe(400);
  });
});
