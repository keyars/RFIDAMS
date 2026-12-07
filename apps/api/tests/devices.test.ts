import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { pool } from '../src/db.js';
import { createDeviceKeys, signedHeaders, type DeviceKeys } from '../src/handheld/protocol.js';
import { buildTestApk, createSigningKey } from '../src/handheld/test-apk.js';
import { runDeviceJob } from '../src/jobs.js';
import { storedPath } from '../src/lib/files.js';
import { DEV_PIN } from '../src/seed-dev-auth.js';
import { operationsContext, type OperationsContext } from './operations-helpers.js';
import { useLockRule } from './lock-rule.js';

/** Runs against the live dev database. Handhelds it enrols end as removed; releases are deleted. */
describe('RFIDAMS Devices API', () => {
  let t: OperationsContext;
  let dxb: string;
  let auh: string;
  let profileId: string;
  const startedAt = new Date();
  const run = randomUUID().slice(0, 6).toUpperCase();
  const deviceIds: string[] = [];
  const profileIds: string[] = [];
  let rulesBefore: unknown;
  let releasesBefore: Array<{ id: string; status: string }> = [];

  let restoreLock: () => Promise<void> = async () => {};
  beforeAll(async () => {
    t = await operationsContext();
    dxb = t.lookups.branches.find((b: { code: string }) => b.code === 'DXB').id;
    auh = t.lookups.branches.find((b: { code: string }) => b.code === 'AUH').id;
    profileId = (await pool.query(`SELECT id FROM app.device_profiles WHERE name = 'Standard'`)).rows[0].id;
    rulesBefore = (await pool.query(`SELECT settings->'devices' AS d FROM app.companies WHERE id = $1`, [t.companyId])).rows[0].d;
    releasesBefore = (await pool.query(`SELECT id, status::text FROM app.apk_releases`)).rows;
    // The PIN lock tests count on the default rule: locked after 5 wrong PINs
    restoreLock = await useLockRule(5);
  }, 90_000);

  afterAll(async () => {
    await restoreLock();
    await pool.query(`UPDATE app.devices SET status = 'wiped', is_pilot = false, current_user_id = NULL WHERE id = ANY($1::uuid[])`, [deviceIds]);
    await pool.query(`DELETE FROM app.approvals WHERE entity_type = 'device_wipe' AND entity_id = ANY($1::uuid[])`, [deviceIds]);
    await pool.query(`DELETE FROM app.sessions WHERE device_id = ANY($1::uuid[])`, [deviceIds]);
    await pool.query(`DELETE FROM app.device_enrolment_codes WHERE created_at >= $1`, [startedAt]);
    await pool.query(`UPDATE app.devices SET profile_id = NULL WHERE profile_id = ANY($1::uuid[])`, [profileIds]);
    await pool.query(`DELETE FROM app.device_profiles WHERE id = ANY($1::uuid[])`, [profileIds]);
    const files = (await pool.query(`SELECT f.id, f.object_key FROM app.apk_releases r JOIN app.files f ON f.id = r.file_id WHERE NOT (r.id = ANY($1::uuid[]))`, [releasesBefore.map((r) => r.id)])).rows;
    await pool.query(`DELETE FROM app.apk_rollouts WHERE NOT (release_id = ANY($1::uuid[]))`, [releasesBefore.map((r) => r.id)]);
    await pool.query(`DELETE FROM app.apk_releases WHERE NOT (id = ANY($1::uuid[]))`, [releasesBefore.map((r) => r.id)]);
    await pool.query(`DELETE FROM app.files WHERE id = ANY($1::uuid[])`, [files.map((f) => f.id)]);
    for (const f of files) await rm(storedPath(f.object_key), { force: true });
    for (const r of releasesBefore) await pool.query(`UPDATE app.apk_releases SET status = $2::app.release_status WHERE id = $1`, [r.id, r.status]);
    await pool.query(`UPDATE app.companies SET settings = jsonb_set(settings, '{devices}', $2::jsonb) WHERE id = $1`, [t.companyId, JSON.stringify(rulesBefore)]);
    await pool.query(`DELETE FROM app.notifications WHERE event_key IN ('device_enrol_pending', 'device_offline') AND created_at >= $1`, [startedAt]);
    await t.close();
  }, 90_000);

  const ok = async (res: { statusCode: number; body: string; json: () => any }, status = 200) => {
    expect(res.statusCode, res.body.slice(0, 400)).toBe(status);
    return res.json();
  };
  const patch = (url: string, payload: object, cookie = t.sara) => t.app.inject({ method: 'PATCH', url, headers: { cookie }, payload });

  /** A signed call exactly as a handheld makes it. */
  function send(keys: DeviceKeys, method: 'GET' | 'POST', url: string, body?: unknown, extra: Record<string, string> = {}, at?: number) {
    const text = body === undefined ? '' : JSON.stringify(body);
    return t.app.inject({ method, url, payload: text || undefined, headers: { ...(text ? { 'content-type': 'application/json' } : {}), ...signedHeaders(keys.privateKeyPem, method, url, text, at), ...extra } });
  }

  const makeCode = async (name: string, branchId = dxb, cookie = t.sara) => ok(await t.post('/api/devices/enrolment-codes', { branchId, name, profileId }, cookie), 201);
  const enrolBody = (code: string, keys: DeviceKeys, serial: string) => ({ code, publicKey: keys.publicKeyPem, serialNumber: serial, model: 'C72', appVersion: '2.4.1', appVersionCode: 20401 });

  /** Enrols and approves a handheld of our own and gives back how to talk as it. */
  async function handheld(branchId = dxb, approve = true) {
    const keys = createDeviceKeys();
    const name = `CW-T-${run}-${deviceIds.length + 1}`;
    const { code } = await makeCode(name, branchId);
    const { deviceId } = await ok(await send(keys, 'POST', '/api/handheld/enrol', enrolBody(code, keys, `T${run}${deviceIds.length}`)), 201);
    deviceIds.push(deviceId);
    if (approve) await ok(await t.post(`/api/devices/${deviceId}/approve`, {}));
    const id = { 'x-device-id': deviceId };
    const device = {
      id: deviceId,
      name,
      keys,
      get: (url: string, extra: Record<string, string> = {}) => send(keys, 'GET', url, undefined, { ...id, ...extra }),
      post: (url: string, body: unknown, extra: Record<string, string> = {}) => send(keys, 'POST', url, body, { ...id, ...extra }),
      beat: async (more: Record<string, unknown> = {}) => ok(await send(keys, 'POST', '/api/handheld/heartbeat', { pendingUploads: 0, batteryPct: 80, appVersion: '2.4.1', appVersionCode: 20401, ...more }, id)),
      signIn: async (loginId = 'sthomas') => ({ authorization: `Handheld ${(await ok(await send(keys, 'POST', '/api/handheld/sign-in', { loginId, pin: DEV_PIN }, id))).token}` }),
    };
    return device;
  }

  it('enrols with a one-time code, waits for approval, and refuses reuse', async () => {
    const keys = createDeviceKeys();
    const name = `CW-T-${run}-E`;
    const made = await makeCode(name);
    // Test names do not push up the suggested name for real handhelds
    expect((await ok(await t.get('/api/devices/next-name?model=C72'))).name).toMatch(/^CW-C72-0\d\d$/);
    expect(made.code).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
    expect(made.qrSvg).toContain('<svg');
    // Only the hash is stored
    expect((await pool.query(`SELECT code_hash FROM app.device_enrolment_codes WHERE id = $1`, [made.id])).rows[0].code_hash).not.toContain(made.code.replace('-', ''));
    expect((await t.post('/api/devices/enrolment-codes', { branchId: dxb, name, profileId })).statusCode).toBe(409);

    // The request must be signed with the key it presents
    const other = createDeviceKeys();
    expect((await send(other, 'POST', '/api/handheld/enrol', enrolBody(made.code, keys, `E${run}`))).statusCode).toBe(401);
    const { deviceId } = await ok(await send(keys, 'POST', '/api/handheld/enrol', enrolBody(made.code, keys, `E${run}`)), 201);
    deviceIds.push(deviceId);
    expect((await send(other, 'POST', '/api/handheld/enrol', enrolBody(made.code, other, `F${run}`))).statusCode).toBe(401);

    const hh = { 'x-device-id': deviceId };
    expect((await ok(await send(keys, 'GET', '/api/handheld/enrol/status', undefined, hh))).status).toBe('pending_approval');
    expect((await send(keys, 'POST', '/api/handheld/sign-in', { loginId: 'sthomas', pin: DEV_PIN }, hh)).statusCode).toBe(403);
    const codes = (await ok(await t.get('/api/devices/enrolment-codes'))).codes;
    expect(codes.find((c: { id: string }) => c.id === made.id)).toMatchObject({ status: 'waiting', serialNumber: `E${run}` });

    expect((await t.post(`/api/devices/${deviceId}/approve`, {}, t.leena)).statusCode).toBe(403);
    await ok(await t.post(`/api/devices/${deviceId}/approve`, {}));
    expect((await ok(await send(keys, 'GET', '/api/handheld/enrol/status', undefined, hh))).status).toBe('active');
    expect((await t.post(`/api/devices/${deviceId}/approve`, {})).statusCode).toBe(409);

    // A cancelled or expired code does not work
    const cancelled = await makeCode(`CW-T-${run}-C`);
    await ok(await t.post(`/api/devices/enrolment-codes/${cancelled.id}/cancel`, {}));
    expect((await send(other, 'POST', '/api/handheld/enrol', enrolBody(cancelled.code, other, `G${run}`))).statusCode).toBe(401);
    const stale = await makeCode(`CW-T-${run}-X`);
    await pool.query(`UPDATE app.device_enrolment_codes SET expires_at = now() - interval '1 second' WHERE id = $1`, [stale.id]);
    expect((await send(other, 'POST', '/api/handheld/enrol', enrolBody(stale.code, other, `H${run}`))).statusCode).toBe(401);

    // A rejected handheld is removed and can enrol again
    const rejected = await handheld(dxb, false);
    await ok(await t.post(`/api/devices/${rejected.id}/reject`, {}));
    expect((await ok(await rejected.get('/api/handheld/enrol/status'))).status).toBe('wiped');
  }, 60_000);

  it('accepts only signed, fresh requests, once, from the signed-in handheld', async () => {
    const d = await handheld();
    const url = '/api/handheld/tagging-jobs';
    // A web session plus a device ID is no longer enough
    expect((await t.app.inject({ method: 'GET', url, headers: { cookie: t.sara, 'x-device-id': d.id, 'x-device-signature': 'AAAA' } })).statusCode).toBe(401);
    expect((await d.get(url)).statusCode).toBe(401); // signed, but nobody signed in
    const session = await d.signIn();
    await ok(await d.get(url, session));
    // The web does not accept the handheld token
    expect((await t.app.inject({ method: 'GET', url: '/api/devices', headers: { authorization: session.authorization } })).statusCode).toBe(401);

    const headers = { 'x-device-id': d.id, ...session, ...signedHeaders(d.keys.privateKeyPem, 'GET', url) };
    await ok(await t.app.inject({ method: 'GET', url, headers }));
    expect((await t.app.inject({ method: 'GET', url, headers })).json().error).toMatch(/already received/);
    expect((await send(d.keys, 'GET', url, undefined, { 'x-device-id': d.id, ...session }, Date.now() - 10 * 60_000)).json().error).toMatch(/clock/);
    // Signature over another body or path does not carry over
    const body = JSON.stringify({ pendingUploads: 0 });
    const signed = signedHeaders(d.keys.privateKeyPem, 'POST', '/api/handheld/heartbeat', body);
    const altered = await t.app.inject({ method: 'POST', url: '/api/handheld/heartbeat', payload: JSON.stringify({ pendingUploads: 9 }), headers: { 'content-type': 'application/json', 'x-device-id': d.id, ...signed } });
    expect(altered.statusCode).toBe(401);
    // Another handheld's token does not work here
    const e = await handheld();
    expect((await e.get(url, session)).statusCode).toBe(401);
  }, 60_000);

  it('signs in with the PIN, locks after repeated failures, and signs out from the web', async () => {
    const d = await handheld();
    // Wrong tries count for the person on any handheld, so start and end with the count cleared
    const clear = () => pool.query(`UPDATE app.users SET attempts_cleared_at = now() WHERE login_id = 'rmenon'`);
    await clear();
    const wrong = () => d.post('/api/handheld/sign-in', { loginId: 'rmenon', pin: '000000' });
    for (let i = 0; i < 5; i++) expect((await wrong()).statusCode).toBe(401);
    expect((await d.post('/api/handheld/sign-in', { loginId: 'rmenon', pin: DEV_PIN })).statusCode).toBe(429);
    await clear();
    // A web-only account cannot use a handheld
    expect((await d.post('/api/handheld/sign-in', { loginId: 'lgeorge', pin: DEV_PIN })).statusCode).toBe(401);

    const session = await d.signIn();
    expect((await ok(await t.get(`/api/devices/${d.id}`))).user).toBeTruthy();
    await ok(await t.post(`/api/devices/${d.id}/sign-out`, {}));
    expect((await d.get('/api/handheld/tagging-jobs', session)).statusCode).toBe(401);
    expect((await t.post(`/api/devices/${d.id}/sign-out`, {})).statusCode).toBe(409);
  }, 60_000);

  it('reports status, and the Devices cards, Dashboard and sidebar agree', async () => {
    const d = await handheld();
    await d.beat();
    expect((await ok(await t.get(`/api/devices/${d.id}`))).state).toBe('online');
    await d.beat({ pendingUploads: 12 });
    expect((await ok(await t.get(`/api/devices/${d.id}`))).state).toBe('syncing');
    await pool.query(`UPDATE app.devices SET last_seen_at = now() - interval '16 minutes' WHERE id = $1`, [d.id]);
    expect((await ok(await t.get(`/api/devices/${d.id}`))).state).toBe('offline');

    for (const branch of ['', dxb]) {
      const s = await ok(await t.get(`/api/devices/summary${branch ? `?branchId=${branch}` : ''}`));
      expect(s.online + s.syncing + s.offline + s.disabled).toBe(s.total);
      const shell = await ok(await t.get(`/api/shell/stats${branch ? `?branch=${branch}` : ''}`));
      expect([shell.handheldsOnline, shell.handheldsTotal]).toEqual([s.online + s.syncing, s.total]);
      const dashboard = await ok(await t.get(`/api/dashboard?branch=${branch || 'all'}`));
      expect(dashboard.kpis.find((k: { label: string }) => k.label === 'Handhelds online').value).toBe(`${s.online + s.syncing} / ${s.total}`);
      for (const state of ['online', 'syncing', 'offline', 'disabled']) {
        expect((await ok(await t.get(`/api/devices?state=${state}${branch ? `&branchId=${branch}` : ''}`))).total).toBe(s[state]);
      }
    }
    expect((await t.get('/api/devices/export')).body.split('\n')[0]).toContain('Handheld,Model,Serial');
  }, 60_000);

  it('applies settings at the next report and keeps the handheld inside its allowed branches', async () => {
    const d = await handheld();
    const before = await ok(await t.get(`/api/devices/${d.id}`));
    const settings = { ...before.settings, rfidPowerDbm: 26, allowedBranchIds: [dxb] };
    await ok(await t.put(`/api/devices/${d.id}/settings`, { settings, version: before.settingsVersion }));
    // A second writer with the old version is refused
    expect((await t.put(`/api/devices/${d.id}/settings`, { settings, version: before.settingsVersion })).statusCode).toBe(409);
    expect((await t.put(`/api/devices/${d.id}/settings`, { settings: { ...settings, allowedBranchIds: [auh] }, version: before.settingsVersion + 1 })).statusCode).toBe(400);
    expect((await t.put(`/api/devices/${d.id}/settings`, { settings: { ...settings, rfidPowerDbm: 40 }, version: before.settingsVersion + 1 })).statusCode).toBe(400);

    let page = await ok(await t.get(`/api/devices/${d.id}`));
    expect(page.changed.sort()).toEqual(['allowedBranchIds', 'rfidPowerDbm']);
    expect(page.settingsApplied).toBe(false);
    const beat = await d.beat();
    expect(beat.settings).toMatchObject({ rfidPowerDbm: 26, version: page.settingsVersion });
    await d.beat({ settingsVersion: beat.settings.version });
    expect((await ok(await t.get(`/api/devices/${d.id}`))).settingsApplied).toBe(true);

    // Sara may see every branch, but through this handheld only Dubai
    const session = await d.signIn();
    const tasks = await ok(await d.get('/api/handheld/audit-tasks', session));
    const foreign = (await pool.query(`SELECT a.asset_code, g.epc, l.id AS location_id FROM app.assets a JOIN app.asset_tags g ON g.asset_id = a.id AND g.state = 'active'
        JOIN app.locations l ON l.id = a.location_id WHERE a.branch_id = $1 AND a.is_active AND a.status = 'in_use' LIMIT 1`, [auh])).rows[0];
    expect(tasks).toBeTruthy();
    if (foreign) expect((await d.post('/api/handheld/moves', { epcs: [foreign.epc], toLocationId: foreign.location_id }, session)).statusCode).toBeGreaterThanOrEqual(400);

    await ok(await t.put(`/api/devices/${d.id}/settings`, { settings: null, version: page.settingsVersion }));
    page = await ok(await t.get(`/api/devices/${d.id}`));
    expect(page.changed).toEqual([]);

    const made = await ok(await t.post('/api/devices/profiles', { name: `Test ${run}`, rfidPowerDbm: 12, gen2Session: 'S2', scanMode: 'barcode', autoLockMinutes: 2, allowedBranchIds: [], offlineLimitHours: 24 }), 201);
    profileIds.push(made.id);
    await ok(await patch(`/api/devices/${d.id}`, { profileId: made.id, isPilot: true }));
    expect((await ok(await t.get(`/api/devices/${d.id}`))).settings).toMatchObject({ rfidPowerDbm: 12, scanMode: 'barcode' });
    expect((await t.post(`/api/devices/profiles/${made.id}/retire`, {})).statusCode).toBe(409);
    expect((await t.post('/api/devices/profiles', { name: `Omar ${run}`, rfidPowerDbm: 12, gen2Session: 'S2', scanMode: 'rfid', autoLockMinutes: 2, allowedBranchIds: [], offlineLimitHours: 24 }, t.omar)).statusCode).toBe(403);
    await ok(await patch(`/api/devices/${d.id}`, { isPilot: false }));
  }, 60_000);

  it('disables, enables, and wipes only with a second person', async () => {
    const d = await handheld();
    const session = await d.signIn();
    expect((await t.post(`/api/devices/${d.id}/disable`, { reason: '' })).statusCode).toBe(400);
    await ok(await t.post(`/api/devices/${d.id}/disable`, { reason: 'Left in a taxi' }));
    expect((await d.get('/api/handheld/tagging-jobs', session)).statusCode).toBe(403);
    expect((await d.post('/api/handheld/sign-in', { loginId: 'sthomas', pin: DEV_PIN })).statusCode).toBe(403);
    expect(await d.beat()).toMatchObject({ status: 'disabled', wipe: false });
    await ok(await t.post(`/api/devices/${d.id}/enable`, {}));
    await ok(await d.get('/api/handheld/enrol/status'));

    await ok(await t.post(`/api/devices/${d.id}/wipe-request`, { reason: 'Reported lost' }));
    expect((await t.post(`/api/devices/${d.id}/enable`, {})).statusCode).toBe(409);
    expect((await t.post(`/api/devices/${d.id}/wipe-decision`, { decision: 'approved' })).json().error).toMatch(/Another person/);
    expect((await t.post(`/api/devices/${d.id}/wipe-decision`, { decision: 'approved' }, t.omar)).statusCode).toBe(403);
    expect((await d.post('/api/handheld/wipe/confirm', {})).statusCode).toBe(409);
    expect((await d.beat()).wipe).toBe(false);
    await ok(await t.post(`/api/devices/${d.id}/wipe-withdraw`, {}));

    // Omar (Branch Manager) asks, Sara (Company Admin) approves
    await ok(await t.post(`/api/devices/${d.id}/wipe-request`, { reason: 'Reported lost' }, t.omar));
    await ok(await t.post(`/api/devices/${d.id}/wipe-decision`, { decision: 'approved' }));
    expect((await ok(await t.get(`/api/devices/${d.id}`))).wipe).toBe('approved');
    expect(await d.beat()).toMatchObject({ status: 'disabled', wipe: true });
    expect((await ok(await d.post('/api/handheld/wipe/confirm', {}))).status).toBe('wiped');
    expect((await d.beat()).status).toBe('wiped');
    expect((await ok(await t.get('/api/devices?q=' + d.name))).total).toBe(0);
    expect((await ok(await t.get('/api/devices?state=wiped&q=' + d.name))).total).toBe(1);
    const log = (await ok(await t.get(`/api/devices/${d.id}/activity`))).items.map((i: { text: string }) => i.text).join('\n');
    expect(log).toMatch(/Wipe of .* requested: Reported lost/);
    expect(log).toMatch(/confirmed it erased/);
  }, 60_000);

  it('keeps a branch manager inside their branch', async () => {
    const away = await handheld(auh);
    expect((await t.get(`/api/devices/${away.id}`, t.omar)).statusCode).toBe(404);
    expect((await t.post(`/api/devices/${away.id}/disable`, { reason: 'not mine' }, t.omar)).statusCode).toBe(404);
    expect((await t.post('/api/devices/enrolment-codes', { branchId: auh, name: `CW-T-${run}-O`, profileId }, t.omar)).statusCode).toBe(403);
    expect((await ok(await t.get(`/api/devices?branchId=${auh}`, t.omar))).total).toBe(0);
    expect((await ok(await t.get('/api/devices', t.omar))).rows.every((r: { branchId: string }) => r.branchId === dxb)).toBe(true);
    expect((await ok(await t.get('/api/devices/enrolment-codes', t.omar))).codes.every((c: { branch: string }) => c.branch === 'Dubai HQ')).toBe(true);
    const mine = await handheld(dxb);
    expect((await patch(`/api/devices/${mine.id}`, { branchId: auh }, t.omar)).statusCode).toBe(403);
    expect((await t.get('/api/devices', t.leena)).statusCode).toBe(403);
    expect((await t.put('/api/devices/releases/minimum', { versionCode: 0 }, t.omar)).statusCode).toBe(403);
  }, 60_000);

  function upload(apk: Buffer, cookie = t.sara) {
    const boundary = `----t${run}`;
    const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="app.apk"\r\nContent-Type: application/vnd.android.package-archive\r\n\r\n`), apk, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    return t.app.inject({ method: 'POST', url: '/api/devices/releases/check', payload, headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` } });
  }

  it('makes a PIN set by an administrator be replaced, and honours the lockout rules and unlock', async () => {
    const d = await handheld();
    const role = (await pool.query(`SELECT id FROM app.roles WHERE name = 'Branch Manager'`)).rows[0].id;
    const made = await ok(await t.post('/api/users', { fullName: `Pin Test ${run}`, roleId: role, branchIds: [dxb] }), 201);
    try {
      const body = { loginId: made.loginId, pin: made.pin };
      const first = await ok(await d.post('/api/handheld/sign-in', body));
      expect(first.pinMustChange).toBe(true);
      const auth = { authorization: `Handheld ${first.token}` };
      const blocked = await d.get('/api/handheld/watchlist', auth);
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json().code).toBe('PIN_CHANGE_REQUIRED');
      expect((await d.post('/api/handheld/pin/change', { currentPin: made.pin, newPin: '123456' }, auth)).statusCode).toBe(400); // a run of digits
      expect((await d.post('/api/handheld/pin/change', { currentPin: '000000', newPin: '582913' }, auth)).statusCode).toBe(401);
      await ok(await d.post('/api/handheld/pin/change', { currentPin: made.pin, newPin: '582913' }, auth));
      expect((await d.get('/api/handheld/watchlist', auth)).statusCode).not.toBe(403);
      expect((await pool.query(`SELECT pin_must_change FROM app.users WHERE id = $1`, [made.id])).rows[0].pin_must_change).toBe(false);

      // Five wrong PINs lock the handheld sign-in; an administrator unlock clears the count
      for (let i = 0; i < 5; i++) expect((await d.post('/api/handheld/sign-in', { loginId: made.loginId, pin: '000000' })).statusCode).toBe(401);
      expect((await d.post('/api/handheld/sign-in', { loginId: made.loginId, pin: '582913' })).statusCode).toBe(429);
      await ok(await t.post(`/api/users/${made.id}/unlock`, {}));
      await ok(await d.post('/api/handheld/sign-in', { loginId: made.loginId, pin: '582913' }));
    } finally {
      await pool.query(`UPDATE app.users SET status = 'disabled', deactivated_reason = 'test cleanup' WHERE id = $1`, [made.id]);
    }
  });

  it('publishes only APKs signed with the release key, rolls them out, and enforces the minimum', async () => {
    const key = createSigningKey();
    const base = 900_000 + Math.floor(Math.random() * 1000) * 10;
    // Whatever is rolling out in the dev data is set aside for the test and restored afterwards
    await pool.query(`UPDATE app.apk_releases SET status = 'released' WHERE status IN ('rolling_out', 'paused')`);
    await pool.query(`UPDATE app.companies SET settings = settings #- '{devices,release_cert_sha256}' WHERE id = $1`, [t.companyId]);

    expect((await upload(buildTestApk(key, '9.0.0', base))).json().error).toMatch(/release key first/);
    expect((await t.put('/api/devices/releases/signing-key', { sha256: 'abc' })).statusCode).toBe(400);
    await ok(await t.put('/api/devices/releases/signing-key', { sha256: key.certSha256.toUpperCase().replace(/(..)(?!$)/g, '$1:') }));

    expect((await upload(buildTestApk(createSigningKey('someone else'), '9.0.0', base))).json().error).toMatch(/not signed with the company/);
    const tampered = buildTestApk(key, '9.0.0', base);
    tampered[200] ^= 1;
    expect((await upload(tampered)).statusCode).toBe(422);
    expect((await upload(Buffer.from('not an apk at all'))).statusCode).toBe(422);
    expect((await upload(buildTestApk(key, '0.1.0', 100))).json().error).toMatch(/newer version/);
    expect((await upload(buildTestApk(key, '9.0.0', base), t.omar)).statusCode).toBe(403);

    // Larger than the ordinary request limit: uploads are streamed to disk
    const apk = buildTestApk(key, '9.0.0', base, 15 * 1024 * 1024);
    const checked = await ok(await upload(apk));
    expect(checked).toMatchObject({ versionName: '9.0.0', versionCode: base, scheme: 'v2' });
    const publish = { uploadKey: checked.uploadKey, fileName: checked.fileName, whatsNew: 'Test build', target: 'pilot', installTiming: 'when_idle' };
    const { id } = await ok(await t.post('/api/devices/releases', publish), 201);
    expect((await upload(buildTestApk(key, '9.0.0', base))).json().error).toMatch(/already uploaded/);

    const pilot = await handheld();
    const normal = await handheld();
    await ok(await patch(`/api/devices/${pilot.id}`, { isPilot: true }));
    const offer = (await pilot.beat()).update;
    expect(offer).toMatchObject({ releaseId: id, versionName: '9.0.0' });
    expect((await normal.beat()).update?.releaseId).not.toBe(id);

    await ok(await t.post(`/api/devices/releases/${id}/pause`, {}));
    expect((await pilot.beat()).update?.releaseId).not.toBe(id);
    expect((await t.post(`/api/devices/releases/${id}/pause`, {})).statusCode).toBe(409);
    await ok(await t.post(`/api/devices/releases/${id}/resume`, {}));

    const file = await pilot.get(`/api/handheld/releases/${id}/download`);
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.equals(apk)).toBe(true);
    expect(file.headers['x-content-sha256']).toBe(offer.sha256);
    expect((await t.get(`/api/handheld/releases/${id}/download`)).statusCode).not.toBe(200);

    await ok(await pilot.post(`/api/handheld/releases/${id}/result`, { ok: false, reason: 'Not enough space' }));
    let card = (await ok(await t.get('/api/devices/releases'))).releases.find((r: { id: string }) => r.id === id);
    expect(card).toMatchObject({ badge: 'Pilot', failed: 1, installed: 0 });
    await pilot.beat({ appVersion: '9.0.0', appVersionCode: base });
    card = (await ok(await t.get('/api/devices/releases'))).releases.find((r: { id: string }) => r.id === id);
    expect(card.installed).toBe(1);

    await ok(await t.post(`/api/devices/releases/${id}/expand`, {}));
    expect((await normal.beat()).update.releaseId).toBe(id);
    card = (await ok(await t.get('/api/devices/releases'))).releases.find((r: { id: string }) => r.id === id);
    expect(card.badge).toBe('Stable');

    // Raising the minimum blocks older apps until they update
    const session = await normal.signIn();
    expect((await ok(await t.get(`/api/devices/releases/minimum-impact?code=${base}`))).blocked).toBeGreaterThan(0);
    await ok(await t.put('/api/devices/releases/minimum', { versionCode: base }));
    expect((await normal.get('/api/handheld/tagging-jobs', session)).statusCode).toBe(426);
    expect((await normal.post('/api/handheld/sign-in', { loginId: 'sthomas', pin: DEV_PIN })).statusCode).toBe(426);
    expect((await normal.beat()).mustUpdate).toBe(true);
    await ok(await t.get('/api/devices/releases'));

    await ok(await t.post(`/api/devices/releases/${id}/withdraw`, {}));
    expect((await normal.beat()).update?.releaseId).not.toBe(id);
    expect((await normal.get(`/api/handheld/releases/${id}/download`)).statusCode).toBe(404);
  }, 120_000);

  it('tells people once about a handheld silent for a day', async () => {
    const d = await handheld();
    await pool.query(`UPDATE app.devices SET last_seen_at = now() - interval '25 hours' WHERE id = $1`, [d.id]);
    const count = async () => (await pool.query(`SELECT count(*)::int n FROM app.notifications WHERE event_key = 'device_offline' AND payload->>'deviceId' = $1`, [d.id])).rows[0].n;
    await runDeviceJob();
    const first = await count();
    expect(first).toBeGreaterThan(0);
    await runDeviceJob();
    expect(await count()).toBe(first);
  }, 60_000);

});
