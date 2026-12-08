import { logActivity } from './activity.js';
import type { PoolClient } from 'pg';

/**
 * Rules shared by the Devices pages, the handheld API, the Dashboard, the sidebar and reports.
 * There is one definition of "online" and one of a handheld's effective settings.
 */

export const ONLINE_MINUTES = 15;

const recent = (a: string) => `${a}.last_seen_at >= now() - interval '${ONLINE_MINUTES} minutes'`;

/** pending | online | syncing | offline | disabled | wiped */
export const deviceStateSql = (a: string) =>
  `CASE WHEN ${a}.status = 'pending_approval' THEN 'pending'
        WHEN ${a}.status = 'disabled' THEN 'disabled'
        WHEN ${a}.status = 'wiped' THEN 'wiped'
        WHEN ${recent(a)} AND ${a}.pending_upload_count > 0 THEN 'syncing'
        WHEN ${recent(a)} THEN 'online'
        ELSE 'offline' END`;

/** Reported recently (online or syncing). */
export const deviceOnlineSql = (a: string) => `(${a}.status = 'active' AND ${recent(a)})`;
/** Part of the fleet: approved and not removed. */
export const deviceFleetSql = (a: string) => `${a}.status IN ('active', 'disabled')`;

export interface HandheldSettings {
  rfidPowerDbm: number;
  gen2Session: 'S0' | 'S1' | 'S2' | 'S3';
  scanMode: 'rfid' | 'barcode';
  autoLockMinutes: number;
  /** Empty means every branch the signed-in user may use. */
  allowedBranchIds: string[];
  offlineLimitHours: number;
}

/** What a handheld receives: its own settings plus company rules that apply to every handheld. */
export type HandheldView = HandheldSettings & { autoCompleteIdleSeconds: number; badgeSignIn: boolean; weakReadDbm: number };

export const SETTING_OPTIONS = {
  gen2Session: ['S0', 'S1', 'S2', 'S3'] as const,
  scanMode: ['rfid', 'barcode'] as const,
  autoLockMinutes: [1, 2, 5, 10, 15, 30],
  offlineLimitHours: [24, 48, 72, 168],
};

export interface ProfileRow {
  rfid_power_dbm: number;
  gen2_session: HandheldSettings['gen2Session'];
  default_scan_mode: HandheldSettings['scanMode'];
  auto_lock_minutes: number;
  allowed_branch_ids: string[];
  offline_limit_hours: number;
  weak_read_dbm?: number | null;
}

export const PROFILE_COLUMNS = `rfid_power_dbm, gen2_session, default_scan_mode, auto_lock_minutes, allowed_branch_ids, offline_limit_hours, weak_read_dbm`;

const DEFAULTS: ProfileRow = { rfid_power_dbm: 20, gen2_session: 'S1', default_scan_mode: 'rfid', auto_lock_minutes: 5, allowed_branch_ids: [], offline_limit_hours: 72 };

export const profileSettings = (p: ProfileRow | null | undefined): HandheldSettings => {
  const r = p ?? DEFAULTS;
  return {
    rfidPowerDbm: r.rfid_power_dbm,
    gen2Session: r.gen2_session,
    scanMode: r.default_scan_mode,
    autoLockMinutes: r.auto_lock_minutes,
    allowedBranchIds: r.allowed_branch_ids ?? [],
    offlineLimitHours: r.offline_limit_hours,
  };
};

/** Profile values, replaced by anything changed on this handheld. */
export const effectiveSettings = (profile: ProfileRow | null | undefined, override: Partial<HandheldSettings> | null): HandheldSettings => ({
  ...profileSettings(profile),
  ...(override ?? {}),
});

export async function settingsFor(client: PoolClient, deviceId: string): Promise<{ settings: HandheldView; version: number }> {
  const r = (
    await client.query<ProfileRow & { settings_override: Partial<HandheldSettings>; settings_version: number; profile_id: string | null }>(
      `SELECT d.settings_override, d.settings_version, d.profile_id, ${PROFILE_COLUMNS.split(', ').map((c) => `p.${c}`).join(', ')}
         FROM app.devices d LEFT JOIN app.device_profiles p ON p.id = d.profile_id WHERE d.id = $1`,
      [deviceId],
    )
  ).rows[0];
  const company = (await client.query<{ s: Record<string, any> | null }>(`SELECT settings AS s FROM app.companies LIMIT 1`)).rows[0]?.s ?? {};
  const base = effectiveSettings(r.profile_id ? r : null, r.settings_override);
  // The company's offline limit is the most any handheld may be given
  const limit = company.security?.handheld?.offline_limit_hours;
  return {
    settings: {
      ...base,
      ...(typeof limit === 'number' ? { offlineLimitHours: Math.min(base.offlineLimitHours, limit) } : {}),
      autoCompleteIdleSeconds: typeof company.audit?.auto_complete_idle_seconds === 'number' ? company.audit.auto_complete_idle_seconds : 10,
      badgeSignIn: company.security?.handheld?.badge_sign_in === true,
      weakReadDbm: typeof r?.weak_read_dbm === 'number' ? r.weak_read_dbm : (typeof company.security?.handheld?.weak_read_dbm === 'number' ? company.security.handheld.weak_read_dbm : -65),
    },
    version: r.settings_version,
  };
}

export interface DeviceRules {
  minVersionName: string | null;
  minVersionCode: number;
  releaseCertSha256: string | null;
}

export async function getDeviceRules(client: PoolClient): Promise<DeviceRules> {
  const s = (await client.query<{ d: Record<string, unknown> | null }>(`SELECT settings->'devices' AS d FROM app.companies LIMIT 1`)).rows[0]?.d ?? {};
  return {
    minVersionName: typeof s.min_version_name === 'string' ? s.min_version_name : null,
    minVersionCode: typeof s.min_version_code === 'number' ? s.min_version_code : 0,
    releaseCertSha256: typeof s.release_cert_sha256 === 'string' ? s.release_cert_sha256 : null,
  };
}

export async function setDeviceRules(client: PoolClient, patch: Record<string, unknown>) {
  await client.query(`UPDATE app.companies SET settings = jsonb_set(settings, '{devices}', COALESCE(settings->'devices', '{}'::jsonb) || $1::jsonb, true)`, [JSON.stringify(patch)]);
}

/** Part of a 10% rollout: the same handhelds every time. */
export const bucketSql = (id: string) => `(('x' || substr(md5(${id}::text), 1, 6))::bit(24)::int % 100)`;

/** Is this handheld offered the release being rolled out? $-free SQL over aliases `ro` (rollout) and `d` (device). */
export const inRolloutSql = (ro: string, d: string) =>
  `(NOT ${ro}.paused AND CASE WHEN ${ro}.target = 'group' THEN ${d}.is_pilot ELSE ${bucketSql(`${d}.id`)} < ${ro}.percent END)`;

export interface Offer {
  releaseId: string;
  versionName: string;
  versionCode: number;
  sha256: string;
  sizeBytes: number;
  installTiming: string;
  whatsNew: string | null;
}

/** The newest version this handheld should install, if it is newer than what it runs. */
export async function updateOffer(client: PoolClient, deviceId: string): Promise<Offer | null> {
  const r = (
    await client.query<{ id: string; version_name: string; version_code: number; sha256: string; size_bytes: string; install_timing: string; whats_new: string | null }>(
      `SELECT r.id, r.version_name, r.version_code, r.sha256, f.size_bytes, r.install_timing, r.whats_new
         FROM app.devices d
         JOIN app.apk_releases r ON r.version_code > COALESCE(d.app_version_code, 0)
         JOIN app.files f ON f.id = r.file_id
         LEFT JOIN app.apk_rollouts ro ON ro.release_id = r.id
        WHERE d.id = $1 AND d.status = 'active'
          AND (r.status = 'released' OR (r.status = 'rolling_out' AND ${inRolloutSql('ro', 'd')}))
        ORDER BY r.version_code DESC LIMIT 1`,
      [deviceId],
    )
  ).rows[0];
  if (!r) return null;
  return { releaseId: r.id, versionName: r.version_name, versionCode: r.version_code, sha256: r.sha256.trim(), sizeBytes: Number(r.size_bytes), installTiming: r.install_timing, whatsNew: r.whats_new };
}

/** Ends every handheld sign-in on a device. */
export async function endHandheldSessions(client: PoolClient, deviceId: string, reason: string) {
  await client.query(`UPDATE app.sessions SET revoked_at = now(), revoked_reason = $2 WHERE device_id = $1 AND revoked_at IS NULL`, [deviceId, reason]);
  await client.query(`UPDATE app.devices SET current_user_id = NULL WHERE id = $1`, [deviceId]);
}

export async function logDevice(
  client: PoolClient,
  who: { companyId: string; userId: string | null; ip?: string | null; deviceActor?: boolean },
  action: string,
  summary: string,
  device: { id: string | null; branchId?: string | null; type?: string },
) {
  await logActivity(client, { companyId: who.companyId, userId: who.userId, deviceId: who.deviceActor ? device.id : null, ip: who.ip ?? null }, { category: 'device', module: 'devices', action, entityType: device.type ?? 'device', entityId: device.id, branchId: device.branchId ?? null, summary });
}
