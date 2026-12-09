import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { readPublicKey } from '../handheld/protocol.js';
import { usersForRole } from '../lib/approvals.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { endHandheldSessions, getDeviceRules, logDevice, settingsFor, updateOffer } from '../lib/devices.js';
import { storedPath } from '../lib/files.js';
import { notify } from '../lib/missing-engine.js';
import { idParam, parse } from '../lib/operations-http.js';
import { loadUserContext } from '../middleware/auth.js';
import { checkSignature, handheldToken, HANDHELD_SESSION_HOURS, inactiveMessage, limitToBranches, requireHandheld, requireSignedDevice } from '../middleware/handheld.js';
import { config } from '../config.js';
import { withAppApi } from '../db.js';
import { hashPassword, sha256Hex, verifyPassword } from '../security/crypto.js';
import { getSecurityRules, logUser, pinProblem } from '../lib/users.js';
import { normalizeEnrolCode } from '../lib/enrolment.js';

/** What the handheld itself calls: enrol, sign in with a PIN, report status, wipe, update. */

const text = (max: number) => z.string().trim().min(1).max(max);
const enrolSchema = z.object({
  code: text(20),
  publicKey: text(2000),
  serialNumber: z.string().trim().regex(/^[A-Za-z0-9-]{4,40}$/, 'The serial number is not valid.'),
  model: z.string().trim().regex(/^[A-Za-z0-9 -]{1,20}$/, 'The model is not valid.'),
  osVersion: text(40).optional(),
  appVersion: text(20),
  appVersionCode: z.number().int().positive(),
  readerFirmware: text(40).optional(),
});
const signInSchema = z.object({ loginId: text(60), pin: z.string().regex(/^\d{4,12}$/, 'Enter your PIN.') });
const count = z.number().int().min(0);
const heartbeatSchema = z.object({
  batteryPct: z.number().int().min(0).max(100).optional(),
  charging: z.boolean().optional(),
  pendingUploads: count.max(1_000_000),
  appVersion: text(20).optional(),
  appVersionCode: z.number().int().positive().optional(),
  osVersion: text(40).optional(),
  readerFirmware: text(40).optional(),
  readerConnected: z.boolean().optional(),
  readerTempC: z.number().int().min(-40).max(150).optional(),
  network: z.enum(['wifi', 'mobile', 'offline']).optional(),
  storageUsedBytes: count.optional(),
  storageTotalBytes: count.optional(),
  /** The settings version the handheld is running. */
  settingsVersion: count.optional(),
  /** True when this report follows a completed upload. */
  synced: z.boolean().optional(),
  /** True while the handheld UHF reader is actively scanning. */
  scanning: z.boolean().optional(),
});
const resultSchema = z.object({ ok: z.boolean(), reason: z.string().trim().max(300).optional() });

const system = <T>(companyId: string, fn: (client: PoolClient) => Promise<T>) => withTenantContext({ companyId, scopeAll: true }, fn);

/** Enrolment is the only route open to an unknown caller, so failures are limited per address. */
const failures = new Map<string, number[]>();
const WINDOW = 15 * 60_000;
function throttle(ip: string) {
  const recent = (failures.get(ip) ?? []).filter((t) => t > Date.now() - WINDOW);
  failures.set(ip, recent);
  if (recent.length >= 10) throw new AuditHttpError(429, 'Too many attempts. Wait 15 minutes.');
  return () => recent.push(Date.now());
}

const BAD_CODE = 'That code is not valid or has expired.';

async function enrol(request: FastifyRequest) {
  const body = parse(enrolSchema, request.body);
  const failed = throttle(request.ip);
  const refuse = (status: number, message: string) => {
    failed();
    return new AuditHttpError(status, message);
  };
  if (!readPublicKey(body.publicKey)) throw refuse(400, 'The device key is not supported.');
  // The request is signed with the new key, which proves the handheld holds the private half
  const bad = checkSignature(request, body.publicKey);
  if (bad) throw refuse(401, bad);
  const hash = sha256Hex(normalizeEnrolCode(body.code));
  const found = (await withAppApi((c) => c.query<{ id: string; company_id: string }>(`SELECT * FROM app.auth_find_enrol_code($1)`, [hash]))).rows[0];
  if (!found) throw refuse(401, BAD_CODE);

  return system(found.company_id, async (client) => {
    const code = (
      await client.query<{ id: string; branch_id: string; device_name: string; profile_id: string | null; created_by: string | null }>(
        `SELECT id, branch_id, device_name, profile_id, created_by FROM app.device_enrolment_codes WHERE id = $1 AND status = 'active' AND expires_at > now() FOR UPDATE`,
        [found.id],
      )
    ).rows[0];
    if (!code) throw refuse(401, BAD_CODE);

    const same = (await client.query<{ id: string; status: string }>(`SELECT id, status::text FROM app.devices WHERE serial_number = $1`, [body.serialNumber])).rows[0];
    if (same && same.status !== 'wiped' && same.status !== 'disabled') {
      throw new AuditHttpError(409, 'This handheld is already enrolled and active. Disable or remove it on the web first.');
    }
    // A name left behind by a removed handheld can be used again
    await client.query(`UPDATE app.devices SET name = left(name, 60) || ' (removed ' || substr(id::text, 1, 4) || ')' WHERE name = $1 AND status = 'wiped' AND serial_number <> $2`, [code.device_name, body.serialNumber]);
    const taken = await client.query(`SELECT 1 FROM app.devices WHERE name = $1 AND serial_number <> $2`, [code.device_name, body.serialNumber]);
    if (taken.rowCount) throw new AuditHttpError(409, `The name ${code.device_name} is now used by another handheld. Create a new code.`);

    const values = [code.device_name, body.serialNumber, body.model, code.branch_id, code.profile_id, body.publicKey, body.appVersion, body.appVersionCode, body.osVersion ?? null, body.readerFirmware ?? null];
    const id = same
      ? (
          await client.query<{ id: string }>(
            `UPDATE app.devices SET name = $1, model = $3, branch_id = $4, profile_id = $5, public_key = $6, app_version = $7, app_version_code = $8, os_version = $9,
                    reader_firmware = $10, status = 'pending_approval', approved_at = NULL, approved_by = NULL, disabled_reason = NULL, wiped_at = NULL,
                    wipe_requested_at = NULL, wipe_approved_at = NULL, settings_override = '{}', settings_applied_version = NULL, is_pilot = false,
                    current_user_id = NULL, pending_upload_count = 0, last_seen_at = now()
              WHERE serial_number = $2 RETURNING id`,
            values,
          )
        ).rows[0].id
      : (
          await client.query<{ id: string }>(
            `INSERT INTO app.devices (company_id, name, serial_number, model, branch_id, profile_id, public_key, app_version, app_version_code, os_version, reader_firmware, last_seen_at)
             VALUES (app.current_company_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now()) RETURNING id`,
            values,
          )
        ).rows[0].id;
    await client.query(`UPDATE app.device_enrolment_codes SET status = 'used', used_at = now(), used_by_device_id = $2 WHERE id = $1`, [code.id, id]);

    const roles = (await client.query<{ role_id: string }>(`SELECT role_id FROM app.role_permissions WHERE permission_key = 'device.enrol'`)).rows;
    const people: string[] = [];
    for (const r of roles) people.push(...(await usersForRole(client, r.role_id, code.branch_id)));
    await notify(client, found.company_id, 'device_enrol_pending', people, `${code.device_name} is waiting for approval`, `Serial ${body.serialNumber}`, { deviceId: id, link: `/devices/handhelds/${id}`, branchId: code.branch_id }, { dedupeKey: `device_enrol_pending:${id}` });
    await logDevice(client, { companyId: found.company_id, userId: null, ip: request.ip, deviceActor: true }, 'enrolled', `${code.device_name} enrolled with a one-time code · waiting for approval`, { id, branchId: code.branch_id });
    return { deviceId: id, name: code.device_name, status: 'pending_approval' };
  });
}

async function signIn(request: FastifyRequest) {
  const device = request.handheld!;
  const body = parse(signInSchema, request.body);
  if (device.status !== 'active') throw new AuditHttpError(403, inactiveMessage(device.status));
  const identifier = sha256Hex(body.loginId.toUpperCase());

  const out = await system(device.companyId, async (client) => {
    const fail = async (reason: string) =>
      client.query(`INSERT INTO app.login_attempts (company_id, identifier_hash, client, device_id, ip, success, failure_reason) VALUES ($1, $2, 'handheld', $3, $4::inet, false, $5)`, [
        device.companyId, identifier, device.id, request.ip, reason,
      ]);
    const rules = await getSecurityRules(client);
    // Wrong tries before an administrator cleared them do not count
    const counted = (
      await client.query<{ n: number; wait: number | null }>(
        `SELECT count(*)::int AS n,
                GREATEST(0, ceil(extract(epoch FROM (min(a.attempted_at) + ($2 || ' minutes')::interval - now()))))::int AS wait
           FROM app.login_attempts a
          WHERE a.identifier_hash = $1 AND NOT a.success AND a.client = 'handheld'
            AND a.attempted_at > GREATEST(now() - ($2 || ' minutes')::interval, COALESCE((SELECT attempts_cleared_at FROM app.users WHERE upper(login_id) = upper($3)), '-infinity'))`,
        [identifier, rules.lockoutMinutes, body.loginId],
      )
    ).rows[0];
    const recent = counted.n;
    if (recent >= rules.lockoutAttempts) return { status: 429, error: `Too many wrong PINs. Wait ${rules.lockoutMinutes} minutes, or ask an administrator to unlock you.`, extra: { retryAfterSeconds: counted.wait ?? rules.lockoutMinutes * 60, attempts: rules.lockoutAttempts } };

    const user = (
      await client.query<{ id: string; pin_hash: string | null; status: string; signs_in_on: string; must_change: boolean; locked: boolean }>(
        `SELECT id, pin_hash, status::text, signs_in_on::text, pin_must_change AS must_change,
                (status = 'locked' AND (locked_until IS NULL OR locked_until > now())) AS locked
           FROM app.users WHERE upper(login_id) = upper($1)`,
        [body.loginId],
      )
    ).rows[0];
    if (user?.locked) return { status: 423, error: 'This account is locked. Ask an administrator to unlock it.', extra: { adminLocked: true } };
    const ok = user && (user.status === 'active' || user.status === 'locked') && user.signs_in_on !== 'web' && (await verifyPassword(user.pin_hash, body.pin));
    if (!ok) {
      await fail(user ? 'bad_pin' : 'bad_password');
      return { status: 401, error: 'The user ID or PIN is wrong.' };
    }
    return { userId: user.id, mustChange: user.must_change };
  });
  if ('error' in out) throw new AuditHttpError(out.status!, out.error!, 'extra' in out ? out.extra : undefined);

  const user = await loadUserContext(device.companyId, out.userId);
  if (!user) throw new AuditHttpError(401, 'This account can no longer sign in.');

  return system(device.companyId, async (client) => {
    const d = (await client.query<{ name: string; branch_id: string; app_version_code: number | null }>(`SELECT name, branch_id, app_version_code FROM app.devices WHERE id = $1`, [device.id])).rows[0];
    const { settings, version } = await settingsFor(client, device.id);
    const rules = await getDeviceRules(client);
    if (d.app_version_code !== null && d.app_version_code < rules.minVersionCode) throw new AuditHttpError(426, `Update the app to version ${rules.minVersionName} or later.`);
    const limited = await limitToBranches(user, settings.allowedBranchIds);
    if (!limited || (settings.allowedBranchIds.length === 0 && !user.scopeAll && !user.branchIds.includes(d.branch_id))) {
      throw new AuditHttpError(403, 'You have no access to the branches this handheld works in.');
    }
    await endHandheldSessions(client, device.id, 'Another sign-in on this handheld');
    const sessionId = (
      await client.query<{ id: string }>(
        `INSERT INTO app.sessions (company_id, user_id, client, device_id, expires_at, ip, user_agent, mfa_passed_at)
         VALUES ($1, $2, 'handheld', $3, now() + ($4 || ' hours')::interval, $5::inet, $6, now()) RETURNING id`,
        [device.companyId, user.userId, device.id, HANDHELD_SESSION_HOURS, request.ip, String(request.headers['user-agent'] ?? 'handheld').slice(0, 200)],
      )
    ).rows[0].id;
    await client.query(`UPDATE app.devices SET current_user_id = $2, last_seen_at = now() WHERE id = $1`, [device.id, user.userId]);
    await client.query(`INSERT INTO app.login_attempts (company_id, identifier_hash, client, device_id, ip, success) VALUES ($1, $2, 'handheld', $3, $4::inet, true)`, [device.companyId, identifier, device.id, request.ip]);
    await logDevice(client, { companyId: device.companyId, userId: user.userId, ip: request.ip, deviceActor: true }, 'signed_in', `${user.fullName} signed in on ${d.name} with PIN`, { id: device.id, branchId: d.branch_id });
    return {
      token: handheldToken({ sid: sessionId, uid: user.userId, cid: device.companyId, did: device.id }),
      expiresInSeconds: HANDHELD_SESSION_HOURS * 3600,
      user: { name: user.fullName, role: user.roleName, permissions: user.permissions },
      pinMustChange: out.mustChange,
      settings: { version, ...settings },
    };
  });
}

async function heartbeat(request: FastifyRequest) {
  const device = request.handheld!;
  const b = parse(heartbeatSchema, request.body);
  return system(device.companyId, async (client) => {
    const before = (
      await client.query<{ name: string; branch_id: string; status: string; app_version: string | null; wipe_approved_at: Date | null; disabled_reason: string | null; telemetry_due: boolean }>(
        `SELECT name, branch_id, status::text, app_version, wipe_approved_at, disabled_reason,
                (telemetry_at IS NULL OR telemetry_at < now() - interval '5 minutes') AS telemetry_due
           FROM app.devices WHERE id = $1 FOR UPDATE`,
        [device.id],
      )
    ).rows[0];
    if (before.status === 'wiped') return { status: 'wiped' };
    await client.query(
      `UPDATE app.devices SET last_seen_at = now(), battery_pct = COALESCE($2, battery_pct), is_charging = COALESCE($3, is_charging), pending_upload_count = $4,
              app_version = COALESCE($5, app_version), app_version_code = COALESCE($6, app_version_code), os_version = COALESCE($7, os_version),
              reader_firmware = COALESCE($8, reader_firmware), storage_used_bytes = COALESCE($9, storage_used_bytes), storage_total_bytes = COALESCE($10, storage_total_bytes),
              settings_applied_version = COALESCE($11, settings_applied_version), last_sync_at = CASE WHEN $12 THEN now() ELSE last_sync_at END,
              offline_notified_at = NULL, telemetry_at = CASE WHEN $13 THEN now() ELSE telemetry_at END,
              is_scanning = CASE WHEN $14::boolean IS NOT NULL THEN $14::boolean ELSE is_scanning END,
              scanning_updated_at = CASE WHEN $14::boolean IS NOT NULL THEN now() ELSE scanning_updated_at END
        WHERE id = $1`,
      [device.id, b.batteryPct ?? null, b.charging ?? null, b.pendingUploads, b.appVersion ?? null, b.appVersionCode ?? null, b.osVersion ?? null, b.readerFirmware ?? null,
        b.storageUsedBytes ?? null, b.storageTotalBytes ?? null, b.settingsVersion ?? null, b.synced ?? false, before.telemetry_due, b.scanning ?? null],
    );
    if (before.telemetry_due) {
      await client.query(
        `INSERT INTO app.device_telemetry (company_id, device_id, recorded_at, battery_pct, reader_connected, reader_temp_c, network, pending_upload_count, app_version)
         VALUES ($1, $2, now(), $3, $4, $5, $6, $7, $8)`,
        [device.companyId, device.id, b.batteryPct ?? null, b.readerConnected ?? null, b.readerTempC ?? null, b.network ?? null, b.pendingUploads, b.appVersion ?? before.app_version],
      );
    }
    if (b.appVersion && before.app_version && b.appVersion !== before.app_version) {
      await logDevice(client, { companyId: device.companyId, userId: null, ip: request.ip, deviceActor: true }, 'app_updated', `App updated ${before.app_version} → ${b.appVersion}`, { id: device.id, branchId: before.branch_id });
    }
    if (before.status !== 'active') {
      return { status: before.status, reason: before.disabled_reason, wipe: before.wipe_approved_at !== null };
    }
    const { settings, version } = await settingsFor(client, device.id);
    const rules = await getDeviceRules(client);
    const code = (await client.query<{ c: number | null }>(`SELECT app_version_code AS c FROM app.devices WHERE id = $1`, [device.id])).rows[0].c;
    return {
      status: 'active',
      wipe: false,
      settings: { version, ...settings },
      update: await updateOffer(client, device.id),
      minVersionName: rules.minVersionName,
      mustUpdate: code !== null && code < rules.minVersionCode,
    };
  });
}

export async function registerHandheldDeviceRoutes(app: FastifyInstance) {
  app.post('/api/handheld/enrol', async (request, reply) => reply.status(201).send(await enrol(request)));

  const signed = { preHandler: [requireSignedDevice] };

  app.get('/api/handheld/enrol/status', signed, async (request) => {
    const device = request.handheld!;
    return system(device.companyId, async (client) => {
      const d = (await client.query<{ name: string; branch: string; status: string }>(`SELECT d.name, b.name AS branch, d.status::text FROM app.devices d JOIN app.branches b ON b.id = d.branch_id WHERE d.id = $1`, [device.id])).rows[0];
      return d;
    });
  });

  app.post('/api/handheld/sign-in', signed, signIn);

  app.post('/api/handheld/pin/change', { preHandler: [requireHandheld] }, async (request) => {
    const b = parse(z.object({ currentPin: z.string().min(1).max(12), newPin: z.string().min(1).max(12) }), request.body);
    const device = request.handheld!;
    const auth = request.auth!;
    return system(device.companyId, async (client) => {
      const rules = await getSecurityRules(client);
      const u = (await client.query<{ pin_hash: string | null; full_name: string }>(`SELECT pin_hash, full_name FROM app.users WHERE id = $1 FOR UPDATE`, [auth.userId])).rows[0];
      if (!u || !(await verifyPassword(u.pin_hash, b.currentPin))) throw new AuditHttpError(401, 'The current PIN is wrong.');
      if (b.newPin === b.currentPin) throw new AuditHttpError(400, 'Choose a different PIN.');
      const problem = pinProblem(b.newPin, rules);
      if (problem) throw new AuditHttpError(400, problem);
      await client.query(`UPDATE app.users SET pin_hash = $2, pin_set_at = now(), pin_must_change = false WHERE id = $1`, [auth.userId, await hashPassword(b.newPin)]);
      await logUser(client, { companyId: device.companyId, userId: auth.userId, ip: request.ip }, 'user.pin_changed', `${u.full_name} changed their PIN on a handheld`, { id: auth.userId });
      return { ok: true };
    });
  });

  app.post('/api/handheld/sign-out', { preHandler: [requireHandheld] }, async (request) => {
    await system(request.handheld!.companyId, (client) => endHandheldSessions(client, request.handheld!.id, 'Signed out on the handheld'));
    return { ok: true };
  });

  app.post('/api/handheld/heartbeat', signed, heartbeat);

  app.post('/api/handheld/wipe/confirm', signed, async (request) => {
    const device = request.handheld!;
    return system(device.companyId, async (client) => {
      const d = (
        await client.query<{ name: string; branch_id: string }>(
          `UPDATE app.devices SET status = 'wiped', wiped_at = now(), current_user_id = NULL, pending_upload_count = 0
            WHERE id = $1 AND status = 'disabled' AND wipe_approved_at IS NOT NULL RETURNING name, branch_id`,
          [device.id],
        )
      ).rows[0];
      if (!d) throw new AuditHttpError(409, 'No approved wipe is waiting for this handheld.');
      await endHandheldSessions(client, device.id, 'Wiped');
      await logDevice(client, { companyId: device.companyId, userId: null, ip: request.ip, deviceActor: true }, 'wiped', `${d.name} confirmed it erased its data and was removed`, { id: device.id, branchId: d.branch_id });
      return { status: 'wiped' };
    });
  });

  app.get('/api/handheld/releases/:id/download', signed, async (request, reply) => {
    const device = request.handheld!;
    const id = idParam(request.params);
    if (device.status !== 'active') throw new AuditHttpError(403, inactiveMessage(device.status));
    const f = await system(device.companyId, async (client) =>
      (
        await client.query<{ object_key: string; version_name: string; sha256: string }>(
          `SELECT f.object_key, r.version_name, r.sha256 FROM app.apk_releases r JOIN app.files f ON f.id = r.file_id WHERE r.id = $1 AND r.status IN ('released', 'rolling_out')`,
          [id],
        )
      ).rows[0],
    );
    const size = f ? await stat(storedPath(f.object_key)).then((s) => s.size).catch(() => null) : null;
    if (!f || size === null) throw new AuditHttpError(404, 'This version is not available.');
    return reply
      .header('content-type', 'application/vnd.android.package-archive')
      .header('content-length', size)
      .header('content-disposition', `attachment; filename="rfid-assets-${f.version_name.replace(/[^\w.-]/g, '')}.apk"`)
      .header('x-content-sha256', f.sha256.trim())
      .send(createReadStream(storedPath(f.object_key)));
  });

  app.post('/api/handheld/releases/:id/result', signed, async (request) => {
    const device = request.handheld!;
    const id = idParam(request.params);
    const b = parse(resultSchema, request.body);
    return system(device.companyId, async (client) => {
      const r = (await client.query<{ version_name: string }>(`SELECT version_name FROM app.apk_releases WHERE id = $1`, [id])).rows[0];
      if (!r) throw new AuditHttpError(404, 'Release not found.');
      await client.query(
        `INSERT INTO app.apk_install_results (company_id, release_id, device_id, ok, reason) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (release_id, device_id) DO UPDATE SET ok = EXCLUDED.ok, reason = EXCLUDED.reason, reported_at = now()`,
        [device.companyId, id, device.id, b.ok, b.reason ?? null],
      );
      const d = (await client.query<{ name: string; branch_id: string }>(`SELECT name, branch_id FROM app.devices WHERE id = $1`, [device.id])).rows[0];
      if (!b.ok) await logDevice(client, { companyId: device.companyId, userId: null, ip: request.ip, deviceActor: true }, 'install_failed', `Install of ${r.version_name} failed on ${d.name}: ${b.reason ?? 'no reason given'}`, { id: device.id, branchId: d.branch_id });
      return { ok: true };
    });
  });
}
