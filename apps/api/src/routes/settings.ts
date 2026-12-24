import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError } from '../lib/audit-engine.js';
import { buildCompanyExport } from '../lib/company-export.js';
import { storedPath } from '../lib/files.js';
import { emailConfigured, sendMail } from '../lib/mailer.js';
import { formatPattern, patternProblem, PATTERN_HELP, type IdKind } from '../lib/numbering.js';
import { idParam, parse, tenant } from '../lib/operations-http.js';
import {
  auditSchema, cidrProblem, companySchema, DATE_FORMAT_LIST, describeChange, ipAllowed, loadCompany, recordChange, retentionSchema, saveSettingsSection, securitySchema, view, clearPolicyCache,
} from '../lib/settings.js';
import { defaultBaseUrl, publicLinksSchema } from '../lib/public-links.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';

const KINDS: Array<{ kind: IdKind; label: string; help: string }> = [
  { kind: 'asset', label: 'Asset ID', help: 'Given when an asset is created' },
  { kind: 'print_batch', label: 'Print batch', help: 'Each batch of labels sent to a printer' },
  { kind: 'tagging_job', label: 'Tagging job', help: 'Work given to a person to put labels on assets' },
  { kind: 'audit_plan', label: 'Audit plan', help: 'Each plan in Audits' },
  { kind: 'audit_session', label: 'Audit session', help: 'Each count made on a handheld' },
  { kind: 'transfer', label: 'Transfer', help: 'Asset moves between branches' },
  { kind: 'checkout', label: 'Check-out', help: 'Assets lent to an employee' },
  { kind: 'maintenance', label: 'Maintenance visit', help: 'Service and repair visits' },
  { kind: 'issue', label: 'Issue', help: 'Problems reported on assets or tags' },
  { kind: 'disposal', label: 'Disposal', help: 'Assets sold, scrapped or donated' },
  { kind: 'write_off', label: 'Write-off', help: 'Missing assets written off' },
];

const ruleSchema = z.object({
  pattern: z.string().trim().min(3).max(60),
  nextValue: z.number().int().min(1).max(999_999_999_999),
  resetPeriod: z.enum(['never', 'yearly', 'monthly']),
  branchId: z.string().uuid().nullable().optional(),
  version: z.number().int().min(0).optional(),
});

const notifySchema = z.object({
  rules: z.array(z.object({ eventKey: z.string().max(60), email: z.boolean(), inApp: z.boolean(), handheld: z.boolean(), recipientRoleIds: z.array(z.string().uuid()).max(20) })).max(50),
});

const restoreSchema = z.object({ restoreTo: z.string().datetime(), reason: z.string().trim().min(10, 'Say why in a sentence.').max(500) });
const LOGO_MAX = 1024 * 1024;

export async function registerSettingsRoutes(app: FastifyInstance) {
  const read = { preHandler: [requireAuth, requirePermission('settings.read')] };
  const manage = { preHandler: [requireAuth, requirePermission('settings.manage')] };
  const restorePerm = { preHandler: [requireAuth, requirePermission('backup.restore')] };
  const run = <T>(request: FastifyRequest, fn: (client: PoolClient, auth: AuthSessionContext) => Promise<T>) => withTenantContext(tenant(request.auth!), (client) => fn(client, request.auth!));
  const who = (auth: AuthSessionContext, request: FastifyRequest) => ({ companyId: auth.companyId, userId: auth.userId, ip: request.ip });

  // ---- Values every signed-in person needs ----
  app.get('/api/company', { preHandler: [requireAuth] }, async (request) =>
    run(request, async (client) => {
      const v = view(await loadCompany(client));
      return { name: v.company.name, currency: v.company.currency, dateFormat: v.company.dateFormat, timeZone: v.company.timeZone, primaryColour: v.company.primaryColour, hasLogo: v.company.hasLogo, language: v.company.language };
    }),
  );

  app.get('/api/company/pdf-template', { preHandler: [requireAuth] }, async (request, reply) => {
    const f = await run(request, async (client) => {
      const c = await loadCompany(client);
      const fileId = typeof c.settings?.branding?.pdf_template_file_id === 'string' ? c.settings.branding.pdf_template_file_id : null;
      if (!fileId) return null;
      return (await client.query<{ object_key: string; original_name: string }>(`SELECT object_key, original_name FROM app.files WHERE id = $1 LIMIT 1`, [fileId])).rows[0] ?? null;
    });
    if (!f) return reply.status(404).send({ error: 'No PDF template uploaded.' });
    const data = await readFile(storedPath(f.object_key)).catch(() => null);
    if (!data) return reply.status(404).send({ error: 'PDF template file not found.' });
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `inline; filename="${f.original_name.replace(/"/g, '')}"`)
      .header('Cache-Control', 'no-store')
      .send(data);
  });

  app.get('/api/company/logo', { preHandler: [requireAuth] }, async (request, reply) => {
    const f = await run(request, async (client) =>
      (await client.query<{ object_key: string; mime_type: string }>(`SELECT f.object_key, f.mime_type FROM app.companies c JOIN app.files f ON f.id = c.logo_file_id LIMIT 1`)).rows[0],
    );
    if (!f) return reply.status(404).send({ error: 'No logo.' });
    return reply.header('content-type', f.mime_type).header('cache-control', 'private, max-age=300').header('x-content-type-options', 'nosniff').send(createReadStream(storedPath(f.object_key)));
  });

  // ---- All sections ----
  app.get('/api/settings', read, async (request) =>
    run(request, async (client, auth) => {
      const c = await loadCompany(client);
      const assets = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM (SELECT 1 FROM app.assets WHERE cost IS NOT NULL LIMIT 1) x`)).rows[0].n;
      const has = (k: string) => auth.permissions.includes(k);
      return { ...view(c), publicAddressDefault: defaultBaseUrl(), currencyLocked: assets > 0, dateFormats: DATE_FORMAT_LIST, yourIp: request.ip, can: { manage: has('settings.manage'), integrations: has('integration.manage'), restore: has('backup.restore') } };
    }),
  );

  const save = (name: 'company' | 'security' | 'audit-rules' | 'retention' | 'public-links') =>
    async (request: FastifyRequest) => {
      const auth = request.auth!;
      return run(request, async (client) => {
        const w = who(auth, request);
        if (name === 'company') {
          const b = parse(companySchema, request.body);
          const c = await loadCompany(client, true);
          if (b.currency !== c.base_currency) {
            const used = (await client.query(`SELECT 1 FROM app.assets WHERE cost IS NOT NULL LIMIT 1`)).rowCount;
            if (used) throw new AuditHttpError(409, 'The currency cannot change while assets have values, because the amounts would be re-labelled.');
          }
          if (b.shortCode && (await client.query(`SELECT 1 FROM app.companies WHERE short_code = $1 AND id <> $2`, [b.shortCode, c.id])).rowCount) throw new AuditHttpError(409, 'That short code is taken.');
          const out = await saveSettingsSection(client, w, 'company', b.version, (s) => { s.branding = { ...(s.branding ?? {}), primary_colour: b.primaryColour.toUpperCase() }; }, (row) => ({ ...view(row).company, version: undefined }));
          await client.query(
            `UPDATE app.companies SET name = $2, short_code = $3, address = $4, tax_number = $5, base_currency = $6, fiscal_year_start_month = $7, time_zone = $8, date_format = $9, default_language = $10 WHERE id = $1`,
            [c.id, b.name, b.shortCode ?? null, b.address || null, b.taxNumber || null, b.currency, b.fiscalYearStartMonth, b.timeZone, b.dateFormat, b.language],
          );
          const after = view(await loadCompany(client));
          await recordChange(client, w, 'company-details', { name: c.name, shortCode: c.short_code, address: c.address, taxNumber: c.tax_number, currency: c.base_currency, fiscalYearStartMonth: c.fiscal_year_start_month, timeZone: c.time_zone, dateFormat: c.date_format }, { name: b.name, shortCode: b.shortCode ?? null, address: b.address || null, taxNumber: b.taxNumber || null, currency: b.currency, fiscalYearStartMonth: b.fiscalYearStartMonth, timeZone: b.timeZone, dateFormat: b.dateFormat }, out.company.version);
          return after.company;
        }
        if (name === 'security') {
          const b = parse(securitySchema, request.body);
          for (const ip of b.network.allowedIps) {
            const p = cidrProblem(ip);
            if (p) throw new AuditHttpError(400, p);
          }
          if (!ipAllowed(request.ip, b.network.allowedIps)) throw new AuditHttpError(400, `Your own address (${request.ip}) is not in this list, so you would be locked out. Add it first.`);
          const out = await saveSettingsSection(client, w, 'security', b.version, (s) => {
            const sec = (s.security ??= {});
            sec.web = { ...(sec.web ?? {}), mfa: b.web.mfa, session_idle_minutes: b.web.sessionIdleMinutes, password_min_length: b.web.passwordMinLength, lockout_attempts: b.web.lockoutAttempts, lockout_minutes: b.web.lockoutMinutes, mfa_grace_days: b.web.mfaGraceDays, mfa_window_steps: b.web.mfaWindowSteps, mfa_lockout_attempts: b.web.mfaLockoutAttempts, mfa_lockout_minutes: b.web.mfaLockoutMinutes, mfa_recovery_enabled: b.web.mfaRecoveryEnabled, mfa_issuer: b.web.mfaIssuer };
            sec.handheld = { ...(sec.handheld ?? {}), pin_length: b.handheld.pinLength, badge_sign_in: b.handheld.badgeSignIn, offline_limit_hours: b.handheld.offlineLimitHours, weak_read_dbm: b.handheld.weakReadDbm };
            sec.network = { ...(sec.network ?? {}), allowed_ips: b.network.allowedIps };
          }, (row) => ({ ...view(row).security, version: undefined }));
          return out.security;
        }
        if (name === 'audit-rules') {
          const b = parse(auditSchema, request.body);
          const out = await saveSettingsSection(client, w, 'audit-rules', b.version, (s) => {
            s.audit = { ...(s.audit ?? {}), default_frequency_days: b.defaultFrequencyDays, auto_complete_idle_seconds: b.autoCompleteIdleSeconds, require_reviewer_note_when_missing_pct_over: b.reviewerNoteOverPct, misplaced_action: b.misplacedAction, found_from_lost_auto_recover: b.foundFromLostAutoRecover };
          }, (row) => ({ ...view(row).audit, version: undefined }));
          return out.audit;
        }
        if (name === 'public-links') {
          const b = parse(publicLinksSchema, request.body);
          const out = await saveSettingsSection(client, w, 'public-links', b.version, (s) => {
            s.public_links = { ...(s.public_links ?? {}), enabled: b.enabled, base_url: b.baseUrl.replace(/\/+$/, ''), contact_note: b.contactNote };
          }, (row) => ({ ...view(row).publicLinks, version: undefined }));
          return out.publicLinks;
        }
        const b = parse(retentionSchema, request.body);
        const cur = view(await loadCompany(client)).retention;
        const shorter = b.activityLogMonths < cur.activityLogMonths || b.scanReadsMonths < cur.scanReadsMonths || b.exportsDays < cur.exportsDays;
        if (shorter && !b.confirm) throw new AuditHttpError(409, 'Keeping data for less time removes older data at the next daily clean-up. Confirm to continue.');
        const out = await saveSettingsSection(client, w, 'retention', b.version, (s) => {
          s.retention = { ...(s.retention ?? {}), activity_log_months: b.activityLogMonths, scan_reads_months: b.scanReadsMonths, exports_days: b.exportsDays };
        }, (row) => ({ ...view(row).retention, version: undefined }));
        return out.retention;
      });
    };
  app.put('/api/settings/company', manage, save('company'));
  app.put('/api/settings/security', manage, save('security'));
  app.put('/api/settings/audit-rules', manage, save('audit-rules'));
  app.put('/api/settings/retention', manage, save('retention'));
  app.put('/api/settings/public-links', manage, save('public-links'));

  app.get('/api/settings/history', read, async (request) =>
    run(request, async (client) => ({
      rows: (
        await client.query(
          `SELECT h.id, h.section, h.changed_at, u.full_name AS who, h.before, h.after FROM app.settings_history h LEFT JOIN app.users u ON u.id = h.changed_by ORDER BY h.changed_at DESC LIMIT 30`,
        )
      ).rows.map((r) => ({ id: r.id, section: r.section, at: r.changed_at, by: r.who, summary: describeChange(r.before, r.after) })),
    })),
  );

  // ---- Logo ----
  app.post('/api/settings/logo', manage, async (request, reply) => {
    const auth = request.auth!;
    const part = request.isMultipart() ? await request.file({ limits: { fileSize: LOGO_MAX } }) : undefined;
    if (!part) throw new AuditHttpError(400, 'Choose a picture to upload.');
    const data = await part.toBuffer().catch(() => { throw new AuditHttpError(413, 'The logo can be at most 1 MB.'); });
    const png = data.length > 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;
    const jpg = data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    if (!png && !jpg) throw new AuditHttpError(415, 'Upload a PNG or JPEG picture.');
    await run(request, async (client) => {
      const key = `${auth.companyId}/logo-${randomUUID()}.${png ? 'png' : 'jpg'}`;
      await mkdir(path.dirname(storedPath(key)), { recursive: true });
      await writeFile(storedPath(key), data);
      const id = (
        await client.query<{ id: string }>(
          `INSERT INTO app.files (company_id, bucket, object_key, original_name, mime_type, size_bytes, sha256, uploaded_by, created_by) VALUES ($1, 'logos', $2, 'logo', $3, $4, $5, $6, $6) RETURNING id`,
          [auth.companyId, key, png ? 'image/png' : 'image/jpeg', data.length, createHash('sha256').update(data).digest('hex'), auth.userId],
        )
      ).rows[0].id;
      await client.query(`UPDATE app.companies SET logo_file_id = $1`, [id]);
      await recordChange(client, who(auth, request), 'company-logo', { logo: 'old' }, { logo: 'new picture' }, 0);
    });
    return reply.status(201).send({ ok: true });
  });

  app.delete('/api/settings/logo', manage, async (request) =>
    run(request, async (client, auth) => {
      await client.query(`UPDATE app.companies SET logo_file_id = NULL`);
      await recordChange(client, who(auth, request), 'company-logo', { logo: 'picture' }, { logo: 'none' }, 0);
      return { ok: true };
    }),
  );

  // ---- Company PDF Report Template (Header & Footer letterhead PDF, up to 5 MB) ----
  const PDF_TEMPLATE_MAX = 5 * 1024 * 1024;
  app.post('/api/settings/pdf-template', manage, async (request, reply) => {
    const auth = request.auth!;
    const part = request.isMultipart() ? await request.file({ limits: { fileSize: PDF_TEMPLATE_MAX } }) : undefined;
    if (!part) throw new AuditHttpError(400, 'Choose a PDF file to upload.');
    const data = await part.toBuffer().catch(() => { throw new AuditHttpError(413, 'The PDF template can be at most 5 MB.'); });
    const isPdf = data.length > 5 && data.subarray(0, 5).toString('ascii') === '%PDF-';
    if (!isPdf) throw new AuditHttpError(415, 'Upload a valid PDF file (.pdf).');
    const origName = (part.filename || 'company-template.pdf').replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 120);
    await run(request, async (client) => {
      const key = `${auth.companyId}/pdf-template-${randomUUID()}.pdf`;
      await mkdir(path.dirname(storedPath(key)), { recursive: true });
      await writeFile(storedPath(key), data);
      const id = (
        await client.query<{ id: string }>(
          `INSERT INTO app.files (company_id, bucket, object_key, original_name, mime_type, size_bytes, sha256, uploaded_by, created_by)
           VALUES ($1, 'templates', $2, $3, 'application/pdf', $4, $5, $6, $6) RETURNING id`,
          [auth.companyId, key, origName, data.length, createHash('sha256').update(data).digest('hex'), auth.userId],
        )
      ).rows[0].id;
      const c = await loadCompany(client);
      const nextSettings = {
        ...(c.settings ?? {}),
        branding: {
          ...(c.settings?.branding ?? {}),
          pdf_template_file_id: id,
          pdf_template_name: origName,
        },
      };
      await client.query(`UPDATE app.companies SET settings = $1::jsonb`, [JSON.stringify(nextSettings)]);
      await recordChange(client, who(auth, request), 'company-pdf-template', { pdfTemplate: c.settings?.branding?.pdf_template_name ?? 'none' }, { pdfTemplate: origName }, 0);
    });
    return reply.status(201).send({ ok: true, name: origName });
  });

  app.delete('/api/settings/pdf-template', manage, async (request) =>
    run(request, async (client, auth) => {
      const c = await loadCompany(client);
      const prev = c.settings?.branding?.pdf_template_name ?? 'template';
      const nextBranding = { ...(c.settings?.branding ?? {}) };
      delete nextBranding.pdf_template_file_id;
      delete nextBranding.pdf_template_name;
      const nextSettings = { ...(c.settings ?? {}), branding: nextBranding };
      await client.query(`UPDATE app.companies SET settings = $1::jsonb`, [JSON.stringify(nextSettings)]);
      await recordChange(client, who(auth, request), 'company-pdf-template', { pdfTemplate: prev }, { pdfTemplate: 'none' }, 0);
      return { ok: true };
    }),
  );

  // ---- Numbering ----
  const exampleOf = async (client: PoolClient, pattern: string, seq: number | string, branchId: string | null) => {
    const c = await loadCompany(client);
    const branch = branchId ? (await client.query<{ code: string }>(`SELECT code FROM app.branches WHERE id = $1`, [branchId])).rows[0]?.code : (await client.query<{ code: string }>(`SELECT code FROM app.branches ORDER BY code LIMIT 1`)).rows[0]?.code;
    return formatPattern(pattern, { seq: String(seq), branch, company: c.short_code ?? c.code });
  };

  app.get('/api/settings/numbering', read, async (request) =>
    run(request, async (client) => {
      const rules = (await client.query<{ id: string; id_kind: IdKind; branch_id: string | null; pattern: string; next_value: string; reset_period: string; version: number; branch: string | null }>(
        `SELECT n.id, n.id_kind::text AS id_kind, n.branch_id, n.pattern, n.next_value::text, n.reset_period, n.version, b.name AS branch FROM app.numbering_rules n LEFT JOIN app.branches b ON b.id = n.branch_id`,
      )).rows;
      const branches = (await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.branches WHERE is_active ORDER BY name`)).rows;
      const out = [];
      for (const k of KINDS) {
        const co = rules.find((r) => r.id_kind === k.kind && !r.branch_id);
        const one = async (r: (typeof rules)[number]) => ({ id: r.id, branchId: r.branch_id, branch: r.branch, pattern: r.pattern, nextValue: Number(r.next_value), resetPeriod: r.reset_period, version: r.version, example: await exampleOf(client, r.pattern, r.next_value, r.branch_id) });
        out.push({ kind: k.kind, label: k.label, help: k.help, rule: co ? await one(co) : null, branchRules: await Promise.all(rules.filter((r) => r.id_kind === k.kind && r.branch_id).map(one)) });
      }
      return { kinds: out, branches, patternHelp: PATTERN_HELP };
    }),
  );

  app.post('/api/settings/numbering/preview', read, async (request) => {
    const b = parse(z.object({ pattern: z.string().max(80), seq: z.number().int().min(1).default(1), branchId: z.string().uuid().nullable().optional() }), request.body);
    return run(request, async (client) => {
      const problem = patternProblem(b.pattern);
      return problem ? { ok: false, problem } : { ok: true, example: await exampleOf(client, b.pattern, b.seq, b.branchId ?? null) };
    });
  });

  app.put('/api/settings/numbering/:kind', manage, async (request) => {
    const kind = parse(z.enum(KINDS.map((k) => k.kind) as [IdKind, ...IdKind[]]), (request.params as { kind: string }).kind);
    const b = parse(ruleSchema, request.body);
    const problem = patternProblem(b.pattern);
    if (problem) throw new AuditHttpError(400, problem);
    return run(request, async (client, auth) => {
      const branchId = b.branchId ?? null;
      if (branchId && !(await client.query(`SELECT 1 FROM app.branches WHERE id = $1`, [branchId])).rowCount) throw new AuditHttpError(400, 'Branch not found.');
      const cur = (await client.query<{ id: string; pattern: string; next_value: string; reset_period: string; version: number }>(
        `SELECT id, pattern, next_value::text, reset_period, version FROM app.numbering_rules WHERE id_kind = $1::app.id_kind AND branch_id IS NOT DISTINCT FROM $2::uuid FOR UPDATE`, [kind, branchId],
      )).rows[0];
      const label = KINDS.find((k) => k.kind === kind)!.label;
      if (!cur) {
        await client.query(`INSERT INTO app.numbering_rules (company_id, id_kind, branch_id, pattern, next_value, reset_period, created_by, updated_by) VALUES ($1, $2::app.id_kind, $3, $4, $5, $6, $7, $7)`, [auth.companyId, kind, branchId, b.pattern, b.nextValue, b.resetPeriod, auth.userId]);
        await recordChange(client, who(auth, request), 'numbering', {}, { [`${label}${branchId ? ' (branch)' : ''}`]: b.pattern }, 1);
        return { ok: true };
      }
      if (b.version !== undefined && b.version !== cur.version) throw new AuditHttpError(409, 'Someone else changed this rule. Reload and try again.');
      if (b.nextValue < Number(cur.next_value)) throw new AuditHttpError(400, `The next number cannot go back below ${cur.next_value}: numbers already given out would repeat.`);
      await client.query(`UPDATE app.numbering_rules SET pattern = $2, next_value = $3, reset_period = $4, version = version + 1, updated_by = $5 WHERE id = $1`, [cur.id, b.pattern, b.nextValue, b.resetPeriod, auth.userId]);
      await recordChange(client, who(auth, request), 'numbering', { [label]: { pattern: cur.pattern, next: Number(cur.next_value), reset: cur.reset_period } }, { [label]: { pattern: b.pattern, next: b.nextValue, reset: b.resetPeriod } }, cur.version + 1);
      return { ok: true };
    });
  });

  app.delete('/api/settings/numbering/rule/:id', manage, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      const r = (await client.query<{ id_kind: string; branch_id: string | null; pattern: string }>(`SELECT id_kind::text, branch_id, pattern FROM app.numbering_rules WHERE id = $1`, [id])).rows[0];
      if (!r) throw new AuditHttpError(404, 'Rule not found.');
      if (!r.branch_id) throw new AuditHttpError(409, 'The company rule cannot be removed.');
      await client.query(`DELETE FROM app.numbering_rules WHERE id = $1`, [id]);
      await recordChange(client, who(auth, request), 'numbering', { [r.id_kind]: r.pattern }, { [r.id_kind]: 'company rule used' }, 0);
      return { ok: true };
    }),
  );

  // ---- Notifications ----
  app.get('/api/settings/notifications', read, async (request) =>
    run(request, async (client) => {
      const rows = (
        await client.query(
          `SELECT e.key, e.module, e.label, e.who, e.required, e.handheld_ok, e.default_in_app, e.default_email, e.default_handheld, r.email, r.in_app, r.handheld, r.recipient_role_ids,
                  (SELECT max(n.created_at) FROM app.notifications n WHERE n.event_key = e.key) AS last_at
             FROM app.notification_events e LEFT JOIN app.notification_rules r ON r.event_key = e.key ORDER BY e.sort_order`,
        )
      ).rows;
      const roles = (await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.roles ORDER BY name`)).rows;
      const mail = (await client.query<{ waiting: number; failed: number; sent_at: Date | null; error: string | null }>(
        `SELECT count(*) FILTER (WHERE sent_at IS NULL AND error IS NULL)::int AS waiting, count(*) FILTER (WHERE error IS NOT NULL AND created_at > now() - interval '7 days')::int AS failed,
                max(sent_at) AS sent_at, (SELECT error FROM app.notifications WHERE channel = 'email' AND error IS NOT NULL ORDER BY last_attempt_at DESC LIMIT 1) AS error
           FROM app.notifications WHERE channel = 'email'`,
      )).rows[0];
      const hand = (await client.query<{ waiting: number; delivered_at: Date | null }>(`SELECT count(*) FILTER (WHERE delivered_at IS NULL)::int AS waiting, max(delivered_at) AS delivered_at FROM app.notifications WHERE channel = 'handheld'`)).rows[0];
      return {
        events: rows.map((r) => ({
          key: r.key, module: r.module, label: r.label, who: r.who, required: r.required, handheldOk: r.handheld_ok, lastAt: r.last_at,
          email: r.email ?? r.default_email, inApp: r.in_app ?? r.default_in_app, handheld: r.handheld ?? r.default_handheld, recipientRoleIds: r.recipient_role_ids ?? [],
        })),
        roles,
        emailAvailable: emailConfigured(),
        handheldAvailable: true,
        health: {
          email: { configured: emailConfigured(), waiting: mail.waiting, failedLast7Days: mail.failed, lastSentAt: mail.sent_at, lastError: mail.error },
          handheld: { waiting: hand.waiting, lastDeliveredAt: hand.delivered_at },
        },
      };
    }),
  );

  app.post('/api/settings/notifications/test', manage, async (request) =>
    run(request, async (client, auth) => {
      const me = (await client.query<{ email: string | null }>(`SELECT email FROM app.users WHERE id = $1`, [auth.userId])).rows[0];
      await client.query(
        `INSERT INTO app.notifications (company_id, user_id, event_key, title, body, payload, channel, sent_at, link, area) VALUES ($1, $2, 'settings_test', 'Test notification', 'This is a test from Settings › Notifications.', '{}'::jsonb, 'in_app', now(), '/settings/notifications', 'settings')`,
        [auth.companyId, auth.userId],
      );
      let email: { ok: boolean; message: string };
      if (!emailConfigured()) email = { ok: false, message: 'Email is not set up: no mail server is configured on the server.' };
      else if (!me?.email) email = { ok: false, message: 'Your account has no email address.' };
      else {
        try {
          await sendMail(me.email, 'RFIDAMS test email', 'This is a test email from Settings › Notifications. If you can read this, email delivery works.');
          email = { ok: true, message: `Sent to ${me.email}.` };
        } catch (e) {
          email = { ok: false, message: `The mail server refused it: ${(e as Error).message.slice(0, 200)}` };
        }
      }
      return { inApp: { ok: true, message: 'A test notification was added to your bell.' }, email };
    }),
  );

  app.put('/api/settings/notifications', manage, async (request) => {
    const b = parse(notifySchema, request.body);
    return run(request, async (client, auth) => {
      const evs = (await client.query<{ key: string; label: string; handheld_ok: boolean }>(`SELECT key, label, handheld_ok FROM app.notification_events`)).rows;
      const known = new Map(evs.map((e) => [e.key, e.label]));
      const handheldOk = new Set(evs.filter((e) => e.handheld_ok).map((e) => e.key));
      const roleOk = new Set((await client.query<{ id: string }>(`SELECT id FROM app.roles`)).rows.map((r) => r.id));
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const r of b.rules) {
        if (!known.has(r.eventKey)) throw new AuditHttpError(400, `Unknown event ${r.eventKey}.`);
        if (r.handheld && !handheldOk.has(r.eventKey)) throw new AuditHttpError(400, `${known.get(r.eventKey)} is not sent to handhelds.`);
        if (r.recipientRoleIds.some((x) => !roleOk.has(x))) throw new AuditHttpError(400, 'A chosen role was not found.');
        const cur = (await client.query<{ email: boolean; in_app: boolean; handheld: boolean; recipient_role_ids: string[] }>(`SELECT email, in_app, handheld, recipient_role_ids FROM app.notification_rules WHERE event_key = $1 FOR UPDATE`, [r.eventKey])).rows[0];
        const next = { email: r.email, inApp: r.inApp, handheld: r.handheld, roles: [...r.recipientRoleIds].sort().join(',') };
        const prev = cur ? { email: cur.email, inApp: cur.in_app, handheld: cur.handheld, roles: [...cur.recipient_role_ids].sort().join(',') } : null;
        if (prev && JSON.stringify(prev) === JSON.stringify(next)) continue;
        await client.query(
          `INSERT INTO app.notification_rules (company_id, event_key, email, in_app, handheld, recipient_role_ids, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7, $7)
           ON CONFLICT (company_id, event_key) DO UPDATE SET email = $3, in_app = $4, handheld = $5, recipient_role_ids = $6::uuid[], updated_by = $7, version = app.notification_rules.version + 1`,
          [auth.companyId, r.eventKey, r.email, r.inApp, r.handheld, r.recipientRoleIds, auth.userId],
        );
        before[known.get(r.eventKey)!] = prev ? { email: prev.email, inApp: prev.inApp, handheld: prev.handheld, roles: prev.roles ? prev.roles.split(',').length : 0 } : null;
        after[known.get(r.eventKey)!] = { email: r.email, inApp: r.inApp, handheld: r.handheld, roles: r.recipientRoleIds.length };
      }
      if (Object.keys(after).length) await recordChange(client, who(auth, request), 'notifications', before, after, 1);
      return { ok: true, changed: Object.keys(after).length };
    });
  });

  // ---- Data and backups ----
  app.get('/api/settings/data', read, async (request) =>
    run(request, async (client, auth) => {
      const exports = (
        await client.query(
          `SELECT e.id, e.status::text, e.created_at, e.expires_at, e.row_count, e.error, f.size_bytes, f.original_name, u.full_name AS who
             FROM app.exports e LEFT JOIN app.files f ON f.id = e.file_id LEFT JOIN app.users u ON u.id = e.requested_by
            WHERE e.kind = 'company_data' ORDER BY e.created_at DESC LIMIT 10`,
        )
      ).rows;
      const backup = (await client.query(`SELECT finished_at, ok, size_bytes, note FROM app.backup_status ORDER BY finished_at DESC LIMIT 1`)).rows[0] ?? null;
      const restores = (
        await client.query(
          `SELECT r.id, r.restore_to, r.reason, r.status::text, r.created_at, r.approved_at, r.decision_note, u.full_name AS requested_by, a.full_name AS approved_by, r.requested_by AS requested_by_id
             FROM app.restore_requests r JOIN app.users u ON u.id = r.requested_by LEFT JOIN app.users a ON a.id = r.approved_by ORDER BY r.created_at DESC LIMIT 10`,
        )
      ).rows;
      return {
        exports: exports.map((e) => ({ id: e.id, status: e.status, at: e.created_at, expiresAt: e.expires_at, rows: e.row_count, size: e.size_bytes ? Number(e.size_bytes) : null, name: e.original_name, by: e.who, error: e.error })),
        backup: backup ? { at: backup.finished_at, ok: backup.ok, size: backup.size_bytes ? Number(backup.size_bytes) : null, note: backup.note } : null,
        restores: restores.map((r) => ({ id: r.id, restoreTo: r.restore_to, reason: r.reason, status: r.status, at: r.created_at, approvedAt: r.approved_at, note: r.decision_note, requestedBy: r.requested_by, approvedBy: r.approved_by, mine: r.requested_by_id === auth.userId })),
        can: { manage: auth.permissions.includes('settings.manage'), restore: auth.permissions.includes('backup.restore') },
      };
    }),
  );

  app.get('/api/settings/retention-impact', manage, async (request) => {
    const q = parse(z.object({ activityLogMonths: z.coerce.number().int().min(12).max(240), scanReadsMonths: z.coerce.number().int().min(3).max(120), exportsDays: z.coerce.number().int().min(1).max(30) }), request.query);
    return run(request, async (client) => {
      const old = async (table: string, months: number) =>
        (await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
            WHERE i.inhparent = $1::regclass AND substring(pg_get_expr(c.relpartbound, c.oid) FROM 'TO \\(''([0-9-]+)')::date <= (date_trunc('month', now()) - make_interval(months => $2))::date`,
          [`app.${table}`, months],
        )).rows[0].n;
      return {
        activityLogMonthsToArchive: await old('activity_log', q.activityLogMonths),
        scanReadMonthsToArchive: await old('scan_reads', q.scanReadsMonths),
        exportFilesToRemove: (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.exports WHERE file_id IS NOT NULL AND created_at < now() - make_interval(days => $1)`, [q.exportsDays])).rows[0].n,
      };
    });
  });

  app.post('/api/settings/export-all', manage, async (request, reply) => {
    const out = await run(request, async (client, auth) => {
      const busy = (await client.query(`SELECT 1 FROM app.exports WHERE kind = 'company_data' AND status IN ('queued', 'running')`)).rowCount;
      if (busy) throw new AuditHttpError(409, 'An export is already running.');
      const recent = (await client.query(`SELECT 1 FROM app.exports WHERE kind = 'company_data' AND created_at > now() - interval '10 minutes'`)).rowCount;
      if (recent) throw new AuditHttpError(429, 'An export was made a few minutes ago. Use it, or wait before asking again.');
      const id = (await client.query<{ id: string }>(`INSERT INTO app.exports (company_id, kind, format, status, requested_by, created_by, title) VALUES ($1, 'company_data', 'csv', 'queued', $2, $2, 'All company data') RETURNING id`, [auth.companyId, auth.userId])).rows[0].id;
      await recordChange(client, who(auth, request), 'data', { export: 'none' }, { export: 'all company data requested' }, 1);
      return { id, companyId: auth.companyId, userId: auth.userId };
    });
    // Builds in the background; the page shows progress from the list
    void withTenantContext({ companyId: out.companyId, userId: out.userId, scopeAll: true }, async (client) => {
      await client.query(`UPDATE app.exports SET status = 'running' WHERE id = $1`, [out.id]);
      try {
        const r = await buildCompanyExport(client, out.companyId, out.userId);
        await client.query(`UPDATE app.exports SET status = 'completed', progress_pct = 100, row_count = $2, file_id = $3 WHERE id = $1`, [out.id, r.rows, r.fileId]);
      } catch (e) {
        await client.query(`UPDATE app.exports SET status = 'failed', error = $2 WHERE id = $1`, [out.id, (e as Error).message.slice(0, 300)]);
      }
    }).catch((e) => console.error('Company export failed:', (e as Error).message));
    return reply.status(202).send({ id: out.id });
  });

  app.get('/api/settings/exports/:id/download', manage, async (request, reply) => {
    const id = idParam(request.params);
    const f = await run(request, async (client, auth) => {
      const r = (await client.query<{ object_key: string; original_name: string; expires_at: Date; status: string }>(
        `SELECT f.object_key, f.original_name, e.expires_at, e.status::text FROM app.exports e JOIN app.files f ON f.id = e.file_id WHERE e.id = $1 AND e.kind = 'company_data'`, [id],
      )).rows[0];
      if (!r || r.status !== 'completed') throw new AuditHttpError(404, 'This export is not available.');
      if (new Date(r.expires_at) <= new Date()) throw new AuditHttpError(410, 'This export has expired. Make a new one.');
      await recordChange(client, who(auth, request), 'data', { download: 'none' }, { download: 'all company data downloaded' }, 1);
      return r;
    });
    return reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="${f.original_name}"`).header('x-content-type-options', 'nosniff').send(createReadStream(storedPath(f.object_key)));
  });

  // ---- Restore: recorded here, approved by a second administrator, carried out by whoever runs the database ----
  app.post('/api/restore-requests', restorePerm, async (request, reply) => {
    const b = parse(restoreSchema, request.body);
    if (new Date(b.restoreTo).getTime() > Date.now()) throw new AuditHttpError(400, 'Choose a time in the past.');
    const out = await run(request, async (client, auth) => {
      if ((await client.query(`SELECT 1 FROM app.restore_requests WHERE status IN ('requested', 'approved', 'running')`)).rowCount) throw new AuditHttpError(409, 'A restore request is already open.');
      const id = (await client.query<{ id: string }>(`INSERT INTO app.restore_requests (company_id, requested_by, restore_to, reason, created_by, updated_by) VALUES ($1, $2, $3, $4, $2, $2) RETURNING id`, [auth.companyId, auth.userId, b.restoreTo, b.reason])).rows[0].id;
      const others = (await client.query<{ id: string }>(`SELECT u.id FROM app.users u JOIN app.role_permissions p ON p.role_id = u.role_id AND p.permission_key = 'backup.restore' WHERE u.status = 'active' AND u.id <> $1`, [auth.userId])).rows.map((r) => r.id);
      const { notify } = await import('../lib/missing-engine.js');
      await notify(client, auth.companyId, 'restore_requested', others, 'A restore needs your approval', `${auth.fullName} asked to restore to ${b.restoreTo}.`, { link: '/settings/data-and-backups' });
      await recordChange(client, who(auth, request), 'restore', { restore: 'none' }, { restore: `requested to ${b.restoreTo}: ${b.reason}` }, 1);
      return { id };
    });
    return reply.status(201).send(out);
  });

  const decide = (decision: 'approved' | 'rejected') => async (request: FastifyRequest) => {
    const id = idParam(request.params);
    const note = parse(z.object({ note: z.string().trim().max(300).optional() }), request.body ?? {}).note ?? null;
    return run(request, async (client, auth) => {
      const r = (await client.query<{ status: string; requested_by: string }>(`SELECT status::text, requested_by FROM app.restore_requests WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new AuditHttpError(404, 'Request not found.');
      if (r.status !== 'requested') throw new AuditHttpError(409, 'This request was already decided.');
      if (r.requested_by === auth.userId) throw new AuditHttpError(403, 'A second administrator must decide. You made this request.');
      await client.query(`UPDATE app.restore_requests SET status = $2::app.restore_status, approved_by = $3, approved_at = now(), decision_note = $4, updated_by = $3 WHERE id = $1`, [id, decision, auth.userId, note]);
      await recordChange(client, who(auth, request), 'restore', { restore: 'requested' }, { restore: decision }, 1);
      return { ok: true };
    });
  };
  app.post('/api/restore-requests/:id/approve', restorePerm, decide('approved'));
  app.post('/api/restore-requests/:id/reject', restorePerm, decide('rejected'));
  app.post('/api/restore-requests/:id/cancel', restorePerm, async (request) =>
    run(request, async (client, auth) => {
      const id = idParam(request.params);
      const r = (await client.query<{ status: string; requested_by: string }>(`SELECT status::text, requested_by FROM app.restore_requests WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new AuditHttpError(404, 'Request not found.');
      if (r.requested_by !== auth.userId) throw new AuditHttpError(403, 'Only the person who asked can cancel.');
      if (r.status !== 'requested') throw new AuditHttpError(409, 'Only a waiting request can be cancelled.');
      await client.query(`UPDATE app.restore_requests SET status = 'rejected', decision_note = 'Cancelled by the requester', updated_by = $2 WHERE id = $1`, [id, auth.userId]);
      return { ok: true };
    }),
  );

  // ---- Industry Preset & Modular Feature Flags (Phase H3 foundation) ----
  app.get('/api/settings/industry', read, async (request) =>
    run(request, async (client, auth) => {
      const r = (
        await client.query<{ industry_type: string; industry_config: Record<string, unknown> | null }>(
          `SELECT industry_type, industry_config FROM app.companies WHERE id = $1`,
          [auth.companyId],
        )
      ).rows[0];
      return {
        industryType: r?.industry_type ?? 'general',
        industryConfig: r?.industry_config ?? {},
      };
    }),
  );

  app.patch('/api/settings/industry', manage, async (request) => {
    const schema = z.object({
      modules: z.record(z.boolean()).optional(),
    });
    const body = parse(schema, request.body);
    return run(request, async (client, auth) => {
      const cur = (
        await client.query<{ industry_type: string; industry_config: Record<string, unknown> | null }>(
          `SELECT industry_type, industry_config FROM app.companies WHERE id = $1 FOR UPDATE`,
          [auth.companyId],
        )
      ).rows[0];
      const existing = cur?.industry_config ?? {};
      const nextModules = {
        ...((existing.modules as Record<string, boolean> | undefined) ?? {}),
        ...(body.modules ?? {}),
      };
      const nextCfg = { ...existing, modules: nextModules };
      await client.query(
        `UPDATE app.companies SET industry_config = $2::jsonb WHERE id = $1`,
        [auth.companyId, JSON.stringify(nextCfg)],
      );
      await recordChange(client, who(auth, request), 'industry-modules', existing.modules ?? {}, nextModules, 1);
      return {
        industryType: cur?.industry_type ?? 'general',
        industryConfig: nextCfg,
      };
    });
  });

  void clearPolicyCache;
}
