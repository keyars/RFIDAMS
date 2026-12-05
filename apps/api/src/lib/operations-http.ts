import type { z, ZodTypeAny } from 'zod';
import type { AuthSessionContext } from '../middleware/auth.js';
import { AuditHttpError, type ActorContext } from './audit-engine.js';

/** Small helpers shared by the Operations routes. Errors are turned into replies by the app error handler. */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const tenant = (auth: AuthSessionContext) => ({ companyId: auth.companyId, userId: auth.userId, scopeAll: auth.scopeAll, scopePaths: auth.scopePaths });
export const actorOf = (auth: AuthSessionContext, ip?: string | null): ActorContext => ({ companyId: auth.companyId, userId: auth.userId, ip: ip ?? null });
export const approverOf = (auth: AuthSessionContext) => ({ userId: auth.userId, roleId: auth.roleId, roleName: auth.roleName });

export function parse<S extends ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value ?? {});
  if (!r.success) throw new AuditHttpError(400, r.error.issues[0]?.message ?? 'Check the values.');
  return r.data;
}

export function idParam(params: unknown, key = 'id'): string {
  const v = (params as Record<string, string>)[key];
  if (!UUID_RE.test(v ?? '')) throw new AuditHttpError(400, 'Invalid id.');
  return v;
}

export function requireBranch(auth: AuthSessionContext, branchId: string, message = 'That branch is outside your scope.') {
  if (!auth.scopeAll && !auth.branchIds.includes(branchId)) throw new AuditHttpError(403, message);
}

export const likeTerm = (q: string) => `%${q.replace(/[%_\\]/g, '\\$&')}%`;
