import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import {
  findExact, parseQuery, searchAssets, searchDevices, searchLocations, searchPages, searchPeople, searchRecords, searchSetup,
  type Found, type Item, type Parsed, type SearchAuth,
} from '../lib/search.js';

/** Global search: grouped results for the top-bar box, a full list per group for the results page, and private recent items. */

const GROUPS = [
  { key: 'assets', label: 'Assets', perm: ['asset.read'], branch: true },
  { key: 'locations', label: 'Locations', perm: ['location.read'], branch: true },
  { key: 'people', label: 'People', perm: ['user.read', 'master.read'], branch: false },
  { key: 'devices', label: 'Handhelds', perm: ['device.read'], branch: true },
  { key: 'records', label: 'Records', perm: ['operation.read', 'audit.read', 'tag.read', 'missing.read'], branch: true },
  { key: 'setup', label: 'Setup', perm: ['master.read', 'tag.read', 'user.read'], branch: false },
  { key: 'pages', label: 'Go to', perm: [], branch: false },
] as const;
type GroupKey = (typeof GROUPS)[number]['key'];

const MIN_CHARS = 2;
const PAGE_SIZE = 25;
const PAGE_CAP = 200;
const hits = new Map<string, { n: number; reset: number }>();
const tooFast = (user: string) => {
  const now = Date.now();
  const h = hits.get(user);
  if (!h || h.reset < now) { hits.set(user, { n: 1, reset: now + 1000 }); if (hits.size > 2000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k); return false; }
  h.n += 1;
  return h.n > 20;
};

const searchQuery = z.object({
  q: z.string().max(300).default(''),
  limit: z.coerce.number().int().min(1).max(10).default(5),
  groups: z.string().max(100).optional(),
  branch: z.string().uuid().optional(),
});
const pageQuery = z.object({
  q: z.string().max(300).default(''),
  type: z.enum(['assets', 'locations', 'people', 'devices', 'records', 'setup', 'pages']),
  page: z.coerce.number().int().min(1).max(100).default(1),
  branch: z.string().uuid().optional(),
});
const recentBody = z.union([
  z.object({ query: z.string().trim().min(MIN_CHARS).max(60) }),
  z.object({ type: z.string().trim().min(1).max(30), id: z.string().trim().min(1).max(100), label: z.string().trim().min(1).max(200), url: z.string().trim().min(1).max(300).startsWith('/') }),
]);

const allowed = (a: SearchAuth, g: (typeof GROUPS)[number]) => g.perm.length === 0 || g.perm.some((p) => a.permissions.includes(p));

export async function registerSearchRoutes(app: FastifyInstance) {
  const auth = { preHandler: [requireAuth] };
  const fail = (reply: FastifyReply, code: number, error: string) => reply.status(code).send({ error });
  const tenant = (a: NonNullable<import('fastify').FastifyRequest['auth']>) => ({ companyId: a.companyId, userId: a.userId, scopeAll: a.scopeAll, scopePaths: a.scopePaths });
  /** A branch the person may not use is refused rather than ignored */
  const branchOf = (a: SearchAuth, branch?: string) => (branch && !a.scopeAll && !a.branchIds.includes(branch) ? false : branch ?? null);

  async function run(client: Parameters<Parameters<typeof withTenantContext>[1]>[0], a: SearchAuth, key: GroupKey, q: Parsed, branch: string | null, limit: number, offset: number): Promise<Found> {
    switch (key) {
      case 'assets': return searchAssets(client, q, branch, limit, offset);
      case 'locations': return searchLocations(client, q, branch, limit, offset);
      case 'people': return searchPeople(client, a, q, limit, offset);
      case 'devices': return searchDevices(client, q, branch, limit, offset);
      case 'records': return searchRecords(client, a, q, branch, limit, offset);
      case 'setup': return searchSetup(client, a, q, limit, offset);
      default: return searchPages(a, q, limit + offset);
    }
  }

  app.get('/api/search', auth, async (request, reply) => {
    const a = request.auth!;
    const parsedQuery = searchQuery.safeParse(request.query);
    if (!parsedQuery.success) return fail(reply, 400, 'Invalid search.');
    if (tooFast(a.userId)) return fail(reply, 429, 'Too many searches. Wait a second.');
    const { limit, groups, branch: branchParam } = parsedQuery.data;
    const branch = branchOf(a, branchParam);
    if (branch === false) return fail(reply, 403, 'That branch is not one of yours.');
    return withTenantContext(tenant(a), async (client) => {
      const company = (await client.query<{ code: string }>(`SELECT code FROM app.companies LIMIT 1`)).rows[0];
      const q = parseQuery(parsedQuery.data.q, company.code);
      const base = { query: parsedQuery.data.q, normalised: q.text, interpreted: q.interpreted, wrongCompany: q.wrongCompany };
      // Under two letters only an exact code is looked up (a single scanned character is not a search)
      if (!q.text || q.wrongCompany) return { ...base, exact: null, groups: [], otherBranches: null };
      const exact = await findExact(client, a, q);
      if (q.text.length < MIN_CHARS) return { ...base, exact, groups: [], otherBranches: null };
      const asked = groups ? new Set(groups.split(',')) : null;
      const out: Array<{ key: GroupKey; label: string; total: number; capped: boolean; items: Item[] }> = [];
      const other: Record<string, number> = {};
      for (const g of GROUPS) {
        if (!allowed(a, g) || (asked && !asked.has(g.key))) continue;
        if (q.interpreted && !['assets', 'locations'].includes(g.key)) continue;
        if (q.interpreted?.kind === 'asset' && g.key === 'locations') continue;
        if (q.interpreted?.kind === 'location' && g.key === 'assets') continue;
        const found = await run(client, a, g.key, q, g.branch ? branch : null, limit, 0);
        if (found.total === 0) {
          if (g.branch && branch) {
            const elsewhere = await run(client, a, g.key, q, null, 1, 0);
            if (elsewhere.total > 0) other[g.key] = elsewhere.total;
          }
          continue;
        }
        out.push({ key: g.key, label: g.label, total: found.total, capped: found.capped, items: found.items });
      }
      return { ...base, exact, groups: out, otherBranches: Object.keys(other).length ? other : null };
    });
  });

  app.get('/api/search/page', auth, async (request, reply) => {
    const a = request.auth!;
    const p = pageQuery.safeParse(request.query);
    if (!p.success) return fail(reply, 400, 'Invalid search.');
    if (tooFast(a.userId)) return fail(reply, 429, 'Too many searches. Wait a second.');
    const group = GROUPS.find((g) => g.key === p.data.type)!;
    if (!allowed(a, group)) return fail(reply, 403, 'You cannot search here.');
    const branch = branchOf(a, p.data.branch);
    if (branch === false) return fail(reply, 403, 'That branch is not one of yours.');
    return withTenantContext(tenant(a), async (client) => {
      const company = (await client.query<{ code: string }>(`SELECT code FROM app.companies LIMIT 1`)).rows[0];
      const q = parseQuery(p.data.q, company.code);
      if (q.text.length < MIN_CHARS || q.wrongCompany) return { type: group.key, label: group.label, page: 1, pageSize: PAGE_SIZE, total: 0, capped: false, items: [] };
      const offset = (p.data.page - 1) * PAGE_SIZE;
      const limit = Math.max(0, Math.min(PAGE_SIZE, PAGE_CAP - offset));
      const found = limit === 0 ? { items: [], total: PAGE_CAP, capped: true } : await run(client, a, group.key, q, group.branch ? branch : null, limit, offset);
      const items = group.key === 'pages' ? found.items.slice(offset, offset + limit) : found.items;
      return { type: group.key, label: group.label, page: p.data.page, pageSize: PAGE_SIZE, total: Math.min(found.total, PAGE_CAP), capped: found.total > PAGE_CAP || found.capped, items };
    });
  });

  // ---- Recent searches and opened items: each person's own, kept 90 days, 8 of each ----
  app.get('/api/search/recent', auth, async (request) => {
    const a = request.auth!;
    return withTenantContext(tenant(a), async (client) => {
      await client.query(`DELETE FROM app.search_recent WHERE used_at < now() - interval '90 days'`);
      const rows = (await client.query(`SELECT kind, query, entity_type, entity_id, label, url FROM app.search_recent WHERE user_id = $1 ORDER BY used_at DESC`, [a.userId])).rows;
      return {
        searches: rows.filter((r) => r.kind === 'search').slice(0, 8).map((r) => ({ query: r.query })),
        items: rows.filter((r) => r.kind === 'item').slice(0, 8).map((r) => ({ type: r.entity_type, id: r.entity_id, title: r.label, url: r.url })),
      };
    });
  });

  app.post('/api/search/recent', auth, async (request, reply) => {
    const a = request.auth!;
    const body = recentBody.safeParse(request.body);
    if (!body.success) return fail(reply, 400, 'Nothing to remember.');
    return withTenantContext(tenant(a), async (client) => {
      const d = body.data;
      if ('query' in d) {
        await client.query(
          `INSERT INTO app.search_recent (company_id, user_id, kind, query) VALUES ($1, $2, 'search', $3)
           ON CONFLICT (company_id, user_id, lower(query)) WHERE kind = 'search' DO UPDATE SET uses = app.search_recent.uses + 1, used_at = now(), query = EXCLUDED.query`,
          [a.companyId, a.userId, d.query],
        );
      } else {
        await client.query(
          `INSERT INTO app.search_recent (company_id, user_id, kind, entity_type, entity_id, label, url) VALUES ($1, $2, 'item', $3, $4, $5, $6)
           ON CONFLICT (company_id, user_id, entity_type, entity_id) WHERE kind = 'item' DO UPDATE SET uses = app.search_recent.uses + 1, used_at = now(), label = EXCLUDED.label, url = EXCLUDED.url`,
          [a.companyId, a.userId, d.type, d.id, d.label, d.url],
        );
      }
      // Keep only the newest 8 of each kind
      await client.query(
        `DELETE FROM app.search_recent WHERE id IN (
           SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY kind ORDER BY used_at DESC) AS n FROM app.search_recent WHERE user_id = $1) x WHERE n > 8)`,
        [a.userId],
      );
      return reply.status(204).send();
    });
  });

  app.delete('/api/search/recent', auth, async (request, reply) => {
    const a = request.auth!;
    await withTenantContext(tenant(a), (client) => client.query(`DELETE FROM app.search_recent WHERE user_id = $1`, [a.userId]));
    return reply.status(204).send();
  });
}
