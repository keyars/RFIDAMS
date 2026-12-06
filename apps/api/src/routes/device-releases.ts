import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { inspectApk, type ApkInfo } from '../lib/apk.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { getDeviceRules, inRolloutSql, logDevice, setDeviceRules } from '../lib/devices.js';
import { storedPath } from '../lib/files.js';
import { idParam, parse, tenant } from '../lib/operations-http.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';

/** App releases are company-wide: everyone with device.read sees them, only device.release_manage changes them. */

export const MAX_APK_BYTES = 200 * 1024 * 1024;
const TARGETS = { pilot: { target: 'group', percent: 100 }, ten: { target: 'all', percent: 10 }, all: { target: 'all', percent: 100 } } as const;
const publishSchema = z.object({
  uploadKey: z.string().uuid(),
  fileName: z.string().trim().min(1).max(120),
  whatsNew: z.string().trim().max(1000).optional(),
  target: z.enum(['pilot', 'ten', 'all']),
  installTiming: z.enum(['when_idle', 'next_sign_in']),
});
const minimumSchema = z.object({ versionCode: z.number().int().min(0) });
const keySchema = z.object({ sha256: z.string().trim().transform((s) => s.replace(/[:\s]/g, '').toLowerCase()).refine((s) => /^[0-9a-f]{64}$/.test(s), 'Paste the SHA-256 fingerprint of the release certificate (64 hex characters).') });

const who = (auth: AuthSessionContext, request: FastifyRequest) => ({ companyId: auth.companyId, userId: auth.userId, ip: request.ip });
const pendingKey = (companyId: string, id: string) => `${companyId}/releases/pending-${id}.apk`;

/** Version name and code must agree with the signing key and be new. */
async function checkRelease(client: PoolClient, info: ApkInfo) {
  const rules = await getDeviceRules(client);
  if (!rules.releaseCertSha256) throw new AuditHttpError(409, 'Set the company release key first.');
  if (info.certSha256 !== rules.releaseCertSha256) throw new AuditHttpError(422, 'This APK is not signed with the company release key.');
  const clash = (await client.query<{ version_name: string }>(`SELECT version_name FROM app.apk_releases WHERE version_code = $1`, [info.versionCode])).rows[0];
  if (clash) throw new AuditHttpError(409, `Version code ${info.versionCode} was already uploaded as ${clash.version_name}.`);
  const top = (await client.query<{ n: number }>(`SELECT COALESCE(max(version_code), 0) AS n FROM app.apk_releases WHERE status <> 'withdrawn'`)).rows[0].n;
  if (info.versionCode < top) throw new AuditHttpError(409, `A newer version (code ${top}) is already here. Android does not install an older version over a newer one.`);
}

const rollingOut = async (client: PoolClient) =>
  (await client.query<{ version_name: string }>(`SELECT version_name FROM app.apk_releases WHERE status IN ('rolling_out', 'paused') LIMIT 1`)).rows[0];

export async function registerDeviceReleaseRoutes(app: FastifyInstance) {
  const read = { preHandler: [requireAuth, requirePermission('device.read')] };
  const publish = { preHandler: [requireAuth, requirePermission('device.release_manage')] };
  const run = <T>(request: FastifyRequest, fn: (client: PoolClient, auth: AuthSessionContext) => Promise<T>) =>
    withTenantContext(tenant(request.auth!), (client) => fn(client, request.auth!));

  app.get('/api/devices/releases', read, async (request) =>
    run(request, async (client, auth) => {
      const rules = await getDeviceRules(client);
      const rows = (
        await client.query<{
          id: string; version_name: string; version_code: number; status: string; whats_new: string | null; install_timing: string; released_at: Date | null; created_at: Date;
          by_name: string | null; size_bytes: string; object_key: string; target: string | null; percent: number | null; paused: boolean | null;
          on_it: number; in_group: number; group_on_it: number; failed: number;
        }>(
          `SELECT r.id, r.version_name, r.version_code, r.status::text, r.whats_new, r.install_timing, r.released_at, r.created_at, u.full_name AS by_name, f.size_bytes, f.object_key,
                  ro.target, ro.percent, ro.paused,
                  (SELECT count(*)::int FROM app.devices d WHERE d.status = 'active' AND d.app_version_code = r.version_code) AS on_it,
                  (SELECT count(*)::int FROM app.devices d WHERE d.status = 'active' AND ro.id IS NOT NULL AND ${inRolloutSql('ro_all', 'd')}) AS in_group,
                  (SELECT count(*)::int FROM app.devices d WHERE d.status = 'active' AND ro.id IS NOT NULL AND ${inRolloutSql('ro_all', 'd')} AND d.app_version_code >= r.version_code) AS group_on_it,
                  (SELECT count(*)::int FROM app.apk_install_results i WHERE i.release_id = r.id AND NOT i.ok) AS failed
             FROM app.apk_releases r
             JOIN app.files f ON f.id = r.file_id
             LEFT JOIN app.users u ON u.id = r.created_by
             LEFT JOIN app.apk_rollouts ro ON ro.release_id = r.id
             -- Counting who is in a rollout ignores the pause, so paused releases still show their group
             LEFT JOIN LATERAL (SELECT ro.target, ro.percent, false AS paused) ro_all ON true
            ORDER BY r.version_code DESC LIMIT 50`,
        )
      ).rows;
      const fleet = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.devices WHERE status = 'active'`)).rows[0].n;
      const stable = rows.find((r) => r.status === 'released');
      const releases = await Promise.all(
        rows.map(async (r) => {
          const active = r.status === 'rolling_out' || r.status === 'paused';
          const blocked = r.version_code < rules.minVersionCode;
          const badge = r.status === 'withdrawn' ? 'Withdrawn' : active ? (r.status === 'paused' ? 'Paused' : 'Pilot') : blocked ? 'Blocked' : r.id === stable?.id ? 'Stable' : 'Replaced';
          return {
            id: r.id, versionName: r.version_name, versionCode: r.version_code, status: r.status, badge: badge === 'Pilot' && r.target === 'all' ? 'Rolling out' : badge,
            whatsNew: r.whats_new, installTiming: r.install_timing, releasedAt: r.released_at, uploadedAt: r.created_at, uploadedBy: r.by_name, sizeBytes: Number(r.size_bytes),
            hasFile: await stat(storedPath(r.object_key)).then(() => true).catch(() => false),
            target: r.target === 'group' ? 'pilot' : r.percent !== null && r.percent < 100 ? 'ten' : 'all',
            installed: active ? r.group_on_it : r.on_it,
            of: active ? r.in_group : fleet,
            failed: r.failed,
            replacedBy: badge === 'Replaced' ? stable?.version_name ?? null : null,
          };
        }),
      );
      const versions = (
        await client.query<{ version_code: number; version_name: string }>(`SELECT version_code, version_name FROM app.apk_releases WHERE status <> 'withdrawn' ORDER BY version_code`)
      ).rows.map((v) => ({ code: v.version_code, name: v.version_name }));
      if (rules.minVersionName && !versions.some((v) => v.code === rules.minVersionCode)) versions.unshift({ code: rules.minVersionCode, name: rules.minVersionName });
      versions.sort((a, b) => a.code - b.code);
      return { releases, rules, versions, fleet, canManage: auth.permissions.includes('device.release_manage') };
    }),
  );

  /** Step 1: receive the file to disk, verify it and say what it is. Nothing is published yet. */
  app.post('/api/devices/releases/check', publish, async (request) => {
    const auth = request.auth!;
    const part = await request.file({ limits: { fileSize: MAX_APK_BYTES, files: 1 } });
    if (!part) throw new AuditHttpError(400, 'Choose an APK file.');
    const uploadKey = randomUUID();
    const target = storedPath(pendingKey(auth.companyId, uploadKey));
    await mkdir(path.dirname(target), { recursive: true });
    try {
      await pipeline(part.file, createWriteStream(target));
      if (part.file.truncated) throw new AuditHttpError(413, 'The APK can be at most 200 MB.');
      const info = await inspectApk(target);
      await run(request, (client) => checkRelease(client, info));
      return { uploadKey, fileName: path.basename(part.filename).replace(/[^\w .()-]/g, '_').slice(0, 120) || 'app.apk', versionName: info.versionName, versionCode: info.versionCode, sizeBytes: info.size, scheme: info.scheme };
    } catch (err) {
      await rm(target, { force: true });
      throw err;
    }
  });

  /** Step 2: publish a checked upload and start its rollout. */
  app.post('/api/devices/releases', publish, async (request, reply) => {
    const auth = request.auth!;
    const b = parse(publishSchema, request.body);
    const pending = storedPath(pendingKey(auth.companyId, b.uploadKey));
    // Verified again: nothing is trusted between the two steps
    const info = await inspectApk(pending).catch((err) => {
      throw (err as { code?: string }).code === 'ENOENT' ? new AuditHttpError(404, 'Upload the file again.') : err;
    });
    const key = `${auth.companyId}/releases/${b.uploadKey}.apk`;
    const out = await run(request, async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('apk_release:' || $1))`, [auth.companyId]);
      await checkRelease(client, info);
      const active = await rollingOut(client);
      if (active) throw new AuditHttpError(409, `Version ${active.version_name} is still rolling out. Finish or withdraw it first.`);
      const fileId = (
        await client.query<{ id: string }>(
          `INSERT INTO app.files (company_id, bucket, object_key, original_name, mime_type, size_bytes, sha256, uploaded_by, created_by)
           VALUES ($1, 'apk', $2, $3, 'application/vnd.android.package-archive', $4, $5, $6, $6) RETURNING id`,
          [auth.companyId, key, b.fileName, info.size, info.sha256, auth.userId],
        )
      ).rows[0].id;
      const all = b.target === 'all';
      const id = (
        await client.query<{ id: string }>(
          `INSERT INTO app.apk_releases (company_id, version_name, version_code, file_id, sha256, signing_cert_sha256, whats_new, install_timing, status, released_at, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::app.release_status, now(), $10, $10) RETURNING id`,
          [auth.companyId, info.versionName, info.versionCode, fileId, info.sha256, info.certSha256, b.whatsNew ?? null, b.installTiming, all ? 'released' : 'rolling_out', auth.userId],
        )
      ).rows[0].id;
      const t = TARGETS[b.target];
      await client.query(`INSERT INTO app.apk_rollouts (company_id, release_id, target, percent, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $5)`, [auth.companyId, id, t.target, t.percent, auth.userId]);
      await logDevice(client, who(auth, request), 'release_published', `App version ${info.versionName} (code ${info.versionCode}) published to ${b.target === 'pilot' ? 'the pilot group' : b.target === 'ten' ? '10% of handhelds' : 'all handhelds'}`, { id, type: 'apk_release' });
      await rename(pending, storedPath(key));
      return { id };
    });
    return reply.status(201).send(out);
  });

  const change = (action: 'pause' | 'resume' | 'expand' | 'withdraw') => async (request: FastifyRequest) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = (await client.query<{ version_name: string; status: string }>(`SELECT version_name, status::text FROM app.apk_releases WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new AuditHttpError(404, 'Release not found.');
      const allowed = { pause: ['rolling_out'], resume: ['paused'], expand: ['rolling_out', 'paused'], withdraw: ['rolling_out', 'paused', 'released'] }[action];
      if (!allowed.includes(r.status)) throw new AuditHttpError(409, `Version ${r.version_name} cannot be ${{ pause: 'paused', resume: 'resumed', expand: 'rolled out further', withdraw: 'withdrawn' }[action]} now.`);
      const status = { pause: 'paused', resume: 'rolling_out', expand: 'released', withdraw: 'withdrawn' }[action];
      await client.query(`UPDATE app.apk_releases SET status = $2::app.release_status, released_at = CASE WHEN $2 = 'released' THEN now() ELSE released_at END, updated_by = $3 WHERE id = $1`, [id, status, auth.userId]);
      if (action === 'expand') await client.query(`UPDATE app.apk_rollouts SET target = 'all', percent = 100, paused = false, updated_by = $2 WHERE release_id = $1`, [id, auth.userId]);
      else if (action !== 'withdraw') await client.query(`UPDATE app.apk_rollouts SET paused = $2, updated_by = $3 WHERE release_id = $1`, [id, action === 'pause', auth.userId]);
      const words = { pause: 'rollout paused', resume: 'rollout resumed', expand: 'rolled out to all handhelds', withdraw: 'withdrawn' }[action];
      await logDevice(client, who(auth, request), `release_${action}`, `App version ${r.version_name} ${words}`, { id, type: 'apk_release' });
      return { ok: true };
    });
  };
  for (const action of ['pause', 'resume', 'expand', 'withdraw'] as const) app.post(`/api/devices/releases/:id/${action}`, publish, change(action));

  app.get('/api/devices/releases/minimum-impact', publish, async (request) =>
    run(request, async (client) => {
      const code = Number((request.query as { code?: string }).code ?? 0);
      const n = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.devices WHERE status = 'active' AND app_version_code IS NOT NULL AND app_version_code < $1`, [Number.isInteger(code) ? code : 0])).rows[0].n;
      return { blocked: n };
    }),
  );

  app.put('/api/devices/releases/minimum', publish, async (request) => {
    const b = parse(minimumSchema, request.body);
    return run(request, async (client, auth) => {
      const rules = await getDeviceRules(client);
      const known = (await client.query<{ version_name: string }>(`SELECT version_name FROM app.apk_releases WHERE version_code = $1 AND status = 'released'`, [b.versionCode])).rows[0];
      const name = known?.version_name ?? (b.versionCode === rules.minVersionCode ? rules.minVersionName : null);
      if (!name) throw new AuditHttpError(400, 'The minimum must be a version that is released to all handhelds.');
      await setDeviceRules(client, { min_version_code: b.versionCode, min_version_name: name });
      await logDevice(client, who(auth, request), 'minimum_version', `Minimum allowed app version set to ${name}`, { id: null, type: 'device_rules' });
      return { ok: true };
    });
  });

  app.put('/api/devices/releases/signing-key', publish, async (request) => {
    const b = parse(keySchema, request.body);
    return run(request, async (client, auth) => {
      await setDeviceRules(client, { release_cert_sha256: b.sha256 });
      await logDevice(client, who(auth, request), 'signing_key', `Company release key set to SHA-256 ${b.sha256.slice(0, 4)}…${b.sha256.slice(-4)}`, { id: null, type: 'device_rules' });
      return { ok: true };
    });
  });
}
