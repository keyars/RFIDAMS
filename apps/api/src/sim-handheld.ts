/**
 * Development-only stand-in for the handheld app: calls the real handheld routes of a running API.
 *
 * Its own handheld, through the real flow (keys are kept in apps/api/.files/sim):
 *   npm run sim:handheld -- enrol <code> [--serial SIM-0001] [--model C72] [--version 2.4.1]
 *   npm run sim:handheld -- status | heartbeat [--battery 76] [--pending 0] | signin [--user sthomas] [--pin 246810]
 *   npm run sim:handheld -- update          install the offered app version (downloads and checks it)
 *   npm run sim:handheld -- wipe            confirm an approved wipe
 *
 * Seeded handhelds (borrows the handheld for one command, then gives its key back):
 *   npm run sim:handheld -- fleet [--count 30]      make handhelds report in, so they show as online
 *   npm run sim:handheld -- transfers
 *   npm run sim:handheld -- dispatch TR-130 [--skip 1] [--codes AST-000501,AST-000502]
 *   npm run sim:handheld -- receive TR-130 [--skip 2] [--damaged 1]
 *   npm run sim:handheld -- checkout EMP-1042 --codes AST-000501 [--days 7]
 *   npm run sim:handheld -- checkin --codes AST-000501 [--damaged 1]
 *   npm run sim:handheld -- move <location-id> --codes AST-000501
 *   npm run sim:handheld -- call <device-id> <path> [json]     any handheld route
 *
 * "Scanning" means sending the EPCs of the listed assets. Assets without a tag cannot be scanned.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { pool } from './db.js';
import { adoptDevice } from './handheld/dev.js';
import { createDeviceKeys, signedHeaders } from './handheld/protocol.js';
import { DEV_ACCOUNTS, DEV_PIN } from './seed-dev-auth.js';

const BASE = process.env.SIM_API_URL || `http://127.0.0.1:${config.port}`;
const STATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.files/sim/handheld.json');
const [command, ...args] = process.argv.slice(2);

const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function send<T>(method: string, url: string, headers: Record<string, string>, body: string): Promise<T> {
  const res = await fetch(`${BASE}${url}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body || undefined });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `${url} failed with ${res.status}`);
  return json;
}

let devUser = '';
/** One call on a seeded handheld, as the development Company Admin. */
async function call<T>(url: string, body: unknown, deviceId: string): Promise<T> {
  devUser ||= (await pool.query<{ id: string }>(`SELECT id FROM app.users WHERE email = $1`, [DEV_ACCOUNTS[0].email])).rows[0].id;
  const handheld = await adoptDevice(deviceId, devUser);
  try {
    const method = body === undefined ? 'GET' : 'POST';
    const text = body === undefined ? '' : JSON.stringify(body);
    return await send<T>(method, url, handheld.headers(method, url, text), text);
  } finally {
    await handheld.release();
  }
}

// ---- The simulator's own handheld ----
interface Own {
  deviceId: string;
  serial: string;
  model: string;
  appVersion: string;
  privateKeyPem: string;
  token?: string;
  pendingWipe?: boolean;
}
const save = async (own: Own) => {
  await mkdir(path.dirname(STATE), { recursive: true });
  await writeFile(STATE, JSON.stringify(own, null, 2), { mode: 0o600 });
};
const load = async (): Promise<Own> =>
  JSON.parse(
    await readFile(STATE, 'utf8').catch(() => {
      throw new Error('This simulator has no handheld yet. Run: npm run sim:handheld -- enrol <code>');
    }),
  ) as Own;
const versionCode = (v: string) => v.split('.').reduce((n, part) => n * 100 + Number(part), 0);

async function own<T>(o: Own, url: string, body?: unknown): Promise<T> {
  const method = body === undefined ? 'GET' : 'POST';
  const text = body === undefined ? '' : JSON.stringify(body);
  const headers = { 'x-device-id': o.deviceId, ...(o.token ? { authorization: `Handheld ${o.token}` } : {}), ...signedHeaders(o.privateKeyPem, method, url, text) };
  return send<T>(method, url, headers, text);
}

interface Beat {
  status: string;
  wipe?: boolean;
  settings?: { version: number };
  update?: { releaseId: string; versionName: string; sha256: string } | null;
}
async function beat(o: Own, applied?: number): Promise<Beat> {
  return own<Beat>(o, '/api/handheld/heartbeat', {
    batteryPct: Number(flag('battery') ?? 76), pendingUploads: Number(flag('pending') ?? 0), appVersion: o.appVersion, appVersionCode: versionCode(o.appVersion),
    osVersion: 'Android 11', network: 'wifi', readerConnected: true, storageUsedBytes: 2_254_857_830, storageTotalBytes: 17_179_869_184, synced: true,
    ...(applied ? { settingsVersion: applied } : {}),
  });
}

async function ownCommand(): Promise<boolean> {
  if (command === 'enrol' && args[0]) {
    const keys = createDeviceKeys();
    const serial = flag('serial') ?? `SIM-${randomUUID().slice(0, 8).toUpperCase()}`;
    const model = flag('model') ?? 'C72';
    const appVersion = flag('version') ?? '2.4.1';
    const text = JSON.stringify({ code: args[0], publicKey: keys.publicKeyPem, serialNumber: serial, model, osVersion: 'Android 11', appVersion, appVersionCode: versionCode(appVersion) });
    const out = await send<{ deviceId: string; name: string; status: string }>('POST', '/api/handheld/enrol', signedHeaders(keys.privateKeyPem, 'POST', '/api/handheld/enrol', text), text);
    await save({ deviceId: out.deviceId, serial, model, appVersion, privateKeyPem: keys.privateKeyPem });
    console.log(`${out.name} (serial ${serial}) enrolled. Approve it on Devices › Enrolment.`);
  } else if (command === 'status') {
    console.log(await own(await load(), '/api/handheld/enrol/status'));
  } else if (command === 'signin') {
    const o = await load();
    const out = await own<{ token: string; user: { name: string } }>({ ...o, token: undefined }, '/api/handheld/sign-in', { loginId: flag('user') ?? 'sthomas', pin: flag('pin') ?? DEV_PIN });
    await save({ ...o, token: out.token });
    console.log(`Signed in as ${out.user.name}.`);
  } else if (command === 'heartbeat') {
    const o = await load();
    const first = await beat(o);
    // A second report confirms the settings were applied
    console.log(first.settings ? await beat(o, first.settings.version) : first);
    if (first.wipe) console.log('A wipe is approved. Run: npm run sim:handheld -- wipe');
  } else if (command === 'update') {
    const o = await load();
    const offer = (await beat(o)).update;
    if (!offer) return console.log('No update is offered to this handheld.'), true;
    const url = `/api/handheld/releases/${offer.releaseId}/download`;
    const res = await fetch(`${BASE}${url}`, { headers: { 'x-device-id': o.deviceId, ...signedHeaders(o.privateKeyPem, 'GET', url) } });
    const data = Buffer.from(await res.arrayBuffer());
    const ok = res.ok && createHash('sha256').update(data).digest('hex') === offer.sha256;
    await own(o, `/api/handheld/releases/${offer.releaseId}/result`, ok ? { ok } : { ok, reason: res.ok ? 'The downloaded file did not match its SHA-256' : `Download failed (${res.status})` });
    if (!ok) throw new Error('The update failed and was reported.');
    const next = { ...o, appVersion: offer.versionName };
    await save(next);
    await beat(next);
    console.log(`Installed ${offer.versionName} (${data.length} bytes, SHA-256 checked).`);
  } else if (command === 'wipe') {
    console.log(await own(await load(), '/api/handheld/wipe/confirm', {}));
  } else if (command === 'fleet') {
    const devices = (await pool.query<{ id: string; app_version: string | null; app_version_code: number | null }>(
      `SELECT id, app_version, app_version_code FROM app.devices WHERE status = 'active' AND public_key LIKE '%SYN%' ORDER BY name LIMIT $1`, [Number(flag('count') ?? 30)])).rows;
    for (const [i, d] of devices.entries()) {
      await call('/api/handheld/heartbeat', { batteryPct: 35 + ((i * 17) % 65), pendingUploads: i % 7 === 3 ? 40 + i * 9 : 0, network: 'wifi', synced: true, ...(d.app_version ? { appVersion: d.app_version } : {}), ...(d.app_version_code ? { appVersionCode: d.app_version_code } : {}) }, d.id);
    }
    console.log(`${devices.length} handheld(s) reported in. They show as online for 15 minutes.`);
  } else if (command === 'call' && args[0] && args[1]) {
    console.log(JSON.stringify(await call(args[1], args[2] ? JSON.parse(args[2]) : undefined, args[0])));
  } else {
    return false;
  }
  return true;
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
  if (await ownCommand()) return;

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
    console.log('Commands: enrol <code> | status | signin | heartbeat | update | wipe | fleet | transfers | dispatch <TR> | receive <TR> | checkout <employee> | checkin | move <location-id> | call <device> <path> [json]');
  }
}

main()
  .catch((err: Error) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
