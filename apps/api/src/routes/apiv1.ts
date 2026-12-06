import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withAppApi, withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { likeTerm, parse, tenant } from '../lib/operations-http.js';
import { takeNumber } from '../lib/numbering.js';
import { ipAllowed } from '../lib/settings.js';
import { emitEvent } from '../lib/webhooks.js';
import { loadUserContext, type AuthSessionContext } from '../middleware/auth.js';
import { definition, rows as reportRows, runForUser } from '../reports/service.js';
import { sha256Hex } from '../security/crypto.js';

/** A small read and create API for programs, signed with a key from Settings › Integrations. */

declare module 'fastify' {
  interface FastifyRequest {
    apiKey?: { id: string; companyId: string; name: string; scopes: string[]; auth: AuthSessionContext };
  }
}

const calls = new Map<string, { n: number; at: number }>();
const overLimit = (id: string, max = 120) => {
  const now = Date.now();
  const h = calls.get(id);
  if (!h || now - h.at > 60_000) { calls.set(id, { n: 1, at: now }); return false; }
  h.n += 1;
  return h.n > max;
};

const needs = (scope: string) => async (request: FastifyRequest, reply: FastifyReply) => {
  const m = /^Bearer (rak_[A-Za-z0-9_-]{20,})$/.exec(String(request.headers.authorization ?? ''));
  if (!m) return reply.status(401).send({ error: 'Send your key as "Authorization: Bearer rak_…".' });
  const found = await withAppApi(async (c) => (await c.query<{ id: string; company_id: string }>(`SELECT id, company_id FROM app.auth_find_api_key($1)`, [sha256Hex(m[1])])).rows[0] ?? null);
  const bad = () => reply.status(401).send({ error: 'This key is not valid.' });
  if (!found) return bad();
  const key = await withTenantContext({ companyId: found.company_id, scopeAll: true }, async (client) =>
    (await client.query<{ name: string; scopes: string[]; ips: string[]; created_by: string; ok: boolean }>(
      `UPDATE app.api_keys SET last_used_at = CASE WHEN last_used_at IS NULL OR last_used_at < now() - interval '1 minute' THEN now() ELSE last_used_at END
        WHERE id = $1 RETURNING name, scopes, allowed_ips::text[] AS ips, created_by, (revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())) AS ok`,
      [found.id],
    )).rows[0],
  );
  if (!key?.ok) return bad();
  // cidr text includes a /32 for single addresses
  if (!ipAllowed(request.ip, key.ips.map((i) => i.replace(/\/(32|128)$/, '')))) return reply.status(403).send({ error: 'This address may not use the key.' });
  if (!key.scopes.includes(scope)) return reply.status(403).send({ error: `This key does not have "${scope}".` });
  if (overLimit(found.id)) return reply.status(429).send({ error: 'Too many calls. Wait a minute.' });
  // A key never does more than the person who made it can do today
  const auth = await loadUserContext(found.company_id, key.created_by);
  if (!auth) return reply.status(403).send({ error: 'The person who made this key can no longer sign in.' });
  request.apiKey = { id: found.id, companyId: found.company_id, name: key.name, scopes: key.scopes, auth };
};

const page = z.object({ page: z.coerce.number().int().min(1).max(100000).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50), q: z.string().trim().max(60).optional() });
const createSchema = z.object({
  name: z.string().trim().min(2).max(200),
  categoryId: z.string().uuid(),
  locationId: z.string().uuid(),
  serialNumber: z.string().trim().max(100).optional(),
  cost: z.number().min(0).max(1e12).optional(),
});

export async function registerApiV1Routes(app: FastifyInstance) {
  app.get('/api/v1/assets', { preHandler: needs('assets.read') }, async (request) => {
    const { auth } = request.apiKey!;
    const q = parse(page, request.query);
    return withTenantContext(tenant(auth), async (client) => {
      const money = auth.permissions.includes('asset.view_financial');
      const where = q.q ? `WHERE a.asset_code ILIKE $1 OR a.name ILIKE $1 OR a.serial_number ILIKE $1` : '';
      const params = q.q ? [likeTerm(q.q)] : [];
      const rows = (
        await client.query(
          `SELECT a.id, a.asset_code, a.name, a.status::text, a.serial_number, a.cost, a.currency, b.code AS branch, l.name AS location, c.name AS category
             FROM app.assets a JOIN app.branches b ON b.id = a.branch_id JOIN app.locations l ON l.id = a.location_id JOIN app.categories c ON c.id = a.category_id
             ${where} ORDER BY a.asset_code LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
          params,
        )
      ).rows;
      return { page: q.page, pageSize: q.pageSize, items: rows.map((r) => ({ id: r.id, code: r.asset_code, name: r.name, status: r.status, serialNumber: r.serial_number, branch: r.branch, location: r.location, category: r.category, ...(money ? { cost: r.cost === null ? null : Number(r.cost), currency: r.currency } : {}) })) };
    });
  });

  app.get('/api/v1/locations', { preHandler: needs('locations.read') }, async (request) => {
    const { auth } = request.apiKey!;
    const q = parse(page, request.query);
    return withTenantContext(tenant(auth), async (client) => ({
      page: q.page, pageSize: q.pageSize,
      items: (await client.query(`SELECT l.id, l.code, l.name, l.type::text, b.code AS branch FROM app.locations l JOIN app.branches b ON b.id = l.branch_id ORDER BY l.code LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`)).rows,
    }));
  });

  app.get('/api/v1/reports/:key', { preHandler: needs('reports.read') }, async (request) => {
    const { auth } = request.apiKey!;
    const key = (request.params as { key: string }).key;
    const q = parse(z.record(z.string().max(40), z.string().max(400)), request.query);
    return runForUser(auth, async (c) => {
      await definition(c, auth, key, q.branch ?? '');
      return reportRows(c, auth, key, q);
    });
  });

  app.post('/api/v1/assets', { preHandler: needs('assets.create') }, async (request, reply) => {
    const { auth, id: keyId, name: keyName } = request.apiKey!;
    const b = parse(createSchema, request.body);
    const out = await withTenantContext(tenant(auth), async (client) => {
      const loc = (await client.query<{ id: string; branch_id: string; path: string }>(`SELECT id, branch_id, path::text FROM app.locations WHERE id = $1`, [b.locationId])).rows[0];
      if (!loc) throw new AuditHttpError(400, 'Location not found.');
      if (!(await client.query(`SELECT 1 FROM app.categories WHERE id = $1`, [b.categoryId])).rowCount) throw new AuditHttpError(400, 'Category not found.');
      let code = '';
      for (let i = 0; i < 50; i++) {
        code = await takeNumber(client, 'asset', 'AST-', loc.branch_id);
        if (!(await client.query(`SELECT 1 FROM app.assets WHERE asset_code = $1`, [code])).rowCount) break;
      }
      const id = (
        await client.query<{ id: string }>(
          `INSERT INTO app.assets (company_id, asset_code, name, category_id, serial_number, branch_id, location_id, location_path, status, tag_state, barcode_value, qr_value, cost, currency, book_value, is_active, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::ltree, 'in_use', 'not_tagged', $2, $2, $9, (SELECT base_currency FROM app.companies LIMIT 1), $9, true, $10, $10) RETURNING id`,
          [auth.companyId, code, b.name, b.categoryId, b.serialNumber ?? null, loc.branch_id, loc.id, loc.path, b.cost ?? null, auth.userId],
        )
      ).rows[0].id;
      await client.query(`INSERT INTO app.activity_log (company_id, actor_user_id, actor_api_key_id, ip, category, module, action, entity_type, entity_id, branch_id, summary) VALUES ($1, $2, $3, $4::inet, 'data', 'assets', 'asset.create', 'asset', $5, $6, $7)`, [auth.companyId, auth.userId, keyId, request.ip, id, loc.branch_id, `Asset ${code} created through API key "${keyName}"`]);
      await emitEvent(client, auth.companyId, 'asset.created', { id, code, name: b.name });
      return { id, code };
    });
    return reply.status(201).send(out);
  });
}
