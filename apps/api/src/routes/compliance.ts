import type { FastifyInstance } from 'fastify';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { AuditHttpError, todayIso } from '../lib/audit-engine.js';
import { actorOf, idParam, parse, tenant } from '../lib/operations-http.js';
import { history } from '../lib/operations-engine.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';

/**
 * Phase H1 Compliance Routes (Coverage/AMC/CMC Contracts, Calibration Lockout,
 * Clinical Metadata & NABH/JCI Equipment History Card PDF).
 */

type CalibrationStatus = 'overdue' | 'due_soon' | 'valid' | 'not_required';

function daysBetweenIso(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const to = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.round((to - from) / 86_400_000);
}

function calibrationStatusOf(nextDue: string | null, today: string): { status: CalibrationStatus; daysToDue: number | null } {
  if (!nextDue) return { status: 'not_required', daysToDue: null };
  const days = daysBetweenIso(today, nextDue);
  if (days < 0) return { status: 'overdue', daysToDue: days };
  if (days <= 30) return { status: 'due_soon', daysToDue: days };
  return { status: 'valid', daysToDue: days };
}

function ensureCanManage(auth: AuthSessionContext) {
  if (!auth.permissions.includes('asset.update') && !auth.permissions.includes('maintenance.manage')) {
    throw new AuditHttpError(403, 'Missing permission: asset.update or maintenance.manage');
  }
}

function isoDateOrNull(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v);
  return s ? s.slice(0, 10) : null;
}

function fmtDate(v: string | Date | null | undefined): string {
  if (!v) return '—';
  const iso = v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
  const [y, m, d] = iso.split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (!y || !m || !d) return iso;
  return `${d} ${months[Number(m) - 1] ?? m} ${y}`;
}

function fmtMoney(val: string | number | null | undefined, currency = 'USD'): string {
  if (val === null || val === undefined || val === '') return '—';
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  return `${currency} ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function labelFor(map: Record<string, string>, val: string | null | undefined): string {
  if (!val) return '—';
  return map[val] ?? val.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

const RISK_LABELS: Record<string, string> = {
  life_support: 'Life-Support (Class III)',
  critical: 'Critical (Class II)',
  general: 'General (Class I)',
};

const OWNERSHIP_LABELS: Record<string, string> = {
  owned: 'Owned',
  leased: 'Leased / Rented',
  demo: 'Demo / Trial',
  consignment: 'Vendor Consignment',
};

const SANITIZATION_LABELS: Record<string, string> = {
  ready: 'Ready / Clean',
  in_use: 'In Use',
  needs_sanitization: 'Needs Sanitization',
  in_sterilization: 'In Sterilization',
  quarantined: 'Quarantined',
};

const CONTRACT_LABELS: Record<string, string> = {
  warranty: 'Warranty',
  amc: 'AMC',
  cmc: 'CMC',
  calibration: 'Calibration',
  insurance: 'Insurance',
  lease: 'Lease',
};

const summaryQuerySchema = z.object({
  branchId: z.string().uuid().optional().or(z.literal('').transform(() => undefined)),
  windowDays: z.coerce.number().int().min(1).max(3650).optional().default(90),
  contractType: z.enum(['warranty', 'amc', 'cmc', 'calibration', 'insurance', 'lease', 'all']).optional().default('all'),
  calibrationStatus: z.enum(['overdue', 'due_soon', 'valid', 'all']).optional().default('all'),
});

const clinicalPatchSchema = z.object({
  riskTier: z.enum(['life_support', 'critical', 'general']).optional(),
  ownershipMode: z.enum(['owned', 'leased', 'demo', 'consignment']).optional(),
  udiCode: z.string().trim().max(120).nullable().optional(),
  calibrationIntervalDays: z.number().int().min(1).max(3650).nullable().optional(),
  nextCalibrationDue: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  sanitizationStatus: z.enum(['ready', 'in_use', 'needs_sanitization', 'in_sterilization', 'quarantined']).optional(),
});

const createContractSchema = z.object({
  contractType: z.enum(['warranty', 'amc', 'cmc', 'calibration', 'insurance', 'lease']),
  contractNumber: z.string().trim().max(100).nullable().optional(),
  vendorName: z.string().trim().min(1, 'Vendor name is required.').max(160),
  coverageScope: z.string().trim().max(500).nullable().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD start date.'),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD end date.'),
  annualCost: z.number().finite().min(0).nullable().optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional().default('USD'),
  slaResponseHours: z.number().int().min(1).max(720).nullable().optional(),
  slaUptimePct: z.number().finite().min(0).max(100).nullable().optional(),
  status: z.enum(['active', 'expired', 'cancelled', 'renewed']).optional().default('active'),
  notes: z.string().trim().max(500).nullable().optional(),
});

const updateContractSchema = createContractSchema.partial().extend({
  contractType: z.enum(['warranty', 'amc', 'cmc', 'calibration', 'insurance', 'lease']).optional(),
});

const createCalibrationSchema = z.object({
  calibratedAt: z.string().min(8).optional(),
  nextDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD for next due date.'),
  result: z.enum(['pass', 'fail', 'conditional']).default('pass'),
  certificateNumber: z.string().trim().min(1, 'Certificate number is required.').max(100),
  calibratedBy: z.string().trim().min(1, 'Calibrated by is required.').max(160),
  labName: z.string().trim().max(160).nullable().optional(),
  standardRef: z.string().trim().max(120).optional().default('NABH / ISO 17025'),
  notes: z.string().trim().max(500).nullable().optional(),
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

export async function registerComplianceRoutes(app: FastifyInstance) {
  const readGuard = { preHandler: [requireAuth, requirePermission('asset.read')] };
  const authGuard = { preHandler: [requireAuth] };

  // 1. GET /api/compliance/summary
  app.get('/api/compliance/summary', readGuard, async (request) => {
    const auth = request.auth!;
    const q = parse(summaryQuerySchema, request.query ?? {});
    return withTenantContext(tenant(auth), async (client) => {
      const today = await todayIso(client);
      const compRes = await client.query<{ base_currency: string }>(
        `SELECT COALESCE(base_currency, 'USD') AS base_currency FROM app.companies WHERE id = $1`,
        [auth.companyId],
      );
      const currency = compRes.rows[0]?.base_currency ?? 'USD';

      const contractRows = (
        await client.query<{
          id: string;
          asset_id: string;
          asset_code: string;
          asset_name: string;
          branch_id: string;
          branch_name: string;
          location_name: string;
          risk_tier: string;
          contract_type: string;
          contract_number: string | null;
          vendor_name: string;
          coverage_scope: string | null;
          start_date: string;
          end_date: string;
          annual_cost: string | null;
          currency: string | null;
          sla_response_hours: number | null;
          sla_uptime_pct: string | null;
          status: string;
          notes: string | null;
        }>(
          `SELECT ct.id, ct.asset_id, a.asset_code, a.name AS asset_name,
                  a.branch_id, b.name AS branch_name, l.name AS location_name, a.risk_tier,
                  ct.contract_type, ct.contract_number, ct.vendor_name, ct.coverage_scope,
                  ct.start_date::text AS start_date, ct.end_date::text AS end_date,
                  ct.annual_cost::text AS annual_cost, ct.currency,
                  ct.sla_response_hours, ct.sla_uptime_pct::text AS sla_uptime_pct,
                  ct.status, ct.notes
             FROM app.asset_contracts ct
             JOIN app.assets a ON a.id = ct.asset_id
             JOIN app.branches b ON b.id = a.branch_id
             JOIN app.locations l ON l.id = a.location_id
            WHERE a.is_active = true
              AND a.status <> 'disposed'
              AND ($1::uuid IS NULL OR a.branch_id = $1)
            ORDER BY ct.end_date ASC, a.asset_code ASC`,
          [q.branchId ?? null],
        )
      ).rows;

      const calRows = (
        await client.query<{
          asset_id: string;
          asset_code: string;
          asset_name: string;
          branch_id: string;
          branch_name: string;
          location_name: string;
          risk_tier: string;
          ownership_mode: string;
          sanitization_status: string;
          calibration_interval_days: number | null;
          last_calibrated_at: string | null;
          next_calibration_due: string | null;
          latest_cert_number: string | null;
          latest_result: string | null;
          latest_lab_name: string | null;
        }>(
          `SELECT a.id AS asset_id, a.asset_code, a.name AS asset_name,
                  a.branch_id, b.name AS branch_name, l.name AS location_name,
                  a.risk_tier, a.ownership_mode, a.sanitization_status,
                  a.calibration_interval_days,
                  a.last_calibrated_at::text AS last_calibrated_at,
                  a.next_calibration_due::text AS next_calibration_due,
                  lc.certificate_number AS latest_cert_number,
                  lc.result AS latest_result,
                  lc.lab_name AS latest_lab_name
             FROM app.assets a
             JOIN app.branches b ON b.id = a.branch_id
             JOIN app.locations l ON l.id = a.location_id
             LEFT JOIN LATERAL (
               SELECT c.certificate_number, c.result, c.lab_name
                 FROM app.asset_calibrations c
                WHERE c.asset_id = a.id
                ORDER BY c.calibrated_at DESC
                LIMIT 1
             ) lc ON true
            WHERE a.is_active = true
              AND a.status <> 'disposed'
              AND ($1::uuid IS NULL OR a.branch_id = $1)
              AND (a.next_calibration_due IS NOT NULL OR a.risk_tier IN ('life_support', 'critical'))
            ORDER BY a.next_calibration_due ASC NULLS LAST, a.asset_code ASC`,
          [q.branchId ?? null],
        )
      ).rows;

      let overdueCalibrations = 0;
      let dueSoonCalibrations = 0;
      let validCalibrations = 0;

      const calibrations = calRows
        .map((r) => {
          const { status, daysToDue } = calibrationStatusOf(r.next_calibration_due, today);
          if (status === 'overdue') overdueCalibrations += 1;
          else if (status === 'due_soon') dueSoonCalibrations += 1;
          else if (status === 'valid') validCalibrations += 1;
          return {
            assetId: r.asset_id,
            assetCode: r.asset_code,
            assetName: r.asset_name,
            branchId: r.branch_id,
            branchName: r.branch_name,
            locationName: r.location_name,
            riskTier: r.risk_tier,
            ownershipMode: r.ownership_mode,
            sanitizationStatus: r.sanitization_status,
            calibrationIntervalDays: r.calibration_interval_days,
            lastCalibratedAt: r.last_calibrated_at,
            nextCalibrationDue: r.next_calibration_due,
            calibrationStatus: status,
            daysToDue,
            latestCertNumber: r.latest_cert_number,
            latestResult: r.latest_result,
            latestLabName: r.latest_lab_name,
          };
        })
        .filter((r) => q.calibrationStatus === 'all' || r.calibrationStatus === q.calibrationStatus);

      let expiring30 = 0;
      let expiring60 = 0;
      let expiring90 = 0;
      let expiredContracts = 0;
      let activeContracts = 0;
      let totalAnnualSpend = 0;

      const contracts = contractRows
        .map((r) => {
          const daysRemaining = daysBetweenIso(today, r.end_date);
          const effectiveStatus = r.status === 'active' && daysRemaining < 0 ? 'expired' : r.status;
          if (r.status === 'active') {
            if (daysRemaining < 0) expiredContracts += 1;
            else {
              activeContracts += 1;
              totalAnnualSpend += Number(r.annual_cost ?? 0);
              if (daysRemaining <= 30) expiring30 += 1;
              if (daysRemaining <= 60) expiring60 += 1;
              if (daysRemaining <= 90) expiring90 += 1;
            }
          } else if (r.status === 'expired') {
            expiredContracts += 1;
          }
          return {
            id: r.id,
            assetId: r.asset_id,
            assetCode: r.asset_code,
            assetName: r.asset_name,
            branchId: r.branch_id,
            branchName: r.branch_name,
            locationName: r.location_name,
            riskTier: r.risk_tier,
            contractType: r.contract_type,
            contractNumber: r.contract_number,
            vendorName: r.vendor_name,
            coverageScope: r.coverage_scope,
            startDate: r.start_date,
            endDate: r.end_date,
            daysRemaining,
            annualCost: r.annual_cost !== null ? Number(r.annual_cost) : null,
            currency: r.currency ?? currency,
            slaResponseHours: r.sla_response_hours,
            slaUptimePct: r.sla_uptime_pct !== null ? Number(r.sla_uptime_pct) : null,
            status: r.status,
            effectiveStatus,
            notes: r.notes,
          };
        })
        .filter((r) => q.contractType === 'all' || r.contractType === q.contractType)
        .filter((r) => {
          if (q.windowDays >= 3650) return true;
          return r.daysRemaining <= q.windowDays;
        });

      return {
        today,
        summary: {
          overdueCalibrations,
          dueSoonCalibrations,
          validCalibrations,
          expiring30,
          expiring60,
          expiring90,
          expiredContracts,
          activeContracts,
          totalAnnualSpend: Number(totalAnnualSpend.toFixed(2)),
          currency,
        },
        contracts,
        calibrations,
      };
    });
  });

  // 2. GET /api/assets/:id/compliance
  app.get('/api/assets/:id/compliance', readGuard, async (request) => {
    const auth = request.auth!;
    const assetId = idParam(request.params);
    return withTenantContext(tenant(auth), async (client) => {
      const today = await todayIso(client);
      const assetRes = await client.query<{
        id: string;
        asset_code: string;
        name: string;
        branch_id: string;
        risk_tier: string;
        ownership_mode: string;
        udi_code: string | null;
        calibration_interval_days: number | null;
        last_calibrated_at: string | null;
        next_calibration_due: string | null;
        sanitization_status: string;
        warranty_end: string | null;
        amc_end: string | null;
        insurance_end: string | null;
        currency: string | null;
      }>(
        `SELECT id, asset_code, name, branch_id, risk_tier, ownership_mode, udi_code,
                calibration_interval_days,
                last_calibrated_at::text AS last_calibrated_at,
                next_calibration_due::text AS next_calibration_due,
                sanitization_status,
                warranty_end::text AS warranty_end,
                amc_end::text AS amc_end,
                insurance_end::text AS insurance_end,
                currency
           FROM app.assets
          WHERE id = $1`,
        [assetId],
      );
      const a = assetRes.rows[0];
      if (!a) throw new AuditHttpError(404, 'Asset not found.');

      const [contractsRes, calsRes, maintCountRes, issueCountRes] = await Promise.all([
        client.query<{
          id: string;
          contract_type: string;
          contract_number: string | null;
          vendor_name: string;
          coverage_scope: string | null;
          start_date: string;
          end_date: string;
          annual_cost: string | null;
          currency: string | null;
          sla_response_hours: number | null;
          sla_uptime_pct: string | null;
          status: string;
          notes: string | null;
          created_at: string;
        }>(
          `SELECT id, contract_type, contract_number, vendor_name, coverage_scope,
                  start_date::text AS start_date, end_date::text AS end_date,
                  annual_cost::text AS annual_cost, currency,
                  sla_response_hours, sla_uptime_pct::text AS sla_uptime_pct,
                  status, notes, created_at::text AS created_at
             FROM app.asset_contracts
            WHERE asset_id = $1
            ORDER BY end_date DESC, created_at DESC`,
          [assetId],
        ),
        client.query<{
          id: string;
          calibrated_at: string;
          next_due_date: string;
          result: string;
          certificate_number: string;
          calibrated_by: string;
          lab_name: string | null;
          standard_ref: string | null;
          notes: string | null;
          created_at: string;
        }>(
          `SELECT id, calibrated_at::text AS calibrated_at, next_due_date::text AS next_due_date,
                  result, certificate_number, calibrated_by, lab_name, standard_ref, notes,
                  created_at::text AS created_at
             FROM app.asset_calibrations
            WHERE asset_id = $1
            ORDER BY calibrated_at DESC, created_at DESC`,
          [assetId],
        ),
        client.query<{ n: string }>(`SELECT count(*)::text AS n FROM app.maintenance_logs WHERE asset_id = $1`, [assetId]),
        client.query<{ total: string; open: string }>(
          `SELECT count(*)::text AS total,
                  count(*) FILTER (WHERE status::text IN ('open', 'in_progress'))::text AS open
             FROM app.asset_issues
            WHERE asset_id = $1`,
          [assetId],
        ),
      ]);

      const { status: calibrationStatus, daysToDue } = calibrationStatusOf(a.next_calibration_due, today);

      return {
        today,
        asset: {
          id: a.id,
          assetCode: a.asset_code,
          name: a.name,
          branchId: a.branch_id,
          riskTier: a.risk_tier,
          ownershipMode: a.ownership_mode,
          udiCode: a.udi_code,
          calibrationIntervalDays: a.calibration_interval_days,
          lastCalibratedAt: a.last_calibrated_at,
          nextCalibrationDue: a.next_calibration_due,
          calibrationStatus,
          daysToDue,
          sanitizationStatus: a.sanitization_status,
          warrantyEnd: a.warranty_end,
          amcEnd: a.amc_end,
          insuranceEnd: a.insurance_end,
          currency: a.currency ?? 'USD',
        },
        counts: {
          maintenanceLogs: Number(maintCountRes.rows[0]?.n ?? 0),
          issuesTotal: Number(issueCountRes.rows[0]?.total ?? 0),
          issuesOpen: Number(issueCountRes.rows[0]?.open ?? 0),
        },
        contracts: contractsRes.rows.map((r) => ({
          id: r.id,
          contractType: r.contract_type,
          contractNumber: r.contract_number,
          vendorName: r.vendor_name,
          coverageScope: r.coverage_scope,
          startDate: r.start_date,
          endDate: r.end_date,
          daysRemaining: daysBetweenIso(today, r.end_date),
          annualCost: r.annual_cost !== null ? Number(r.annual_cost) : null,
          currency: r.currency ?? a.currency ?? 'USD',
          slaResponseHours: r.sla_response_hours,
          slaUptimePct: r.sla_uptime_pct !== null ? Number(r.sla_uptime_pct) : null,
          status: r.status,
          notes: r.notes,
          createdAt: r.created_at,
        })),
        calibrations: calsRes.rows.map((r) => ({
          id: r.id,
          calibratedAt: r.calibrated_at,
          nextDueDate: r.next_due_date,
          result: r.result,
          certificateNumber: r.certificate_number,
          calibratedBy: r.calibrated_by,
          labName: r.lab_name,
          standardRef: r.standard_ref,
          notes: r.notes,
          createdAt: r.created_at,
        })),
      };
    });
  });

  // 3. PATCH /api/assets/:id/clinical
  app.patch('/api/assets/:id/clinical', authGuard, async (request) => {
    const auth = request.auth!;
    ensureCanManage(auth);
    const assetId = idParam(request.params);
    const body = parse(clinicalPatchSchema, request.body);

    return withTenantContext(tenant(auth), async (client) => {
      const sets: string[] = [];
      const vals: unknown[] = [assetId];
      const push = (col: string, val: unknown) => {
        vals.push(val);
        sets.push(`${col} = $${vals.length}`);
      };

      if (body.riskTier !== undefined) push('risk_tier', body.riskTier);
      if (body.ownershipMode !== undefined) push('ownership_mode', body.ownershipMode);
      if (body.udiCode !== undefined) push('udi_code', body.udiCode || null);
      if (body.calibrationIntervalDays !== undefined) push('calibration_interval_days', body.calibrationIntervalDays);
      if (body.nextCalibrationDue !== undefined) push('next_calibration_due', body.nextCalibrationDue);
      if (body.sanitizationStatus !== undefined) push('sanitization_status', body.sanitizationStatus);

      if (sets.length === 0) throw new AuditHttpError(400, 'No fields provided to update.');
      sets.push(`updated_by = $${vals.push(auth.userId)}`);

      const res = await client.query<{
        id: string;
        risk_tier: string;
        ownership_mode: string;
        udi_code: string | null;
        calibration_interval_days: number | null;
        next_calibration_due: string | null;
        sanitization_status: string;
      }>(
        `UPDATE app.assets
            SET ${sets.join(', ')}
          WHERE id = $1
          RETURNING id, risk_tier, ownership_mode, udi_code, calibration_interval_days,
                    next_calibration_due::text AS next_calibration_due, sanitization_status`,
        vals,
      );
      const row = res.rows[0];
      if (!row) throw new AuditHttpError(404, 'Asset not found.');

      await history(client, actorOf(auth, request.ip), [assetId], 'updated', {
        source: 'compliance_clinical',
        fields: body,
      });

      return {
        id: row.id,
        riskTier: row.risk_tier,
        ownershipMode: row.ownership_mode,
        udiCode: row.udi_code,
        calibrationIntervalDays: row.calibration_interval_days,
        nextCalibrationDue: row.next_calibration_due,
        sanitizationStatus: row.sanitization_status,
      };
    });
  });

  // 4. POST /api/assets/:id/contracts
  app.post('/api/assets/:id/contracts', authGuard, async (request, reply) => {
    const auth = request.auth!;
    ensureCanManage(auth);
    const assetId = idParam(request.params);
    const body = parse(createContractSchema, request.body);

    const created = await withTenantContext(tenant(auth), async (client) => {
      const a = (
        await client.query<{ id: string; warranty_end: string | null; amc_end: string | null; insurance_end: string | null }>(
          `SELECT id, warranty_end::text AS warranty_end, amc_end::text AS amc_end, insurance_end::text AS insurance_end
             FROM app.assets WHERE id = $1`,
          [assetId],
        )
      ).rows[0];
      if (!a) throw new AuditHttpError(404, 'Asset not found.');

      const res = await client.query<{
        id: string;
        contract_type: string;
        contract_number: string | null;
        vendor_name: string;
        start_date: string;
        end_date: string;
        annual_cost: string | null;
        currency: string | null;
        status: string;
      }>(
        `INSERT INTO app.asset_contracts (
           company_id, asset_id, contract_type, contract_number, vendor_name, coverage_scope,
           start_date, end_date, annual_cost, currency, sla_response_hours, sla_uptime_pct,
           status, notes, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8::date,$9,$10,$11,$12,$13,$14,$15,$15)
         RETURNING id, contract_type, contract_number, vendor_name,
                   start_date::text AS start_date, end_date::text AS end_date,
                   annual_cost::text AS annual_cost, currency, status`,
        [
          auth.companyId,
          assetId,
          body.contractType,
          body.contractNumber || null,
          body.vendorName,
          body.coverageScope || null,
          body.startDate,
          body.endDate,
          body.annualCost ?? null,
          body.currency,
          body.slaResponseHours ?? null,
          body.slaUptimePct ?? null,
          body.status,
          body.notes || null,
          auth.userId,
        ],
      );

      // Sync headline expiry date on app.assets if newer
      if (body.status === 'active') {
        if (body.contractType === 'warranty' && (!a.warranty_end || body.endDate > a.warranty_end)) {
          await client.query(`UPDATE app.assets SET warranty_end = $2::date WHERE id = $1`, [assetId, body.endDate]);
        } else if ((body.contractType === 'amc' || body.contractType === 'cmc') && (!a.amc_end || body.endDate > a.amc_end)) {
          await client.query(`UPDATE app.assets SET amc_end = $2::date WHERE id = $1`, [assetId, body.endDate]);
        } else if (body.contractType === 'insurance' && (!a.insurance_end || body.endDate > a.insurance_end)) {
          await client.query(`UPDATE app.assets SET insurance_end = $2::date WHERE id = $1`, [assetId, body.endDate]);
        }
      }

      await history(client, actorOf(auth, request.ip), [assetId], 'updated', {
        source: 'coverage_contract_added',
        contractType: body.contractType,
        contractNumber: body.contractNumber ?? null,
        vendorName: body.vendorName,
        endDate: body.endDate,
      });

      const r = res.rows[0];
      return {
        id: r.id,
        contractType: r.contract_type,
        contractNumber: r.contract_number,
        vendorName: r.vendor_name,
        startDate: r.start_date,
        endDate: r.end_date,
        annualCost: r.annual_cost !== null ? Number(r.annual_cost) : null,
        currency: r.currency ?? 'USD',
        status: r.status,
      };
    });

    return reply.status(201).send(created);
  });

  // 5. PATCH /api/compliance/contracts/:contractId
  app.patch('/api/compliance/contracts/:contractId', authGuard, async (request) => {
    const auth = request.auth!;
    ensureCanManage(auth);
    const { contractId } = parse(z.object({ contractId: z.string().uuid() }), request.params);
    const body = parse(updateContractSchema, request.body);

    return withTenantContext(tenant(auth), async (client) => {
      const sets: string[] = [];
      const vals: unknown[] = [contractId];
      const push = (col: string, val: unknown, cast = '') => {
        vals.push(val);
        sets.push(`${col} = $${vals.length}${cast}`);
      };

      if (body.contractType !== undefined) push('contract_type', body.contractType);
      if (body.contractNumber !== undefined) push('contract_number', body.contractNumber || null);
      if (body.vendorName !== undefined) push('vendor_name', body.vendorName);
      if (body.coverageScope !== undefined) push('coverage_scope', body.coverageScope || null);
      if (body.startDate !== undefined) push('start_date', body.startDate, '::date');
      if (body.endDate !== undefined) push('end_date', body.endDate, '::date');
      if (body.annualCost !== undefined) push('annual_cost', body.annualCost);
      if (body.currency !== undefined) push('currency', body.currency);
      if (body.slaResponseHours !== undefined) push('sla_response_hours', body.slaResponseHours);
      if (body.slaUptimePct !== undefined) push('sla_uptime_pct', body.slaUptimePct);
      if (body.status !== undefined) push('status', body.status);
      if (body.notes !== undefined) push('notes', body.notes || null);

      if (sets.length === 0) throw new AuditHttpError(400, 'No fields provided to update.');
      push('updated_by', auth.userId);

      const res = await client.query<{ id: string; asset_id: string; status: string; end_date: string }>(
        `UPDATE app.asset_contracts
            SET ${sets.join(', ')}
          WHERE id = $1
          RETURNING id, asset_id, status, end_date::text AS end_date`,
        vals,
      );
      const row = res.rows[0];
      if (!row) throw new AuditHttpError(404, 'Contract not found.');

      await history(client, actorOf(auth, request.ip), [row.asset_id], 'updated', {
        source: 'coverage_contract_updated',
        contractId: row.id,
        status: row.status,
      });

      return { id: row.id, status: row.status, endDate: row.end_date };
    });
  });

  // 6. DELETE /api/compliance/contracts/:contractId
  app.delete('/api/compliance/contracts/:contractId', authGuard, async (request) => {
    const auth = request.auth!;
    ensureCanManage(auth);
    const { contractId } = parse(z.object({ contractId: z.string().uuid() }), request.params);

    return withTenantContext(tenant(auth), async (client) => {
      const res = await client.query<{ id: string; asset_id: string }>(
        `DELETE FROM app.asset_contracts WHERE id = $1 RETURNING id, asset_id`,
        [contractId],
      );
      const row = res.rows[0];
      if (!row) throw new AuditHttpError(404, 'Contract not found.');
      await history(client, actorOf(auth, request.ip), [row.asset_id], 'updated', {
        source: 'coverage_contract_deleted',
        contractId: row.id,
      });
      return { ok: true, id: row.id };
    });
  });

  // 7. POST /api/assets/:id/calibrations
  app.post('/api/assets/:id/calibrations', authGuard, async (request, reply) => {
    const auth = request.auth!;
    ensureCanManage(auth);
    const assetId = idParam(request.params);
    const body = parse(createCalibrationSchema, request.body);

    const created = await withTenantContext(tenant(auth), async (client) => {
      const exists = await client.query(`SELECT 1 FROM app.assets WHERE id = $1`, [assetId]);
      if (!exists.rowCount) throw new AuditHttpError(404, 'Asset not found.');

      const calIso = body.calibratedAt
        ? (body.calibratedAt.length === 10 ? `${body.calibratedAt}T12:00:00Z` : body.calibratedAt)
        : new Date().toISOString();

      const res = await client.query<{
        id: string;
        calibrated_at: string;
        next_due_date: string;
        result: string;
        certificate_number: string;
        calibrated_by: string;
        lab_name: string | null;
        standard_ref: string | null;
        notes: string | null;
      }>(
        `INSERT INTO app.asset_calibrations (
           company_id, asset_id, calibrated_at, next_due_date, result, certificate_number,
           calibrated_by, lab_name, standard_ref, notes, recorded_by
         ) VALUES ($1,$2,$3::timestamptz,$4::date,$5,$6,$7,$8,$9,$10,$11)
         RETURNING id, calibrated_at::text AS calibrated_at, next_due_date::text AS next_due_date,
                   result, certificate_number, calibrated_by, lab_name, standard_ref, notes`,
        [
          auth.companyId,
          assetId,
          calIso,
          body.nextDueDate,
          body.result,
          body.certificateNumber,
          body.calibratedBy,
          body.labName || null,
          body.standardRef,
          body.notes || null,
          auth.userId,
        ],
      );

      await client.query(
        `UPDATE app.assets
            SET last_calibrated_at = $2::timestamptz,
                next_calibration_due = $3::date,
                updated_by = $4
          WHERE id = $1`,
        [assetId, calIso, body.nextDueDate, auth.userId],
      );

      await history(client, actorOf(auth, request.ip), [assetId], 'verified', {
        source: 'calibration_recorded',
        certificateNumber: body.certificateNumber,
        result: body.result,
        nextDueDate: body.nextDueDate,
        labName: body.labName ?? null,
      });

      const r = res.rows[0];
      return {
        id: r.id,
        calibratedAt: r.calibrated_at,
        nextDueDate: r.next_due_date,
        result: r.result,
        certificateNumber: r.certificate_number,
        calibratedBy: r.calibrated_by,
        labName: r.lab_name,
        standardRef: r.standard_ref,
        notes: r.notes,
      };
    });

    return reply.status(201).send(created);
  });

  // 8. GET /api/assets/:id/history-card.pdf — NABH / JCI Equipment History Card PDF
  app.get('/api/assets/:id/history-card.pdf', readGuard, async (request, reply) => {
    const auth = request.auth!;
    const assetId = idParam(request.params);
    const data = await withTenantContext(tenant(auth), async (client) => {
      const today = await todayIso(client);
      const comp = (
        await client.query<{ name: string; base_currency: string; industry_type: string | null; industry_config: Record<string, unknown> | null }>(
          `SELECT name, COALESCE(base_currency, 'USD') AS base_currency, industry_type, industry_config FROM app.companies WHERE id = $1`,
          [auth.companyId],
        )
      ).rows[0];

      const asset = (
        await client.query<{
          id: string;
          asset_code: string;
          name: string;
          serial_number: string | null;
          udi_code: string | null;
          risk_tier: string;
          ownership_mode: string;
          sanitization_status: string;
          status: string;
          condition: string | null;
          calibration_interval_days: number | null;
          last_calibrated_at: string | null;
          next_calibration_due: string | null;
          purchase_date: string | null;
          cost: string | null;
          currency: string | null;
          warranty_end: string | null;
          amc_end: string | null;
          insurance_end: string | null;
          category_name: string | null;
          branch_name: string | null;
          location_name: string | null;
          manufacturer_name: string | null;
          model_name: string | null;
        }>(
          `SELECT a.id, a.asset_code, a.name, a.serial_number, a.udi_code,
                  a.risk_tier, a.ownership_mode, a.sanitization_status, a.status, a.condition,
                  a.calibration_interval_days,
                  a.last_calibrated_at::text AS last_calibrated_at,
                  a.next_calibration_due::text AS next_calibration_due,
                  a.purchase_date::text AS purchase_date,
                  a.cost::text AS cost, a.currency,
                  a.warranty_end::text AS warranty_end, a.amc_end::text AS amc_end, a.insurance_end::text AS insurance_end,
                  c.name AS category_name, b.name AS branch_name, l.name AS location_name,
                  m.name AS manufacturer_name, mo.name AS model_name
             FROM app.assets a
             LEFT JOIN app.categories c ON c.id = a.category_id
             LEFT JOIN app.branches b ON b.id = a.branch_id
             LEFT JOIN app.locations l ON l.id = a.location_id
             LEFT JOIN app.manufacturers m ON m.id = a.manufacturer_id
             LEFT JOIN app.models mo ON mo.id = a.model_id
            WHERE a.id = $1`,
          [assetId],
        )
      ).rows[0];

      if (!asset) throw new AuditHttpError(404, 'Asset not found.');

      const [contracts, calibrations, maintLogs, issues, events] = await Promise.all([
        client.query<{
          contract_type: string;
          contract_number: string | null;
          vendor_name: string;
          start_date: string;
          end_date: string;
          annual_cost: string | null;
          currency: string | null;
          sla_response_hours: number | null;
          sla_uptime_pct: string | null;
          status: string;
        }>(
          `SELECT contract_type, contract_number, vendor_name,
                  start_date::text AS start_date, end_date::text AS end_date,
                  annual_cost::text AS annual_cost, currency, sla_response_hours,
                  sla_uptime_pct::text AS sla_uptime_pct, status
             FROM app.asset_contracts
            WHERE asset_id = $1
            ORDER BY end_date DESC`,
          [assetId],
        ),
        client.query<{
          calibrated_at: string;
          next_due_date: string;
          result: string;
          certificate_number: string;
          calibrated_by: string;
          lab_name: string | null;
          standard_ref: string | null;
        }>(
          `SELECT calibrated_at::text AS calibrated_at, next_due_date::text AS next_due_date,
                  result, certificate_number, calibrated_by, lab_name, standard_ref
             FROM app.asset_calibrations
            WHERE asset_id = $1
            ORDER BY calibrated_at DESC`,
          [assetId],
        ),
        client.query<{
          kind: string;
          performed_on: string;
          what_was_done: string | null;
          cost: string | null;
          currency: string | null;
        }>(
          `SELECT kind::text AS kind, performed_on::text AS performed_on,
                  what_was_done, cost::text AS cost, currency
             FROM app.maintenance_logs
            WHERE asset_id = $1
            ORDER BY performed_on DESC
            LIMIT 10`,
          [assetId],
        ),
        client.query<{
          issue_code: string;
          type: string;
          status: string;
          note: string | null;
          created_at: string;
        }>(
          `SELECT issue_code, type::text AS type, status::text AS status, note, created_at::text AS created_at
             FROM app.asset_issues
            WHERE asset_id = $1
            ORDER BY created_at DESC
            LIMIT 10`,
          [assetId],
        ),
        client.query<{
          event_type: string;
          occurred_at: string;
          actor: string | null;
        }>(
          `SELECT h.event_type::text AS event_type, h.occurred_at::text AS occurred_at, u.full_name AS actor
             FROM app.asset_history h
             LEFT JOIN app.users u ON u.id = h.actor_user_id
            WHERE h.asset_id = $1
            ORDER BY h.occurred_at DESC
            LIMIT 10`,
          [assetId],
        ),
      ]);

      return {
        today,
        companyName: comp?.name ?? auth.companyName,
        industryType: comp?.industry_type ?? 'general',
        industryConfig: comp?.industry_config ?? {},
        currency: asset.currency ?? comp?.base_currency ?? 'USD',
        asset,
        contracts: contracts.rows,
        calibrations: calibrations.rows,
        maintLogs: maintLogs.rows,
        issues: issues.rows,
        events: events.rows,
      };
    });

    const a = data.asset;
    const today = data.today;
    const cfg = (data.industryConfig ?? {}) as {
      colour?: string;
      terminology?: {
        pdfTitle?: string;
        idLabel?: string;
        readinessLabel?: string;
        complianceTabLabel?: string;
        standardRef?: string;
        signoffLeft?: string;
        signoffRight?: string;
        riskLabels?: Record<string, string>;
        readinessLabels?: Record<string, string>;
      };
    };
    const term = cfg.terminology ?? {};
    const accent = typeof cfg.colour === 'string' && /^#[0-9A-Fa-f]{6}$/.test(cfg.colour) ? cfg.colour : '#006A71';
    const riskMap = { ...RISK_LABELS, ...(term.riskLabels ?? {}) };
    const sanitMap = { ...SANITIZATION_LABELS, ...(term.readinessLabels ?? {}) };
    const pdfTitle = term.pdfTitle || 'Equipment History & Compliance Card';
    const { status: calStatus, daysToDue } = calibrationStatusOf(isoDateOrNull(a.next_calibration_due), today);
    const doc = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true });
    const left = 36;
    const width = doc.page.width - 72;

    const ensureSpace = (needed: number) => {
      if (doc.y + needed > doc.page.height - 56) {
        doc.addPage();
      }
    };

    const drawSectionHeading = (title: string) => {
      ensureSpace(34);
      doc.moveDown(0.5);
      const y = doc.y;
      doc.rect(left, y, width, 20).fill('#EEF5F5');
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5).text(title.toUpperCase(), left + 8, y + 5, { width: width - 16 });
      doc.y = y + 25;
    };

    // Header banner
    doc.rect(0, 0, doc.page.width, 68).fill(accent);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(15).text(data.companyName, left, 16, { width: width - 150 });
    doc.font('Helvetica').fontSize(9.5).fillColor('#F8FAFC').text(`ASSET LITE · ${pdfTitle}`, left, 38, { width: width - 150 });
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#FFFFFF').text(a.asset_code, left + width - 140, 18, { width: 140, align: 'right' });
    doc.font('Helvetica').fontSize(8).fillColor('#E2E8F0').text(`Generated: ${fmtDate(today)}`, left + width - 140, 38, { width: 140, align: 'right' });

    doc.y = 82;

    // Calibration Status Banner
    let bannerBg = '#DCFCE7';
    let bannerFg = '#166534';
    let bannerTitle = 'VERIFICATION VALID — CLEARED FOR USE';
    let bannerSub = a.next_calibration_due ? `Next due: ${fmtDate(a.next_calibration_due)} (${daysToDue ?? 0} days remaining)` : 'No overdue calibration or inspection recorded.';

    if (calStatus === 'overdue') {
      bannerBg = '#FEE2E2';
      bannerFg = '#991B1B';
      bannerTitle = 'OVERDUE — DO NOT USE (LOCKOUT ACTIVE)';
      bannerSub = `Inspection / calibration expired on ${fmtDate(a.next_calibration_due)} (${Math.abs(daysToDue ?? 0)} days overdue). Remove from service until re-certified.`;
    } else if (calStatus === 'due_soon') {
      bannerBg = '#FEF3C7';
      bannerFg = '#92400E';
      bannerTitle = 'CALIBRATION / CHECK DUE SOON';
      bannerSub = `Scheduled check due on ${fmtDate(a.next_calibration_due)} (${daysToDue ?? 0} days remaining).`;
    } else if (calStatus === 'not_required') {
      bannerBg = '#F1F5F9';
      bannerFg = '#334155';
      bannerTitle = 'INSPECTION SCHEDULE NOT SET';
      bannerSub = `Set an interval or next due date on the ${term.complianceTabLabel || 'Coverage & Compliance'} tab.`;
    }

    doc.roundedRect(left, doc.y, width, 40, 4).fill(bannerBg);
    doc.fillColor(bannerFg).font('Helvetica-Bold').fontSize(10.5).text(bannerTitle, left + 12, doc.y + 8, { width: width - 24 });
    doc.fillColor(bannerFg).font('Helvetica').fontSize(8.5).text(bannerSub, left + 12, doc.y + 23, { width: width - 24 });
    doc.y += 50;

    // Section 1: Equipment Identification
    drawSectionHeading('1. Asset Identification & Classification');
    const idPairs: Array<[string, string, string, string]> = [
      ['Asset Code', a.asset_code, 'Asset Name', a.name],
      ['Serial Number', a.serial_number ?? '—', term.idLabel || 'UDI / Tag ID', a.udi_code ?? '—'],
      ['Category', a.category_name ?? '—', 'Make / Model', [a.manufacturer_name, a.model_name].filter(Boolean).join(' · ') || '—'],
      ['Branch / Site', a.branch_name ?? '—', 'Location', a.location_name ?? '—'],
      ['Risk Tier', labelFor(riskMap, a.risk_tier), 'Ownership Mode', labelFor(OWNERSHIP_LABELS, a.ownership_mode)],
      [term.readinessLabel || 'Readiness State', labelFor(sanitMap, a.sanitization_status), 'Status / Condition', `${labelFor({}, a.status)} / ${labelFor({}, a.condition)}`],
      ['Purchase Date', fmtDate(a.purchase_date), 'Acquisition Cost', fmtMoney(a.cost, data.currency)],
      ['Last Verified / Cal.', fmtDate(a.last_calibrated_at), 'Next Due Date', fmtDate(a.next_calibration_due)],
    ];

    const colW = width / 2;
    for (const [k1, v1, k2, v2] of idPairs) {
      ensureSpace(18);
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#475569').text(k1, left + 6, y, { width: 88 });
      doc.font('Helvetica').fontSize(8.5).fillColor('#0F172A').text(v1, left + 96, y, { width: colW - 102, ellipsis: true, lineBreak: false });
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#475569').text(k2, left + colW + 6, y, { width: 92 });
      doc.font('Helvetica').fontSize(8.5).fillColor('#0F172A').text(v2, left + colW + 100, y, { width: colW - 106, ellipsis: true, lineBreak: false });
      doc.moveTo(left, y + 14).lineTo(left + width, y + 14).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
      doc.y = y + 17;
    }

    // Section 2: Coverage Contracts
    drawSectionHeading(`2. Coverage Contracts — Warranty, AMC, CMC & Lease (${data.contracts.length})`);
    if (data.contracts.length === 0) {
      doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#64748B').text('No coverage contracts recorded.', left + 6, doc.y);
      doc.moveDown(0.8);
    } else {
      const cols = [56, 86, 118, 96, 72, 95];
      const headers = ['Type', 'Contract #', 'Vendor', 'Valid Period', 'Annual Cost', 'SLA / Status'];
      let x = left;
      const hy = doc.y;
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#334155');
      headers.forEach((h, i) => { doc.text(h, x + 3, hy, { width: cols[i] - 6 }); x += cols[i]; });
      doc.y = hy + 13;
      for (const ct of data.contracts) {
        ensureSpace(16);
        x = left;
        const ry = doc.y;
        const slaText = [
          ct.sla_response_hours ? `${ct.sla_response_hours}h` : null,
          ct.sla_uptime_pct ? `${Number(ct.sla_uptime_pct).toFixed(1)}%` : null,
          labelFor({}, ct.status),
        ].filter(Boolean).join(' · ');
        const vals = [
          labelFor(CONTRACT_LABELS, ct.contract_type),
          ct.contract_number ?? '—',
          ct.vendor_name,
          `${fmtDate(ct.start_date)} – ${fmtDate(ct.end_date)}`,
          fmtMoney(ct.annual_cost, ct.currency ?? data.currency),
          slaText,
        ];
        doc.font('Helvetica').fontSize(7.5).fillColor('#0F172A');
        vals.forEach((val, i) => { doc.text(val, x + 3, ry, { width: cols[i] - 6, ellipsis: true, lineBreak: false }); x += cols[i]; });
        doc.moveTo(left, ry + 12).lineTo(left + width, ry + 12).strokeColor('#E2E8F0').lineWidth(0.4).stroke();
        doc.y = ry + 15;
      }
    }

    // Section 3: Calibration History
    drawSectionHeading(`3. Calibration Certificate History (${data.calibrations.length})`);
    if (data.calibrations.length === 0) {
      doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#64748B').text('No calibration certificates recorded yet.', left + 6, doc.y);
      doc.moveDown(0.8);
    } else {
      const cols = [66, 66, 86, 128, 108, 69];
      const headers = ['Calibrated On', 'Next Due', 'Certificate #', 'Lab / Engineer', 'Standard', 'Result'];
      let x = left;
      const hy = doc.y;
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#334155');
      headers.forEach((h, i) => { doc.text(h, x + 3, hy, { width: cols[i] - 6 }); x += cols[i]; });
      doc.y = hy + 13;
      for (const cal of data.calibrations) {
        ensureSpace(16);
        x = left;
        const ry = doc.y;
        const vals = [
          fmtDate(cal.calibrated_at),
          fmtDate(cal.next_due_date),
          cal.certificate_number,
          [cal.lab_name, cal.calibrated_by].filter(Boolean).join(' · '),
          cal.standard_ref ?? 'NABH / ISO 17025',
          cal.result.toUpperCase(),
        ];
        doc.font('Helvetica').fontSize(7.5).fillColor('#0F172A');
        vals.forEach((val, i) => {
          if (i === 5) {
            doc.font('Helvetica-Bold').fillColor(cal.result === 'pass' ? '#166534' : cal.result === 'fail' ? '#991B1B' : '#92400E');
          } else {
            doc.font('Helvetica').fillColor('#0F172A');
          }
          doc.text(val, x + 3, ry, { width: cols[i] - 6, ellipsis: true, lineBreak: false });
          x += cols[i];
        });
        doc.moveTo(left, ry + 12).lineTo(left + width, ry + 12).strokeColor('#E2E8F0').lineWidth(0.4).stroke();
        doc.y = ry + 15;
      }
    }

    // Section 4: Maintenance & Breakdown Issues
    drawSectionHeading(`4. Maintenance Logs & Breakdown Issues (${data.maintLogs.length} / ${data.issues.length})`);
    if (data.maintLogs.length === 0 && data.issues.length === 0) {
      doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#64748B').text('No maintenance logs or breakdown issues recorded.', left + 6, doc.y);
      doc.moveDown(0.8);
    } else {
      for (const m of data.maintLogs) {
        ensureSpace(14);
        const ry = doc.y;
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#0F766E').text(`[MAINT · ${fmtDate(m.performed_on)}]`, left + 6, ry, { width: 118 });
        doc.font('Helvetica').fontSize(7.5).fillColor('#0F172A').text(`${labelFor({}, m.kind)} — ${m.what_was_done ?? 'Completed'} (${fmtMoney(m.cost, m.currency ?? data.currency)})`, left + 126, ry, { width: width - 132, ellipsis: true, lineBreak: false });
        doc.y = ry + 13;
      }
      for (const iss of data.issues) {
        ensureSpace(14);
        const ry = doc.y;
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#B45309').text(`[ISSUE · ${iss.issue_code}]`, left + 6, ry, { width: 118 });
        doc.font('Helvetica').fontSize(7.5).fillColor('#0F172A').text(`${fmtDate(iss.created_at)} · ${labelFor({}, iss.type)} (${labelFor({}, iss.status)}) — ${iss.note ?? '—'}`, left + 126, ry, { width: width - 132, ellipsis: true, lineBreak: false });
        doc.y = ry + 13;
      }
    }

    // Section 5: Recent Verification & Custody Events
    drawSectionHeading(`5. Recent Verification & Audit Events (${data.events.length})`);
    if (data.events.length === 0) {
      doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#64748B').text('No activity history recorded.', left + 6, doc.y);
    } else {
      for (const ev of data.events) {
        ensureSpace(13);
        const ry = doc.y;
        doc.font('Helvetica').fontSize(7.5).fillColor('#334155').text(fmtDate(ev.occurred_at), left + 6, ry, { width: 72 });
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#0F172A').text(labelFor({}, ev.event_type), left + 82, ry, { width: 170, ellipsis: true, lineBreak: false });
        doc.font('Helvetica').fontSize(7.5).fillColor('#475569').text(ev.actor ?? 'System', left + 260, ry, { width: width - 266, ellipsis: true, lineBreak: false });
        doc.y = ry + 12;
      }
    }

    // Signature block
    ensureSpace(78);
    doc.moveDown(1.5);
    const sy = doc.y + 8;
    const sigW = (width - 40) / 2;
    doc.moveTo(left, sy + 28).lineTo(left + sigW, sy + 28).strokeColor('#94A3B8').lineWidth(0.8).stroke();
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#0F172A').text(term.signoffLeft || 'Engineer / Custodian Signature', left, sy + 33, { width: sigW });
    doc.font('Helvetica').fontSize(7.5).fillColor('#64748B').text('Name / Employee ID / Date', left, sy + 44, { width: sigW });

    doc.moveTo(left + sigW + 40, sy + 28).lineTo(left + width, sy + 28).strokeColor('#94A3B8').lineWidth(0.8).stroke();
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#0F172A').text(term.signoffRight || 'Quality / Compliance Officer Signature', left + sigW + 40, sy + 33, { width: sigW });
    doc.font('Helvetica').fontSize(7.5).fillColor('#64748B').text('Name / Designation / Date', left + sigW + 40, sy + 44, { width: sigW });

    const buffer = await pdfToBuffer(doc);
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `attachment; filename="Equipment-History-${a.asset_code.replace(/[^A-Za-z0-9._-]/g, '_')}.pdf"`);
    return reply.send(buffer);
  });
}
