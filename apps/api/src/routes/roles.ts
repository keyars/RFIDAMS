import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { idParam, parse, tenant } from '../lib/operations-http.js';
import { logUser, requireAdminsOutsideRole, ROLE_COLOURS } from '../lib/users.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';

const SCOPES = ['all_branches', 'own_branches', 'own_locations'] as const;
const roleSchema = z.object({
  name: z.string().trim().min(2, 'Enter a role name.').max(60),
  description: z.string().trim().max(300).optional(),
  dataScope: z.enum(SCOPES),
  permissions: z.array(z.string().max(60)).max(200),
  startFrom: z.string().uuid().optional(),
  version: z.number().int().optional(),
});

interface Catalog {
  key: string;
  module: string;
  label: string;
  supports_scope: boolean;
  needs_second_person: boolean;
}

const catalog = async (client: PoolClient) => (await client.query<Catalog>(`SELECT key, module, label, supports_scope, needs_second_person FROM app.permissions ORDER BY module, key`)).rows;

/** Same rule for the matrix and for what is stored. */
const levelOf = (scope: string, p: Catalog) => (scope === 'all_branches' || !p.supports_scope ? 'full' : 'own_branches');

async function savePermissions(client: PoolClient, companyId: string, roleId: string, scope: string, keys: string[], cat: Catalog[]) {
  const byKey = new Map(cat.map((p) => [p.key, p]));
  const unknown = keys.find((k) => !byKey.has(k));
  if (unknown) throw new AuditHttpError(400, `Unknown permission ${unknown}.`);
  await client.query(`DELETE FROM app.role_permissions WHERE role_id = $1`, [roleId]);
  for (const k of new Set(keys)) await client.query(`INSERT INTO app.role_permissions (company_id, role_id, permission_key, level) VALUES ($1, $2, $3, $4)`, [companyId, roleId, k, levelOf(scope, byKey.get(k)!)]);
}

export async function registerRoleRoutes(app: FastifyInstance) {
  const read = { preHandler: [requireAuth, requirePermission('user.read')] };
  const manage = { preHandler: [requireAuth, requirePermission('role.manage')] };
  const run = <T>(request: FastifyRequest, fn: (client: PoolClient, auth: AuthSessionContext) => Promise<T>) => withTenantContext(tenant(request.auth!), (client) => fn(client, request.auth!));
  const who = (auth: AuthSessionContext, request: FastifyRequest) => ({ companyId: auth.companyId, userId: auth.userId, ip: request.ip });

  app.get('/api/roles', read, async (request) =>
    run(request, async (client, auth) => {
      const rows = (
        await client.query<{ id: string; name: string; description: string | null; is_system: boolean; data_scope: string; colour: string | null; users: number; permissions: number; version: number }>(
          `SELECT r.id, r.name, r.description, r.is_system, r.data_scope::text, r.colour, r.version,
                  (SELECT count(*)::int FROM app.users u WHERE u.role_id = r.id AND u.status <> 'disabled') AS users,
                  (SELECT count(*)::int FROM app.role_permissions p WHERE p.role_id = r.id) AS permissions
             FROM app.roles r ORDER BY r.is_system DESC, r.name`,
        )
      ).rows;
      return {
        roles: rows.map((r) => ({ id: r.id, name: r.name, description: r.description, builtIn: r.is_system, dataScope: r.data_scope, colour: r.colour, users: r.users, permissions: r.permissions })),
        canManage: auth.permissions.includes('role.manage'),
      };
    }),
  );

  app.get('/api/roles/catalog', read, async (request) =>
    run(request, async (client) => {
      const cat = await catalog(client);
      const modules = [...new Set(cat.map((p) => p.module))];
      return { modules: modules.map((m) => ({ module: m, permissions: cat.filter((p) => p.module === m).map((p) => ({ key: p.key, label: p.label, supportsScope: p.supports_scope, secondPerson: p.needs_second_person })) })) };
    }),
  );

  app.get('/api/roles/matrix', read, async (request) =>
    run(request, async (client) => {
      const cat = await catalog(client);
      const roles = (await client.query<{ id: string; name: string; colour: string | null; data_scope: string }>(`SELECT id, name, colour, data_scope::text FROM app.roles ORDER BY is_system DESC, name`)).rows;
      const held = (await client.query<{ role_id: string; permission_key: string }>(`SELECT role_id, permission_key FROM app.role_permissions`)).rows;
      const has = new Set(held.map((h) => `${h.role_id}|${h.permission_key}`));
      const modules = [...new Set(cat.map((p) => p.module))];
      return {
        roles: roles.map((r) => ({ id: r.id, name: r.name, colour: r.colour })),
        modules: modules.map((m) => ({
          module: m,
          permissions: cat.filter((p) => p.module === m).map((p) => ({
            key: p.key, label: p.label, secondPerson: p.needs_second_person,
            levels: Object.fromEntries(roles.map((r) => [r.id, has.has(`${r.id}|${p.key}`) ? (levelOf(r.data_scope, p) === 'full' ? 'full' : 'own') : 'none'])),
          })),
        })),
      };
    }),
  );

  app.get('/api/roles/:id', read, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = (
        await client.query<{ id: string; name: string; description: string | null; is_system: boolean; data_scope: string; colour: string | null; version: number; users: number }>(
          `SELECT r.id, r.name, r.description, r.is_system, r.data_scope::text, r.colour, r.version, (SELECT count(*)::int FROM app.users u WHERE u.role_id = r.id AND u.status <> 'disabled') AS users FROM app.roles r WHERE r.id = $1`,
          [id],
        )
      ).rows[0];
      if (!r) throw new AuditHttpError(404, 'Role not found.');
      const keys = (await client.query<{ permission_key: string }>(`SELECT permission_key FROM app.role_permissions WHERE role_id = $1`, [id])).rows.map((k) => k.permission_key);
      return {
        id: r.id, name: r.name, description: r.description, builtIn: r.is_system, dataScope: r.data_scope, colour: r.colour, version: r.version, users: r.users, permissions: keys,
        canEdit: auth.permissions.includes('role.manage') && !r.is_system,
        // What the person cannot hand out, so the editor can lock those boxes
        cannotGrant: (await catalog(client)).map((p) => p.key).filter((k) => !auth.permissions.includes(k)),
      };
    });
  });

  app.post('/api/roles', manage, async (request, reply) => {
    const b = parse(roleSchema, request.body);
    const out = await run(request, async (client, auth) => {
      const cat = await catalog(client);
      let keys = b.permissions;
      if (b.startFrom && keys.length === 0) keys = (await client.query<{ permission_key: string }>(`SELECT permission_key FROM app.role_permissions WHERE role_id = $1`, [b.startFrom])).rows.map((k) => k.permission_key);
      const denied = keys.find((k) => !auth.permissions.includes(k));
      if (denied) throw new AuditHttpError(403, `You cannot give "${cat.find((p) => p.key === denied)?.label ?? denied}" because you do not have it yourself.`);
      if ((await client.query(`SELECT 1 FROM app.roles WHERE lower(name) = lower($1)`, [b.name])).rowCount) throw new AuditHttpError(409, 'A role with that name already exists.');
      const used = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.roles`)).rows[0].n;
      const id = (
        await client.query<{ id: string }>(
          `INSERT INTO app.roles (company_id, name, description, is_system, data_scope, colour, created_by, updated_by) VALUES ($1, $2, $3, false, $4::app.data_scope, $5, $6, $6) RETURNING id`,
          [auth.companyId, b.name, b.description ?? null, b.dataScope, ROLE_COLOURS[used % ROLE_COLOURS.length], auth.userId],
        )
      ).rows[0].id;
      await savePermissions(client, auth.companyId, id, b.dataScope, keys, cat);
      await logUser(client, who(auth, request), 'role.created', `Role ${b.name} created with ${new Set(keys).size} permissions`, { type: 'role', id });
      return { id };
    });
    return reply.status(201).send(out);
  });

  app.put('/api/roles/:id', manage, async (request) => {
    const id = idParam(request.params);
    const b = parse(roleSchema, request.body);
    return run(request, async (client, auth) => {
      const r = (await client.query<{ name: string; is_system: boolean; version: number; data_scope: string }>(`SELECT name, is_system, version, data_scope::text FROM app.roles WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new AuditHttpError(404, 'Role not found.');
      if (r.is_system) throw new AuditHttpError(409, 'Built-in roles cannot be changed. Make a copy and change that.');
      if (b.version !== undefined && b.version !== r.version) throw new AuditHttpError(409, 'Someone else changed this role. Reload and try again.');
      const cat = await catalog(client);
      const before = new Set((await client.query<{ permission_key: string }>(`SELECT permission_key FROM app.role_permissions WHERE role_id = $1`, [id])).rows.map((k) => k.permission_key));
      const after = new Set(b.permissions);
      const added = [...after].filter((k) => !before.has(k));
      const removed = [...before].filter((k) => !after.has(k));
      const denied = added.find((k) => !auth.permissions.includes(k));
      if (denied) throw new AuditHttpError(403, `You cannot give "${cat.find((p) => p.key === denied)?.label ?? denied}" because you do not have it yourself.`);
      if (b.name.toLowerCase() !== r.name.toLowerCase() && (await client.query(`SELECT 1 FROM app.roles WHERE lower(name) = lower($1) AND id <> $2`, [b.name, id])).rowCount) throw new AuditHttpError(409, 'A role with that name already exists.');
      const holdsAdmin = before.has('user.manage') && before.has('role.manage');
      if (holdsAdmin && !(after.has('user.manage') && after.has('role.manage'))) await requireAdminsOutsideRole(client, auth.companyId, id);
      await client.query(`UPDATE app.roles SET name = $2, description = $3, data_scope = $4::app.data_scope, updated_by = $5, version = version + 1 WHERE id = $1`, [id, b.name, b.description ?? null, b.dataScope, auth.userId]);
      await savePermissions(client, auth.companyId, id, b.dataScope, b.permissions, cat);
      const users = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.users WHERE role_id = $1 AND status <> 'disabled'`, [id])).rows[0].n;
      const label = (k: string) => cat.find((p) => p.key === k)?.label ?? k;
      await logUser(
        client, who(auth, request), 'role.updated',
        `Role ${b.name} changed (${users} users affected)${added.length ? `. Added: ${added.map(label).join(', ')}` : ''}${removed.length ? `. Removed: ${removed.map(label).join(', ')}` : ''}${r.data_scope !== b.dataScope ? `. Data scope ${r.data_scope} → ${b.dataScope}` : ''}`,
        { type: 'role', id },
      );
      return { ok: true, users };
    });
  });

  app.delete('/api/roles/:id', manage, async (request) => {
    const id = idParam(request.params);
    return run(request, async (client, auth) => {
      const r = (await client.query<{ name: string; is_system: boolean }>(`SELECT name, is_system FROM app.roles WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new AuditHttpError(404, 'Role not found.');
      if (r.is_system) throw new AuditHttpError(409, 'Built-in roles cannot be deleted.');
      if ((await client.query(`SELECT 1 FROM app.users WHERE role_id = $1 LIMIT 1`, [id])).rowCount) throw new AuditHttpError(409, 'People still have this role. Move them to another role first.');
      if ((await client.query(`SELECT 1 FROM app.invites WHERE role_id = $1 LIMIT 1`, [id])).rowCount) throw new AuditHttpError(409, 'An invite uses this role.');
      if ((await client.query(`SELECT 1 FROM app.approval_rules WHERE steps::text LIKE '%' || $1 || '%' LIMIT 1`, [id])).rowCount) throw new AuditHttpError(409, 'This role is a step in an approval chain.');
      await client.query(`DELETE FROM app.roles WHERE id = $1`, [id]);
      await logUser(client, who(auth, request), 'role.deleted', `Role ${r.name} deleted`, { type: 'role', id });
      return { ok: true };
    });
  });
}
