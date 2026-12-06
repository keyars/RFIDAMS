import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { withAppApi, withTenantContext } from '../db.js';
import { CLOCK_WINDOW_MS, signingString, verifySignature } from '../handheld/protocol.js';
import { getDeviceRules, settingsFor } from '../lib/devices.js';
import { signJwt, verifyJwt } from '../security/crypto.js';
import { loadUserContext, type AuthSessionContext } from './auth.js';

/**
 * Handheld requests never use web cookies. Every one is signed with the handheld's own key;
 * scanning also needs the person signed in on that handheld with their PIN.
 */

export interface SignedDevice {
  id: string;
  companyId: string;
  status: 'pending_approval' | 'active' | 'disabled' | 'wiped';
}

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer;
    handheld?: SignedDevice;
  }
}

export const HANDHELD_SESSION_HOURS = 12;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_HANDHELD_BODY = 12 * 1024 * 1024;

interface HandheldJwt extends Record<string, unknown> {
  typ: 'handheld';
  sid: string;
  uid: string;
  cid: string;
  did: string;
}

export const handheldToken = (p: Omit<HandheldJwt, 'typ'>) => signJwt({ typ: 'handheld', ...p }, HANDHELD_SESSION_HOURS * 3600);

/** Keeps the exact bytes of handheld requests, which is what the handheld signed. */
export function captureHandheldBodies(app: FastifyInstance) {
  app.addHook('preParsing', async (request, _reply, payload) => {
    if (!request.url.startsWith('/api/handheld/')) return payload;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of payload) {
      size += (chunk as Buffer).length;
      if (size > MAX_HANDHELD_BODY) throw Object.assign(new Error('Request is too large.'), { statusCode: 413 });
      chunks.push(chunk as Buffer);
    }
    request.rawBody = Buffer.concat(chunks);
    return Object.assign(Readable.from([request.rawBody]), { receivedEncodedLength: request.rawBody.length });
  });
}

const header = (request: FastifyRequest, name: string) => String(request.headers[name] ?? '');

/** Checks time window and signature against a key. The nonce is stored by the caller, which knows the company. */
export function checkSignature(request: FastifyRequest, publicKeyPem: string): string | null {
  const time = header(request, 'x-device-time');
  const nonce = header(request, 'x-device-nonce');
  const signature = header(request, 'x-device-signature');
  if (!time || !signature || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) return 'The request is not signed.';
  if (!(Math.abs(Date.now() - Number(time)) <= CLOCK_WINDOW_MS)) return 'The handheld clock is wrong. Set it to the correct time.';
  const text = signingString(request.method, request.url, time, nonce, request.rawBody ?? '');
  return verifySignature(publicKeyPem, text, signature) ? null : 'The request signature does not match this handheld.';
}

async function signedDevice(request: FastifyRequest): Promise<{ device: SignedDevice } | { error: string; status: number }> {
  const id = header(request, 'x-device-id');
  if (!UUID_RE.test(id)) return { status: 400, error: 'Missing or invalid x-device-id header.' };
  const d = (await withAppApi((c) => c.query<{ id: string; company_id: string; public_key: string; status: SignedDevice['status'] }>(`SELECT * FROM app.auth_find_device($1)`, [id]))).rows[0];
  if (!d) return { status: 401, error: 'Device is not enrolled.' };
  const bad = checkSignature(request, d.public_key);
  if (bad) return { status: 401, error: bad };
  const fresh = await withTenantContext({ companyId: d.company_id, scopeAll: true }, (c) =>
    c.query(`INSERT INTO app.device_request_nonces (company_id, device_id, nonce) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [d.company_id, d.id, header(request, 'x-device-nonce')]),
  );
  if (!fresh.rowCount) return { status: 401, error: 'This request was already received.' };
  return { device: { id: d.id, companyId: d.company_id, status: d.status } };
}

/** The request comes from a known handheld, whatever its state. For enrolment status, reports and wipe. */
export async function requireSignedDevice(request: FastifyRequest, reply: FastifyReply) {
  const r = await signedDevice(request);
  if ('error' in r) return reply.status(r.status).send({ error: r.error });
  request.handheld = r.device;
}

export const inactiveMessage = (status: string) => (status === 'pending_approval' ? 'This handheld is waiting for approval.' : `Device is ${status}.`);

/**
 * An approved handheld with a signed-in user. Fills request.auth with that user, narrowed to the
 * branches this handheld is allowed to work in, so every existing branch check applies the limit.
 */
export async function requireHandheld(request: FastifyRequest, reply: FastifyReply) {
  const r = await signedDevice(request);
  if ('error' in r) return reply.status(r.status).send({ error: r.error });
  const { device } = r;
  if (device.status !== 'active') return reply.status(403).send({ error: inactiveMessage(device.status) });

  const token = /^Handheld (.+)$/.exec(header(request, 'authorization'))?.[1];
  const jwt = verifyJwt<HandheldJwt>(token);
  if (!jwt || jwt.typ !== 'handheld' || jwt.did !== device.id || jwt.cid !== device.companyId) {
    return reply.status(401).send({ error: 'Sign in on this handheld.' });
  }
  const live = await withTenantContext({ companyId: device.companyId, scopeAll: true }, async (client) => {
    const s = await client.query(
      `UPDATE app.sessions SET last_seen_at = now() WHERE id = $1 AND user_id = $2 AND device_id = $3 AND client = 'handheld' AND revoked_at IS NULL AND expires_at > now()`,
      [jwt.sid, jwt.uid, device.id],
    );
    if (!s.rowCount) return null;
    const rules = await getDeviceRules(client);
    const version = (await client.query<{ c: number | null }>(`SELECT app_version_code AS c FROM app.devices WHERE id = $1`, [device.id])).rows[0].c;
    const mustChange = (await client.query<{ m: boolean }>(`SELECT pin_must_change AS m FROM app.users WHERE id = $1`, [jwt.uid])).rows[0]?.m ?? false;
    return { settings: (await settingsFor(client, device.id)).settings, blocked: version !== null && version < rules.minVersionCode, min: rules.minVersionName, mustChange };
  });
  if (!live) return reply.status(401).send({ error: 'Sign in on this handheld.' });
  if (live.blocked) return reply.status(426).send({ error: `Update the app to version ${live.min} or later.` });
  // A PIN set by an administrator must be replaced before anything else
  const path = request.url.split('?')[0];
  if (live.mustChange && path !== '/api/handheld/pin/change' && path !== '/api/handheld/sign-out') {
    return reply.status(403).send({ error: 'Change your PIN first.', code: 'PIN_CHANGE_REQUIRED' });
  }

  const user = await loadUserContext(device.companyId, jwt.uid, jwt.sid);
  if (!user) return reply.status(401).send({ error: 'This account can no longer sign in.' });
  const auth = await limitToBranches(user, live.settings.allowedBranchIds);
  if (!auth) return reply.status(403).send({ error: 'You have no access to the branches this handheld works in.' });
  request.handheld = device;
  request.auth = auth;
}

export async function limitToBranches(user: AuthSessionContext, allowed: string[]): Promise<AuthSessionContext | null> {
  if (allowed.length === 0) return user;
  const branchIds = user.scopeAll ? allowed : user.branchIds.filter((b) => allowed.includes(b));
  if (branchIds.length === 0) return null;
  const roots = await withTenantContext({ companyId: user.companyId, scopeAll: true }, (c) =>
    c.query<{ path: string }>(`SELECT l.path::text FROM app.branches b JOIN app.locations l ON l.id = b.location_root_id WHERE b.id = ANY($1::uuid[])`, [branchIds]),
  );
  // A user limited to some locations inside a branch keeps that narrower limit
  const own = user.scopePaths.filter((p) => roots.rows.some((r) => p === r.path || p.startsWith(`${r.path}.`)));
  return { ...user, scopeAll: false, branchIds, scopePaths: own.length ? own : roots.rows.map((r) => r.path) };
}

