import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { emailConfigured } from '../lib/mailer.js';
import { idParam, parse, tenant } from '../lib/operations-http.js';
import { requireAuth, type AuthSessionContext } from '../middleware/auth.js';
import { requireHandheld } from '../middleware/handheld.js';

const listSchema = z.object({
  state: z.enum(['all', 'unread']).default('all'),
  area: z.string().max(30).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

const prefsSchema = z.object({
  prefs: z.array(z.object({ eventKey: z.string().max(60), inApp: z.boolean(), email: z.boolean(), handheld: z.boolean() })).max(60),
});

export async function registerNotificationRoutes(app: FastifyInstance) {
  const mine = { preHandler: [requireAuth] };
  const run = <T>(request: FastifyRequest, fn: (client: PoolClient, auth: AuthSessionContext) => Promise<T>) => withTenantContext(tenant(request.auth!), (client) => fn(client, request.auth!));
  // Everyone sees only their own rows: every query below filters by the signed-in person
  const own = `user_id = $1 AND channel = 'in_app' AND cleared_at IS NULL`;

  app.get('/api/notifications', mine, async (request) => {
    const q = parse(listSchema, request.query);
    return run(request, async (client, auth) => {
      const where = [own, ...(q.state === 'unread' ? ['read_at IS NULL'] : []), ...(q.area ? ['area = $2'] : [])].join(' AND ');
      const args: unknown[] = q.area ? [auth.userId, q.area] : [auth.userId];
      const total = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.notifications WHERE ${where}`, args)).rows[0].n;
      const rows = (
        await client.query(
          `SELECT id, event_key, title, body, link, area, created_at, read_at FROM app.notifications WHERE ${where} ORDER BY created_at DESC, id LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
          args,
        )
      ).rows;
      const unread = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.notifications WHERE ${own} AND read_at IS NULL`, [auth.userId])).rows[0].n;
      return {
        items: rows.map((r) => ({ id: r.id, eventKey: r.event_key, title: r.title, body: r.body, link: r.link, area: r.area, at: r.created_at, readAt: r.read_at })),
        total, unread, page: q.page, pageSize: q.pageSize,
      };
    });
  });

  app.get('/api/notifications/summary', mine, async (request) =>
    run(request, async (client, auth) => {
      const rows = (await client.query<{ area: string; n: number }>(`SELECT area, count(*)::int AS n FROM app.notifications WHERE ${own} AND read_at IS NULL GROUP BY area`, [auth.userId])).rows;
      const areas = (await client.query<{ area: string }>(`SELECT DISTINCT area FROM app.notifications WHERE ${own} ORDER BY area`, [auth.userId])).rows.map((r) => r.area);
      return { unread: rows.reduce((s, r) => s + r.n, 0), byArea: Object.fromEntries(rows.map((r) => [r.area, r.n])), areas };
    }),
  );

  const change = (set: string) => async (request: FastifyRequest) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = await client.query(`UPDATE app.notifications SET ${set} WHERE id = $2 AND user_id = $1 AND channel = 'in_app'`, [auth.userId, id]);
      if (!r.rowCount) throw new AuditHttpError(404, 'Notification not found.');
      return { ok: true };
    });
  };
  app.post('/api/notifications/:id/read', mine, change('read_at = COALESCE(read_at, now())'));
  app.post('/api/notifications/:id/unread', mine, change('read_at = NULL'));
  app.post('/api/notifications/:id/clear', mine, change('cleared_at = now(), read_at = COALESCE(read_at, now())'));

  app.post('/api/notifications/read-all', mine, async (request) => {
    const b = parse(z.object({ area: z.string().max(30).optional() }), request.body);
    return run(request, async (client, auth) => {
      const r = await client.query(`UPDATE app.notifications SET read_at = now() WHERE ${own} AND read_at IS NULL ${b.area ? 'AND area = $2' : ''}`, b.area ? [auth.userId, b.area] : [auth.userId]);
      return { ok: true, marked: r.rowCount };
    });
  });

  // ---- My own choices: a person can turn a channel off, never on ----
  app.get('/api/notifications/preferences', mine, async (request) =>
    run(request, async (client, auth) => {
      const rows = (
        await client.query(
          `SELECT e.key, e.module, e.label, e.who, e.required, e.handheld_ok,
                  COALESCE(r.in_app, e.default_in_app) AS c_in_app, COALESCE(r.email, e.default_email) AS c_email, COALESCE(r.handheld, e.default_handheld) AS c_handheld,
                  COALESCE(p.in_app, true) AS p_in_app, COALESCE(p.email, true) AS p_email, COALESCE(p.handheld, true) AS p_handheld
             FROM app.notification_events e
             LEFT JOIN app.notification_rules r ON r.event_key = e.key
             LEFT JOIN app.notification_preferences p ON p.event_key = e.key AND p.user_id = $1
            ORDER BY e.sort_order`,
          [auth.userId],
        )
      ).rows;
      const me = (await client.query<{ signs_in_on: string; email: string | null }>(`SELECT signs_in_on::text, email FROM app.users WHERE id = $1`, [auth.userId])).rows[0];
      return {
        emailAvailable: emailConfigured() && Boolean(me?.email),
        handheldAvailable: me?.signs_in_on !== 'web',
        events: rows.map((r) => ({
          key: r.key, module: r.module, label: r.label, who: r.who, required: r.required, handheldOk: r.handheld_ok,
          company: { inApp: r.c_in_app, email: r.c_email, handheld: r.c_handheld },
          mine: { inApp: r.p_in_app, email: r.p_email, handheld: r.p_handheld },
        })),
      };
    }),
  );

  app.put('/api/notifications/preferences', mine, async (request) => {
    const b = parse(prefsSchema, request.body);
    return run(request, async (client, auth) => {
      const events = new Map((await client.query<{ key: string; required: boolean }>(`SELECT key, required FROM app.notification_events`)).rows.map((e) => [e.key, e.required]));
      for (const p of b.prefs) {
        if (!events.has(p.eventKey)) throw new AuditHttpError(400, `Unknown event ${p.eventKey}.`);
        if (events.get(p.eventKey) && !p.inApp) throw new AuditHttpError(400, 'This alert is required and cannot be turned off in the app.');
        await client.query(
          `INSERT INTO app.notification_preferences (company_id, user_id, event_key, in_app, email, handheld) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (user_id, event_key) DO UPDATE SET in_app = $4, email = $5, handheld = $6`,
          [auth.companyId, auth.userId, p.eventKey, p.inApp, p.email, p.handheld],
        );
      }
      return { ok: true };
    });
  });

  // ---- Handheld: the app fetches what is waiting, then confirms it ----
  const device = { preHandler: [requireHandheld] };
  app.get('/api/handheld/notifications', device, async (request) =>
    run(request, async (client, auth) => ({
      items: (
        await client.query(
          `SELECT id, event_key, title, body, link, created_at FROM app.notifications
            WHERE user_id = $1 AND channel = 'handheld' AND delivered_at IS NULL AND cleared_at IS NULL AND created_at > now() - interval '30 days'
            ORDER BY created_at LIMIT 50`,
          [auth.userId],
        )
      ).rows.map((r) => ({ id: r.id, eventKey: r.event_key, title: r.title, body: r.body, link: r.link, at: r.created_at })),
    })),
  );
  app.post('/api/handheld/notifications/ack', device, async (request) => {
    const b = parse(z.object({ ids: z.array(z.string().uuid()).max(100), read: z.boolean().optional() }), request.body);
    return run(request, async (client, auth) => {
      const r = await client.query(
        `UPDATE app.notifications SET delivered_at = COALESCE(delivered_at, now()), sent_at = COALESCE(sent_at, now()) ${b.read ? ', read_at = COALESCE(read_at, now())' : ''}
          WHERE user_id = $1 AND channel = 'handheld' AND id = ANY($2::uuid[])`,
        [auth.userId, b.ids],
      );
      return { ok: true, acknowledged: r.rowCount };
    });
  });
}
