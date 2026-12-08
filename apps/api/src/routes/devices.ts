import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import QRCode from 'qrcode';
import { z } from 'zod';
import { config } from '../config.js';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { toCsvRow } from '../lib/csv.js';
import {
  deviceStateSql, effectiveSettings, endHandheldSessions, getDeviceRules, logDevice, ONLINE_MINUTES, PROFILE_COLUMNS, profileSettings, SETTING_OPTIONS,
  type HandheldSettings, type ProfileRow,
} from '../lib/devices.js';
import { ENROL_CODE_MINUTES, newEnrolCode, normalizeEnrolCode } from '../lib/enrolment.js';
import { branchesInView, idParam, likeTerm, parse, requireBranch, tenant, viewBranch } from '../lib/operations-http.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import { sha256Hex } from '../security/crypto.js';

/**
 * Web side of Devices. The devices tables are filtered only by company in the database,
 * so every query here narrows to the person's branches itself.
 */

const STATES = ['pending', 'online', 'syncing', 'offline', 'disabled', 'wiped'] as const;
const PAGE = 50;
const uuid = z.string().uuid();
const listSchema = z.object({
  branchId: z.string().optional(),
  state: z.enum(STATES).optional(),
  model: z.string().max(20).optional(),
  appVersion: z.string().max(20).optional(),
  q: z.string().trim().max(60).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
const codeSchema = z.object({
  branchId: uuid,
  name: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{1,39}$/, 'Use 2 to 40 letters, numbers, spaces or - . _ for the name.'),
  profileId: uuid,
  forDeviceId: uuid.optional(),
});
const settingsShape = z.object({
  rfidPowerDbm: z.number().int().min(5).max(30),
  gen2Session: z.enum(SETTING_OPTIONS.gen2Session),
  scanMode: z.enum(SETTING_OPTIONS.scanMode),
  autoLockMinutes: z.number().int().refine((v) => SETTING_OPTIONS.autoLockMinutes.includes(v), 'Choose an auto-lock time from the list.'),
  allowedBranchIds: z.array(uuid).max(50),
  offlineLimitHours: z.number().int().refine((v) => SETTING_OPTIONS.offlineLimitHours.includes(v), 'Choose an offline limit from the list.'),
  weakReadDbm: z.number().int().min(-100).max(-30).optional().default(-65),
});
const settingsSchema = z.object({ settings: settingsShape.nullable(), version: z.number().int() });
const profileSchema = settingsShape.omit({ scanMode: true }).extend({ name: z.string().trim().min(2).max(60), scanMode: z.enum(SETTING_OPTIONS.scanMode) });
const editSchema = z.object({ name: codeSchema.shape.name.optional(), branchId: uuid.optional(), profileId: uuid.optional(), isPilot: z.boolean().optional() });
const reason = z.string().trim().min(3, 'Give a reason. It is kept in the activity log.').max(300);
const reasonSchema = z.object({ reason });
const decisionSchema = z.object({ decision: z.enum(['approved', 'rejected']), comment: z.string().trim().max(300).optional() });

const who = (auth: AuthSessionContext, request: FastifyRequest) => ({ companyId: auth.companyId, userId: auth.userId, ip: request.ip });

interface DeviceRow {
  id: string;
  name: string;
  model: string;
  serial_number: string;
  branch_id: string;
  branch: string;
  status: string;
  state: (typeof STATES)[number];
  user_name: string | null;
  battery_pct: number | null;
  is_charging: boolean | null;
  app_version: string | null;
  app_version_code: number | null;
  outdated: boolean;
  pending_upload_count: number;
  last_seen_at: Date | null;
  disabled_reason: string | null;
  wipe_requested_at: Date | null;
  wipe_approved_at: Date | null;
  is_pilot: boolean;
}

/** Newest version offered to everyone, or the minimum when nothing has been released. */
const OUTDATED = `(d.app_version_code IS NOT NULL AND d.app_version_code < COALESCE((SELECT max(version_code) FROM app.apk_releases WHERE status = 'released'), 0))`;

const DEVICE_SELECT = `
  SELECT d.id, d.name, d.model, d.serial_number, d.branch_id, b.name AS branch, d.status::text, ${deviceStateSql('d')} AS state,
         u.full_name AS user_name, d.battery_pct, d.is_charging, d.app_version, d.app_version_code, ${OUTDATED} AS outdated,
         d.pending_upload_count, d.last_seen_at, d.disabled_reason, d.wipe_requested_at, d.wipe_approved_at, d.is_pilot
    FROM app.devices d
    JOIN app.branches b ON b.id = d.branch_id
    LEFT JOIN app.users u ON u.id = d.current_user_id`;

const view = (r: DeviceRow) => ({
  id: r.id, name: r.name, model: r.model, serialNumber: r.serial_number, branchId: r.branch_id, branch: r.branch, state: r.state, user: r.user_name,
  battery: r.battery_pct, charging: r.is_charging, appVersion: r.app_version, outdated: r.outdated, pending: r.pending_upload_count, lastSeenAt: r.last_seen_at,
  reason: r.disabled_reason, isPilot: r.is_pilot, wipe: r.state === 'wiped' ? null : r.wipe_approved_at ? 'approved' : r.wipe_requested_at ? 'requested' : null,
});

function where(auth: AuthSessionContext, f: Partial<z.infer<typeof listSchema>>) {
  const params: unknown[] = [];
  const p = (v: unknown) => `$${params.push(v)}`;
  const clauses: string[] = [];
  const branches = branchesInView(auth, viewBranch(f));
  if (branches) clauses.push(`d.branch_id = ANY(${p(branches)}::uuid[])`);
  // Removed and not-yet-approved handhelds are listed only when asked for
  if (f.state) clauses.push(`${deviceStateSql('d')} = ${p(f.state)}`);
  else clauses.push(`d.status <> 'wiped'`);
  if (f.model) clauses.push(`d.model = ${p(f.model)}`);
  if (f.appVersion) clauses.push(`d.app_version = ${p(f.appVersion)}`);
  if (f.q) {
    const t = p(likeTerm(f.q));
    clauses.push(`(d.name ILIKE ${t} OR d.serial_number ILIKE ${t} OR u.full_name ILIKE ${t})`);
  }
  return { sql: clauses.join(' AND ') || 'true', params };
}

/** The device, only if it is in a branch the person may see. */
async function loadDevice(client: PoolClient, auth: AuthSessionContext, id: string, lock = false): Promise<DeviceRow> {
  const r = (await client.query<DeviceRow>(`${DEVICE_SELECT} WHERE d.id = $1${lock ? ' FOR UPDATE OF d' : ''}`, [id])).rows[0];
  if (!r || (!auth.scopeAll && !auth.branchIds.includes(r.branch_id))) throw new AuditHttpError(404, 'Handheld not found.');
  return r;
}

const requireState = (ok: boolean, message: string) => {
  if (!ok) throw new AuditHttpError(409, message);
};

async function requireProfile(client: PoolClient, id: string) {
  const r = await client.query(`SELECT 1 FROM app.device_profiles WHERE id = $1 AND is_active`, [id]);
  if (!r.rowCount) throw new AuditHttpError(400, 'Choose a settings profile.');
}

async function branchNames(client: PoolClient, ids: string[]) {
  if (ids.length === 0) return;
  const r = await client.query(`SELECT 1 FROM app.branches WHERE id = ANY($1::uuid[]) AND is_active`, [ids]);
  if (r.rowCount !== new Set(ids).size) throw new AuditHttpError(400, 'One of the branches does not exist.');
}

/** Hours of scanning left, from how fast the battery fell recently. Null until there is enough to go on. */
async function batteryHours(client: PoolClient, deviceId: string, now: number | null): Promise<number | null> {
  if (now === null) return null;
  const rows = (
    await client.query<{ battery_pct: number; recorded_at: Date }>(
      `SELECT battery_pct, recorded_at FROM app.device_telemetry WHERE device_id = $1 AND recorded_at > now() - interval '8 hours' AND battery_pct IS NOT NULL ORDER BY recorded_at DESC LIMIT 100`,
      [deviceId],
    )
  ).rows;
  // Only the run since the last charge counts
  let i = 0;
  while (i + 1 < rows.length && rows[i + 1].battery_pct >= rows[i].battery_pct) i++;
  if (i === 0) return null;
  const used = rows[i].battery_pct - rows[0].battery_pct;
  const hours = (rows[0].recorded_at.getTime() - rows[i].recorded_at.getTime()) / 3_600_000;
  return used >= 3 && hours >= 0.25 ? Math.round((now / (used / hours)) * 10) / 10 : null;
}

export async function registerDeviceRoutes(app: FastifyInstance) {
  const read = { preHandler: [requireAuth, requirePermission('device.read')] };
  const enrolling = { preHandler: [requireAuth, requirePermission('device.enrol')] };
  const manage = { preHandler: [requireAuth, requirePermission('device.manage')] };
  const wipe = { preHandler: [requireAuth, requirePermission('device.wipe')] };
  const run = <T>(request: FastifyRequest, fn: (client: PoolClient, auth: AuthSessionContext) => Promise<T>) =>
    withTenantContext(tenant(request.auth!), (client) => fn(client, request.auth!));

  app.get('/api/devices', read, async (request) => {
    const f = parse(listSchema, request.query);
    return run(request, async (client, auth) => {
      const w = where(auth, f);
      const total = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.devices d LEFT JOIN app.users u ON u.id = d.current_user_id WHERE ${w.sql}`, w.params)).rows[0].n;
      const rows = (
        await client.query<DeviceRow>(
          `${DEVICE_SELECT} WHERE ${w.sql} ORDER BY (d.status = 'pending_approval') DESC, d.last_seen_at DESC NULLS LAST, d.name LIMIT ${PAGE} OFFSET ${(f.page - 1) * PAGE}`,
          w.params,
        )
      ).rows;
      return { rows: rows.map(view), total, page: f.page, pageSize: PAGE };
    });
  });

  app.get('/api/devices/summary', read, async (request) =>
    run(request, async (client, auth) => {
      const branches = branchesInView(auth, viewBranch(request.query));
      const t = (
        await client.query<Record<string, number>>(
          `SELECT count(*) FILTER (WHERE s = 'online')::int AS online, count(*) FILTER (WHERE s = 'syncing')::int AS syncing,
                  count(*) FILTER (WHERE s = 'offline')::int AS offline, count(*) FILTER (WHERE s = 'disabled')::int AS disabled,
                  count(*) FILTER (WHERE s = 'pending')::int AS pending, count(*) FILTER (WHERE s <> 'wiped' AND s <> 'pending')::int AS total,
                  COALESCE(sum(pending_upload_count) FILTER (WHERE s = 'syncing'), 0)::int AS syncing_scans,
                  count(*) FILTER (WHERE s = 'offline' AND (last_seen_at IS NULL OR last_seen_at < now() - interval '24 hours'))::int AS offline_day,
                  count(*) FILTER (WHERE s = 'disabled' AND wipe_requested_at IS NOT NULL)::int AS wiping
             FROM (SELECT ${deviceStateSql('d')} AS s, d.pending_upload_count, d.last_seen_at, d.wipe_requested_at FROM app.devices d WHERE $1::uuid[] IS NULL OR d.branch_id = ANY($1)) x`,
          [branches],
        )
      ).rows[0];
      const distinct = (
        await client.query<{ model: string; app_version: string | null }>(`SELECT DISTINCT model, app_version FROM app.devices WHERE status <> 'wiped' AND ($1::uuid[] IS NULL OR branch_id = ANY($1))`, [branches])
      ).rows;
      const myBranches = (await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.branches WHERE is_active AND ($1::uuid[] IS NULL OR id = ANY($1)) ORDER BY name`, [auth.scopeAll ? null : auth.branchIds])).rows;
      const profiles = (await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.device_profiles WHERE is_active ORDER BY name`)).rows;
      const pilot = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.devices WHERE is_pilot AND status = 'active'`)).rows[0].n;
      const has = (k: string) => auth.permissions.includes(k);
      return {
        online: t.online, syncing: t.syncing, offline: t.offline, disabled: t.disabled, pending: t.pending, total: t.total,
        syncingScans: t.syncing_scans, offlineOverDay: t.offline_day, wiping: t.wiping, onlineMinutes: ONLINE_MINUTES, pilotCount: pilot,
        models: [...new Set(distinct.map((d) => d.model))].sort(),
        appVersions: [...new Set(distinct.map((d) => d.app_version).filter(Boolean) as string[])].sort(),
        branches: myBranches,
        profiles,
        can: { enrol: has('device.enrol'), manage: has('device.manage'), wipe: has('device.wipe'), release: has('device.release_manage') },
      };
    }),
  );

  app.get('/api/devices/export', read, async (request, reply) => {
    const f = parse(listSchema, request.query);
    const csv = await run(request, async (client, auth) => {
      const w = where(auth, f);
      const rows = (await client.query<DeviceRow>(`${DEVICE_SELECT} WHERE ${w.sql} ORDER BY d.name LIMIT 5000`, w.params)).rows;
      return [
        toCsvRow(['Handheld', 'Model', 'Serial', 'Branch', 'Status', 'Signed in', 'Battery %', 'App version', 'Waiting to sync', 'Last seen']),
        ...rows.map((r) => toCsvRow([r.name, r.model, r.serial_number, r.branch, r.state, r.user_name ?? '', r.battery_pct ?? '', r.app_version ?? '', r.pending_upload_count, r.last_seen_at?.toISOString() ?? ''])),
      ].join('\n');
    });
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="handhelds-${new Date().toISOString().slice(0, 10)}.csv"`).send(csv);
  });

  // ---- One handheld ----
  app.get('/api/devices/:id', read, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = await loadDevice(client, auth, id);
      const d = (
        await client.query<{
          os_version: string | null; reader_firmware: string | null; approved_at: Date | null; approved_by: string | null; last_sync_at: Date | null; storage_used_bytes: string | null;
          storage_total_bytes: string | null; settings_override: Partial<HandheldSettings>; settings_version: number; settings_applied_version: number | null; profile_id: string | null; profile_name: string | null;
        }>(
          `SELECT d.os_version, d.reader_firmware, d.approved_at, u.full_name AS approved_by, d.last_sync_at, d.storage_used_bytes, d.storage_total_bytes, d.settings_override,
                  d.settings_version, d.settings_applied_version, d.profile_id, p.name AS profile_name
             FROM app.devices d LEFT JOIN app.users u ON u.id = d.approved_by LEFT JOIN app.device_profiles p ON p.id = d.profile_id WHERE d.id = $1`,
          [id],
        )
      ).rows[0];
      const profile = d.profile_id ? (await client.query<ProfileRow>(`SELECT ${PROFILE_COLUMNS} FROM app.device_profiles WHERE id = $1`, [d.profile_id])).rows[0] : null;
      const live = (await client.query<{ purpose: string }>(`SELECT purpose::text FROM app.scan_sessions WHERE device_id = $1 AND status = 'scanning' ORDER BY started_at DESC LIMIT 1`, [id])).rows[0];
      const request_ = r.wipe_requested_at && r.state !== 'wiped'
        ? (
            await client.query<{ requested_by: string; name: string; comment: string | null; decision: string }>(
              `SELECT a.requested_by, u.full_name AS name, a.comment, a.decision::text FROM app.approvals a JOIN app.users u ON u.id = a.requested_by WHERE a.entity_type = 'device_wipe' AND a.entity_id = $1 ORDER BY a.step DESC LIMIT 1`,
              [id],
            )
          ).rows[0]
        : undefined;
      return {
        ...view(r),
        osVersion: d.os_version,
        readerFirmware: d.reader_firmware,
        approvedAt: d.approved_at,
        approvedBy: d.approved_by,
        lastSyncAt: d.last_sync_at,
        batteryHours: r.state === 'online' || r.state === 'syncing' ? await batteryHours(client, id, r.battery_pct) : null,
        storageUsed: d.storage_used_bytes === null ? null : Number(d.storage_used_bytes),
        storageTotal: d.storage_total_bytes === null ? null : Number(d.storage_total_bytes),
        activity: live ? (live.purpose === 'assign_tags' ? 'tagging' : 'audit') : null,
        profileId: d.profile_id,
        profile: d.profile_name,
        settings: effectiveSettings(profile, d.settings_override),
        profileSettings: profileSettings(profile),
        changed: Object.keys(d.settings_override),
        settingsVersion: d.settings_version,
        settingsApplied: d.settings_applied_version !== null && d.settings_applied_version >= d.settings_version,
        wipeRequest: request_ ? { by: request_.name, reason: request_.comment, approved: request_.decision === 'approved', mine: request_.requested_by === auth.userId } : null,
        options: SETTING_OPTIONS,
      };
    });
  });

  app.get('/api/devices/:id/activity', read, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      await loadDevice(client, auth, id);
      const rows = (
        await client.query<{ id: string; occurred_at: Date; module: string; summary: string; user_name: string | null }>(
          `SELECT l.id, l.occurred_at, l.module, l.summary, u.full_name AS user_name
             FROM app.activity_log l LEFT JOIN app.users u ON u.id = l.actor_user_id
            WHERE l.actor_device_id = $1 OR (l.entity_type = 'device' AND l.entity_id = $1)
            ORDER BY l.occurred_at DESC, l.seq DESC LIMIT 30`,
          [id],
        )
      ).rows;
      return { items: rows.map((r) => ({ id: r.id, at: r.occurred_at, module: r.module, text: r.summary, by: r.user_name })) };
    });
  });

  app.put('/api/devices/:id/settings', manage, async (request) => {
    const id = idParam(request.params);
    const body = parse(settingsSchema, request.body);
    return run(request, async (client, auth) => {
      const r = await loadDevice(client, auth, id, true);
      requireState(r.state !== 'wiped', 'This handheld was removed.');
      const d = (await client.query<{ settings_version: number; profile_id: string | null }>(`SELECT settings_version, profile_id FROM app.devices WHERE id = $1`, [id])).rows[0];
      requireState(d.settings_version === body.version, 'Someone else changed these settings. Reload and try again.');
      const profile = d.profile_id ? (await client.query<ProfileRow>(`SELECT ${PROFILE_COLUMNS} FROM app.device_profiles WHERE id = $1`, [d.profile_id])).rows[0] : null;
      const base = profileSettings(profile);
      const override: Record<string, unknown> = {};
      if (body.settings) {
        const s = body.settings;
        await branchNames(client, s.allowedBranchIds);
        if (s.allowedBranchIds.length > 0 && !s.allowedBranchIds.includes(r.branch_id)) throw new AuditHttpError(400, "The allowed branches must include the handheld's own branch.");
        // A branch manager cannot widen a handheld into branches they cannot see, or narrow others away
        if (!auth.scopeAll) {
          const outside = (list: string[]) => list.filter((b) => !auth.branchIds.includes(b)).sort().join();
          const now = effectiveSettings(profile, (await client.query<{ o: Partial<HandheldSettings> }>(`SELECT settings_override AS o FROM app.devices WHERE id = $1`, [id])).rows[0].o).allowedBranchIds;
          if (outside(now) !== outside(s.allowedBranchIds) || (now.length > 0 && s.allowedBranchIds.length === 0)) throw new AuditHttpError(403, 'Only your own branches can be changed.');
        }
        for (const key of Object.keys(s) as (keyof HandheldSettings)[]) {
          const a = key === 'allowedBranchIds' ? [...s[key]].sort() : s[key];
          const b = key === 'allowedBranchIds' ? [...base[key]].sort() : base[key];
          if (JSON.stringify(a) !== JSON.stringify(b)) override[key] = s[key];
        }
      }
      await client.query(`UPDATE app.devices SET settings_override = $2::jsonb, settings_version = settings_version + 1, updated_by = $3 WHERE id = $1`, [id, JSON.stringify(override), auth.userId]);
      const changed = Object.keys(override);
      await logDevice(client, who(auth, request), 'settings_changed', changed.length ? `Settings of ${r.name} changed: ${changed.join(', ')}` : `Settings of ${r.name} reset to the profile`, { id, branchId: r.branch_id });
      return { ok: true, version: body.version + 1 };
    });
  });

  app.patch('/api/devices/:id', manage, async (request) => {
    const id = idParam(request.params);
    const b = parse(editSchema, request.body);
    return run(request, async (client, auth) => {
      const r = await loadDevice(client, auth, id, true);
      requireState(r.state !== 'wiped', 'This handheld was removed.');
      if (b.branchId) {
        requireBranch(auth, b.branchId);
        await branchNames(client, [b.branchId]);
      }
      if (b.profileId) await requireProfile(client, b.profileId);
      if (b.name && (await client.query(`SELECT 1 FROM app.devices WHERE name = $1 AND id <> $2`, [b.name, id])).rowCount) throw new AuditHttpError(409, 'Another handheld has that name.');
      const moved = b.branchId !== undefined && b.branchId !== r.branch_id;
      await client.query(
        `UPDATE app.devices SET name = COALESCE($2, name), branch_id = COALESCE($3, branch_id), profile_id = COALESCE($4, profile_id), is_pilot = COALESCE($5, is_pilot),
                settings_version = settings_version + CASE WHEN $6 THEN 1 ELSE 0 END,
                settings_override = CASE WHEN $7 THEN settings_override - 'allowedBranchIds' ELSE settings_override END, updated_by = $8 WHERE id = $1`,
        [id, b.name ?? null, b.branchId ?? null, b.profileId ?? null, b.isPilot ?? null, b.profileId !== undefined || moved, moved, auth.userId],
      );
      if (moved) await endHandheldSessions(client, id, 'Handheld moved to another branch');
      const what = [b.name && 'name', moved && 'branch', b.profileId && 'settings profile', b.isPilot !== undefined && (b.isPilot ? 'added to the pilot group' : 'removed from the pilot group')].filter(Boolean);
      await logDevice(client, who(auth, request), 'edited', `${b.name ?? r.name}: ${what.join(', ') || 'no change'}`, { id, branchId: b.branchId ?? r.branch_id });
      return { ok: true };
    });
  });

  // ---- Sign out, disable, enable ----
  app.post('/api/devices/:id/sign-out', manage, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = await loadDevice(client, auth, id, true);
      requireState(r.user_name !== null, 'Nobody is signed in on this handheld.');
      await endHandheldSessions(client, id, `Signed out by ${auth.fullName}`);
      await logDevice(client, who(auth, request), 'signed_out', `${r.user_name} was signed out of ${r.name}`, { id, branchId: r.branch_id });
      return { ok: true };
    });
  });

  app.post('/api/devices/:id/disable', manage, async (request) => {
    const id = idParam(request.params);
    const b = parse(reasonSchema, request.body);
    return run(request, async (client, auth) => {
      const r = await loadDevice(client, auth, id, true);
      requireState(r.status === 'active', 'Only an active handheld can be disabled.');
      await client.query(`UPDATE app.devices SET status = 'disabled', disabled_reason = $2, updated_by = $3 WHERE id = $1`, [id, b.reason, auth.userId]);
      await endHandheldSessions(client, id, 'Handheld disabled');
      await logDevice(client, who(auth, request), 'disabled', `${r.name} disabled: ${b.reason}`, { id, branchId: r.branch_id });
      return { ok: true };
    });
  });

  app.post('/api/devices/:id/enable', manage, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = await loadDevice(client, auth, id, true);
      requireState(r.status === 'disabled', 'Only a disabled handheld can be enabled.');
      await client.query(
        `UPDATE app.devices
            SET status = 'active', disabled_reason = NULL, wipe_requested_at = NULL, wipe_approved_at = NULL, updated_by = $2
          WHERE id = $1`,
        [id, auth.userId],
      );
      await client.query(`DELETE FROM app.approvals WHERE entity_type = 'device_wipe' AND entity_id = $1`, [id]);
      await logDevice(client, who(auth, request), 'enabled', `${r.name} enabled again`, { id, branchId: r.branch_id });
      return { ok: true };
    });
  });

  app.post('/api/devices/:id/remove', manage, async (request) => {
    const id = idParam(request.params);
    const reason = String((request.body as { reason?: string } | undefined)?.reason ?? '').trim() || 'Removed by admin';
    return run(request, async (client, auth) => {
      const r = await loadDevice(client, auth, id, true);
      requireState(r.status !== 'wiped', 'This handheld is already removed.');
      await client.query(
        `UPDATE app.devices
            SET status = 'wiped', wiped_at = now(), disabled_reason = $2, current_user_id = NULL,
                wipe_requested_at = NULL, wipe_approved_at = NULL, updated_by = $3
          WHERE id = $1`,
        [id, reason, auth.userId],
      );
      await endHandheldSessions(client, id, 'Handheld removed');
      await client.query(`DELETE FROM app.approvals WHERE entity_type = 'device_wipe' AND entity_id = $1`, [id]);
      await logDevice(client, who(auth, request), 'wiped', `${r.name} removed (${reason})`, { id, branchId: r.branch_id });
      return { ok: true };
    });
  });

  // ---- Wipe: asked by one person, approved by another ----
  app.post('/api/devices/:id/wipe-request', manage, async (request) => {
    const id = idParam(request.params);
    const b = parse(reasonSchema, request.body);
    return run(request, async (client, auth) => {
      const r = await loadDevice(client, auth, id, true);
      requireState(r.status === 'active' || r.status === 'disabled', 'This handheld cannot be wiped.');
      requireState(!r.wipe_requested_at, 'A wipe is already requested for this handheld.');
      await client.query(`DELETE FROM app.approvals WHERE entity_type = 'device_wipe' AND entity_id = $1`, [id]);
      await client.query(
        `INSERT INTO app.approvals (company_id, entity_type, entity_id, step, approver_role_id, requested_by, comment, created_by, updated_by)
         VALUES ($1, 'device_wipe', $2, 1, (SELECT r.id FROM app.roles r JOIN app.role_permissions p ON p.role_id = r.id AND p.permission_key = 'device.wipe' LIMIT 1), $3, $4, $3, $3)`,
        [auth.companyId, id, auth.userId, b.reason],
      );
      // Blocked at once, whatever the second person decides
      await client.query(`UPDATE app.devices SET status = 'disabled', disabled_reason = $2, wipe_requested_at = now(), updated_by = $3 WHERE id = $1`, [id, b.reason, auth.userId]);
      await endHandheldSessions(client, id, 'Wipe requested');
      await logDevice(client, who(auth, request), 'wipe_requested', `Wipe of ${r.name} requested: ${b.reason}`, { id, branchId: r.branch_id });
      return { ok: true };
    });
  });

  app.post('/api/devices/:id/wipe-decision', wipe, async (request) => {
    const id = idParam(request.params);
    const b = parse(decisionSchema, request.body);
    return run(request, async (client, auth) => {
      const r = await loadDevice(client, auth, id, true);
      const a = (await client.query<{ id: string; requested_by: string }>(`SELECT id, requested_by FROM app.approvals WHERE entity_type = 'device_wipe' AND entity_id = $1 AND decision = 'pending' FOR UPDATE`, [id])).rows[0];
      requireState(Boolean(a) && r.status === 'disabled', 'No wipe is waiting for approval.');
      if (a.requested_by === auth.userId) throw new AuditHttpError(403, 'You asked for this wipe. Another person must approve it.');
      await client.query(`UPDATE app.approvals SET decision = $2::app.approval_decision, approver_user_id = $3, decided_at = now(), updated_by = $3 WHERE id = $1`, [a.id, b.decision, auth.userId]);
      if (b.decision === 'approved') await client.query(`UPDATE app.devices SET wipe_approved_at = now(), updated_by = $2 WHERE id = $1`, [id, auth.userId]);
      else await client.query(`UPDATE app.devices SET wipe_requested_at = NULL, updated_by = $2 WHERE id = $1`, [id, auth.userId]);
      await logDevice(client, who(auth, request), `wipe_${b.decision}`, `Wipe of ${r.name} ${b.decision}${b.comment ? `: ${b.comment}` : ''}`, { id, branchId: r.branch_id });
      return { ok: true };
    });
  });

  app.post('/api/devices/:id/wipe-withdraw', manage, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = await loadDevice(client, auth, id, true);
      requireState(Boolean(r.wipe_requested_at) && !r.wipe_approved_at && r.status === 'disabled', 'Only a wipe still waiting for approval can be withdrawn.');
      await client.query(`DELETE FROM app.approvals WHERE entity_type = 'device_wipe' AND entity_id = $1`, [id]);
      await client.query(`UPDATE app.devices SET wipe_requested_at = NULL, updated_by = $2 WHERE id = $1`, [id, auth.userId]);
      await logDevice(client, who(auth, request), 'wipe_withdrawn', `Wipe of ${r.name} withdrawn. It stays disabled.`, { id, branchId: r.branch_id });
      return { ok: true };
    });
  });

  // ---- Enrolment ----
  app.get('/api/devices/enrolment-codes', enrolling, async (request) =>
    run(request, async (client, auth) => {
      const branches = branchesInView(auth, viewBranch(request.query));
      await client.query(`UPDATE app.device_enrolment_codes SET status = 'expired' WHERE status = 'active' AND expires_at <= now()`);
      const rows = (
        await client.query<{
          id: string; branch: string; device_name: string; created_at: Date; expires_at: Date; status: string; by_name: string | null;
          device_id: string | null; serial_number: string | null; device_status: string | null; used_at: Date | null;
        }>(
          `SELECT c.id, b.name AS branch, c.device_name, c.created_at, c.expires_at, c.status::text, u.full_name AS by_name,
                  d.id AS device_id, d.serial_number, d.status::text AS device_status, c.used_at
             FROM app.device_enrolment_codes c
             JOIN app.branches b ON b.id = c.branch_id
             LEFT JOIN app.users u ON u.id = c.created_by
             LEFT JOIN app.devices d ON d.id = c.used_by_device_id
            WHERE $1::uuid[] IS NULL OR c.branch_id = ANY($1)
            ORDER BY (d.status = 'pending_approval') DESC NULLS LAST, c.created_at DESC LIMIT 100`,
          [branches],
        )
      ).rows;
      return {
        codes: rows.map((r) => ({
          id: r.id, branch: r.branch, name: r.device_name, createdAt: r.created_at, expiresAt: r.expires_at, usedAt: r.used_at, by: r.by_name, serialNumber: r.serial_number,
          // Only the latest code of a handheld waiting for approval offers Approve and Reject
          status: r.status === 'used' && r.device_status === 'pending_approval' ? 'waiting' : r.status,
          deviceId: r.device_id,
        })),
      };
    }),
  );

  app.get('/api/devices/next-name', enrolling, async (request) =>
    run(request, async (client) => {
      const model = String((request.query as { model?: string }).model ?? 'C72').replace(/[^A-Za-z0-9]/g, '').slice(0, 6) || 'C72';
      // Only this model's own numbering counts
      const pattern = `^CW-${model}-([0-9]{1,4})$`;
      const n = (
        await client.query<{ n: number }>(
          `SELECT COALESCE(max((regexp_match(name, $1))[1]::int), 0) AS n
             FROM (SELECT name FROM app.devices UNION ALL SELECT device_name FROM app.device_enrolment_codes WHERE status = 'active' AND expires_at > now()) x`,
          [pattern],
        )
      ).rows[0].n;
      return { name: `CW-${model}-${String(n + 1).padStart(3, '0')}` };
    }),
  );

  app.post('/api/devices/enrolment-codes', enrolling, async (request, reply) => {
    const b = parse(codeSchema, request.body);
    const out = await run(request, async (client, auth) => {
      requireBranch(auth, b.branchId);
      await branchNames(client, [b.branchId]);
      await requireProfile(client, b.profileId);
      if (
        (
          await client.query(
            `SELECT 1 FROM app.devices WHERE name = $1 AND status NOT IN ('wiped', 'disabled') AND ($2::uuid IS NULL OR id <> $2::uuid)`,
            [b.name, b.forDeviceId ?? null],
          )
        ).rowCount
      ) {
        throw new AuditHttpError(409, 'An active handheld already has that name.');
      }
      // Replace any previous live code for the same name so re-generating a QR / one-time code always works cleanly
      await client.query(
        `UPDATE app.device_enrolment_codes SET status = 'cancelled', updated_by = $2 WHERE device_name = $1 AND status = 'active'`,
        [b.name, auth.userId],
      );
      let code = newEnrolCode();
      while ((await client.query(`SELECT 1 FROM app.device_enrolment_codes WHERE code_hash = $1`, [sha256Hex(normalizeEnrolCode(code))])).rowCount) code = newEnrolCode();
      const row = (
        await client.query<{ id: string; expires_at: Date }>(
          `INSERT INTO app.device_enrolment_codes (company_id, code_hash, branch_id, device_name, profile_id, expires_at, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, now() + ($6 || ' minutes')::interval, $7, $7) RETURNING id, expires_at`,
          [auth.companyId, sha256Hex(normalizeEnrolCode(code)), b.branchId, b.name, b.profileId, ENROL_CODE_MINUTES, auth.userId],
        )
      ).rows[0];
      await logDevice(client, who(auth, request), 'code_created', `Enrolment code created for ${b.name}`, { id: row.id, branchId: b.branchId, type: 'enrolment_code' });
      return { id: row.id, code, expiresAt: row.expires_at };
    });
    // The handheld reads the server address and the code from the QR. The code is shown only now.
    const qr = await QRCode.toString(JSON.stringify({ app: 'rfidams', server: config.handheldServerUrl, code: out.code }), { type: 'svg', margin: 1 });
    return reply.status(201).send({ ...out, qrSvg: qr, server: config.handheldServerUrl });
  });

  app.get('/api/devices/enrolment-codes/:id', enrolling, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = (
        await client.query<{ branch_id: string; status: string; expired: boolean; device_id: string | null; serial_number: string | null; device_status: string | null }>(
          `SELECT c.branch_id, c.status::text, c.expires_at <= now() AS expired, d.id AS device_id, d.serial_number, d.status::text AS device_status
             FROM app.device_enrolment_codes c LEFT JOIN app.devices d ON d.id = c.used_by_device_id WHERE c.id = $1`,
          [id],
        )
      ).rows[0];
      if (!r || (!auth.scopeAll && !auth.branchIds.includes(r.branch_id))) throw new AuditHttpError(404, 'Code not found.');
      return { status: r.status === 'used' && r.device_status === 'pending_approval' ? 'waiting' : r.status === 'active' && r.expired ? 'expired' : r.status, deviceId: r.device_id, serialNumber: r.serial_number };
    });
  });

  app.post('/api/devices/enrolment-codes/:id/cancel', enrolling, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const c = (await client.query<{ branch_id: string; device_name: string; status: string }>(`SELECT branch_id, device_name, status::text FROM app.device_enrolment_codes WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!c || (!auth.scopeAll && !auth.branchIds.includes(c.branch_id))) throw new AuditHttpError(404, 'Code not found.');
      requireState(c.status === 'active', 'Only a code that is still active can be cancelled.');
      await client.query(`UPDATE app.device_enrolment_codes SET status = 'cancelled', updated_by = $2 WHERE id = $1`, [id, auth.userId]);
      await logDevice(client, who(auth, request), 'code_cancelled', `Enrolment code for ${c.device_name} cancelled`, { id, branchId: c.branch_id, type: 'enrolment_code' });
      return { ok: true };
    });
  });

  app.post('/api/devices/:id/approve', enrolling, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = await loadDevice(client, auth, id, true);
      requireState(r.status === 'pending_approval', 'This handheld is not waiting for approval.');
      await client.query(`UPDATE app.devices SET status = 'active', approved_at = now(), approved_by = $2, updated_by = $2 WHERE id = $1`, [id, auth.userId]);
      await logDevice(client, who(auth, request), 'approved', `${r.name} (serial ${r.serial_number}) approved`, { id, branchId: r.branch_id });
      return { ok: true };
    });
  });

  app.post('/api/devices/:id/reject', enrolling, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = await loadDevice(client, auth, id, true);
      requireState(r.status === 'pending_approval', 'This handheld is not waiting for approval.');
      await client.query(`UPDATE app.devices SET status = 'wiped', disabled_reason = 'Enrolment rejected', updated_by = $2 WHERE id = $1`, [id, auth.userId]);
      await logDevice(client, who(auth, request), 'rejected', `Enrolment of ${r.name} (serial ${r.serial_number}) rejected`, { id, branchId: r.branch_id });
      return { ok: true };
    });
  });

  // ---- Settings profiles (company-wide) ----
  const companyWide = (auth: AuthSessionContext) => {
    if (!auth.scopeAll) throw new AuditHttpError(403, 'Profiles apply to every branch. Ask a Company Admin.');
  };

  app.get('/api/devices/profiles', read, async (request) =>
    run(request, async (client, auth) => {
      const rows = (
        await client.query<ProfileRow & { id: string; name: string; devices: number }>(
          `SELECT p.id, p.name, ${PROFILE_COLUMNS.split(', ').map((c) => `p.${c}`).join(', ')},
                  (SELECT count(*)::int FROM app.devices d WHERE d.profile_id = p.id AND d.status <> 'wiped') AS devices
             FROM app.device_profiles p WHERE p.is_active ORDER BY p.name`,
        )
      ).rows;
      return { profiles: rows.map((r) => ({ id: r.id, name: r.name, devices: r.devices, settings: profileSettings(r) })), options: SETTING_OPTIONS, canEdit: auth.scopeAll && auth.permissions.includes('device.manage') };
    }),
  );

  const saveProfile = async (request: FastifyRequest, id: string | null) => {
    const b = parse(profileSchema, request.body);
    return run(request, async (client, auth) => {
      companyWide(auth);
      await branchNames(client, b.allowedBranchIds);
      if ((await client.query(`SELECT 1 FROM app.device_profiles WHERE lower(name) = lower($1) AND id IS DISTINCT FROM $2`, [b.name, id])).rowCount) throw new AuditHttpError(409, 'A profile with that name exists.');
      const v = [b.name, b.rfidPowerDbm, b.gen2Session, b.scanMode, b.autoLockMinutes, b.allowedBranchIds, b.offlineLimitHours, b.weakReadDbm ?? -65, auth.userId];
      let saved = id;
      if (id) {
        const r = await client.query(
          `UPDATE app.device_profiles SET name = $1, rfid_power_dbm = $2, gen2_session = $3, default_scan_mode = $4, auto_lock_minutes = $5, allowed_branch_ids = $6, offline_limit_hours = $7, weak_read_dbm = $8, updated_by = $9 WHERE id = $10 AND is_active`,
          [...v, id],
        );
        if (!r.rowCount) throw new AuditHttpError(404, 'Profile not found.');
        await client.query(`UPDATE app.devices SET settings_version = settings_version + 1 WHERE profile_id = $1`, [id]);
      } else {
        saved = (
          await client.query<{ id: string }>(
            `INSERT INTO app.device_profiles (company_id, name, rfid_power_dbm, gen2_session, default_scan_mode, auto_lock_minutes, allowed_branch_ids, offline_limit_hours, weak_read_dbm, created_by, updated_by)
             VALUES (app.current_company_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id`,
            v,
          )
        ).rows[0].id;
      }
      await logDevice(client, who(auth, request), id ? 'profile_changed' : 'profile_created', `Settings profile "${b.name}" ${id ? 'changed' : 'created'}`, { id: saved, type: 'device_profile' });
      return { id: saved };
    });
  };
  app.post('/api/devices/profiles', manage, async (request, reply) => reply.status(201).send(await saveProfile(request, null)));
  app.put('/api/devices/profiles/:id', manage, async (request) => saveProfile(request, idParam(request.params)));

  app.post('/api/devices/profiles/:id/retire', manage, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      companyWide(auth);
      const used = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.devices WHERE profile_id = $1 AND status <> 'wiped'`, [id])).rows[0].n;
      requireState(used === 0, `${used} handheld(s) use this profile. Move them to another one first.`);
      const left = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.device_profiles WHERE is_active AND id <> $1`, [id])).rows[0].n;
      requireState(left > 0, 'Keep at least one profile.');
      const r = (await client.query<{ name: string }>(`UPDATE app.device_profiles SET is_active = false, updated_by = $2 WHERE id = $1 AND is_active RETURNING name`, [id, auth.userId])).rows[0];
      if (!r) throw new AuditHttpError(404, 'Profile not found.');
      await logDevice(client, who(auth, request), 'profile_retired', `Settings profile "${r.name}" retired`, { id, type: 'device_profile' });
      return { ok: true };
    });
  });

  // Used by the enrolment window to show the minimum version next to the list
  app.get('/api/devices/rules', read, async (request) => run(request, (client) => getDeviceRules(client)));
}
