import { config } from '../config.js';
import { pool } from '../db.js';
import { handheldToken } from '../middleware/handheld.js';
import { createDeviceKeys, signedHeaders, type DeviceKeys } from './protocol.js';

/**
 * Development and tests only: take over a seeded handheld so it can make signed requests
 * without going through enrolment and a PIN. Never available in production.
 */
export interface DevHandheld {
  deviceId: string;
  headers(method: string, url: string, body?: string): Record<string, string>;
  release(): Promise<void>;
}

export async function adoptDevice(deviceId: string, userId: string): Promise<DevHandheld> {
  if (config.isProd) throw new Error('Not available in production.');
  const keys: DeviceKeys = createDeviceKeys();
  const d = (await pool.query<{ company_id: string; public_key: string; current_user_id: string | null }>(`SELECT company_id, public_key, current_user_id FROM app.devices WHERE id = $1`, [deviceId])).rows[0];
  if (!d) throw new Error('No such handheld.');
  await pool.query(`UPDATE app.devices SET public_key = $2 WHERE id = $1`, [deviceId, keys.publicKeyPem]);
  const sid = (
    await pool.query<{ id: string }>(
      `INSERT INTO app.sessions (company_id, user_id, client, device_id, expires_at, user_agent, mfa_passed_at)
       VALUES ($1, $2, 'handheld', $3, now() + interval '12 hours', 'development handheld', now()) RETURNING id`,
      [d.company_id, userId, deviceId],
    )
  ).rows[0].id;
  const token = handheldToken({ sid, uid: userId, cid: d.company_id, did: deviceId });
  return {
    deviceId,
    headers: (method, url, body = '') => ({ 'x-device-id': deviceId, authorization: `Handheld ${token}`, ...signedHeaders(keys.privateKeyPem, method, url, body) }),
    async release() {
      await pool.query(`DELETE FROM app.sessions WHERE id = $1`, [sid]);
      await pool.query(`UPDATE app.devices SET public_key = $2, current_user_id = $3 WHERE id = $1`, [deviceId, d.public_key, d.current_user_id]);
    },
  };
}
