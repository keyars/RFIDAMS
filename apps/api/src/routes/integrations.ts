import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { idParam, parse, tenant } from '../lib/operations-http.js';
import { cidrProblem, recordChange } from '../lib/settings.js';
import { attempt, urlProblem, WEBHOOK_EVENTS } from '../lib/webhooks.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import { encryptSecret, sha256Hex } from '../security/crypto.js';

/** What a key can be allowed to do, and the permission its creator needs to hand it out. */
export const KEY_SCOPES = [
  { key: 'assets.read', label: 'Read assets', needs: 'asset.read' },
  { key: 'assets.create', label: 'Create assets', needs: 'asset.create' },
  { key: 'locations.read', label: 'Read locations', needs: 'location.read' },
  { key: 'reports.read', label: 'Read reports', needs: 'report.read' },
] as const;

const keySchema = z.object({
  name: z.string().trim().min(3, 'Give the key a name.').max(80),
  scopes: z.array(z.enum(KEY_SCOPES.map((s) => s.key) as [string, ...string[]])).min(1, 'Choose what the key may do.'),
  expiresInDays: z.number().int().min(1).max(730).nullable(),
  allowedIps: z.array(z.string().trim()).max(20).default([]),
});
const hookSchema = z.object({
  url: z.string().trim().max(500),
  events: z.array(z.enum(WEBHOOK_EVENTS.map((e) => e.key) as [string, ...string[]])).min(1, 'Choose at least one event.'),
});
const cardSchema = z.object({
  provider: z.string().trim().max(60).nullable().optional(),
  config: z.record(z.string().max(40), z.union([z.string().max(300), z.number(), z.boolean()])).refine((c) => Object.keys(c).length <= 20, 'Too many fields.').default({}),
  isEnabled: z.boolean().default(false),
});
const CARD_KINDS = ['erp', 'sso', 'email'] as const;

export async function registerIntegrationRoutes(app: FastifyInstance) {
  const read = { preHandler: [requireAuth, requirePermission('integration.manage')] };
  const run = <T>(request: FastifyRequest, fn: (client: PoolClient, auth: AuthSessionContext) => Promise<T>) => withTenantContext(tenant(request.auth!), (client) => fn(client, request.auth!));
  const who = (auth: AuthSessionContext, request: FastifyRequest) => ({ companyId: auth.companyId, userId: auth.userId, ip: request.ip });

  // ---- API keys ----
  app.get('/api/api-keys', read, async (request) =>
    run(request, async (client) => {
      const rows = (
        await client.query(
          `SELECT k.id, k.name, k.key_prefix, k.scopes, k.allowed_ips::text[] AS ips, k.expires_at, k.last_used_at, k.revoked_at, k.created_at, u.full_name AS who,
                  (CASE WHEN k.revoked_at IS NOT NULL THEN 'revoked' WHEN k.expires_at IS NOT NULL AND k.expires_at <= now() THEN 'expired' ELSE 'active' END) AS state
             FROM app.api_keys k LEFT JOIN app.users u ON u.id = k.created_by ORDER BY (k.revoked_at IS NULL) DESC, k.created_at DESC LIMIT 100`,
        )
      ).rows;
      return {
        scopes: KEY_SCOPES.map((s) => ({ key: s.key, label: s.label })),
        keys: rows.map((k) => ({ id: k.id, name: k.name, prefix: k.key_prefix, scopes: k.scopes, allowedIps: k.ips, expiresAt: k.expires_at, lastUsedAt: k.last_used_at, revokedAt: k.revoked_at, createdAt: k.created_at, by: k.who, state: k.state })),
      };
    }),
  );

  app.post('/api/api-keys', read, async (request, reply) => {
    const b = parse(keySchema, request.body);
    for (const ip of b.allowedIps) {
      const p = cidrProblem(ip);
      if (p) throw new AuditHttpError(400, p);
    }
    const out = await run(request, async (client, auth) => {
      for (const s of b.scopes) {
        const need = KEY_SCOPES.find((x) => x.key === s)!.needs;
        if (!auth.permissions.includes(need)) throw new AuditHttpError(403, `You cannot give a key access to "${KEY_SCOPES.find((x) => x.key === s)!.label}" because you do not have it yourself.`);
      }
      const key = `rak_${randomBytes(30).toString('base64url')}`;
      const id = (
        await client.query<{ id: string }>(
          `INSERT INTO app.api_keys (company_id, name, key_prefix, key_hash, scopes, allowed_ips, expires_at, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5::text[], $6::cidr[], CASE WHEN $7::int IS NULL THEN NULL ELSE now() + make_interval(days => $7::int) END, $8, $8) RETURNING id`,
          [auth.companyId, b.name, key.slice(0, 8), sha256Hex(key), b.scopes, b.allowedIps, b.expiresInDays, auth.userId],
        )
      ).rows[0].id;
      await client.query(
        `INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary) VALUES ($1, $2, $3::inet, 'settings', 'settings', 'api_key.created', 'api_key', $4, $5)`,
        [auth.companyId, auth.userId, request.ip, id, `API key "${b.name}" created with access to ${b.scopes.join(', ')}`],
      );
      return { id, key };
    });
    return reply.status(201).send(out);
  });

  app.post('/api/api-keys/:id/revoke', read, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      const k = (await client.query<{ name: string; revoked_at: Date | null }>(`SELECT name, revoked_at FROM app.api_keys WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!k) throw new AuditHttpError(404, 'Key not found.');
      if (k.revoked_at) throw new AuditHttpError(409, 'This key is already revoked.');
      await client.query(`UPDATE app.api_keys SET revoked_at = now(), updated_by = $2 WHERE id = $1`, [id, auth.userId]);
      await client.query(`INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary) VALUES ($1, $2, $3::inet, 'settings', 'settings', 'api_key.revoked', 'api_key', $4, $5)`, [auth.companyId, auth.userId, request.ip, id, `API key "${k.name}" revoked`]);
      return { ok: true };
    }),
  );

  // ---- Webhooks ----
  app.get('/api/webhooks', read, async (request) =>
    run(request, async (client) => {
      const rows = (
        await client.query(
          `SELECT w.id, w.url, w.events, w.last_delivery_at, w.last_status::text, w.paused_at, w.failure_since, w.created_at,
                  (SELECT count(*)::int FROM (SELECT DISTINCT ON (d.payload->>'id') d.status FROM app.webhook_deliveries d WHERE d.webhook_id = w.id AND d.created_at > now() - interval '7 days' ORDER BY d.payload->>'id', d.created_at DESC) x WHERE x.status = 'delivered') AS delivered_7d
             FROM app.webhooks w WHERE w.is_active ORDER BY w.created_at`,
        )
      ).rows;
      return {
        events: WEBHOOK_EVENTS,
        webhooks: rows.map((w) => ({ id: w.id, url: w.url, events: w.events, lastDeliveryAt: w.last_delivery_at, lastStatus: w.last_status, paused: Boolean(w.paused_at), failingSince: w.failure_since, delivered7d: w.delivered_7d })),
      };
    }),
  );

  app.post('/api/webhooks', read, async (request, reply) => {
    const b = parse(hookSchema, request.body);
    const problem = await urlProblem(b.url);
    if (problem) throw new AuditHttpError(400, problem);
    const out = await run(request, async (client, auth) => {
      if ((await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.webhooks WHERE is_active`)).rows[0].n >= 10) throw new AuditHttpError(409, 'You can have at most 10 webhooks.');
      const secret = `whsec_${randomBytes(24).toString('base64url')}`;
      const id = (await client.query<{ id: string }>(`INSERT INTO app.webhooks (company_id, url, events, secret_enc, created_by, updated_by) VALUES ($1, $2, $3::text[], $4, $5, $5) RETURNING id`, [auth.companyId, b.url, b.events, encryptSecret(secret), auth.userId])).rows[0].id;
      await client.query(`INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary) VALUES ($1, $2, $3::inet, 'settings', 'settings', 'webhook.created', 'webhook', $4, $5)`, [auth.companyId, auth.userId, request.ip, id, `Webhook to ${new URL(b.url).host} added for ${b.events.join(', ')}`]);
      return { id, secret };
    });
    return reply.status(201).send(out);
  });

  app.put('/api/webhooks/:id', read, async (request) => {
    const id = idParam(request.params);
    const b = parse(hookSchema, request.body);
    const problem = await urlProblem(b.url);
    if (problem) throw new AuditHttpError(400, problem);
    return run(request, async (client, auth) => {
      const w = (await client.query<{ url: string; events: string[] }>(`SELECT url, events FROM app.webhooks WHERE id = $1 AND is_active FOR UPDATE`, [id])).rows[0];
      if (!w) throw new AuditHttpError(404, 'Webhook not found.');
      await client.query(`UPDATE app.webhooks SET url = $2, events = $3::text[], updated_by = $4, version = version + 1 WHERE id = $1`, [id, b.url, b.events, auth.userId]);
      await recordChange(client, who(auth, request), 'integrations', { webhook: { url: w.url, events: w.events } }, { webhook: { url: b.url, events: b.events } }, 1);
      return { ok: true };
    });
  });

  app.post('/api/webhooks/:id/resume', read, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      const r = await client.query(`UPDATE app.webhooks SET paused_at = NULL, failure_since = NULL, updated_by = $2 WHERE id = $1 AND is_active AND paused_at IS NOT NULL`, [id, auth.userId]);
      if (!r.rowCount) throw new AuditHttpError(409, 'This webhook is not paused.');
      return { ok: true };
    }),
  );

  app.delete('/api/webhooks/:id', read, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      const r = (await client.query<{ url: string }>(`UPDATE app.webhooks SET is_active = false, updated_by = $2 WHERE id = $1 AND is_active RETURNING url`, [id, auth.userId])).rows[0];
      if (!r) throw new AuditHttpError(404, 'Webhook not found.');
      await client.query(`INSERT INTO app.activity_log (company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary) VALUES ($1, $2, $3::inet, 'settings', 'settings', 'webhook.deleted', 'webhook', $4, $5)`, [auth.companyId, auth.userId, request.ip, id, `Webhook to ${new URL(r.url).host} removed`]);
      return { ok: true };
    }),
  );

  app.post('/api/webhooks/:id/test', read, async (request) => {
    const id = idParam(request.params);
    const w = await run(request, async (client) => (await client.query<{ url: string; secret_enc: Buffer }>(`SELECT url, secret_enc FROM app.webhooks WHERE id = $1 AND is_active`, [id])).rows[0]);
    if (!w) throw new AuditHttpError(404, 'Webhook not found.');
    const payload = { id: `test-${Date.now()}`, event: 'ping', createdAt: new Date().toISOString(), data: { message: 'This is a test from RFIDAMS.' } };
    return attempt(request.auth!.companyId, { webhook_id: id, event: 'ping', payload, attempt: 1, url: w.url, secret_enc: w.secret_enc }, true);
  });

  app.get('/api/webhooks/:id/deliveries', read, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client) => ({
      deliveries: (
        await client.query(
          `SELECT * FROM (SELECT DISTINCT ON (d.payload->>'id') d.payload->>'id' AS eid, d.event, d.status::text, d.response_code, d.attempt, d.created_at, d.next_retry_at
                            FROM app.webhook_deliveries d WHERE d.webhook_id = $1 AND d.created_at > now() - interval '30 days' ORDER BY d.payload->>'id', d.created_at DESC) x ORDER BY created_at DESC LIMIT 30`,
          [id],
        )
      ).rows.map((d) => ({ id: d.eid, event: d.event, status: d.status, code: d.response_code, tries: d.status === 'pending' ? 0 : d.attempt - 1, at: d.created_at, retryAt: d.next_retry_at })),
    }));
  });

  // ---- Integration cards ----
  app.get('/api/integrations', read, async (request) =>
    run(request, async (client) => {
      const rows = (await client.query(`SELECT kind, provider, config, is_enabled, last_checked_at, last_check_ok, last_check_message FROM app.integrations`)).rows;
      return {
        cards: CARD_KINDS.map((k) => {
          const r = rows.find((x) => x.kind === k);
          return { kind: k, provider: r?.provider ?? null, config: r?.config ?? {}, isEnabled: r?.is_enabled ?? false, lastCheckedAt: r?.last_checked_at ?? null, lastCheckOk: r?.last_check_ok ?? null, message: r?.last_check_message ?? null, connectorBuilt: false };
        }),
      };
    }),
  );

  app.put('/api/integrations/:kind', read, async (request) => {
    const kind = parse(z.enum(CARD_KINDS), (request.params as { kind: string }).kind);
    const b = parse(cardSchema, request.body);
    if (JSON.stringify(b.config).match(/password|secret|token|key/i)) throw new AuditHttpError(400, 'Do not store passwords or keys here. Secrets belong in the server settings.');
    return run(request, async (client, auth) => {
      const cur = (await client.query(`SELECT provider, config, is_enabled FROM app.integrations WHERE kind = $1 FOR UPDATE`, [kind])).rows[0] ?? null;
      await client.query(
        `INSERT INTO app.integrations (company_id, kind, provider, config, is_enabled, created_by, updated_by) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $6)
         ON CONFLICT (company_id, kind) DO UPDATE SET provider = $3, config = $4::jsonb, is_enabled = $5, updated_by = $6, version = app.integrations.version + 1, last_checked_at = NULL, last_check_ok = NULL, last_check_message = NULL`,
        [auth.companyId, kind, b.provider ?? null, JSON.stringify(b.config), b.isEnabled, auth.userId],
      );
      await recordChange(client, who(auth, request), 'integrations', { [kind]: cur ? { provider: cur.provider, enabled: cur.is_enabled } : null }, { [kind]: { provider: b.provider ?? null, enabled: b.isEnabled } }, 1);
      return { ok: true };
    });
  });

  app.post('/api/integrations/:kind/test', read, async (request) => {
    const kind = parse(z.enum(CARD_KINDS), (request.params as { kind: string }).kind);
    return run(request, async (client) => {
      const r = (await client.query(`SELECT 1 FROM app.integrations WHERE kind = $1`, [kind])).rowCount;
      if (!r) throw new AuditHttpError(409, 'Save the settings first.');
      const message = 'Settings are saved. The connector for this system is not built yet, so nothing was contacted.';
      await client.query(`UPDATE app.integrations SET last_checked_at = now(), last_check_ok = false, last_check_message = $2 WHERE kind = $1`, [kind, message]);
      return { ok: false, message };
    });
  });
}
