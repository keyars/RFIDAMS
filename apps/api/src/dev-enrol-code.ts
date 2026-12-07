/**
 * Development only: make a fresh one-time enrolment code for the mobile app and write it, with the dev
 * sign-in details, to apps/mobile/.env.local so the enrol screen is prefilled.
 *   npm run dev:enrol-code            (from apps/api)
 * The code works once and lasts 8 hours. Never available in production.
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { pool } from './db.js';
import { newEnrolCode, normalizeEnrolCode } from './lib/enrolment.js';
import { sha256Hex } from './security/crypto.js';
import { DEV_HANDHELD_LOGINS, DEV_PIN } from './seed-dev-auth.js';

if (config.isProd) throw new Error('Not available in production.');

const company = (await pool.query<{ id: string }>(`SELECT id FROM app.companies ORDER BY created_at LIMIT 1`)).rows[0];
const branch = (await pool.query<{ id: string; code: string }>(`SELECT id, code FROM app.branches WHERE company_id = $1 ORDER BY code LIMIT 1`, [company.id])).rows[0];
const profile = (await pool.query<{ id: string }>(`SELECT id FROM app.device_profiles WHERE company_id = $1 ORDER BY name = 'Standard' DESC LIMIT 1`, [company.id])).rows[0];
const admin = (await pool.query<{ id: string }>(`SELECT id FROM app.users WHERE company_id = $1 AND email = 'sara.thomas@company.example'`, [company.id])).rows[0];
await pool.query(`UPDATE app.device_enrolment_codes SET status = 'expired' WHERE status = 'active' AND device_name LIKE 'CW-MOB-%'`);
// A test handheld that lost its local data (simulator reset, wipe preview) must be able to enrol again.
await pool.query(`UPDATE app.devices SET status = 'wiped', wiped_at = now(), current_user_id = NULL WHERE name LIKE 'CW-MOB-%' AND status <> 'wiped'`);

// Development only: the prefilled code stays valid for a working day instead of 15 minutes.
const DEV_CODE_MINUTES = 8 * 60;
const code = newEnrolCode();
const name = `CW-MOB-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
await pool.query(
  `INSERT INTO app.device_enrolment_codes (company_id, code_hash, branch_id, device_name, profile_id, expires_at, created_by, updated_by)
   VALUES ($1, $2, $3, $4, $5, now() + ($6 || ' minutes')::interval, $7, $7)`,
  [company.id, sha256Hex(normalizeEnrolCode(code)), branch.id, name, profile?.id ?? null, DEV_CODE_MINUTES, admin?.id ?? null],
);

const login = [...DEV_HANDHELD_LOGINS][0];
const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../mobile/.env.local');
await writeFile(target, `EXPO_PUBLIC_DEV_ENROL_CODE=${code}\nEXPO_PUBLIC_API_PORT=${config.port}\nEXPO_PUBLIC_DEV_LOGIN=${login}\nEXPO_PUBLIC_DEV_PIN=${DEV_PIN}\n`);
console.log(`Enrolment code ${code} for ${name} (${branch.code}), valid ${DEV_CODE_MINUTES} minutes. Written to ${target}`);
await pool.end();
