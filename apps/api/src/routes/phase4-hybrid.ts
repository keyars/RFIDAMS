import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { z } from 'zod';
import { config } from '../config.js';
import { pool, withTenantContext } from '../db.js';
import { AuditHttpError, todayIso } from '../lib/audit-engine.js';
import { getAssetCustodyAndUsage } from '../lib/checkouts.js';
import { actorOf, idParam, likeTerm, parse, tenant } from '../lib/operations-http.js';
import { history, logOps } from '../lib/operations-engine.js';
import { emailConfigured, sendMail } from '../lib/mailer.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';

/**
 * Phase 4 Hybrid / Non-RFID Routes:
 * - Usage-Triggered Preventive Maintenance rules
 * - Employee 1-Click Self-Verification Links (authenticated creator + public unauthenticated confirm page)
 * - Tagless Room / Branch Checklist Verification (tap-to-verify without RFID hardware)
 * - Printable A4 QR Label Sheet PDF (21 stickers/page)
 * - Asset Custody & Usage Certificate PDF Report
 */

const publicHits = new Map<string, { n: number; reset: number }>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const h = publicHits.get(ip);
  if (!h || h.reset < now) {
    publicHits.set(ip, { n: 1, reset: now + 60_000 });
    if (publicHits.size > 5000) for (const [k, v] of publicHits) if (v.reset < now) publicHits.delete(k);
    return false;
  }
  h.n += 1;
  return h.n > 60;
}

const maintenanceRuleSchema = z.object({
  serviceEveryNUses: z.number().int().min(1).max(10000).nullable(),
  resetCounter: z.boolean().optional().default(false),
});

const createSelfVerifySchema = z.object({
  assetId: z.string().uuid(),
  recipientName: z.string().trim().min(1).max(160).optional(),
  recipientEmail: z.string().trim().email().max(200).optional().nullable(),
  expiresInDays: z.number().int().min(1).max(60).optional().default(14),
});

const submitSelfVerifySchema = z.object({
  action: z.enum(['confirm', 'report_issue']),
  condition: z.enum(['excellent', 'good', 'fair', 'poor', 'damaged', 'missing']).optional(),
  note: z.string().trim().max(500).optional(),
});

const checklistQuerySchema = z.object({
  branchId: z.string().uuid().optional(),
  locationId: z.string().uuid().optional(),
  trackingMode: z.enum(['non_rfid', 'all', 'rfid', 'qr_barcode', 'tagless']).optional().default('non_rfid'),
  q: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(100),
});

const checklistVerifySchema = z.object({
  items: z.array(z.object({
    assetId: z.string().uuid(),
    outcome: z.enum(['present', 'in_use', 'missing', 'damaged']),
    condition: z.string().trim().max(40).optional(),
    note: z.string().trim().max(500).optional(),
  })).min(1).max(100),
});

const qrSheetSchema = z.object({
  assetIds: z.array(z.string().uuid()).max(84).optional(),
  branchId: z.string().uuid().optional(),
  onlyNonRfid: z.boolean().optional().default(false),
});

async function pdfToBuffer(doc: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

export async function registerPhase4HybridRoutes(app: FastifyInstance) {
  const readGuard = { preHandler: [requireAuth, requirePermission('asset.read')] };
  const manageGuard = { preHandler: [requireAuth, requirePermission('checkout.manage')] };

  // 1. Usage-Triggered Preventive Maintenance Rule
  app.patch('/api/hybrid/assets/:id/maintenance-rule', manageGuard, async (request) => {
    const auth = request.auth!;
    const assetId = idParam(request.params);
    const body = parse(maintenanceRuleSchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      const row = (
        await client.query<{ id: string; asset_code: string; branch_id: string; usage_count: number; service_every_n_uses: number | null; last_serviced_usage_count: number }>(
          `UPDATE app.assets
              SET service_every_n_uses = $2,
                  last_serviced_usage_count = CASE WHEN $3 THEN usage_count ELSE last_serviced_usage_count END,
                  updated_by = $4
            WHERE id = $1 AND is_active = true
            RETURNING id, asset_code, branch_id, usage_count, service_every_n_uses, last_serviced_usage_count`,
          [assetId, body.serviceEveryNUses, body.resetCounter, auth.userId],
        )
      ).rows[0];
      if (!row) throw new AuditHttpError(404, 'Asset not found.');
      await logOps(client, actorOf(auth, request.ip), 'maintenance.usage_rule_updated',
        body.serviceEveryNUses
          ? `Set usage maintenance rule for ${row.asset_code}: every ${body.serviceEveryNUses} uses`
          : `Disabled usage maintenance rule for ${row.asset_code}`,
        { type: 'asset', id: row.id, branchId: row.branch_id },
      );
      return {
        assetId: row.id,
        usageCount: row.usage_count,
        serviceEveryNUses: row.service_every_n_uses,
        lastServicedUsageCount: row.last_serviced_usage_count,
      };
    });
  });

  // 2. Employee 1-Click Self-Verification Links (Create + List)
  app.post('/api/hybrid/self-verify', manageGuard, async (request, reply) => {
    const auth = request.auth!;
    const body = parse(createSelfVerifySchema, request.body);
    const out = await withTenantContext(tenant(auth), async (client) => {
      const asset = (
        await client.query<{
          id: string; asset_code: string; name: string; branch_id: string;
          custodian_employee_id: string | null; emp_name: string | null; emp_email: string | null;
        }>(
          `SELECT a.id, a.asset_code, a.name, a.branch_id, a.custodian_employee_id,
                  e.full_name AS emp_name, e.email AS emp_email
             FROM app.assets a
             LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
            WHERE a.id = $1 AND a.is_active = true`,
          [body.assetId],
        )
      ).rows[0];
      if (!asset) throw new AuditHttpError(404, 'Asset not found.');
      const openChk = (
        await client.query<{ id: string }>(`SELECT id FROM app.checkouts WHERE asset_id = $1 AND checked_in_at IS NULL ORDER BY checked_out_at DESC LIMIT 1`, [asset.id])
      ).rows[0];

      const recipientName = body.recipientName || asset.emp_name || 'Assigned Custodian';
      const recipientEmail = body.recipientEmail ?? asset.emp_email ?? null;
      const token = randomBytes(24).toString('base64url');
      const expiresAt = new Date(Date.now() + body.expiresInDays * 86_400_000);

      const created = (
        await client.query<{ id: string; created_at: Date }>(
          `INSERT INTO app.self_verification_requests (
             company_id, branch_id, asset_id, checkout_id, employee_id, token, requested_by,
             recipient_name, recipient_email, expires_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id, created_at`,
          [
            auth.companyId, asset.branch_id, asset.id, openChk?.id ?? null,
            asset.custodian_employee_id, token, auth.userId, recipientName, recipientEmail, expiresAt,
          ],
        )
      ).rows[0];

      const base = config.webOrigin.replace(/\/+$/, '');
      const url = `${base}/verify/${token}`;
      let emailSent = false;
      if (recipientEmail && emailConfigured()) {
        try {
          const text = [
            `Hello ${recipientName},`,
            '',
            `Please confirm that the following asset is still in your custody using the 1-click verification link below:`,
            '',
            `Asset: ${asset.asset_code} — ${asset.name}`,
            `Verify now: ${url}`,
            '',
            `This link expires on ${expiresAt.toISOString().slice(0, 10)}.`,
            '',
            `— ASSET LITE · Asset Management System`,
          ].join('\n');
          await sendMail(recipientEmail, `ASSET LITE: Please confirm custody of ${asset.asset_code}`, text);
          emailSent = true;
        } catch {
          // Best-effort SMTP delivery: link is still returned to the officer for manual sharing
        }
      }
      await logOps(client, actorOf(auth, request.ip), 'hybrid.self_verify_created',
        `Created 1-click self-verification link for ${asset.asset_code} (${recipientName})${emailSent ? ' [emailed]' : ''}`,
        { type: 'asset', id: asset.id, branchId: asset.branch_id },
      );
      return { id: created.id, token, url, recipientName, recipientEmail, emailSent, expiresAt, createdAt: created.created_at };
    });
    return reply.status(201).send(out);
  });

  app.get('/api/hybrid/self-verify', readGuard, async (request) => {
    const auth = request.auth!;
    const q = parse(z.object({ assetId: z.string().uuid().optional(), branchId: z.string().uuid().optional() }), request.query);
    return withTenantContext(tenant(auth), async (client) => {
      const params: unknown[] = [];
      const where: string[] = [];
      if (q.assetId) where.push(`r.asset_id = $${params.push(q.assetId)}`);
      if (q.branchId) where.push(`r.branch_id = $${params.push(q.branchId)}`);
      const base = config.webOrigin.replace(/\/+$/, '');
      const rows = (
        await client.query<{
          id: string; asset_id: string; asset_code: string; asset_name: string; token: string;
          recipient_name: string; recipient_email: string | null; status: string;
          condition_reported: string | null; note: string | null; expires_at: Date;
          responded_at: Date | null; created_at: Date;
        }>(
          `SELECT r.id, r.asset_id, a.asset_code, a.name AS asset_name, r.token, r.recipient_name, r.recipient_email,
                  CASE WHEN r.status = 'pending' AND r.expires_at < now() THEN 'expired' ELSE r.status END AS status,
                  r.condition_reported, r.note, r.expires_at, r.responded_at, r.created_at
             FROM app.self_verification_requests r
             JOIN app.assets a ON a.id = r.asset_id
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY r.created_at DESC
            LIMIT 30`,
          params,
        )
      ).rows;
      return {
        requests: rows.map((r) => ({
          id: r.id,
          assetId: r.asset_id,
          assetCode: r.asset_code,
          assetName: r.asset_name,
          url: `${base}/verify/${r.token}`,
          recipientName: r.recipient_name,
          recipientEmail: r.recipient_email,
          status: r.status,
          conditionReported: r.condition_reported,
          note: r.note,
          expiresAt: r.expires_at,
          respondedAt: r.responded_at,
          createdAt: r.created_at,
        })),
      };
    });
  });

  // 3. Public Unauthenticated 1-Click Self-Verification Endpoints
  app.get('/api/public/self-verify/:token', async (request, reply) => {
    if (rateLimited(request.ip)) return reply.status(429).send({ error: 'Too many requests. Try again in a minute.' });
    const { token } = request.params as { token: string };
    if (!token || token.length < 16 || token.length > 80) return reply.header('Cache-Control', 'no-store').status(404).send({ error: 'Verification link not found.' });

    const found = (await pool.query<{ id: string; company_id: string; branch_id: string; asset_id: string; status: string; expires_at: Date }>(
      `SELECT * FROM app.public_find_self_verify($1)`, [token],
    )).rows[0];
    if (!found) return reply.header('Cache-Control', 'no-store').status(404).send({ error: 'Verification link not found.' });

    const payload = await withTenantContext({ companyId: found.company_id, scopeAll: true }, async (client) => {
      const row = (
        await client.query<{
          id: string; recipient_name: string; status: string; condition_reported: string | null; note: string | null;
          expires_at: Date; responded_at: Date | null; asset_code: string; asset_name: string; serial_number: string | null;
          category_name: string; branch_name: string; location_name: string; company_name: string;
        }>(
          `SELECT r.id, r.recipient_name,
                  CASE WHEN r.status = 'pending' AND r.expires_at < now() THEN 'expired' ELSE r.status END AS status,
                  r.condition_reported, r.note, r.expires_at, r.responded_at,
                  a.asset_code, a.name AS asset_name, a.serial_number,
                  c.name AS category_name, b.name AS branch_name, l.name AS location_name, co.name AS company_name
             FROM app.self_verification_requests r
             JOIN app.assets a ON a.id = r.asset_id
             JOIN app.categories c ON c.id = a.category_id
             JOIN app.branches b ON b.id = a.branch_id
             JOIN app.locations l ON l.id = a.location_id
             JOIN app.companies co ON co.id = r.company_id
            WHERE r.id = $1`,
          [found.id],
        )
      ).rows[0];
      return row ?? null;
    });
    if (!payload) return reply.header('Cache-Control', 'no-store').status(404).send({ error: 'Verification link not found.' });
    return reply.header('Cache-Control', 'no-store').send({
      companyName: payload.company_name,
      recipientName: payload.recipient_name,
      status: payload.status,
      conditionReported: payload.condition_reported,
      note: payload.note,
      expiresAt: payload.expires_at,
      respondedAt: payload.responded_at,
      asset: {
        code: payload.asset_code,
        name: payload.asset_name,
        serialNumber: payload.serial_number,
        category: payload.category_name,
        branch: payload.branch_name,
        location: payload.location_name,
      },
    });
  });

  app.post('/api/public/self-verify/:token', async (request, reply) => {
    if (rateLimited(request.ip)) return reply.status(429).send({ error: 'Too many requests. Try again in a minute.' });
    const { token } = request.params as { token: string };
    const body = parse(submitSelfVerifySchema, request.body);
    if (!token || token.length < 16 || token.length > 80) return reply.status(404).send({ error: 'Verification link not found.' });

    const found = (await pool.query<{ id: string; company_id: string; branch_id: string; asset_id: string; status: string; expires_at: Date }>(
      `SELECT * FROM app.public_find_self_verify($1)`, [token],
    )).rows[0];
    if (!found) return reply.status(404).send({ error: 'Verification link not found.' });
    if (found.status !== 'pending') return reply.status(409).send({ error: 'This verification link has already been completed.' });
    if (new Date(found.expires_at).getTime() < Date.now()) return reply.status(410).send({ error: 'This verification link has expired.' });

    const out = await withTenantContext({ companyId: found.company_id, scopeAll: true }, async (client) => {
      const nextStatus = body.action === 'confirm' ? 'confirmed' : 'reported_issue';
      const condition = body.condition ?? (body.action === 'confirm' ? 'good' : 'damaged');
      const outcome = body.action === 'confirm' ? 'in_use' : (condition === 'missing' ? 'missing' : 'damaged');
      const now = new Date();

      const reqRow = (
        await client.query<{ requested_by: string; recipient_name: string }>(
          `UPDATE app.self_verification_requests
              SET status = $2, condition_reported = $3, note = $4, responded_at = $5, responded_ip = $6
            WHERE id = $1 AND status = 'pending'
            RETURNING requested_by, recipient_name`,
          [found.id, nextStatus, condition, body.note ?? null, now, request.ip],
        )
      ).rows[0];
      if (!reqRow) throw new AuditHttpError(409, 'This verification link has already been completed.');

      const asset = (
        await client.query<{ id: string; asset_code: string; location_id: string; status: string }>(
          `UPDATE app.assets
              SET last_seen_at = CASE WHEN $2 <> 'missing' THEN $3 ELSE last_seen_at END,
                  condition = COALESCE($4, condition)
            WHERE id = $1
            RETURNING id, asset_code, location_id, status`,
          [found.asset_id, outcome, now, condition !== 'missing' ? condition : null],
        )
      ).rows[0];

      await client.query(
        `INSERT INTO app.tagless_verifications (company_id, branch_id, location_id, asset_id, verified_by, source, outcome, condition, note, verified_at)
         VALUES ($1, $2, $3, $4, NULL, 'self_verify', $5, $6, $7, $8)`,
        [found.company_id, found.branch_id, asset.location_id, asset.id, outcome, condition, body.note ?? `Confirmed by ${reqRow.recipient_name}`, now],
      );

      // If employee reported damage, automatically open a corrective maintenance ticket
      if (outcome === 'damaged') {
        const hasOpen = await client.query(`SELECT 1 FROM app.maintenance_logs WHERE asset_id = $1 AND state = 'open'`, [asset.id]);
        if (!hasOpen.rowCount) {
          const today = await todayIso(client);
          await client.query(
            `INSERT INTO app.maintenance_logs (company_id, asset_id, schedule_id, kind, vendor_id, state, sent_on, previous_status, what_was_done, created_by, updated_by)
             VALUES ($1, $2, NULL, 'corrective'::app.maintenance_kind, NULL, 'open', $3, $4, $5, $6, $6)`,
            [found.company_id, asset.id, today, asset.status, `Reported damaged via 1-click self-verification by ${reqRow.recipient_name}: ${body.note ?? 'No details provided.'}`, reqRow.requested_by],
          );
        }
      }

      const actor = { companyId: found.company_id, userId: reqRow.requested_by, ip: request.ip };
      await history(client, actor, [asset.id], 'verified', {
        action: 'self_verified', recipientName: reqRow.recipient_name, outcome, condition, note: body.note ?? undefined,
      }, { at: now });
      return { ok: true, status: nextStatus, outcome, respondedAt: now };
    });
    return reply.header('Cache-Control', 'no-store').send(out);
  });

  // 4. Tagless Checklist Verification (Tap-to-Verify without RFID hardware)
  app.get('/api/hybrid/checklist', readGuard, async (request) => {
    const auth = request.auth!;
    const q = parse(checklistQuerySchema, request.query);
    return withTenantContext(tenant(auth), async (client) => {
      const params: unknown[] = [];
      const where = [`a.is_active = true`, `a.status <> 'disposed'`];
      if (q.branchId) where.push(`a.branch_id = $${params.push(q.branchId)}`);
      if (q.locationId) where.push(`a.location_id = $${params.push(q.locationId)}`);
      if (q.trackingMode === 'non_rfid') where.push(`a.tracking_mode IN ('qr_barcode', 'tagless')`);
      else if (q.trackingMode !== 'all') where.push(`a.tracking_mode = $${params.push(q.trackingMode)}`);
      if (q.q) {
        const p = `$${params.push(likeTerm(q.q))}`;
        where.push(`(a.asset_code ILIKE ${p} OR a.name ILIKE ${p})`);
      }

      const rows = (
        await client.query<{
          id: string; asset_code: string; name: string; status: string; condition: string | null;
          tracking_mode: string; branch_name: string; location_name: string;
          custodian_name: string | null; last_verified_at: Date | null; last_outcome: string | null;
          last_source: string | null;
        }>(
          `SELECT a.id, a.asset_code, a.name, a.status, a.condition, a.tracking_mode,
                  b.name AS branch_name, l.name AS location_name, e.full_name AS custodian_name,
                  v.verified_at AS last_verified_at, v.outcome AS last_outcome, v.source AS last_source
             FROM app.assets a
             JOIN app.branches b ON b.id = a.branch_id
             JOIN app.locations l ON l.id = a.location_id
             LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
             LEFT JOIN LATERAL (
               SELECT tv.verified_at, tv.outcome, tv.source
                 FROM app.tagless_verifications tv
                WHERE tv.asset_id = a.id
                ORDER BY tv.verified_at DESC
                LIMIT 1
             ) v ON true
            WHERE ${where.join(' AND ')}
            ORDER BY v.verified_at ASC NULLS FIRST, a.asset_code ASC
            LIMIT $${params.push(q.limit)}`,
          params,
        )
      ).rows;
      return {
        rows: rows.map((r) => ({
          id: r.id,
          assetCode: r.asset_code,
          name: r.name,
          status: r.status,
          condition: r.condition,
          trackingMode: r.tracking_mode,
          branchName: r.branch_name,
          locationName: r.location_name,
          custodianName: r.custodian_name,
          lastVerifiedAt: r.last_verified_at,
          lastOutcome: r.last_outcome,
          lastSource: r.last_source,
        })),
      };
    });
  });

  app.post('/api/hybrid/checklist/verify', manageGuard, async (request) => {
    const auth = request.auth!;
    const body = parse(checklistVerifySchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      const ids = body.items.map((i) => i.assetId);
      const assets = (
        await client.query<{ id: string; asset_code: string; branch_id: string; location_id: string }>(
          `SELECT id, asset_code, branch_id, location_id FROM app.assets WHERE id = ANY($1::uuid[]) AND is_active = true`,
          [ids],
        )
      ).rows;
      const byId = new Map(assets.map((a) => [a.id, a]));
      const now = new Date();
      let verified = 0;
      for (const item of body.items) {
        const a = byId.get(item.assetId);
        if (!a) continue;
        await client.query(
          `INSERT INTO app.tagless_verifications (company_id, branch_id, location_id, asset_id, verified_by, source, outcome, condition, note, verified_at)
           VALUES ($1, $2, $3, $4, $5, 'checklist', $6, $7, $8, $9)`,
          [auth.companyId, a.branch_id, a.location_id, a.id, auth.userId, item.outcome, item.condition ?? null, item.note ?? null, now],
        );
        if (item.outcome !== 'missing') {
          await client.query(`UPDATE app.assets SET last_seen_at = $2, condition = COALESCE($3, condition), updated_by = $4 WHERE id = $1`, [
            a.id, now, item.condition ?? null, auth.userId,
          ]);
        }
        verified += 1;
      }
      if (verified > 0) {
        await logOps(client, actorOf(auth, request.ip), 'hybrid.checklist_verified',
          `Verified ${verified} asset(s) via Tagless Checklist`,
          { type: 'branch', id: assets[0]?.branch_id, branchId: assets[0]?.branch_id },
        );
      }
      return { ok: true, verified };
    });
  });

  // 5. Printable A4 Standard QR / Barcode Label Sheet PDF (3 cols × 7 rows = 21 labels/page)
  app.post('/api/hybrid/qr-sheet.pdf', readGuard, async (request, reply) => {
    const auth = request.auth!;
    const body = parse(qrSheetSchema, request.body ?? {});
    const items = await withTenantContext(tenant(auth), async (client) => {
      const params: unknown[] = [];
      const where = [`a.is_active = true`, `a.status <> 'disposed'`];
      if (body.assetIds && body.assetIds.length > 0) {
        where.push(`a.id = ANY($${params.push(body.assetIds)}::uuid[])`);
      } else {
        if (body.branchId) where.push(`a.branch_id = $${params.push(body.branchId)}`);
        if (body.onlyNonRfid) where.push(`a.tracking_mode IN ('qr_barcode', 'tagless')`);
      }
      return (
        await client.query<{
          asset_code: string; name: string; tracking_mode: string; branch_name: string; location_name: string;
        }>(
          `SELECT a.asset_code, a.name, a.tracking_mode, b.name AS branch_name, l.name AS location_name
             FROM app.assets a
             JOIN app.branches b ON b.id = a.branch_id
             JOIN app.locations l ON l.id = a.location_id
            WHERE ${where.join(' AND ')}
            ORDER BY a.asset_code ASC
            LIMIT 84`,
          params,
        )
      ).rows;
    });
    if (items.length === 0) throw new AuditHttpError(404, 'No matching assets found to generate QR labels.');

    const doc = new PDFDocument({ size: 'A4', margin: 24, info: { Title: 'ASSET LITE — Printable QR Label Sheet' } });
    const cols = 3;
    const rows = 7;
    const perPage = cols * rows;
    const pageW = 595.28;
    const pageH = 841.89;
    const marginX = 24;
    const marginY = 28;
    const gapX = 10;
    const gapY = 8;
    const cardW = (pageW - marginX * 2 - gapX * (cols - 1)) / cols;
    const cardH = (pageH - marginY * 2 - gapY * (rows - 1)) / rows;

    for (let i = 0; i < items.length; i++) {
      if (i > 0 && i % perPage === 0) doc.addPage();
      const idx = i % perPage;
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = marginX + col * (cardW + gapX);
      const y = marginY + row * (cardH + gapY);
      const item = items[i];

      // Sticker border
      doc.save();
      doc.roundedRect(x, y, cardW, cardH, 6).lineWidth(0.75).strokeColor('#CBD5E1').stroke();
      // Top teal header strip
      doc.roundedRect(x, y, cardW, 15, 6).fillColor('#0F766E').fill();
      doc.rect(x, y + 9, cardW, 6).fillColor('#0F766E').fill();
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5).text('ASSET LITE', x + 7, y + 4, { width: cardW - 60 });
      const modeText = item.tracking_mode === 'rfid' ? 'RFID' : item.tracking_mode === 'qr_barcode' ? 'QR / BARCODE' : 'TAGLESS';
      doc.fillColor('#CCFBF1').font('Helvetica-Bold').fontSize(6.5).text(modeText, x + cardW - 56, y + 4.5, { width: 50, align: 'right' });

      // QR Code image
      const qrPng = await QRCode.toBuffer(item.asset_code, { width: 140, margin: 1, errorCorrectionLevel: 'M' });
      const qrSize = cardH - 26;
      doc.image(qrPng, x + 6, y + 20, { width: qrSize, height: qrSize });

      // Right-hand text metadata
      const tx = x + qrSize + 12;
      const tw = cardW - qrSize - 18;
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10).text(item.asset_code, tx, y + 22, { width: tw, ellipsis: true, lineBreak: false });
      doc.fillColor('#334155').font('Helvetica-Bold').fontSize(7.5).text(item.name, tx, y + 36, { width: tw, height: 22, ellipsis: true });
      doc.fillColor('#64748B').font('Helvetica').fontSize(6.8).text(item.location_name, tx, y + 60, { width: tw, ellipsis: true, lineBreak: false });
      doc.fillColor('#94A3B8').font('Helvetica').fontSize(6.5).text(item.branch_name, tx, y + 71, { width: tw, ellipsis: true, lineBreak: false });
      doc.restore();
    }

    const buf = await pdfToBuffer(doc);
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="ASSETLite-QR-Labels-${new Date().toISOString().slice(0, 10)}.pdf"`)
      .header('Cache-Control', 'no-store')
      .send(buf);
  });

  // 6. Asset Custody & Usage History PDF Certificate Report
  app.get('/api/hybrid/assets/:id/custody-report.pdf', readGuard, async (request, reply) => {
    const auth = request.auth!;
    const assetId = idParam(request.params);
    const data = await withTenantContext(tenant(auth), (client) => getAssetCustodyAndUsage(client, assetId));
    const s = data.summary;

    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `ASSET LITE — Custody Report ${s.assetCode}` } });

    // Executive Header
    doc.rect(0, 0, 595.28, 78).fillColor('#0F172A').fill();
    doc.fillColor('#2DD4BF').font('Helvetica-Bold').fontSize(10).text('ASSET LITE · ASSET MANAGEMENT SYSTEM', 40, 20);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(18).text(`Custody & Usage History Report`, 40, 36);
    doc.fillColor('#94A3B8').font('Helvetica').fontSize(9).text(`Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, 40, 58);

    // Asset Banner
    doc.y = 96;
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(14).text(`${s.assetCode} — ${s.assetName}`, 40, doc.y);
    doc.moveDown(0.3);
    doc.fillColor('#475569').font('Helvetica').fontSize(9.5).text(
      `Status: ${s.status.replace('_', ' ')}   |   Tracking Mode: ${s.trackingMode.toUpperCase()}   |   Current Custodian: ${s.currentCustodian ? `${s.currentCustodian.name} (${s.currentCustodian.code})` : 'Unassigned'}`,
    );

    // KPI Row
    const kpiY = doc.y + 14;
    const kpis = [
      { label: 'TOTAL USES', value: String(s.usageCount) },
      { label: 'TOTAL HOURS', value: `${(s.totalUsageMinutes / 60).toFixed(1)}h` },
      { label: 'UNIQUE USERS', value: String(s.uniqueUsers) },
      { label: 'IDLE DAYS', value: s.idleDays === null ? '—' : `${s.idleDays}d` },
    ];
    const boxW = (515.28 - 24) / 4;
    kpis.forEach((k, idx) => {
      const bx = 40 + idx * (boxW + 8);
      doc.roundedRect(bx, kpiY, boxW, 50, 6).fillColor('#F8FAFC').fill().strokeColor('#CBD5E1').lineWidth(0.75).stroke();
      doc.fillColor('#64748B').font('Helvetica-Bold').fontSize(7.5).text(k.label, bx + 10, kpiY + 10, { width: boxW - 20 });
      doc.fillColor('#0F766E').font('Helvetica-Bold').fontSize(16).text(k.value, bx + 10, kpiY + 24, { width: boxW - 20 });
    });

    // Chronological Table
    let y = kpiY + 70;
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text('Chronological Custody & Usage Ledger', 40, y);
    y += 18;

    const drawHeader = () => {
      doc.rect(40, y, 515.28, 20).fillColor('#0F766E').fill();
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
      doc.text('DATE', 46, y + 6, { width: 78 });
      doc.text('TYPE', 126, y + 6, { width: 64 });
      doc.text('CUSTODIAN / USER', 192, y + 6, { width: 120 });
      doc.text('DURATION', 316, y + 6, { width: 58 });
      doc.text('STATUS / NOTES', 378, y + 6, { width: 170 });
      y += 22;
    };
    drawHeader();

    if (data.events.length === 0) {
      doc.fillColor('#64748B').font('Helvetica').fontSize(9.5).text('No custody or usage events recorded yet.', 46, y + 8);
    } else {
      for (let i = 0; i < data.events.length; i++) {
        const e = data.events[i];
        if (y > 760) {
          doc.addPage();
          y = 44;
          drawHeader();
        }
        if (i % 2 === 1) doc.rect(40, y - 2, 515.28, 22).fillColor('#F8FAFC').fill();
        const dateStr = new Date(e.startedAt).toISOString().slice(0, 10);
        const typeStr = e.kind === 'checkout' ? `Check-Out (${e.code})` : 'Quick Use';
        const durStr = e.durationMinutes >= 60 ? `${(e.durationMinutes / 60).toFixed(1)}h` : `${e.durationMinutes}m`;
        const notesStr = [e.status, e.conditionIn ? `Cond: ${e.conditionIn}` : null, e.purpose].filter(Boolean).join(' · ');
        doc.fillColor('#0F172A').font('Helvetica').fontSize(8);
        doc.text(dateStr, 46, y + 4, { width: 78 });
        doc.text(typeStr, 126, y + 4, { width: 64, ellipsis: true, lineBreak: false });
        doc.text(`${e.recipientName} (${e.recipientCode})`, 192, y + 4, { width: 120, ellipsis: true, lineBreak: false });
        doc.text(durStr, 316, y + 4, { width: 58 });
        doc.fillColor('#475569').text(notesStr || '—', 378, y + 4, { width: 170, ellipsis: true, lineBreak: false });
        y += 22;
      }
    }

    const buf = await pdfToBuffer(doc);
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="Custody-Report-${s.assetCode}.pdf"`)
      .header('Cache-Control', 'no-store')
      .send(buf);
  });

  // 7. Phase 6: Employee Self-Service ("My Held Assets" + 1-Tap Confirm / Report Issue)
  app.get('/api/hybrid/my-assets', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.auth!;
    return withTenantContext(tenant(auth), async (client) => {
      const emp = (
        await client.query<{ id: string; employee_code: string; full_name: string }>(
          `SELECT id, employee_code, full_name FROM app.employees WHERE lower(email) = lower($1) AND is_active = true LIMIT 1`,
          [auth.email],
        )
      ).rows[0];
      if (!emp) return { employee: null, assets: [] };

      const rows = (
        await client.query<{
          id: string; asset_code: string; name: string; status: string; condition: string | null;
          tracking_mode: string; branch_name: string; location_name: string;
          checked_out_at: Date | null; due_at: Date | null; last_verified_at: Date | null;
        }>(
          `SELECT a.id, a.asset_code, a.name, a.status, a.condition, a.tracking_mode,
                  b.name AS branch_name, l.name AS location_name,
                  c.checked_out_at, c.due_at,
                  (SELECT max(tv.verified_at) FROM app.tagless_verifications tv WHERE tv.asset_id = a.id) AS last_verified_at
             FROM app.assets a
             JOIN app.branches b ON b.id = a.branch_id
             JOIN app.locations l ON l.id = a.location_id
             LEFT JOIN LATERAL (
               SELECT checked_out_at, due_at FROM app.checkouts
                WHERE asset_id = a.id AND employee_id = $1 AND checked_in_at IS NULL
                ORDER BY checked_out_at DESC LIMIT 1
             ) c ON true
            WHERE a.is_active = true AND a.status <> 'disposed' AND a.custodian_employee_id = $1
            ORDER BY a.asset_code ASC`,
          [emp.id],
        )
      ).rows;
      return {
        employee: { id: emp.id, code: emp.employee_code, name: emp.full_name },
        assets: rows.map((r) => ({
          id: r.id,
          assetCode: r.asset_code,
          name: r.name,
          status: r.status,
          condition: r.condition,
          trackingMode: r.tracking_mode,
          branchName: r.branch_name,
          locationName: r.location_name,
          checkedOutAt: r.checked_out_at,
          dueAt: r.due_at,
          lastVerifiedAt: r.last_verified_at,
        })),
      };
    });
  });

  app.post('/api/hybrid/my-assets/:id/confirm', { preHandler: [requireAuth] }, async (request) => {
    const auth = request.auth!;
    const assetId = idParam(request.params);
    const body = parse(submitSelfVerifySchema, request.body);
    return withTenantContext(tenant(auth), async (client) => {
      const emp = (
        await client.query<{ id: string; full_name: string }>(
          `SELECT id, full_name FROM app.employees WHERE lower(email) = lower($1) AND is_active = true LIMIT 1`,
          [auth.email],
        )
      ).rows[0];
      if (!emp) throw new AuditHttpError(404, 'No employee record is linked to your account.');

      const asset = (
        await client.query<{ id: string; asset_code: string; branch_id: string; location_id: string; status: string }>(
          `SELECT id, asset_code, branch_id, location_id, status
             FROM app.assets
            WHERE id = $1 AND custodian_employee_id = $2 AND is_active = true`,
          [assetId, emp.id],
        )
      ).rows[0];
      if (!asset) throw new AuditHttpError(404, 'This asset is not currently assigned to you.');

      const condition = body.condition ?? (body.action === 'confirm' ? 'good' : 'damaged');
      const outcome = body.action === 'confirm' ? 'in_use' : (condition === 'missing' ? 'missing' : 'damaged');
      const now = new Date();

      await client.query(
        `INSERT INTO app.tagless_verifications (company_id, branch_id, location_id, asset_id, verified_by, source, outcome, condition, note, verified_at)
         VALUES ($1, $2, $3, $4, $5, 'self_verify', $6, $7, $8, $9)`,
        [auth.companyId, asset.branch_id, asset.location_id, asset.id, auth.userId, outcome, condition, body.note ?? `Confirmed by ${emp.full_name}`, now],
      );
      if (outcome !== 'missing') {
        await client.query(`UPDATE app.assets SET last_seen_at = $2, condition = COALESCE($3, condition), updated_by = $4 WHERE id = $1`, [
          asset.id, now, condition, auth.userId,
        ]);
      }
      if (outcome === 'damaged') {
        const hasOpen = await client.query(`SELECT 1 FROM app.maintenance_logs WHERE asset_id = $1 AND state = 'open'`, [asset.id]);
        if (!hasOpen.rowCount) {
          const today = await todayIso(client);
          await client.query(
            `INSERT INTO app.maintenance_logs (company_id, asset_id, schedule_id, kind, vendor_id, state, sent_on, previous_status, what_was_done, created_by, updated_by)
             VALUES ($1, $2, NULL, 'corrective'::app.maintenance_kind, NULL, 'open', $3, $4, $5, $6, $6)`,
            [auth.companyId, asset.id, today, asset.status, `Reported damaged by ${emp.full_name} via My Assets: ${body.note ?? 'No details.'}`, auth.userId],
          );
        }
      }
      await history(client, actorOf(auth, request.ip), [asset.id], 'verified', {
        action: 'employee_self_confirm', outcome, condition, note: body.note ?? undefined,
      }, { at: now });
      return { ok: true, outcome, verifiedAt: now };
    });
  });

  // 8. Manual & QR Audit Dashboard Summary + Location Audit Certificate PDF
  app.get('/api/hybrid/manual-audits', readGuard, async (request) => {
    const auth = request.auth!;
    const q = parse(z.object({ branchId: z.string().uuid().optional() }), request.query);
    return withTenantContext(tenant(auth), async (client) => {
      const params: unknown[] = [];
      const branchFilter = q.branchId ? `AND l.branch_id = $${params.push(q.branchId)}` : '';
      const locations = (
        await client.query<{
          location_id: string; location_code: string; location_name: string; branch_name: string;
          total_assets: number; verified_count: number; present_count: number; in_use_count: number;
          damaged_count: number; missing_count: number; last_verified_at: Date | null; last_auditor: string | null;
        }>(
          `WITH latest AS (
             SELECT DISTINCT ON (tv.asset_id)
                    tv.asset_id, tv.outcome, tv.verified_at, u.full_name AS auditor
               FROM app.tagless_verifications tv
               LEFT JOIN app.users u ON u.id = tv.verified_by
              ORDER BY tv.asset_id, tv.verified_at DESC
           )
           SELECT l.id AS location_id, l.code AS location_code, l.name AS location_name, b.name AS branch_name,
                  count(a.id)::int AS total_assets,
                  count(lt.asset_id)::int AS verified_count,
                  count(*) FILTER (WHERE lt.outcome = 'present')::int AS present_count,
                  count(*) FILTER (WHERE lt.outcome = 'in_use')::int AS in_use_count,
                  count(*) FILTER (WHERE lt.outcome = 'damaged')::int AS damaged_count,
                  count(*) FILTER (WHERE lt.outcome = 'missing')::int AS missing_count,
                  max(lt.verified_at) AS last_verified_at,
                  (array_agg(lt.auditor ORDER BY lt.verified_at DESC NULLS LAST))[1] AS last_auditor
             FROM app.locations l
             JOIN app.branches b ON b.id = l.branch_id
             JOIN app.assets a ON a.location_id = l.id AND a.is_active = true AND a.status <> 'disposed'
             LEFT JOIN latest lt ON lt.asset_id = a.id
            WHERE l.is_active = true ${branchFilter}
            GROUP BY l.id, l.code, l.name, b.name
           HAVING count(a.id) > 0
            ORDER BY max(lt.verified_at) DESC NULLS LAST, count(a.id) DESC
            LIMIT 100`,
          params,
        )
      ).rows;

      const recentParams: unknown[] = [];
      const recentWhere = q.branchId ? `WHERE tv.branch_id = $${recentParams.push(q.branchId)}` : '';
      const recent = (
        await client.query<{
          id: string; asset_id: string; asset_code: string; asset_name: string; location_name: string;
          source: string; outcome: string; note: string | null; verified_at: Date; auditor: string | null;
        }>(
          `SELECT tv.id, a.id AS asset_id, a.asset_code, a.name AS asset_name, l.name AS location_name,
                  tv.source, tv.outcome, tv.note, tv.verified_at, u.full_name AS auditor
             FROM app.tagless_verifications tv
             JOIN app.assets a ON a.id = tv.asset_id
             LEFT JOIN app.locations l ON l.id = tv.location_id
             LEFT JOIN app.users u ON u.id = tv.verified_by
            ${recentWhere}
            ORDER BY tv.verified_at DESC
            LIMIT 40`,
          recentParams,
        )
      ).rows;

      return {
        locations: locations.map((l) => ({
          locationId: l.location_id,
          locationCode: l.location_code,
          locationName: l.location_name,
          branchName: l.branch_name,
          totalAssets: l.total_assets,
          verifiedCount: l.verified_count,
          presentCount: l.present_count,
          inUseCount: l.in_use_count,
          damagedCount: l.damaged_count,
          missingCount: l.missing_count,
          lastVerifiedAt: l.last_verified_at,
          lastAuditor: l.last_auditor,
        })),
        recent: recent.map((r) => ({
          id: r.id,
          assetId: r.asset_id,
          assetCode: r.asset_code,
          assetName: r.asset_name,
          locationName: r.location_name,
          source: r.source,
          outcome: r.outcome,
          note: r.note,
          verifiedAt: r.verified_at,
          auditor: r.auditor ?? 'Self-Verify',
        })),
      };
    });
  });

  app.get('/api/hybrid/locations/:id/audit-report.pdf', readGuard, async (request, reply) => {
    const auth = request.auth!;
    const locationId = idParam(request.params);
    const data = await withTenantContext(tenant(auth), async (client) => {
      const loc = (
        await client.query<{ id: string; code: string; name: string; branch_name: string }>(
          `SELECT l.id, l.code, l.name, b.name AS branch_name FROM app.locations l JOIN app.branches b ON b.id = l.branch_id WHERE l.id = $1`,
          [locationId],
        )
      ).rows[0];
      if (!loc) throw new AuditHttpError(404, 'Location not found.');
      const assets = (
        await client.query<{
          asset_code: string; name: string; custodian_name: string | null;
          outcome: string | null; source: string | null; note: string | null; verified_at: Date | null; auditor: string | null;
        }>(
          `SELECT a.asset_code, a.name, e.full_name AS custodian_name,
                  v.outcome, v.source, v.note, v.verified_at, v.auditor
             FROM app.assets a
             LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
             LEFT JOIN LATERAL (
               SELECT tv.outcome, tv.source, tv.note, tv.verified_at, u.full_name AS auditor
                 FROM app.tagless_verifications tv
                 LEFT JOIN app.users u ON u.id = tv.verified_by
                WHERE tv.asset_id = a.id
                ORDER BY tv.verified_at DESC
                LIMIT 1
             ) v ON true
            WHERE a.location_id = $1 AND a.is_active = true AND a.status <> 'disposed'
            ORDER BY a.asset_code ASC`,
          [locationId],
        )
      ).rows;
      return { loc, assets };
    });

    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `ASSET LITE — Location Audit ${data.loc.code}` } });
    doc.rect(0, 0, 595.28, 78).fillColor('#0F172A').fill();
    doc.fillColor('#2DD4BF').font('Helvetica-Bold').fontSize(10).text('ASSET LITE · MANUAL & QR AUDIT CERTIFICATE', 40, 20);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(18).text(`${data.loc.name} (${data.loc.code})`, 40, 36);
    doc.fillColor('#94A3B8').font('Helvetica').fontSize(9).text(`Branch: ${data.loc.branch_name}   |   Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, 40, 58);

    const total = data.assets.length;
    const present = data.assets.filter((a) => a.outcome === 'present').length;
    const inUse = data.assets.filter((a) => a.outcome === 'in_use').length;
    const damaged = data.assets.filter((a) => a.outcome === 'damaged').length;
    const missing = data.assets.filter((a) => a.outcome === 'missing').length;
    const verified = present + inUse + damaged + missing;
    const pct = total > 0 ? Math.round((verified / total) * 100) : 0;

    const kpiY = 96;
    const kpis = [
      { label: 'VERIFIED', value: `${verified}/${total} (${pct}%)`, col: '#0F766E' },
      { label: 'PRESENT / IN USE', value: String(present + inUse), col: '#065F46' },
      { label: 'DAMAGED', value: String(damaged), col: '#B45309' },
      { label: 'MISSING', value: String(missing), col: '#B91C1C' },
    ];
    const boxW = (515.28 - 24) / 4;
    kpis.forEach((k, idx) => {
      const bx = 40 + idx * (boxW + 8);
      doc.roundedRect(bx, kpiY, boxW, 50, 6).fillColor('#F8FAFC').fill().strokeColor('#CBD5E1').lineWidth(0.75).stroke();
      doc.fillColor('#64748B').font('Helvetica-Bold').fontSize(7.5).text(k.label, bx + 10, kpiY + 10, { width: boxW - 20 });
      doc.fillColor(k.col).font('Helvetica-Bold').fontSize(14).text(k.value, bx + 10, kpiY + 25, { width: boxW - 20 });
    });

    let y = kpiY + 68;
    const drawHeader = () => {
      doc.rect(40, y, 515.28, 20).fillColor('#0F766E').fill();
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
      doc.text('CODE', 46, y + 6, { width: 78 });
      doc.text('ASSET NAME', 126, y + 6, { width: 148 });
      doc.text('OUTCOME', 278, y + 6, { width: 64 });
      doc.text('METHOD / AUDITOR', 346, y + 6, { width: 112 });
      doc.text('VERIFIED AT', 462, y + 6, { width: 88 });
      y += 22;
    };
    drawHeader();

    for (let i = 0; i < data.assets.length; i++) {
      const a = data.assets[i];
      if (y > 760) { doc.addPage(); y = 44; drawHeader(); }
      if (i % 2 === 1) doc.rect(40, y - 2, 515.28, 20).fillColor('#F8FAFC').fill();
      doc.fillColor('#0F172A').font('Helvetica').fontSize(8);
      doc.text(a.asset_code, 46, y + 4, { width: 78, ellipsis: true, lineBreak: false });
      doc.text(a.name, 126, y + 4, { width: 148, ellipsis: true, lineBreak: false });
      doc.fillColor(a.outcome === 'missing' ? '#B91C1C' : a.outcome === 'damaged' ? '#B45309' : a.outcome ? '#065F46' : '#94A3B8')
        .font('Helvetica-Bold')
        .text(a.outcome ? a.outcome.replace('_', ' ').toUpperCase() : 'UNVERIFIED', 278, y + 4, { width: 64, lineBreak: false });
      doc.fillColor('#475569').font('Helvetica').text(
        a.source ? `${a.source === 'qr_scan' ? 'QR' : a.source === 'self_verify' ? 'Self' : 'Manual'} · ${a.auditor ?? '—'}` : '—',
        346, y + 4, { width: 112, ellipsis: true, lineBreak: false },
      );
      doc.text(a.verified_at ? new Date(a.verified_at).toISOString().slice(0, 10) : '—', 462, y + 4, { width: 88, lineBreak: false });
      y += 20;
    }

    const buf = await pdfToBuffer(doc);
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="Location-Audit-${data.loc.code}.pdf"`)
      .header('Cache-Control', 'no-store')
      .send(buf);
  });
}
