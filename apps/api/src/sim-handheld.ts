/**
 * Development-only stand-in for the handheld app: calls the real handheld routes of a running API.
 *
 *   npm run sim:handheld -- transfers
 *   npm run sim:handheld -- dispatch TR-130 [--skip 1] [--codes AST-000501,AST-000502]
 *   npm run sim:handheld -- receive TR-130 [--skip 2] [--damaged 1]
 *   npm run sim:handheld -- checkout EMP-1042 --codes AST-000501 [--days 7]
 *   npm run sim:handheld -- checkin --codes AST-000501 [--damaged 1]
 *   npm run sim:handheld -- move <location-id> --codes AST-000501
 *
 * "Scanning" means sending the EPCs of the listed assets. Assets without a tag cannot be scanned.
 */
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { pool } from './db.js';
import { generateTotpCode } from './security/crypto.js';
import { DEV_ACCOUNTS, DEV_PASSWORD } from './seed-dev-auth.js';

const BASE = process.env.SIM_API_URL || `http://127.0.0.1:${config.port}`;
const [command, ...args] = process.argv.slice(2);

const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

let cookie = '';

async function call<T>(url: string, body?: unknown, deviceId?: string): Promise<T> {
  const res = await fetch(`${BASE}${url}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), cookie, ...(deviceId ? { 'x-device-id': deviceId } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c.endsWith('='));
  if (set.length) cookie = set.join('; ');
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `${url} failed with ${res.status}`);
  return json;
}

async function signIn() {
  const account = DEV_ACCOUNTS[0];
  await call('/api/auth/login', { email: account.email, password: DEV_PASSWORD });
  await call('/api/auth/mfa/verify', { code: generateTotpCode(account.totpSecret) });
}

async function deviceIn(branchId: string) {
  const d = (await pool.query<{ id: string; name: string }>(`SELECT id, name FROM app.devices WHERE status = 'active' AND branch_id = $1 ORDER BY name LIMIT 1`, [branchId])).rows[0];
  if (!d) throw new Error('That branch has no active handheld.');
  return d;
}

async function transferByCode(code: string) {
  const t = (
    await pool.query<{ id: string; status: string; from_branch_id: string; to_branch_id: string; to_location_id: string | null }>(
      `SELECT id, status::text, from_branch_id, to_branch_id, to_location_id FROM app.transfers WHERE upper(transfer_code) = upper($1)`,
      [code],
    )
  ).rows[0];
  if (!t) throw new Error(`No transfer ${code}.`);
  return t;
}

/** EPCs of the assets to scan: the transfer's open lines, or the codes given with --codes. */
async function tags(transferId: string): Promise<string[]> {
  const codes = flag('codes')?.split(',').map((c) => c.trim().toUpperCase());
  const rows = (
    await pool.query<{ asset_code: string; epc: string | null }>(
      codes
        ? `SELECT a.asset_code, g.epc FROM app.assets a LEFT JOIN app.asset_tags g ON g.asset_id = a.id AND g.state = 'active' WHERE a.asset_code = ANY($1::text[]) ORDER BY a.asset_code`
        : `SELECT a.asset_code, g.epc FROM app.transfer_items i JOIN app.assets a ON a.id = i.asset_id
             LEFT JOIN app.asset_tags g ON g.asset_id = a.id AND g.state = 'active' WHERE i.transfer_id = $1 AND i.is_open ORDER BY a.asset_code`,
      [codes ?? transferId],
    )
  ).rows;
  const untagged = rows.filter((r) => !r.epc);
  if (untagged.length) console.log(`No tag, cannot be scanned: ${untagged.map((r) => r.asset_code).join(', ')}`);
  const skip = Number(flag('skip') ?? 0);
  const scanned = rows.filter((r) => r.epc).slice(skip);
  if (scanned.length === 0) throw new Error('Nothing to scan. Pick tagged assets, or pass --codes.');
  return scanned.map((r) => r.epc!);
}

/** The handheld of the branch where the first asset in --codes is registered. */
async function deviceForCodes() {
  const code = flag('codes')?.split(',')[0]?.trim().toUpperCase();
  if (!code) throw new Error('Pass --codes AST-…,AST-…');
  const a = (await pool.query<{ branch_id: string }>(`SELECT branch_id FROM app.assets WHERE asset_code = $1`, [code])).rows[0];
  if (!a) throw new Error(`No asset ${code}.`);
  return deviceIn(a.branch_id);
}

// A 1×1 image stands in for the signature drawn on the handheld
const SIGNATURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==';

async function main() {
  if (config.isProd) throw new Error('The handheld simulator is for development only.');
  await signIn();

  if (command === 'transfers') {
    const rows = (await pool.query(`SELECT transfer_code, status::text, item_count FROM app.transfers WHERE status IN ('approved', 'in_transit') ORDER BY created_at`)).rows;
    console.log(rows.length ? rows : 'No transfer is waiting to be scanned out or in.');
  } else if (command === 'dispatch' && args[0]) {
    const t = await transferByCode(args[0]);
    const device = await deviceIn(t.from_branch_id);
    console.log(`${device.name}:`, await call(`/api/handheld/transfers/${t.id}/dispatch`, { epcs: await tags(t.id) }, device.id));
  } else if (command === 'receive' && args[0]) {
    const t = await transferByCode(args[0]);
    const device = await deviceIn(t.to_branch_id);
    const toLocationId =
      t.to_location_id ??
      (await pool.query<{ id: string }>(`SELECT id FROM app.locations WHERE branch_id = $1 AND is_active = true ORDER BY nlevel(path) DESC, name LIMIT 1`, [t.to_branch_id])).rows[0].id;
    const epcs = await tags(t.id);
    console.log(`${device.name}:`, await call(`/api/handheld/transfers/${t.id}/receive`, { epcs, toLocationId, damagedEpcs: epcs.slice(0, Number(flag('damaged') ?? 0)) }, device.id));
  } else if (command === 'checkout' && args[0]) {
    const device = await deviceForCodes();
    const days = Number(flag('days') ?? 0);
    const dueDate = days ? new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10) : undefined;
    console.log(`${device.name}:`, await call('/api/handheld/checkouts', { badge: args[0], epcs: await tags(''), dueDate, signature: SIGNATURE, clientRef: randomUUID() }, device.id));
  } else if (command === 'checkin') {
    const device = await deviceForCodes();
    const epcs = await tags('');
    console.log(`${device.name}:`, await call('/api/handheld/checkins', { epcs, damagedEpcs: epcs.slice(0, Number(flag('damaged') ?? 0)) }, device.id));
  } else if (command === 'move' && args[0]) {
    const device = await deviceForCodes();
    console.log(`${device.name}:`, await call('/api/handheld/moves', { epcs: await tags(''), toLocationId: args[0] }, device.id));
  } else {
    console.log('Usage: npm run sim:handheld -- transfers | dispatch <TR> | receive <TR> | checkout <employee> | checkin | move <location-id>  [--codes A,B] [--skip n] [--damaged n] [--days n]');
  }
}

main()
  .catch((err: Error) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
