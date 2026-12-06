import { createHmac, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { PoolClient } from 'pg';
import { pool, withTenantContext } from '../db.js';
import { decryptSecret } from '../security/crypto.js';
import { notify } from './missing-engine.js';

/** Webhooks: the events we send, address safety, signing, and delivery with retries for up to 24 hours. */

export const WEBHOOK_EVENTS = [
  { key: 'asset.created', label: 'An asset is created' },
  { key: 'asset.updated', label: 'An asset is changed' },
  { key: 'asset.disposed', label: 'An asset is disposed' },
  { key: 'asset.missing', label: 'An asset is marked missing' },
  { key: 'audit.approved', label: 'An audit result is approved' },
  { key: 'transfer.received', label: 'A transfer is received' },
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number]['key'];

const RETRY_MINUTES = [1, 5, 30, 120, 360, 720];
const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;

export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x.startsWith('::ffff:')) return isPrivateAddress(x.slice(7));
    return x === '::1' || x === '::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80') || x.startsWith('ff');
  }
  return true;
}

/** Null when the address is safe to call. Resolves the name, so a name pointing inside the network is refused too. */
export async function urlProblem(raw: string): Promise<string | null> {
  let u: URL;
  try { u = new URL(raw); } catch { return 'Enter a full address such as https://example.com/hook.'; }
  if (u.protocol !== 'https:') return 'Only https:// addresses are allowed.';
  if (u.username || u.password) return 'Do not put a user name or password in the address.';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return 'Addresses inside your network are not allowed.';
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((r) => r.address);
  if (ips.length === 0) return 'That address could not be found.';
  if (ips.some(isPrivateAddress)) return 'Addresses inside your network are not allowed.';
  return null;
}

export const sign = (secret: string, timestamp: string, body: string) => `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

/** Called inside the transaction that made the change, so the event exists only if the change does. */
export async function emitEvent(client: PoolClient, companyId: string, event: WebhookEvent, data: Record<string, unknown>) {
  const hooks = (await client.query<{ id: string }>(`SELECT id FROM app.webhooks WHERE is_active AND paused_at IS NULL AND $1 = ANY(events)`, [event])).rows;
  for (const h of hooks) {
    const payload = { id: randomUUID(), event, createdAt: new Date().toISOString(), data };
    await client.query(`INSERT INTO app.webhook_deliveries (company_id, webhook_id, event, payload, attempt, status) VALUES ($1, $2, $3, $4::jsonb, 1, 'pending')`, [companyId, h.id, event, JSON.stringify(payload)]);
  }
}

interface Due { webhook_id: string; event: string; payload: { id: string }; attempt: number; url: string; secret_enc: Buffer }

/** One attempt of every delivery that is waiting or due for a retry. */
export async function runWebhookJob(): Promise<number> {
  const companies = (await pool.query<{ id: string }>(`SELECT id FROM app.companies`)).rows;
  let sent = 0;
  for (const c of companies) {
    const due = await withTenantContext({ companyId: c.id, scopeAll: true }, async (client) => {
      const lock = (await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok`, [`webhooks:${c.id}`])).rows[0].ok;
      if (!lock) return [];
      // The newest row of each delivery says where it stands; rows are never changed, each attempt adds one
      return (
        await client.query<Due>(
          `SELECT * FROM (
             SELECT DISTINCT ON (d.webhook_id, d.payload->>'id') d.webhook_id, d.event, d.payload, d.attempt, d.status::text AS status, d.next_retry_at, w.url, w.secret_enc
               FROM app.webhook_deliveries d JOIN app.webhooks w ON w.id = d.webhook_id
              WHERE d.created_at > now() - interval '26 hours' AND w.is_active AND w.paused_at IS NULL
              ORDER BY d.webhook_id, d.payload->>'id', d.created_at DESC
           ) x WHERE (x.status = 'pending') OR (x.status = 'failed' AND x.next_retry_at <= now()) LIMIT 100`,
        )
      ).rows;
    });
    for (const d of due) {
      await attempt(c.id, d);
      sent++;
    }
  }
  return sent;
}

export async function attempt(companyId: string, d: Due, test = false): Promise<{ ok: boolean; code: number | null; message?: string }> {
  const body = JSON.stringify(d.payload);
  const ts = String(Math.floor(Date.now() / 1000));
  let code: number | null = null;
  let problem: string | null = null;
  try {
    problem = await urlProblem(d.url); // again at delivery
    if (!problem) {
      const res = await fetch(d.url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json', 'user-agent': 'RFIDAMS-Webhook/1', 'x-webhook-event': d.event, 'x-webhook-id': String(d.payload.id), 'x-webhook-timestamp': ts, 'x-signature': sign(decryptSecret(d.secret_enc), ts, body) },
        body,
      });
      code = res.status;
      await res.body?.cancel().catch(() => {});
    }
  } catch (e) {
    problem = (e as Error).name === 'TimeoutError' ? 'No answer within 10 seconds.' : 'Could not connect.';
  }
  const ok = code !== null && code >= 200 && code < 300;
  if (test) return { ok, code, message: ok ? undefined : problem ?? `The receiver answered ${code}.` };
  const last = d.attempt >= MAX_ATTEMPTS;
  const status = ok ? 'delivered' : last ? 'given_up' : 'failed';
  const wait = RETRY_MINUTES[Math.min(d.attempt - 1, RETRY_MINUTES.length - 1)];
  await withTenantContext({ companyId, scopeAll: true }, async (client) => {
    await client.query(
      `INSERT INTO app.webhook_deliveries (company_id, webhook_id, event, payload, attempt, status, response_code, next_retry_at) VALUES ($1, $2, $3, $4::jsonb, $5, $6::app.webhook_delivery_status, $7, ${status === 'failed' ? `now() + make_interval(mins => ${wait})` : 'NULL'})`,
      [companyId, d.webhook_id, d.event, JSON.stringify(d.payload), d.attempt + 1, status, code],
    );
    if (ok) await client.query(`UPDATE app.webhooks SET last_delivery_at = now(), last_status = 'delivered', failure_since = NULL WHERE id = $1`, [d.webhook_id]);
    else {
      await client.query(`UPDATE app.webhooks SET last_delivery_at = now(), last_status = $2::app.webhook_delivery_status, failure_since = COALESCE(failure_since, now()) WHERE id = $1`, [d.webhook_id, status]);
      // Failing for a whole day: stop sending and tell the administrators
      const paused = (await client.query<{ url: string }>(`UPDATE app.webhooks SET paused_at = now() WHERE id = $1 AND failure_since < now() - interval '24 hours' AND paused_at IS NULL RETURNING url`, [d.webhook_id])).rows[0];
      if (paused) {
        const admins = (await client.query<{ id: string }>(`SELECT DISTINCT u.id FROM app.users u JOIN app.role_permissions p ON p.role_id = u.role_id AND p.permission_key = 'integration.manage' WHERE u.status = 'active'`)).rows.map((r) => r.id);
        await notify(client, companyId, 'webhook_paused', admins, 'A webhook was paused', `${paused.url} failed for a day. Check it, then resume it in Settings › Integrations.`, { link: '/settings/integrations' });
      }
    }
  });
  return { ok, code };
}

export function startWebhookJob(): void {
  const run = () => runWebhookJob().catch((e) => console.error('Webhook job failed:', e.message));
  setTimeout(run, 20_000).unref();
  setInterval(run, 60_000).unref();
}
