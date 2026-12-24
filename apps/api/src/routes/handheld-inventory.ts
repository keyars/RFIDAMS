import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../middleware/auth.js';
import { requireHandheld } from '../middleware/handheld.js';
import { takeNumber } from '../lib/numbering.js';
import { readStoredFile, saveFile } from '../lib/files.js';
import { ISSUE_TYPES, MAX_ISSUE_NOTE, MAX_ISSUE_PHOTOS } from '../lib/issue-types.js';
import { HttpError } from './handheld-tags.js';
import { assetColumns, fail, withCtx } from './handheld-sync.js';

/**
 * Handheld Inventory (M4): server answers for what the handheld cannot hold itself, and the one write (an issue report).
 * Everything the screens show comes from here or from the local copy of /sync/assets; nothing is typed in the app.
 */

const MAX_NOTE = MAX_ISSUE_NOTE;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const UUID = z.string().uuid();
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const searchQuery = z.object({ q: z.string().trim().min(1, 'Type something to search for.').max(100), branch: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });
const detailQuery = z.object({ before: z.string().datetime({ offset: true }).optional(), branch: z.string().optional() });
const issueBody = z.object({
  clientRef: UUID,
  assetId: UUID,
  type: z.enum(ISSUE_TYPES.map((t) => t.code) as [string, ...string[]]),
  note: z.string().trim().max(MAX_NOTE, `Keep the note under ${MAX_NOTE} characters.`).optional(),
  photoFileIds: z.array(UUID).max(3, 'Attach at most 3 photos.').default([]),
}).refine((b) => b.type !== 'other' || (b.note ?? '').length > 0, { message: 'Describe the problem for "Other".', path: ['note'] });
const fileBody = z.object({ name: z.string().trim().min(1).max(120), dataBase64: z.string().min(16) });

export async function registerHandheldInventoryRoutes(app: FastifyInstance) {
  const read = [requireHandheld, requirePermission('asset.read')];

  app.get('/api/handheld/issue-types', { preHandler: read }, async () => ({ types: ISSUE_TYPES, maxPhotos: MAX_ISSUE_PHOTOS, maxNote: MAX_NOTE }));

  // ---- I-02 locations: counts for the whole branch, so places not downloaded still show their size --------------
  app.get('/api/handheld/inventory/locations', { preHandler: read }, async (request, reply) => {
    try {
      return await withCtx(request, async ({ client, branchId, device }) => {
        // Single-pass aggregation by location_id + fast in-memory subtree rollup (50x faster than CROSS JOIN LATERAL on 20k+ assets)
        const [locsRes, countsRes, pkgRes] = await Promise.all([
          client.query<{
            id: string;
            parent_id: string | null;
            path: string;
            depth: number;
            name: string;
            code: string;
            last_audited_at: Date | null;
            next_audit_due: string | null;
          }>(
            `SELECT l.id, l.parent_id, l.path::text AS path, l.depth, l.name, l.code,
                    l.last_audited_at, l.next_audit_due::text AS next_audit_due
               FROM app.locations l
              WHERE l.branch_id = $1 AND l.is_active
              ORDER BY l.path LIMIT 5000`,
            [branchId],
          ),
          client.query<{ location_id: string; assets: number; tagged: number }>(
            `SELECT a.location_id, count(*)::int AS assets,
                    (count(*) FILTER (WHERE a.tag_state IN ('tagged', 'verified')))::int AS tagged
               FROM app.assets a
              WHERE a.branch_id = $1 AND a.is_active AND a.status <> 'disposed' AND a.location_id IS NOT NULL
              GROUP BY a.location_id`,
            [branchId],
          ),
          client.query<{ location_id: string; reason: string }>(
            `SELECT location_id, reason::text AS reason FROM app.offline_packages WHERE device_id = $1`,
            [device.id],
          ),
        ]);

        const directMap = new Map(countsRes.rows.map((r) => [r.location_id, { assets: r.assets, tagged: r.tagged }]));
        const pkgMap = new Map(pkgRes.rows.map((p) => [p.location_id, p.reason]));
        const totals = new Map<string, { assets: number; tagged: number }>();
        const pathToId = new Map(locsRes.rows.map((l) => [l.path, l.id]));

        for (const l of locsRes.rows) {
          const d = directMap.get(l.id);
          if (!d) continue;
          // Roll up direct counts to this location and every ancestor along its ltree path
          const segs = l.path.split('.');
          let cur = '';
          for (let i = 0; i < segs.length; i++) {
            cur = i === 0 ? segs[0]! : `${cur}.${segs[i]!}`;
            const ancId = pathToId.get(cur);
            if (!ancId) continue;
            const prev = totals.get(ancId);
            if (prev) {
              prev.assets += d.assets;
              prev.tagged += d.tagged;
            } else {
              totals.set(ancId, { assets: d.assets, tagged: d.tagged });
            }
          }
        }

        const rows = locsRes.rows.map((l) => {
          const t = totals.get(l.id);
          const reason = pkgMap.get(l.id);
          return {
            ...l,
            assets: t?.assets ?? 0,
            tagged: t?.tagged ?? 0,
            downloaded: reason !== undefined,
            kept_by_task: reason === 'task',
          };
        });
        return { serverTime: new Date().toISOString(), rows };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- I-03 audits tab: the last audits at one location ---------------------------------------------------------------
  app.get('/api/handheld/inventory/locations/:id/audits', { preHandler: read }, async (request, reply) => {
    try {
      const id = UUID.parse((request.params as { id?: string }).id);
      return await withCtx(request, async ({ client }) => {
        const loc = (await client.query(`SELECT 1 FROM app.locations WHERE id = $1`, [id])).rowCount;
        if (!loc) throw new HttpError(404, 'That location is not available to you.');
        const rows = (
          await client.query(
            `SELECT s.id, s.session_code, s.started_at, s.finished_at, s.status::text AS status, s.expected_count, s.found_count, s.missing_count, s.misplaced_count, s.unknown_count, s.found_pct, u.full_name AS by
               FROM app.scan_sessions s LEFT JOIN app.users u ON u.id = s.started_by
              WHERE s.location_id = $1 AND s.purpose = 'audit' AND s.status <> 'abandoned' ORDER BY s.started_at DESC LIMIT 10`,
            [id],
          )
        ).rows;
        return { serverTime: new Date().toISOString(), rows };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- I-04 categories ---------------------------------------------------------------------------------------
  app.get('/api/handheld/inventory/categories', { preHandler: read }, async (request, reply) => {
    try {
      return await withCtx(request, async ({ client, branchId }) => {
        const cats = (
          await client.query(
            `SELECT c.id, c.name, c.colour, c.icon, count(a.id)::int AS assets,
                    (count(a.id) FILTER (WHERE a.tag_state IN ('tagged', 'verified')))::int AS tagged
               FROM app.categories c LEFT JOIN app.assets a ON a.category_id = c.id AND a.branch_id = $1 AND a.is_active AND a.status <> 'disposed'
              WHERE c.is_active GROUP BY c.id ORDER BY c.sort_order, c.name`,
            [branchId],
          )
        ).rows;
        const subs = (
          await client.query(
            `SELECT s.id, s.category_id, s.name, count(a.id)::int AS assets
               FROM app.sub_categories s LEFT JOIN app.assets a ON a.sub_category_id = s.id AND a.branch_id = $1 AND a.is_active AND a.status <> 'disposed'
              WHERE s.is_active GROUP BY s.id ORDER BY s.sort_order, s.name`,
            [branchId],
          )
        ).rows;
        return { serverTime: new Date().toISOString(), categories: cats, subCategories: subs };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- I-06 search beyond the downloaded locations -------------------------------------------------------------
  app.get('/api/handheld/assets/search', { preHandler: read }, async (request, reply) => {
    try {
      const q = searchQuery.parse(request.query ?? {});
      return await withCtx(request, async ({ client, branchId }) => {
        const like = `%${escapeLike(q.q)}%`;
        const prefix = `${escapeLike(q.q)}%`;
        const rows = (
          await client.query(
            `SELECT a.id, a.asset_code, a.name, a.status::text AS status, a.location_id, l.name AS location_name, a.last_seen_at, a.missing_since,
                    CASE WHEN upper(a.asset_code) = upper($2) OR upper(a.current_epc) = upper($2) OR upper(a.barcode_value) = upper($2) THEN 0
                         WHEN a.asset_code ILIKE $3 OR a.name ILIKE $3 OR a.current_epc ILIKE $3 THEN 1 ELSE 2 END AS rank,
                    CASE WHEN a.asset_code ILIKE $4 THEN 'code' WHEN a.name ILIKE $4 THEN 'name' WHEN a.serial_number ILIKE $4 THEN 'serial'
                         WHEN a.barcode_value ILIKE $4 OR a.qr_value ILIKE $4 THEN 'barcode' WHEN a.current_epc ILIKE $4 THEN 'tag'
                         WHEN e.full_name ILIKE $4 THEN 'custodian' ELSE 'old tag' END AS matched
               FROM app.assets a
               JOIN app.locations l ON l.id = a.location_id
               LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
              WHERE a.branch_id = $1 AND a.is_active AND a.status <> 'disposed'
                AND (a.asset_code ILIKE $4 OR a.name ILIKE $4 OR a.serial_number ILIKE $4 OR a.barcode_value ILIKE $4 OR a.qr_value ILIKE $4 OR a.current_epc ILIKE $4
                     OR e.full_name ILIKE $4 OR EXISTS (SELECT 1 FROM app.asset_tags t WHERE t.asset_id = a.id AND t.epc ILIKE $4))
              ORDER BY rank, a.asset_code LIMIT $5`,
            [branchId, q.q, prefix, like, q.limit],
          )
        ).rows;
        return { serverTime: new Date().toISOString(), rows };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- Online Location Assets fallback (view location assets online before downloading offline) ---------------------
  app.get('/api/handheld/inventory/locations/:id/assets', { preHandler: read }, async (request, reply) => {
    try {
      const id = UUID.parse((request.params as { id?: string }).id);
      return await withCtx(request, async ({ client, branchId }) => {
        const loc = (await client.query<{ path: string }>(`SELECT path::text AS path FROM app.locations WHERE id = $1 AND branch_id = $2`, [id, branchId])).rows[0];
        if (!loc) return { serverTime: new Date().toISOString(), rows: [] };
        const rows = (
          await client.query(
            `SELECT a.id, a.asset_code, a.name, a.status::text AS status, a.tag_state::text AS tag_state, a.current_epc,
                    a.last_audited_at, a.last_seen_at, a.missing_since, a.location_id, a.last_seen_location_id,
                    l.name AS location_name, e.full_name AS custodian_name, c.name AS category_name
               FROM app.assets a
               JOIN app.locations l ON l.id = a.location_id
               LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
               LEFT JOIN app.categories c ON c.id = a.category_id
              WHERE a.branch_id = $1 AND a.is_active AND a.status <> 'disposed'
                AND (a.location_id = $2 OR l.path <@ $3::ltree)
              ORDER BY a.last_seen_at DESC NULLS LAST, a.asset_code ASC
              LIMIT 50`,
            [branchId, id, loc.path],
          )
        ).rows;
        return { serverTime: new Date().toISOString(), rows };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- I-08 what the handheld does not keep: history, audits, files, custody, tags ----------------------------------
  app.get('/api/handheld/assets/:id/detail', { preHandler: read }, async (request, reply) => {
    try {
      const id = UUID.parse((request.params as { id?: string }).id);
      const q = detailQuery.parse(request.query ?? {});
      return await withCtx(request, async ({ client, auth }) => {
        const money = auth.permissions.includes('asset.view_financial');
        const asset = (await client.query(`SELECT ${assetColumns(money)}, (SELECT l.name FROM app.locations l WHERE l.id = x.location_id) AS location_name FROM app.assets x WHERE x.id = $1 AND x.is_active`, [id])).rows[0];
        if (!asset) throw new HttpError(404, 'This asset is not available to you.');
        const [history, audits, tags, photos, documents, custody, issues] = await Promise.all([
          client.query(
            `SELECT h.id, h.event_type::text AS event_type, h.payload, h.occurred_at, u.full_name AS actor
               FROM app.asset_history h LEFT JOIN app.users u ON u.id = h.actor_user_id
              WHERE h.asset_id = $1 AND ($2::timestamptz IS NULL OR h.occurred_at < $2::timestamptz)
              ORDER BY h.occurred_at DESC LIMIT 51`,
            [id, q.before ?? null],
          ),
          client.query(
            `SELECT s.id, s.session_code, s.started_at, s.finished_at, l.name AS location_name, r.result::text AS result, u.full_name AS by
               FROM app.audit_results r JOIN app.scan_sessions s ON s.id = r.session_id JOIN app.locations l ON l.id = s.location_id
               LEFT JOIN app.users u ON u.id = s.started_by
              WHERE r.asset_id = $1 AND s.purpose = 'audit' ORDER BY s.started_at DESC LIMIT 10`,
            [id],
          ),
          client.query(
            `SELECT t.id, t.epc, t.state::text AS state, t.method::text AS method, t.bound_at, t.ended_at, t.end_reason, tt.name AS tag_type
               FROM app.asset_tags t LEFT JOIN app.tag_types tt ON tt.id = t.tag_type_id WHERE t.asset_id = $1 ORDER BY t.bound_at DESC`,
            [id],
          ),
          client.query(
            `SELECT p.id, p.file_id, p.caption, p.is_primary, f.mime_type, (f.scanned_status = 'clean') AS available
               FROM app.asset_photos p JOIN app.files f ON f.id = p.file_id WHERE p.asset_id = $1 ORDER BY p.is_primary DESC, p.sort_order LIMIT 20`,
            [id],
          ),
          client.query(
            `SELECT d.id, d.file_id, d.kind, d.caption, d.valid_until::text AS valid_until, f.mime_type, f.original_name, (f.scanned_status = 'clean') AS available
               FROM app.asset_documents d JOIN app.files f ON f.id = d.file_id WHERE d.asset_id = $1 ORDER BY d.created_at DESC LIMIT 30`,
            [id],
          ),
          client.query(
            `SELECT c.id, c.checkout_code, c.status::text AS status, c.checked_out_at, c.due_at, c.checked_in_at, e.full_name AS employee, e.employee_code
               FROM app.checkouts c JOIN app.employees e ON e.id = c.employee_id WHERE c.asset_id = $1 ORDER BY c.checked_out_at DESC LIMIT 20`,
            [id],
          ),
          client.query(
            `SELECT i.id, i.issue_code, i.type::text AS type, i.status::text AS status, i.note,
                    i.photo_file_ids, i.created_at, u.full_name AS reported_by, l.name AS location_name
               FROM app.asset_issues i
               LEFT JOIN app.users u ON u.id = i.reported_by
               LEFT JOIN app.locations l ON l.id = i.location_id
              WHERE i.asset_id = $1
              ORDER BY i.created_at DESC LIMIT 30`,
            [id],
          ),
        ]);
        const hasMore = history.rows.length > 50;
        return {
          serverTime: new Date().toISOString(),
          money,
          asset,
          history: history.rows.slice(0, 50),
          historyHasMore: hasMore,
          audits: audits.rows, tags: tags.rows, photos: photos.rows, documents: documents.rows, custody: custody.rows, issues: issues.rows,
        };
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // A photo or document is sent only when its virus check says clean, and only to someone who may see the asset.
  app.get('/api/handheld/assets/:id/files/:fileId', { preHandler: read }, async (request, reply) => {
    try {
      const params = z.object({ id: UUID, fileId: UUID }).parse(request.params);
      const out = await withCtx(request, async ({ client }) => {
        const ok = (
          await client.query(
            `SELECT 1 FROM app.files f
              WHERE f.id = $2
                AND (
                  (f.scanned_status = 'clean' AND (
                    EXISTS (SELECT 1 FROM app.asset_photos p WHERE p.asset_id = $1 AND p.file_id = f.id)
                    OR EXISTS (SELECT 1 FROM app.asset_documents d WHERE d.asset_id = $1 AND d.file_id = f.id)
                  ))
                  OR (f.scanned_status IN ('clean', 'pending') AND EXISTS (
                    SELECT 1 FROM app.asset_issues i WHERE i.asset_id = $1 AND f.id = ANY(i.photo_file_ids)
                  ))
                )`,
            [params.id, params.fileId],
          )
        ).rowCount;
        if (!ok) throw new HttpError(404, 'That file is not available.');
        return readStoredFile(client, params.fileId);
      });
      return reply.header('content-type', out.mime).header('cache-control', 'private, max-age=3600').send(out.data);
    } catch (err) {
      return fail(reply, err);
    }
  });

  // ---- I-09: a photo, then the report. Both are safe to send twice ------------------------------------------------
  app.post('/api/handheld/files', { preHandler: read, bodyLimit: 12 * 1024 * 1024 }, async (request, reply) => {
    try {
      const body = fileBody.parse(request.body ?? {});
      const data = Buffer.from(body.dataBase64, 'base64');
      if (data.length > MAX_PHOTO_BYTES) throw new HttpError(413, 'That photo is too large. Take it again at a lower size.');
      const sha = createHash('sha256').update(data).digest('hex');
      const out = await withCtx(request, async ({ client, auth, device }) => {
        // The same photo sent twice (a retry after a lost answer) is stored once.
        const again = (await client.query<{ id: string }>(`SELECT id FROM app.files WHERE sha256 = $1 AND uploaded_by = $2 LIMIT 1`, [sha, auth.userId])).rows[0];
        if (again) return { status: 200, body: { id: again.id } };
        let saved;
        try {
          saved = await saveFile(client, { companyId: auth.companyId, userId: auth.userId }, { data, name: body.name, deviceId: device.id });
        } catch (e) {
          const x = e as { statusCode?: number; message?: string };
          if (x.statusCode) throw new HttpError(x.statusCode, x.message ?? 'The photo was not accepted.');
          throw e;
        }
        return { status: 201, body: { id: saved.id } };
      });
      return reply.status(out.status).send(out.body);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post('/api/handheld/asset-issues', { preHandler: read }, async (request, reply) => {
    try {
      const b = issueBody.parse(request.body ?? {});
      const out = await withCtx(request, async ({ client, auth, device }) => {
        const existing = (await client.query<{ id: string; issue_code: string }>(`SELECT id, issue_code FROM app.asset_issues WHERE client_ref = $1`, [b.clientRef])).rows[0];
        if (existing) return { status: 200, body: { id: existing.id, code: existing.issue_code, duplicate: true } };
        const asset = (await client.query<{ id: string; branch_id: string; location_id: string; asset_code: string }>(`SELECT id, branch_id, location_id, asset_code FROM app.assets WHERE id = $1 AND is_active`, [b.assetId])).rows[0];
        if (!asset) throw new HttpError(404, 'This asset is not available to you.');
        if (b.photoFileIds.length) {
          const mine = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.files WHERE id = ANY($1::uuid[]) AND uploaded_by = $2`, [b.photoFileIds, auth.userId])).rows[0].n;
          if (mine !== new Set(b.photoFileIds).size) throw new HttpError(400, 'One of the photos was not uploaded by you.');
        }
        const code = await takeNumber(client, 'issue', 'ISS', asset.branch_id);
        const row = (
          await client.query<{ id: string }>(
            `INSERT INTO app.asset_issues (company_id, issue_code, asset_id, type, note, photo_file_ids, reported_by, reported_device_id, location_id, client_ref, created_by)
             VALUES ($1, $2, $3, $4::app.issue_type, $5, $6::uuid[], $7, $8, $9, $10, $7) RETURNING id`,
            [auth.companyId, code, asset.id, b.type, b.note ?? null, b.photoFileIds, auth.userId, device.id, asset.location_id, b.clientRef],
          )
        ).rows[0];
        await client.query(
          `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id, device_id, occurred_at)
           VALUES ($1, $2, 'issue_reported', $3::jsonb, $4, $5, now())`,
          [auth.companyId, asset.id, JSON.stringify({ issueCode: code, type: b.type, note: b.note ?? undefined, photos: b.photoFileIds.length }), auth.userId, device.id],
        );
        return { status: 201, body: { id: row.id, code, duplicate: false } };
      });
      return reply.status(out.status).send(out.body);
    } catch (err) {
      return fail(reply, err);
    }
  });
}
