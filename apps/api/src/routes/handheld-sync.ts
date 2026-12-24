import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import type { AuthSessionContext } from '../middleware/auth.js';
import { requireHandheld } from '../middleware/handheld.js';
import { settingsFor } from '../lib/devices.js';
import { loadCompany, view } from '../lib/settings.js';
import { getOperationsSettings } from '../lib/operations-engine.js';
import { HttpError, requireDevice } from './handheld-tags.js';
import { chosenBranch } from './handheld-branches.js';
import { ISSUE_TYPES, MAX_ISSUE_NOTE, MAX_ISSUE_PHOTOS } from '../lib/issue-types.js';

/**
 * Handheld download (pull) streams, MOBILE_APP.md section 7.2.
 *
 * Two shapes, both scoped to ONE branch (?branch=, same rule as audit-tasks):
 *  - cursor streams (big or slow-changing): keyset on (updated_at, id), pages of `pageSize`, rows that
 *    left scope come back with removed = true;
 *  - replace streams (small, person-specific): the whole current set every time, so anything that
 *    dropped out of the person's list simply disappears on the handheld.
 *
 * Nothing here is typed for a screen: formats, currency, time zone and limits come from company settings.
 */

const PAGE_SIZE = 500;
const ASSET_PAGE_SIZE = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const tenant = (auth: AuthSessionContext) => ({ companyId: auth.companyId, userId: auth.userId, scopeAll: auth.scopeAll, scopePaths: auth.scopePaths });
export function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message });
  if (err instanceof z.ZodError) return reply.status(400).send({ error: err.issues[0]?.message ?? 'The request is not valid.' });
  const pg = err as { code?: string };
  if (pg.code === '42501') return reply.status(403).send({ error: 'Outside your permitted branch scope.' });
  throw err;
}

/** Cursor = timestamp text with microseconds + id, so rows sharing a millisecond are never skipped. */
type Cursor = { t: string; id: string };
export function readCursor(raw: unknown): Cursor | null {
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
    if (typeof c.t === 'string' && typeof c.id === 'string' && UUID_RE.test(c.id) && !Number.isNaN(Date.parse(c.t))) return c;
  } catch { /* fall through */ }
  throw new HttpError(400, 'The sync position is not valid. Start the download again.');
}
const writeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url');
const TS = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

type Page<T> = { rows: T[]; nextCursor: string | null; hasMore: boolean; pageSize: number; serverTime: string };

/**
 * Runs a keyset page. `from` must expose columns `updated_at` and `id` under alias `x`, and `where` is the scope.
 * `select` lists the columns to send; `removedSql` is a boolean expression (true = gone from the handheld's view).
 */
async function cursorPage<T extends { id: string }>(
  client: PoolClient,
  q: { select: string; from: string; where: string; params: unknown[]; removedSql: string; cursor: Cursor | null; size: number },
): Promise<Page<T>> {
  const params = [...q.params];
  let after = '';
  if (q.cursor) {
    params.push(q.cursor.t, q.cursor.id);
    after = ` AND (x.updated_at, x.id) > ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
  }
  params.push(q.size + 1);
  const res = await client.query<T & { _t: string; removed: boolean }>(
    `SELECT ${q.select}, (${q.removedSql}) AS removed, ${TS('x.updated_at')} AS _t
       FROM ${q.from}
      WHERE ${q.where}${after}
      ORDER BY x.updated_at, x.id
      LIMIT $${params.length}`,
    params,
  );
  const hasMore = res.rows.length > q.size;
  const page = res.rows.slice(0, q.size);
  const last = page[page.length - 1];
  const rows = page.map(({ _t, ...rest }) => rest as unknown as T);
  return {
    rows,
    nextCursor: last ? writeCursor({ t: last._t, id: last.id }) : q.cursor ? writeCursor(q.cursor) : null,
    hasMore,
    pageSize: q.size,
    serverTime: new Date().toISOString(),
  };
}

export type Ctx = { client: PoolClient; auth: AuthSessionContext; device: { id: string; name: string; branch_id: string }; branchId: string };

export async function withCtx<T>(request: FastifyRequest, fn: (c: Ctx) => Promise<T>): Promise<T> {
  const auth = request.auth!;
  return withTenantContext(tenant(auth), async (client) => {
    const device = await requireDevice(client, auth, request);
    return fn({ client, auth, device, branchId: chosenBranch(request, auth, device.branch_id) });
  });
}

/** The asset columns the handheld keeps. One definition, used by the download and by the asset detail for assets not downloaded. */
export const assetColumns = (money: boolean) => `x.id, x.asset_code, right(x.asset_code, 6) AS code_suffix, x.name, x.category_id, x.sub_category_id, x.location_id, x.location_path::text AS location_path, x.status::text AS status,
                   x.tag_state::text AS tag_state, x.current_epc, x.barcode_value, x.qr_value, x.serial_number, x.custodian_employee_id, x.last_audited_at, x.missing_since,
                   x.condition, x.last_seen_at, x.last_seen_location_id, x.description, x.po_number, x.invoice_number,
                   x.purchase_date::text AS purchase_date, x.in_service_date::text AS in_service_date, x.warranty_end::text AS warranty_end, x.amc_end::text AS amc_end, x.insurance_end::text AS insurance_end,
                   x.parent_asset_id, x.custom,
                   x.risk_tier, x.ownership_mode, x.udi_code, x.next_calibration_due::text AS next_calibration_due, x.last_calibrated_at, x.sanitization_status,
                   (SELECT m.name FROM app.manufacturers m WHERE m.id = x.manufacturer_id) AS manufacturer_name,
                   (SELECT m.name FROM app.models m WHERE m.id = x.model_id) AS model_name,
                   (SELECT v.name FROM app.vendors v WHERE v.id = x.vendor_id) AS vendor_name,
                   (SELECT c.name FROM app.cost_centres c WHERE c.id = x.cost_centre_id) AS cost_centre_name,
                   (SELECT c.code FROM app.cost_centres c WHERE c.id = x.cost_centre_id) AS cost_centre_code${money ? ', x.cost, x.book_value, x.currency' : ''}`;

/** Locations whose assets this person needs offline: those of their open audit tasks, plus any added by hand. */
export const PACKAGE_LOCATIONS = `
  SELECT t.location_id FROM app.audit_tasks t JOIN app.locations l ON l.id = t.location_id
   WHERE l.branch_id = $1 AND t.status IN ('not_started', 'in_progress', 'on_hold', 're_audit')
     AND (t.assigned_user_id IS NULL OR t.assigned_user_id = $2) AND (t.assigned_device_id IS NULL OR t.assigned_device_id = $3)
  UNION
  SELECT p.location_id FROM app.offline_packages p JOIN app.locations l ON l.id = p.location_id
   WHERE p.device_id = $3 AND l.branch_id = $1`;

/** Owned by the server so every screen agrees and it can change without a new app. */
export const MISSING_AGE_BANDS_DAYS = [7, 30, 90];
export const SYNC_INTERVAL_MINUTES = 15;

const cursorQuery = z.object({ cursor: z.string().optional(), branch: z.string().optional(), limit: z.coerce.number().int().min(1).optional() });
/** The server owns the page size; a caller may only ask for fewer rows. */
const sizeFor = (q: { limit?: number }, max: number) => Math.min(q.limit ?? max, max);

export async function registerHandheldSyncRoutes(app: FastifyInstance) {
  const pre = [requireHandheld];

  // ---- settings: formats, rules, device settings, in one small reply -------------------------------------
  app.get('/api/handheld/sync/settings', { preHandler: pre }, async (request, reply) => {
    try {
      return await withCtx(request, async ({ client, device, branchId }) => {
        await client.query(`UPDATE app.devices SET last_sync_at = now(), last_seen_at = now() WHERE id = $1`, [device.id]);
        const company = view(await loadCompany(client));
        const { settings, version } = await settingsFor(client, device.id);
        const branch = (await client.query<{ id: string; code: string; name: string; time_zone: string | null }>(`SELECT id, code, name, time_zone FROM app.branches WHERE id = $1`, [branchId])).rows[0];
        const ops = await getOperationsSettings(client);
        const today = (await client.query<{ d: string }>(`SELECT (now() AT TIME ZONE $1)::date::text AS d`, [branch?.time_zone ?? company.company.timeZone])).rows[0].d;
        return {
          serverTime: new Date().toISOString(),
          device: { version, ...settings },
          company: {
            name: company.company.name, currency: company.company.currency, timeZone: branch?.time_zone ?? company.company.timeZone,
            dateFormat: company.company.dateFormat, fiscalYearStartMonth: company.company.fiscalYearStartMonth, language: company.company.language,
          },
          rules: {
            pinLength: company.security.handheld.pinLength, offlineLimitHours: company.security.handheld.offlineLimitHours, badgeSignIn: company.security.handheld.badgeSignIn,
            auditDefaultFrequencyDays: company.audit.defaultFrequencyDays, auditAutoCompleteIdleSeconds: company.audit.autoCompleteIdleSeconds, misplacedAction: company.audit.misplacedAction,
            // Age bands for missing assets (upper day of each band; the last band is "over" the final value). Owned by the server so every screen agrees.
            missingAgeBandsDays: MISSING_AGE_BANDS_DAYS,
            // Minutes between background syncs while online. Owned by the server so it can be changed without a new app.
            syncIntervalMinutes: SYNC_INTERVAL_MINUTES,
            // Days a check-out lasts when no date is chosen (company setting)
            defaultCheckoutDays: ops.defaultCheckoutDays,
          },
          branch: branch ? { id: branch.id, code: branch.code, name: branch.name } : null,
          today,
          issueTypes: ISSUE_TYPES, maxIssuePhotos: MAX_ISSUE_PHOTOS, maxIssueNote: MAX_ISSUE_NOTE,
          canSeeMoney: request.auth!.permissions.includes('asset.view_financial'),
          permissions: request.auth!.permissions,
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- masters: one route per list, each its own cursor ---------------------------------------------------
  const master = (name: string, spec: { select: string; from: string; where: string; params?: (c: Ctx) => unknown[]; removed?: string }) =>
    app.get(`/api/handheld/sync/${name}`, { preHandler: pre }, async (request, reply) => {
      try {
        const q = cursorQuery.parse(request.query ?? {});
        const cursor = readCursor(q.cursor);
        return await withCtx(request, async (c) =>
          cursorPage(c.client, { select: spec.select, from: spec.from, where: spec.where, params: spec.params?.(c) ?? [], removedSql: spec.removed ?? 'NOT x.is_active', cursor, size: sizeFor(q, PAGE_SIZE) }),
        );
      } catch (err) {
        return fail(reply, err);
      }
    });

  master('categories', { select: 'x.id, x.code, x.name, x.colour, x.icon, x.sort_order, x.default_audit_frequency_days', from: 'app.categories x', where: 'true' });
  master('sub-categories', { select: 'x.id, x.category_id, x.code, x.name, x.sort_order, x.audit_frequency_days', from: 'app.sub_categories x', where: 'true' });
  master('lookup-values', { select: 'x.id, x.list_type, x.code, x.label, x.colour, x.sort_order', from: 'app.lookup_values x', where: 'true' });
  master('tag-types', { select: 'x.id, x.code, x.name, x.surface, x.epc_bits, x.supports_lock, x.epc_prefixes', from: 'app.tag_types x', where: 'true' });
  master('employees', {
    select: 'x.id, x.employee_code, x.full_name, x.job_title, x.department_location_id, x.branch_id',
    from: 'app.employees x',
    where: '(x.branch_id = $1 OR x.branch_id IS NULL)',
    params: (c) => [c.branchId],
    removed: 'NOT x.is_active OR x.left_on IS NOT NULL',
  });

  // ---- locations of the branch -----------------------------------------------------------------------------
  app.get('/api/handheld/sync/locations', { preHandler: pre }, async (request, reply) => {
    try {
      const q = cursorQuery.parse(request.query ?? {});
      const cursor = readCursor(q.cursor);
      return await withCtx(request, async ({ client, branchId }) => {
        const page = await cursorPage(client, {
          select: `x.id, x.parent_id, x.path::text AS path, x.depth, x.code, x.name, x.type, x.custodian_employee_id, x.audit_frequency_days,
                   x.next_audit_due::text AS next_audit_due, x.last_audited_at, x.expected_asset_count, x.location_tag_epc, x.location_tag_qr`,
          from: 'app.locations x', where: 'x.branch_id = $1', params: [branchId], removedSql: 'NOT x.is_active', cursor, size: sizeFor(q, PAGE_SIZE),
        });
        if (page.rows.length > 0) {
          const [parentsRes, countsRes] = await Promise.all([
            client.query<{ parent_id: string }>(
              `SELECT DISTINCT parent_id FROM app.locations WHERE branch_id = $1 AND is_active AND parent_id IS NOT NULL`,
              [branchId],
            ),
            client.query<{ path: string; total: number; tagged: number }>(
              `SELECT a.location_path::text AS path,
                      count(*)::int AS total,
                      count(*) FILTER (WHERE a.tag_state = 'tagged')::int AS tagged
                 FROM app.assets a
                WHERE a.branch_id = $1 AND a.is_active AND a.status <> 'disposed'
                GROUP BY a.location_path`,
              [branchId],
            ),
          ]);
          const parentIds = new Set(parentsRes.rows.map((r) => r.parent_id));
          const buckets = countsRes.rows;
          for (const row of page.rows as Array<Record<string, unknown>>) {
            const id = String(row.id);
            const path = String(row.path ?? '');
            const prefix = path ? `${path}.` : '';
            let total = 0;
            let tagged = 0;
            if (path) {
              for (const b of buckets) {
                if (b.path === path || b.path.startsWith(prefix)) {
                  total += b.total;
                  tagged += b.tagged;
                }
              }
            }
            row.has_children = parentIds.has(id);
            row.asset_count = total;
            row.tagged_count = tagged;
            row.not_tagged_count = Math.max(0, total - tagged);
          }
        }
        return page;
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- assets and their tags, only for the person's task locations (and manual packages) --------------------
  app.get('/api/handheld/sync/assets', { preHandler: pre }, async (request, reply) => {
    try {
      const q = cursorQuery.extend({ locationId: z.string().uuid().optional() }).parse(request.query ?? {});
      const cursor = readCursor(q.cursor);
      return await withCtx(request, async ({ client, auth, device, branchId }) => {
        const where = q.locationId
          ? `x.branch_id = $1 AND x.location_id IN (SELECT l.id FROM app.locations l, app.locations root WHERE root.id = $2 AND l.branch_id = $1 AND l.is_active AND l.path <@ root.path)`
          : `x.branch_id = $1 AND x.location_id IN (${PACKAGE_LOCATIONS})`;
        const params = q.locationId ? [branchId, q.locationId] : [branchId, auth.userId, device.id];
        const page = await cursorPage(client, {
          select: assetColumns(auth.permissions.includes('asset.view_financial')),
          from: 'app.assets x',
          where,
          params,
          removedSql: `NOT x.is_active OR x.status = 'disposed'`,
          cursor, size: sizeFor(q, ASSET_PAGE_SIZE),
        });
        if (!cursor && !q.locationId) {
          // First page of a fresh download: record what this handheld holds, so the web can show it and Sync centre can list it.
          await client.query(
            `INSERT INTO app.offline_packages (company_id, device_id, location_id, reason, asset_count, downloaded_at, created_by, updated_by)
             SELECT $4, $3, p.location_id, 'task', (SELECT count(*)::int FROM app.assets a WHERE a.location_id = p.location_id AND a.is_active), now(), $2, $2
               FROM (${PACKAGE_LOCATIONS}) p
             ON CONFLICT (device_id, location_id) DO UPDATE SET asset_count = EXCLUDED.asset_count, downloaded_at = now()`,
            [branchId, auth.userId, device.id, auth.companyId],
          );
        }
        return page;
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/api/handheld/sync/asset-tags', { preHandler: pre }, async (request, reply) => {
    try {
      const q = cursorQuery.extend({ locationId: z.string().uuid().optional() }).parse(request.query ?? {});
      const cursor = readCursor(q.cursor);
      return await withCtx(request, async ({ client, auth, device, branchId }) => {
        const where = q.locationId
          ? `a.branch_id = $1 AND a.location_id IN (SELECT l.id FROM app.locations l, app.locations root WHERE root.id = $2 AND l.branch_id = $1 AND l.is_active AND l.path <@ root.path)`
          : `a.branch_id = $1 AND a.location_id IN (${PACKAGE_LOCATIONS})`;
        const params = q.locationId ? [branchId, q.locationId] : [branchId, auth.userId, device.id];
        return cursorPage(client, {
          select: 'x.id, x.asset_id, x.epc, x.state::text AS state, x.tag_type_id, x.bound_at, x.method::text AS method, x.ended_at, x.label_barcode, x.label_qr, x.replaced_by_tag_id, x.replace_reason::text AS replace_reason, x.replace_note',
          from: 'app.asset_tags x JOIN app.assets a ON a.id = x.asset_id',
          where,
          params,
          removedSql: `x.state NOT IN ('active', 'replaced')`,
          cursor, size: sizeFor(q, ASSET_PAGE_SIZE),
        });
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/api/handheld/sync/packages', { preHandler: pre }, async (request, reply) => {
    try {
      return await withCtx(request, async ({ client, auth, device, branchId }) => {
        const rows = (
          await client.query<{
            location_id: string; name: string; path: string; reason: string; asset_count: number; downloaded_at: Date | null;
          }>(
            `WITH wanted AS (
               SELECT l.id AS location_id, 'task'::text AS reason, NULL::timestamptz AS downloaded_at
                 FROM app.audit_tasks t JOIN app.locations l ON l.id = t.location_id
                WHERE l.branch_id = $1 AND t.status IN ('not_started', 'in_progress', 'on_hold', 're_audit')
                  AND (t.assigned_user_id IS NULL OR t.assigned_user_id = $2)
                  AND (t.assigned_device_id IS NULL OR t.assigned_device_id = $3)
               UNION
               SELECT p.location_id, p.reason::text, p.downloaded_at
                 FROM app.offline_packages p JOIN app.locations l ON l.id = p.location_id
                WHERE p.device_id = $3 AND l.branch_id = $1
             ),
             dedup AS (
               SELECT location_id,
                      CASE WHEN bool_or(reason = 'task') THEN 'task' ELSE 'manual' END AS reason,
                      max(downloaded_at) AS downloaded_at
                 FROM wanted GROUP BY location_id
             )
             SELECT d.location_id, l.name, l.path::text AS path, d.reason,
                    (SELECT count(*)::int FROM app.assets a WHERE a.location_id = d.location_id AND a.is_active AND a.status <> 'disposed') AS asset_count,
                    d.downloaded_at
               FROM dedup d JOIN app.locations l ON l.id = d.location_id
              WHERE l.is_active
              ORDER BY d.reason ASC, l.path ASC
              LIMIT 500`,
            [branchId, auth.userId, device.id],
          )
        ).rows;
        return {
          serverTime: new Date().toISOString(),
          packages: rows.map((r) => ({
            locationId: r.location_id,
            name: r.name,
            path: r.path,
            reason: r.reason as 'task' | 'manual',
            assetCount: r.asset_count,
            downloadedAt: r.downloaded_at ? r.downloaded_at.toISOString() : null,
          })),
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  const packageSchema = z.object({ locationId: z.string().uuid(), action: z.enum(['add', 'remove']) });
  app.post('/api/handheld/sync/packages', { preHandler: pre }, async (request, reply) => {
    try {
      const body = packageSchema.parse(request.body ?? {});
      return await withCtx(request, async ({ client, auth, device, branchId }) => {
        const loc = (await client.query<{ id: string }>(`SELECT id FROM app.locations WHERE id = $1 AND branch_id = $2 AND is_active`, [body.locationId, branchId])).rows[0];
        if (!loc) throw new HttpError(404, 'That location is not in this branch.');
        // A building or floor means everything inside it: the place itself and every place below that holds assets.
        const tree = `SELECT l.id FROM app.locations l, app.locations root
                       WHERE root.id = $3 AND l.branch_id = $4 AND l.is_active AND l.path <@ root.path
                         AND (l.id = root.id OR EXISTS (SELECT 1 FROM app.assets a WHERE a.location_id = l.id AND a.is_active))`;
        let ids: string[] = [];
        if (body.action === 'remove') {
          ids = (await client.query<{ location_id: string }>(`DELETE FROM app.offline_packages WHERE device_id = $1 AND reason = 'manual' AND location_id IN (${tree.replace('$3', '$2').replace('$4', '$3')}) RETURNING location_id`, [device.id, body.locationId, branchId])).rows.map((r) => r.location_id);
        } else {
          ids = (
            await client.query<{ location_id: string }>(
              `INSERT INTO app.offline_packages (company_id, device_id, location_id, reason, asset_count, downloaded_at, created_by, updated_by)
               SELECT $1, $2, t.id, 'manual', 0, NULL, $5, $5 FROM (${tree}) t
               ON CONFLICT (device_id, location_id) DO NOTHING RETURNING location_id`,
              [auth.companyId, device.id, body.locationId, branchId, auth.userId],
            )
          ).rows.map((r) => r.location_id);
        }
        return { ok: true, changed: ids.length, locationIds: ids };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- tasks: replace stream, what this person has to do (and recently did) --------------------------------
  app.get('/api/handheld/sync/tasks', { preHandler: pre }, async (request, reply) => {
    try {
      return await withCtx(request, async ({ client, auth, device, branchId }) => {
        const days = 30;
        const audit = await client.query(
          `SELECT t.id, t.task_code, t.location_id, l.name AS location_name, l.path::text AS location_path, t.due_date::text AS due_date, t.status::text AS status, t.expected_count, t.progress_pct,
                  t.started_at, t.submitted_at, t.approved_at, t.latest_session_id, p.name AS plan_name, t.re_audit_of_task_id, t.assigner_note, t.created_at,
                  s.found_count, s.missing_count, s.unknown_count, s.misplaced_count, s.found_pct, s.review_comment, s.status::text AS session_status,
                  s.started_by AS session_started_by, s.device_id AS session_device_id, s.updated_at AS session_updated_at, rv.full_name AS reviewer_name,
                  cb.full_name AS assigned_by_name, cbr.name AS assigned_by_role, au.full_name AS assigned_user_name, t.assigned_team,
                  (t.assigned_device_id = $3) AS assigned_to_this_device, (t.assigned_user_id = $2) AS assigned_to_me,
                  COALESCE((SELECT array_agg(c.name ORDER BY c.name) FROM app.categories c WHERE c.id = ANY(p.category_scope)), '{}') AS category_names
             FROM app.audit_tasks t
             JOIN app.locations l ON l.id = t.location_id
             LEFT JOIN app.audit_plans p ON p.id = t.plan_id
             LEFT JOIN app.scan_sessions s ON s.id = t.latest_session_id
             LEFT JOIN app.users rv ON rv.id = s.reviewed_by
             LEFT JOIN app.users cb ON cb.id = t.created_by
             LEFT JOIN app.roles cbr ON cbr.id = cb.role_id
             LEFT JOIN app.users au ON au.id = t.assigned_user_id
            WHERE l.branch_id = $1
              AND (t.assigned_user_id IS NULL OR t.assigned_user_id = $2) AND (t.assigned_device_id IS NULL OR t.assigned_device_id = $3)
              AND (t.status IN ('not_started', 'in_progress', 'on_hold', 'to_review', 're_audit') OR t.updated_at > now() - make_interval(days => $4))
              AND t.status <> 'cancelled'
            ORDER BY t.due_date, l.path LIMIT 500`,
          [branchId, auth.userId, device.id, days],
        );
        const tagging = await client.query(
          `SELECT j.id, j.job_code, j.method::text AS method, j.scope_kind, COALESCE(j.scope_label, pb.scope_label, j.filter->>'scopeLabel') AS scope_label,
                  pb.batch_code, j.target_count, j.done_count, j.skipped_count, j.problem_count,
                  GREATEST(0, j.target_count - j.done_count)::int AS pending_count,
                  j.due_date::text AS due_date, j.status::text AS status, j.location_id, l.name AS location_name
             FROM app.tagging_jobs j
             LEFT JOIN app.locations l ON l.id = j.location_id
             LEFT JOIN app.print_batches pb ON pb.id = j.print_batch_id
            WHERE (j.assigned_user_id IS NULL OR j.assigned_user_id = $2) AND (j.assigned_device_id IS NULL OR j.assigned_device_id = $3)
              AND COALESCE(j.branch_id, l.branch_id, pb.branch_id) = $1
              AND (j.status IN ('open', 'in_progress') OR j.updated_at > now() - make_interval(days => $4)) AND j.status <> 'cancelled'
            ORDER BY j.due_date NULLS LAST LIMIT 200`,
          [branchId, auth.userId, device.id, days],
        );
        const transfers = await client.query(
          `SELECT t.id, t.transfer_code, t.status::text AS status, t.needed_by::text AS needed_by, t.item_count, t.from_branch_id, t.to_branch_id, t.from_location_id, t.to_location_id,
                  fb.name AS from_branch_name, tb.name AS to_branch_name
             FROM app.transfers t JOIN app.branches fb ON fb.id = t.from_branch_id JOIN app.branches tb ON tb.id = t.to_branch_id
            WHERE (t.from_branch_id = $1 OR t.to_branch_id = $1)
              AND (t.status IN ('approved', 'dispatched', 'in_transit', 'partially_received') OR t.updated_at > now() - make_interval(days => $2)) AND t.status <> 'cancelled'
            ORDER BY t.needed_by NULLS LAST LIMIT 200`,
          [branchId, days],
        );
        const checkouts = await client.query(
          `SELECT c.id, c.checkout_code, c.asset_id, a.asset_code, a.name AS asset_name, c.employee_id, e.full_name AS employee_name, e.employee_code, a.location_id, c.checked_out_at, c.due_at, c.status::text AS status
             FROM app.checkouts c JOIN app.assets a ON a.id = c.asset_id JOIN app.employees e ON e.id = c.employee_id
            WHERE a.branch_id = $1 AND c.status IN ('checked_out', 'overdue') AND c.checked_out_by = $2
            ORDER BY c.due_at NULLS LAST LIMIT 200`,
          [branchId, auth.userId],
        );
        // Attachments and a short activity list for each audit task (newest first, at most 10)
        const ids = audit.rows.map((r) => r.id);
        const files = ids.length ? (await client.query<{ task_id: string; id: string; file_id: string; name: string | null; mime_type: string; size_bytes: string; caption: string | null }>(
          `SELECT f.task_id, f.id, f.file_id, x.original_name AS name, x.mime_type, x.size_bytes::text, f.caption FROM app.audit_task_files f JOIN app.files x ON x.id = f.file_id
            WHERE f.task_id = ANY($1::uuid[]) ORDER BY f.created_at`, [ids])).rows : [];
        const sessions = ids.length ? (await client.query<{ task_id: string; session_code: string; status: string; started_at: string; finished_at: string | null; submitted_at: string | null; reviewed_at: string | null; review_comment: string | null; who: string | null; reviewer: string | null }>(
          `SELECT s.audit_task_id AS task_id, s.session_code, s.status::text AS status, s.started_at, s.finished_at, s.submitted_at, s.reviewed_at, s.review_comment, u.full_name AS who, r.full_name AS reviewer
             FROM app.scan_sessions s LEFT JOIN app.users u ON u.id = s.started_by LEFT JOIN app.users r ON r.id = s.reviewed_by
            WHERE s.audit_task_id = ANY($1::uuid[]) AND s.status <> 'abandoned' ORDER BY s.started_at`, [ids])).rows : [];
        const auditTasks = audit.rows.map((r) => {
          const ev: Array<{ at: string; what: string; who: string | null; note?: string | null }> = [{ at: new Date(r.created_at).toISOString(), what: 'assigned', who: r.assigned_by_name ?? null }];
          for (const x of sessions.filter((y) => y.task_id === r.id)) {
            ev.push({ at: new Date(x.started_at).toISOString(), what: 'started', who: x.who });
            if (x.submitted_at) ev.push({ at: new Date(x.submitted_at).toISOString(), what: 'submitted', who: x.who });
            if (x.reviewed_at && (x.status === 'approved' || x.status === 'rejected')) ev.push({ at: new Date(x.reviewed_at).toISOString(), what: x.status, who: x.reviewer, note: x.review_comment });
          }
          ev.sort((a, b) => (a.at < b.at ? 1 : -1));
          const mine = r.session_started_by ? r.session_started_by === auth.userId : null;
          return {
            ...r, created_at: undefined, session_started_by: undefined, session_device_id: undefined,
            session_is_mine: mine, session_on_other_device: r.session_device_id ? r.session_device_id !== device.id : false,
            files: files.filter((f) => f.task_id === r.id).map((f) => ({ id: f.id, fileId: f.file_id, name: f.name, mime: f.mime_type, size: Number(f.size_bytes), caption: f.caption })),
            activity: ev.slice(0, 10),
          };
        });
        // Missing assets of the branch, per place, for the "Find missing" task
        const missing = (await client.query<{ location_id: string; location_name: string; location_path: string; n: string; oldest: string; from_watchlist: boolean }>(
          `SELECT a.location_id, l.name AS location_name, l.path::text AS location_path, count(*)::text AS n, min(m.missing_since)::text AS oldest,
                  bool_or(EXISTS (SELECT 1 FROM app.watchlist_hits h WHERE h.asset_id = a.id)) AS from_watchlist
             FROM app.missing_cases m JOIN app.assets a ON a.id = m.asset_id JOIN app.locations l ON l.id = a.location_id
            WHERE a.branch_id = $1 AND m.status IN ('missing', 'watching')
            GROUP BY a.location_id, l.name, l.path ORDER BY count(*) DESC LIMIT 100`, [branchId])).rows;
        const missingSummary = { total: missing.reduce((n, m) => n + Number(m.n), 0), places: missing.map((m) => ({ locationId: m.location_id, name: m.location_name, path: m.location_path, count: Number(m.n), oldest: m.oldest, fromWatchlist: m.from_watchlist })) };
        return { replace: true, serverTime: new Date().toISOString(), auditTasks, taggingJobs: tagging.rows, transfers: transfers.rows, checkouts: checkouts.rows, missingSummary };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- missing cases of the branch: cursor stream (open, plus recovered in the last 90 days) -----------------
  app.get('/api/handheld/sync/missing', { preHandler: pre }, async (request, reply) => {
    try {
      const q = cursorQuery.parse(request.query ?? {});
      const cursor = readCursor(q.cursor);
      return await withCtx(request, async ({ client, auth, branchId }) => {
        const money = auth.permissions.includes('asset.view_financial');
        return cursorPage(client, {
          select: `x.id, x.asset_id, a.asset_code, a.name AS asset_name, a.category_id, a.location_id AS home_location_id, x.last_seen_at, x.last_seen_location_id, x.missing_since,
                   x.status::text AS status, x.recovered_at, x.recovered_location_id, x.recovered_method::text AS recovered_method, ${money ? 'x.book_value' : 'NULL::numeric AS book_value'}`,
          from: 'app.missing_cases x JOIN app.assets a ON a.id = x.asset_id',
          where: `a.branch_id = $1 AND (x.status IN ('missing', 'watching', 'write_off_requested') OR x.recovered_at > now() - interval '90 days')`,
          params: [branchId], removedSql: 'false', cursor, size: sizeFor(q, PAGE_SIZE),
        });
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- watchlists and their recent hits: replace stream ------------------------------------------------------
  app.get('/api/handheld/sync/watchlists', { preHandler: pre }, async (request, reply) => {
    try {
      return await withCtx(request, async ({ client, branchId }) => {
        const lists = await client.query(
          `SELECT w.id, w.name, w.mode, cardinality(w.asset_ids)::int AS asset_count
             FROM app.watchlists w
            WHERE w.is_active AND (w.stop_after IS NULL OR w.stop_after >= current_date) AND (cardinality(w.push_branch_ids) = 0 OR $1::uuid = ANY(w.push_branch_ids))
            ORDER BY w.name LIMIT 200`,
          [branchId],
        );
        const hits = await client.query(
          `SELECT h.id, h.watchlist_id, h.asset_id, a.asset_code, a.name AS asset_name, h.seen_location_id, l.name AS seen_location_name, h.seen_at, h.marked_recovered
             FROM app.watchlist_hits h JOIN app.assets a ON a.id = h.asset_id LEFT JOIN app.locations l ON l.id = h.seen_location_id
            WHERE a.branch_id = $1 AND h.seen_at > now() - interval '7 days'
            ORDER BY h.seen_at DESC LIMIT 200`,
          [branchId],
        );
        return { replace: true, serverTime: new Date().toISOString(), watchlists: lists.rows, hits: hits.rows };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- notifications of this person: replace stream (latest 100 not cleared) ---------------------------------
  app.get('/api/handheld/sync/notifications', { preHandler: pre }, async (request, reply) => {
    try {
      return await withCtx(request, async ({ client, auth }) => {
        const rows = (
          await client.query(
            `SELECT n.id, n.event_key, n.title, n.body, n.link, n.area, n.created_at, n.read_at
               FROM app.notifications n
              WHERE n.user_id = $1 AND n.cleared_at IS NULL AND n.channel = 'handheld'
              ORDER BY n.created_at DESC LIMIT 100`,
            [auth.userId],
          )
        ).rows;
        return { replace: true, serverTime: new Date().toISOString(), rows, unread: rows.filter((r: { read_at: unknown }) => r.read_at === null).length };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- sync conflicts: report / record resolution from SY-03 -------------------------------------------------
  const conflictSchema = z.object({
    clientConflictId: z.string().uuid(),
    entityType: z.string().trim().min(1).max(60),
    entityId: z.string().uuid(),
    kind: z.string().trim().min(1).max(60),
    clientPayload: z.record(z.unknown()).default({}),
    serverReason: z.string().trim().max(500).default(''),
    resolution: z.enum(['keep_mine', 'keep_server', 'send_to_admin']),
    note: z.string().trim().max(300).optional(),
  });

  app.post('/api/handheld/sync/conflicts', { preHandler: pre }, async (request, reply) => {
    try {
      const b = conflictSchema.parse(request.body ?? {});
      return await withCtx(request, async ({ client, auth, device, branchId }) => {
        const existing = (
          await client.query<{ id: string; resolution: string }>(
            `SELECT c.id, c.resolution::text
               FROM app.sync_conflicts c JOIN app.sync_batches sb ON sb.id = c.batch_id
              WHERE sb.client_batch_id = $1 LIMIT 1`,
            [b.clientConflictId],
          )
        ).rows[0];
        if (existing) return { ok: true, id: existing.id, resolution: existing.resolution, repeated: true };

        const resMap = { keep_mine: 'client_wins', keep_server: 'server_wins', send_to_admin: 'manual' } as const;
        const dbRes = resMap[b.resolution];
        const batchStatus = dbRes === 'client_wins' ? 'applied' : dbRes === 'server_wins' ? 'rejected' : 'partially_applied';
        const batchId = (
          await client.query<{ id: string }>(
            `INSERT INTO app.sync_batches (company_id, device_id, user_id, client_batch_id, direction, item_count, applied_count, rejected_count, status, client_created_at, created_by, updated_by)
             VALUES ($1, $2, $3, $4, 'up', 1, $5, $6, $7::app.sync_batch_status, now(), $3, $3) RETURNING id`,
            [auth.companyId, device.id, auth.userId, b.clientConflictId, dbRes === 'client_wins' ? 1 : 0, dbRes === 'client_wins' ? 0 : 1, batchStatus],
          )
        ).rows[0]!.id;
        const conflictId = (
          await client.query<{ id: string }>(
            `INSERT INTO app.sync_conflicts (company_id, batch_id, entity_type, entity_id, client_payload, resolution, resolved_by, created_by, updated_by)
             VALUES ($1, $2, $3, $4, $5::jsonb, $6::app.conflict_resolution, $7, $7, $7) RETURNING id`,
            [
              auth.companyId, batchId, b.entityType, b.entityId,
              JSON.stringify({ kind: b.kind, payload: b.clientPayload, serverReason: b.serverReason, note: b.note ?? null }),
              dbRes, auth.userId,
            ],
          )
        ).rows[0]!.id;
        await client.query(
          `INSERT INTO app.activity_log (company_id, actor_user_id, actor_device_id, category, module, action, entity_type, entity_id, branch_id, summary)
           VALUES ($1, $2, $3, 'device', 'devices', 'sync.conflict_resolved', $4, $5, $6, $7)`,
          [
            auth.companyId, auth.userId, device.id, b.entityType, b.entityId, branchId,
            `Sync conflict on ${b.entityType} (${b.kind}) via ${device.name}: ${b.resolution.replace(/_/g, ' ')}${b.note ? ` — ${b.note}` : ''}`,
          ],
        );
        return { ok: true, id: conflictId, resolution: dbRes, repeated: false };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/api/handheld/sync/conflicts', { preHandler: pre }, async (request, reply) => {
    try {
      return await withCtx(request, async ({ client, device }) => {
        const rows = (
          await client.query<{
            id: string; entity_type: string; entity_id: string; client_payload: Record<string, unknown>; resolution: string; created_at: Date;
          }>(
            `SELECT c.id, c.entity_type, c.entity_id, c.client_payload, c.resolution::text, c.created_at
               FROM app.sync_conflicts c JOIN app.sync_batches sb ON sb.id = c.batch_id
              WHERE sb.device_id = $1 AND c.created_at > now() - interval '30 days'
              ORDER BY c.created_at DESC LIMIT 100`,
            [device.id],
          )
        ).rows;
        return {
          conflicts: rows.map((r) => ({
            id: r.id,
            entityType: r.entity_type,
            entityId: r.entity_id,
            clientPayload: r.client_payload,
            resolution: r.resolution,
            createdAt: r.created_at.toISOString(),
          })),
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- notifications: mark single or all read from N-01 -----------------------------------------------------
  const notifReadSchema = z.object({
    ids: z.array(z.string().uuid()).max(100).optional(),
    all: z.boolean().optional(),
  });

  app.post('/api/handheld/notifications/read', { preHandler: pre }, async (request, reply) => {
    try {
      const b = notifReadSchema.parse(request.body ?? {});
      if (!b.all && (!b.ids || b.ids.length === 0)) {
        return reply.status(400).send({ error: 'Provide ids or all: true.' });
      }
      return await withCtx(request, async ({ client, auth }) => {
        const res = b.all
          ? await client.query(
              'UPDATE app.notifications SET read_at = now(), updated_by = $1 WHERE user_id = $1 AND read_at IS NULL',
              [auth.userId],
            )
          : await client.query(
              'UPDATE app.notifications SET read_at = now(), updated_by = $1 WHERE user_id = $1 AND read_at IS NULL AND id = ANY($2::uuid[])',
              [auth.userId, b.ids],
            );
        return { ok: true, updated: res.rowCount ?? 0 };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
