import type { FastifyInstance } from 'fastify';
import { pool, withTenantContext } from '../db.js';
import { loadPublicLinks } from '../lib/public-links.js';

/**
 * Read-only public profile pages, opened from the QR or link on a label. No sign-in, so:
 * - only a short list of harmless facts is returned (never cost, serial number, custodian, vendor or notes);
 * - a switched-off setting, an unknown company and an unknown code all give the same plain 404;
 * - each address may ask a limited number of times a minute.
 */
const hits = new Map<string, { n: number; reset: number }>();
const LIMIT = 60;
function limited(ip: string): boolean {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || h.reset < now) { hits.set(ip, { n: 1, reset: now + 60_000 }); if (hits.size > 5000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k); return false; }
  h.n += 1;
  return h.n > LIMIT;
}

export async function registerPublicRoutes(app: FastifyInstance) {
  app.get('/api/public/:company/:kind/:code', async (request, reply) => {
    const { company, kind, code } = request.params as { company: string; kind: string; code: string };
    const notFound = () => reply.header('Cache-Control', 'no-store').status(404).send({ error: 'This page is not available.' });
    if (limited(request.ip)) return reply.status(429).send({ error: 'Too many requests. Try again in a minute.' });
    const k = kind.toUpperCase();
    if ((k !== 'LOC' && k !== 'AST') || !code || code.length > 80 || company.length > 40) return notFound();

    const co = (await pool.query<{ id: string; name: string; primary_colour: string; enabled: boolean; contact_note: string | null }>(
      `SELECT * FROM app.public_find_company($1)`, [company],
    ).catch(() => ({ rows: [] }))).rows[0];
    if (!co || !co.enabled) return notFound();

    const body = await withTenantContext({ companyId: co.id, scopeAll: true }, async (client) => {
      const pl = await loadPublicLinks(client);
      if (!pl.enabled) return null;
      if (k === 'LOC') {
        const loc = (await client.query(
          `SELECT l.id, l.code, l.name, l.type::text AS type, l.path, b.name AS branch_name, l.is_active,
                  (SELECT count(*)::int FROM app.assets a WHERE a.is_active AND a.status <> 'disposed' AND a.location_path <@ l.path) AS asset_count
             FROM app.locations l JOIN app.branches b ON b.id = l.branch_id
            WHERE upper(l.code) = upper($1)`, [code],
        )).rows[0];
        if (!loc) return null;
        const crumbs = (await client.query<{ name: string }>(`SELECT name FROM app.locations WHERE path @> $1::ltree ORDER BY depth`, [loc.path])).rows.map((r) => r.name);
        return { kind: 'location', code: loc.code, name: loc.name, type: loc.type, branch: loc.branch_name, path: crumbs, active: loc.is_active, assetCount: loc.asset_count };
      }
      const a = (await client.query(
        `SELECT a.id, a.asset_code, a.name, a.description, a.status, a.condition, a.tag_state::text AS tag_state, a.last_audited_at, a.warranty_end, a.is_active,
                c.name AS category, mf.name AS manufacturer, m.name AS model, b.name AS branch_name, l.name AS location_name, l.path AS location_path
           FROM app.assets a
           JOIN app.categories c ON c.id = a.category_id
           JOIN app.branches b ON b.id = a.branch_id
           JOIN app.locations l ON l.id = a.location_id
           LEFT JOIN app.manufacturers mf ON mf.id = a.manufacturer_id
           LEFT JOIN app.models m ON m.id = a.model_id
          WHERE upper(a.asset_code) = upper($1)`, [code],
      )).rows[0];
      if (!a) return null;
      const crumbs = (await client.query<{ name: string }>(`SELECT name FROM app.locations WHERE path @> $1::ltree ORDER BY depth`, [a.location_path])).rows.map((r) => r.name);
      return {
        kind: 'asset', code: a.asset_code, name: a.name, description: a.description, category: a.category, manufacturer: a.manufacturer, model: a.model,
        status: a.status, condition: a.condition, tagged: ['tagged', 'verified'].includes(a.tag_state), branch: a.branch_name, location: a.location_name, path: crumbs,
        lastAuditedAt: a.last_audited_at, warrantyEnd: a.warranty_end, active: a.is_active,
      };
    });
    if (!body) return notFound();
    return reply.header('Cache-Control', 'no-store').send({ company: { name: co.name, colour: co.primary_colour, note: co.contact_note ?? '' }, profile: body });
  });
}
