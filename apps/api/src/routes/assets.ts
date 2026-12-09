import { memo } from '../lib/memo.js';
import { emitEvent } from '../lib/webhooks.js';
import { takeNumber } from '../lib/numbering.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { toCsvRow } from '../lib/csv.js';
import { ageSql, parseAgeKey } from '../lib/missing-engine.js';
import { assertNotLocked, managedStatusError } from '../lib/operations-engine.js';
import { findMoveFreeze } from '../lib/audit-engine.js';
import {
  ADEEB_DARK,
  ADEEB_FOOTER_BRAND,
  ADEEB_PRIMARY,
  ADEEB_SUBTITLE_ON_DARK,
  ADEEB_TINT,
  ADEEB_TINT_SOFT,
  applyCompanyPdfTemplate,
  loadCompanyPdfBranding,
  resolveBrandingAsset,
} from '../lib/pdf-template.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';

const EXPORT_DIR = path.resolve(process.cwd(), '.exports');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

const VALID_STATUSES = [
  'in_use',
  'in_store',
  'checked_out',
  'in_transit',
  'under_repair',
  'missing',
  'disposed',
] as const;

const createAssetSchema = z.object({
  assetCode: z.string().trim().max(64).optional().or(z.literal('')),
  name: z.string().trim().min(1, 'Asset name is required').max(200),
  description: z.string().trim().max(2000).optional().nullable(),
  categoryId: z.string().uuid('Select a category'),
  subCategoryId: z.string().uuid().optional().nullable().or(z.literal('')),
  manufacturerId: z.string().uuid().optional().nullable().or(z.literal('')),
  modelId: z.string().uuid().optional().nullable().or(z.literal('')),
  serialNumber: z.string().trim().max(120).optional().nullable().or(z.literal('')),
  branchId: z.string().uuid('Select a branch'),
  locationId: z.string().uuid('Select a location'),
  custodianEmployeeId: z.string().uuid().optional().nullable().or(z.literal('')),
  status: z.enum(VALID_STATUSES).optional().default('in_use'),
  condition: z.string().trim().max(60).optional().nullable().or(z.literal('')),
  vendorId: z.string().uuid().optional().nullable().or(z.literal('')),
  poNumber: z.string().trim().max(80).optional().nullable().or(z.literal('')),
  invoiceNumber: z.string().trim().max(80).optional().nullable().or(z.literal('')),
  purchaseDate: z.string().trim().optional().nullable().or(z.literal('')),
  inServiceDate: z.string().trim().optional().nullable().or(z.literal('')),
  cost: z.union([z.number(), z.string()]).optional().nullable(),
  currency: z.string().trim().length(3).optional(),
  glAccountId: z.string().uuid().optional().nullable().or(z.literal('')),
  costCentreId: z.string().uuid().optional().nullable().or(z.literal('')),
  depreciationMethod: z
    .enum(['straight_line', 'declining_balance', 'none'])
    .optional()
    .nullable(),
  usefulLifeMonths: z.union([z.number().int().positive(), z.string()]).optional().nullable(),
  salvageValue: z.union([z.number(), z.string()]).optional().nullable(),
  warrantyStart: z.string().trim().optional().nullable().or(z.literal('')),
  warrantyEnd: z.string().trim().optional().nullable().or(z.literal('')),
  amcEnd: z.string().trim().optional().nullable().or(z.literal('')),
  custom: z.record(z.unknown()).optional(),
  quantity: z.number().int().min(1).max(50).optional().default(1),
});

const updateAssetSchema = createAssetSchema.omit({ quantity: true }).partial().extend({
  version: z.number().int().positive().optional(),
});

const softDeleteSchema = z.object({
  reason: z.string().trim().min(1, 'Provide a reason for deleting').max(500),
});

const bulkIdsSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(200),
  reason: z.string().trim().max(500).optional(),
});

const bulkUpdateSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(200),
  custodianEmployeeId: z.string().uuid().nullable().optional(),
  locationId: z.string().uuid().optional(),
  status: z.enum(VALID_STATUSES).optional(),
  condition: z.string().trim().max(60).optional(),
});

const exportAssetsSchema = z.object({
  format: z.enum(['csv', 'pdf']).optional().default('csv'),
  branch: z.string().optional().default('all'),
  categoryId: z.string().optional(),
  subCategoryId: z.string().optional(),
  categoryIds: z.union([z.string(), z.array(z.string().uuid())]).optional(),
  glAccountId: z.string().optional(),
  warrantyDue: z.union([z.string(), z.number()]).optional(),
  missingAge: z.string().optional(),
  locationId: z.string().optional(),
  departmentId: z.string().optional(),
  manufacturerId: z.string().optional(),
  vendorId: z.string().optional(),
  status: z.string().optional(),
  tagState: z.string().optional(),
  view: z.enum(['all', 'untagged', 'missing', 'checked-out', 'deleted']).optional().default('all'),
  q: z.string().optional(),
  ids: z.array(z.string().uuid()).optional(),
});

function cleanOptionalUuid(val: string | null | undefined): string | null {
  if (!val || val.trim() === '') return null;
  return val.trim();
}

function cleanOptionalText(val: string | null | undefined): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  return trimmed === '' ? null : trimmed;
}

function cleanOptionalNumber(val: number | string | null | undefined): number | null {
  if (val === undefined || val === null || val === '') return null;
  const num = typeof val === 'number' ? val : Number(String(val).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(num) ? num : null;
}

function cleanOptionalDate(val: string | null | undefined): string | null {
  if (!val || val.trim() === '') return null;
  const trimmed = val.trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d) {
    throw Object.assign(new Error(`Invalid calendar date: ${val}`), { statusCode: 400 });
  }
  return trimmed;
}

function stripInternalCustom(obj: Record<string, unknown> | undefined | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!obj) return out;
  for (const [k, v] of Object.entries(obj)) {
    if (!k.startsWith('_')) out[k] = v;
  }
  return out;
}

async function assetCodeExistsCompanyWide(client: PoolClient, code: string): Promise<boolean> {
  const prev = (await client.query<{ v: string }>(`SELECT current_setting('app.scope_all', true) AS v`)).rows[0]?.v ?? 'false';
  await client.query(`SELECT set_config('app.scope_all', 'true', true)`);
  try {
    const res = await client.query(`SELECT 1 FROM app.assets WHERE asset_code = $1 LIMIT 1`, [code]);
    return (res.rowCount ?? 0) > 0;
  } finally {
    await client.query(`SELECT set_config('app.scope_all', $1, true)`, [prev]);
  }
}

async function generateNextAssetCode(client: PoolClient, branchId: string): Promise<string> {
  // A code someone typed in by hand may already hold the next number, so skip to a free one
  for (let i = 0; i < 50; i++) {
    const code = await takeNumber(client, 'asset', 'AST-', branchId);
    if (!(await assetCodeExistsCompanyWide(client, code))) return code;
  }
  throw new Error('Could not find a free asset ID. Check the numbering rule in Settings.');
}

function formatStatusLabel(status: string): string {
  const map: Record<string, string> = {
    in_use: 'In use',
    in_store: 'In store',
    checked_out: 'Checked out',
    in_transit: 'In transit',
    under_repair: 'Under maintenance',
    missing: 'Missing',
    disposed: 'Disposed',
    reverted: 'Reverted',
  };
  return map[status] ?? status;
}

function formatTagStateLabel(tagState: string): string {
  const map: Record<string, string> = {
    verified: 'Verified',
    tagged: 'Tagged',
    printed: 'Tag printed',
    not_tagged: 'Not tagged',
    voided: 'Voided',
  };
  return map[tagState] ?? tagState;
}

interface TimelineFieldChange {
  field: string;
  label: string;
  from: string | null;
  to: string | null;
  financial?: boolean;
}

interface TimelineDetailItem {
  label: string;
  value: string;
}

interface AssetTimelineEvent {
  id: string;
  category:
    | 'added'
    | 'edited'
    | 'tagged'
    | 'verified'
    | 'audited_found'
    | 'audited_missing'
    | 'audited_misplaced'
    | 'printed'
    | 'checkout'
    | 'transfer'
    | 'maintenance'
    | 'disposal'
    | 'deleted'
    | 'recovered';
  badge: string;
  summary: string;
  actor: string;
  source?: string;
  occurredAt: string;
  changes?: TimelineFieldChange[];
  details?: TimelineDetailItem[];
}

interface AssetDiffSnapshot {
  name: string;
  description: string | null;
  category: string;
  subCategory: string | null;
  manufacturer: string | null;
  model: string | null;
  serialNumber: string | null;
  branch: string;
  location: string;
  custodian: string | null;
  status: string;
  condition: string | null;
  vendor: string | null;
  poNumber: string | null;
  invoiceNumber: string | null;
  purchaseDate: string | null;
  cost: string | null;
  glAccount: string | null;
  costCentre: string | null;
  depreciationMethod: string | null;
  usefulLifeMonths: string | null;
  salvageValue: string | null;
  warrantyStart: string | null;
  warrantyEnd: string | null;
  amcEnd: string | null;
}

const DIFF_FIELD_DEFS: Array<{
  key: keyof AssetDiffSnapshot;
  label: string;
  financial?: boolean;
}> = [
  { key: 'name', label: 'Asset name' },
  { key: 'category', label: 'Category' },
  { key: 'subCategory', label: 'Sub-category' },
  { key: 'manufacturer', label: 'Manufacturer' },
  { key: 'model', label: 'Model' },
  { key: 'serialNumber', label: 'Serial number' },
  { key: 'branch', label: 'Branch' },
  { key: 'location', label: 'Location' },
  { key: 'custodian', label: 'Custodian' },
  { key: 'status', label: 'Status' },
  { key: 'condition', label: 'Condition' },
  { key: 'description', label: 'Description' },
  { key: 'vendor', label: 'Vendor' },
  { key: 'poNumber', label: 'PO number' },
  { key: 'invoiceNumber', label: 'Invoice number' },
  { key: 'purchaseDate', label: 'Purchase date' },
  { key: 'cost', label: 'Purchase cost', financial: true },
  { key: 'glAccount', label: 'GL account', financial: true },
  { key: 'costCentre', label: 'Cost centre' },
  { key: 'depreciationMethod', label: 'Depreciation method', financial: true },
  { key: 'usefulLifeMonths', label: 'Useful life (months)', financial: true },
  { key: 'salvageValue', label: 'Salvage value', financial: true },
  { key: 'warrantyStart', label: 'Warranty start' },
  { key: 'warrantyEnd', label: 'Warranty end' },
  { key: 'amcEnd', label: 'AMC end' },
];

async function loadAssetDiffSnapshot(
  client: PoolClient,
  assetId: string,
): Promise<AssetDiffSnapshot | null> {
  const res = await client.query<{
    name: string;
    description: string | null;
    category_name: string;
    sub_category_name: string | null;
    manufacturer_name: string | null;
    model_name: string | null;
    serial_number: string | null;
    branch_name: string;
    location_name: string;
    location_code: string;
    custodian_name: string | null;
    status: string;
    condition: string | null;
    vendor_name: string | null;
    po_number: string | null;
    invoice_number: string | null;
    purchase_date: string | null;
    cost: string | null;
    currency: string | null;
    gl_code: string | null;
    gl_name: string | null;
    cc_code: string | null;
    cc_name: string | null;
    depreciation_method: string | null;
    useful_life_months: number | null;
    salvage_value: string | null;
    warranty_start: string | null;
    warranty_end: string | null;
    amc_end: string | null;
  }>(
    `SELECT
       a.name, a.description,
       c.name AS category_name, sc.name AS sub_category_name,
       mfg.name AS manufacturer_name, mdl.name AS model_name,
       a.serial_number,
       b.name AS branch_name, l.name AS location_name, l.code AS location_code,
       e.full_name AS custodian_name,
       a.status, a.condition, v.name AS vendor_name,
       a.po_number, a.invoice_number, a.purchase_date::text,
       a.cost::text, a.currency,
       gl.code AS gl_code, gl.name AS gl_name,
       cc.code AS cc_code, cc.name AS cc_name,
       a.depreciation_method::text, a.useful_life_months, a.salvage_value::text,
       a.warranty_start::text, a.warranty_end::text, a.amc_end::text
     FROM app.assets a
     JOIN app.branches b ON b.id = a.branch_id
     JOIN app.locations l ON l.id = a.location_id
     JOIN app.categories c ON c.id = a.category_id
     LEFT JOIN app.sub_categories sc ON sc.id = a.sub_category_id
     LEFT JOIN app.manufacturers mfg ON mfg.id = a.manufacturer_id
     LEFT JOIN app.models mdl ON mdl.id = a.model_id
     LEFT JOIN app.vendors v ON v.id = a.vendor_id
     LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
     LEFT JOIN app.gl_accounts gl ON gl.id = a.gl_account_id
     LEFT JOIN app.cost_centres cc ON cc.id = a.cost_centre_id
     WHERE a.id = $1`,
    [assetId],
  );
  const r = res.rows[0];
  if (!r) return null;
  const cur = r.currency ?? 'AED';
  return {
    name: r.name,
    description: r.description,
    category: r.category_name,
    subCategory: r.sub_category_name,
    manufacturer: r.manufacturer_name,
    model: r.model_name,
    serialNumber: r.serial_number,
    branch: r.branch_name,
    location: `${r.location_name} (${r.location_code})`,
    custodian: r.custodian_name,
    status: formatStatusLabel(r.status),
    condition: r.condition,
    vendor: r.vendor_name,
    poNumber: r.po_number,
    invoiceNumber: r.invoice_number,
    purchaseDate: r.purchase_date,
    cost:
      r.cost !== null
        ? `${cur} ${Number(r.cost).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : null,
    glAccount: r.gl_code ? `${r.gl_code} · ${r.gl_name}` : null,
    costCentre: r.cc_code ? `${r.cc_code} · ${r.cc_name}` : null,
    depreciationMethod: r.depreciation_method,
    usefulLifeMonths: r.useful_life_months !== null ? String(r.useful_life_months) : null,
    salvageValue:
      r.salvage_value !== null
        ? `${cur} ${Number(r.salvage_value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : null,
    warrantyStart: r.warranty_start,
    warrantyEnd: r.warranty_end,
    amcEnd: r.amc_end,
  };
}

function computeAssetFieldDiffs(
  before: AssetDiffSnapshot,
  after: AssetDiffSnapshot,
): TimelineFieldChange[] {
  const diffs: TimelineFieldChange[] = [];
  for (const def of DIFF_FIELD_DEFS) {
    const prev = before[def.key] ?? null;
    const next = after[def.key] ?? null;
    if (prev !== next) {
      diffs.push({
        field: def.key,
        label: def.label,
        from: prev,
        to: next,
        ...(def.financial ? { financial: true } : {}),
      });
    }
  }
  return diffs;
}

export interface FilterClauseResult {
  whereSql: string;
  params: unknown[];
}

const VALID_TAG_STATES = new Set(['verified', 'tagged', 'printed', 'not_tagged', 'voided']);

function parseUuidList(raw: string | string[] | undefined): string[] {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : raw.split(',');
  return Array.from(
    new Set(arr.map((s) => s.trim()).filter((s) => isUuid(s))),
  );
}

export function buildAssetFilters(
  query: {
    view?: string;
    branch?: string;
    categoryId?: string;
    categoryIds?: string | string[];
    glAccountId?: string;
    warrantyDue?: string | number;
    missingAge?: string;
    subCategoryId?: string;
    locationId?: string;
    departmentId?: string;
    manufacturerId?: string;
    vendorId?: string;
    status?: string;
    tagState?: string;
    q?: string;
    ids?: string[];
  },
  allowedBranchIds: string[] | null,
): FilterClauseResult {
  const clauses: string[] = [];
  const params: unknown[] = [];
  const push = (val: unknown) => {
    params.push(val);
    return `$${params.length}`;
  };

  if (query.view === 'deleted') {
    clauses.push(`a.is_active = false AND a.status <> 'reverted'`);
  } else {
    clauses.push(`a.is_active = true`);
    // Disposed assets stay on record but are not part of the register's lists and totals.
    // Searching, picking by id or filtering on the status still finds them in the main view.
    if (query.status !== 'disposed' && (query.view !== 'all' || (!query.q?.trim() && !query.ids?.length))) {
      clauses.push(`a.status <> 'disposed'`);
    }
    if (query.view === 'untagged') {
      clauses.push(`a.tag_state NOT IN ('tagged', 'verified')`);
    } else if (query.view === 'missing') {
      clauses.push(`a.status = 'missing'`);
    } else if (query.view === 'checked-out') {
      clauses.push(`a.status = 'checked_out'`);
    }
  }

  if (allowedBranchIds !== null) {
    clauses.push(`a.branch_id = ANY(${push(allowedBranchIds)}::uuid[])`);
  }

  if (query.branch && query.branch !== 'all' && isUuid(query.branch)) {
    clauses.push(`a.branch_id = ${push(query.branch)}::uuid`);
  }
  if (query.categoryId && isUuid(query.categoryId)) {
    clauses.push(`a.category_id = ${push(query.categoryId)}::uuid`);
  } else {
    const catIds = parseUuidList(query.categoryIds);
    if (catIds.length > 0) {
      clauses.push(`a.category_id = ANY(${push(catIds)}::uuid[])`);
    }
  }
  if (query.glAccountId && isUuid(query.glAccountId)) {
    clauses.push(`a.gl_account_id = ${push(query.glAccountId)}::uuid`);
  }
  if (query.warrantyDue !== undefined && query.warrantyDue !== '') {
    const days = Number(query.warrantyDue);
    if (Number.isInteger(days) && days > 0 && days <= 3650) {
      clauses.push(`a.warranty_end BETWEEN current_date AND current_date + ${push(days)}::int`);
    }
  }
  const ageBucket = query.missingAge ? parseAgeKey(query.missingAge) : null;
  if (ageBucket) {
    clauses.push(
      `EXISTS (SELECT 1 FROM app.missing_cases mc WHERE mc.asset_id = a.id AND mc.status IN ('missing', 'watching', 'write_off_requested') AND ${ageSql('mc.missing_since', ageBucket)})`,
    );
  }
  if (query.subCategoryId && isUuid(query.subCategoryId)) {
    clauses.push(`a.sub_category_id = ${push(query.subCategoryId)}::uuid`);
  }
  if (query.locationId && isUuid(query.locationId)) {
    clauses.push(`a.location_id = ${push(query.locationId)}::uuid`);
  }
  if (query.departmentId && isUuid(query.departmentId)) {
    const dp = push(query.departmentId);
    clauses.push(
      `(a.location_id = ${dp}::uuid OR a.location_path <@ (SELECT path FROM app.locations WHERE id = ${dp}::uuid))`,
    );
  }
  if (query.manufacturerId && isUuid(query.manufacturerId)) {
    clauses.push(`a.manufacturer_id = ${push(query.manufacturerId)}::uuid`);
  }
  if (query.vendorId && isUuid(query.vendorId)) {
    clauses.push(`a.vendor_id = ${push(query.vendorId)}::uuid`);
  }
  if (query.status && query.status !== 'all') {
    clauses.push(`a.status = ${push(query.status)}`);
  }
  if (query.tagState && query.tagState !== 'all') {
    const states = Array.from(
      new Set(
        query.tagState
          .split(',')
          .map((s) => s.trim())
          .filter((s) => VALID_TAG_STATES.has(s)),
      ),
    );
    if (states.length === 1) {
      clauses.push(`a.tag_state = ${push(states[0])}::app.tag_state`);
    } else if (states.length > 1) {
      clauses.push(`a.tag_state = ANY(${push(states)}::app.tag_state[])`);
    }
  }
  if (query.ids && query.ids.length > 0) {
    clauses.push(`a.id = ANY(${push(query.ids)}::uuid[])`);
  }
  if (query.q && query.q.trim() !== '') {
    // Typed % and _ are searched for as themselves; the printed barcode is searched too, as the top bar does
    const pattern = `%${query.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const p = push(pattern);
    clauses.push(
      `(a.asset_code ILIKE ${p} OR a.name ILIKE ${p} OR a.serial_number ILIKE ${p} OR a.current_epc ILIKE ${p} OR a.barcode_value ILIKE ${p})`,
    );
  }

  return {
    whereSql: clauses.length > 0 ? clauses.join(' AND ') : 'true',
    params,
  };
}

async function generateAssetsRegisterPdf(
  rows: Array<{
    assetCode: string;
    name: string;
    categoryName: string;
    branchName: string;
    locationName: string;
    statusLabel: string;
    tagStateLabel: string;
    serialNumber: string | null;
    cost: number | null;
    currency: string | null;
  }>,
  meta: {
    companyName: string;
    generatedBy: string;
    scopeLabel: string;
    totalCount: number;
    includeFinancial: boolean;
    primaryColour?: string;
    baseCurrency?: string;
    hasTemplate?: boolean;
  },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const PAGE_W = 841.89;
    const PAGE_H = 595.28;
    const accent = meta.primaryColour || ADEEB_PRIMARY;
    const logoWhitePath = !meta.hasTemplate ? resolveBrandingAsset('adeeb-mark-white.png') : null;
    const topStart = meta.hasTemplate ? 88 : 66;
    const doc = new PDFDocument({
      size: [PAGE_W, PAGE_H],
      margin: 28,
      bufferPages: true,
      info: {
        Title: `RFIDAMS Asset Register - ${meta.scopeLabel}`,
        Author: meta.generatedBy,
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const drawBanner = () => {
      if (meta.hasTemplate) {
        doc.save();
        doc.fillColor(ADEEB_DARK).font('Helvetica-Bold').fontSize(12).text('Asset Register Export', 28, 56, { lineBreak: false });
        doc.fillColor('#3E5C5E').font('Helvetica').fontSize(8.5).text(
          `${meta.companyName} | Scope: ${meta.scopeLabel} | Showing ${rows.length.toLocaleString('en-US')} of ${meta.totalCount.toLocaleString('en-US')} matching assets`,
          28,
          72,
          { lineBreak: false },
        );
        doc.restore();
        return;
      }
      doc.save();
      doc.rect(0, 0, PAGE_W, 52).fill(ADEEB_DARK);
      doc.rect(0, 52, PAGE_W, 3).fill(accent);
      let textX = 28;
      if (logoWhitePath) {
        doc.image(logoWhitePath, 28, 9, { fit: [34, 34] });
        textX = 70;
      }
      doc
        .fillColor('#FFFFFF')
        .font('Helvetica-Bold')
        .fontSize(13)
        .text('RFID Asset Management - Asset Register Export', textX, 12, { width: PAGE_W - textX - 28, lineBreak: false });
      doc
        .fillColor(ADEEB_SUBTITLE_ON_DARK)
        .font('Helvetica')
        .fontSize(8.5)
        .text(
          `${meta.companyName} | Scope: ${meta.scopeLabel} | Showing ${rows.length.toLocaleString('en-US')} of ${meta.totalCount.toLocaleString('en-US')} matching assets`,
          textX,
          31,
          { width: PAGE_W - textX - 28, ellipsis: true, lineBreak: false },
        );
      doc.restore();
    };

    const drawTableHeader = (y: number) => {
      doc.save();
      doc.rect(28, y, PAGE_W - 56, 20).fill(ADEEB_TINT);
      doc.fillColor(ADEEB_DARK).font('Helvetica-Bold').fontSize(8);
      doc.text('Asset Code', 34, y + 6, { width: 78, lineBreak: false });
      doc.text('Asset Name', 114, y + 6, { width: 170, lineBreak: false });
      doc.text('Category', 288, y + 6, { width: 100, lineBreak: false });
      doc.text('Branch / Location', 392, y + 6, { width: 160, lineBreak: false });
      doc.text('Tag State', 556, y + 6, { width: 74, lineBreak: false });
      doc.text('Status', 634, y + 6, { width: 80, lineBreak: false });
      doc.text(meta.includeFinancial ? 'Cost' : 'Serial No.', 718, y + 6, {
        width: 90,
        align: 'right',
        lineBreak: false,
      });
      doc.restore();
    };

    drawBanner();
    let y = topStart;
    drawTableHeader(y);
    y += 22;

    for (let i = 0; i < rows.length; i++) {
      if (y > PAGE_H - (meta.hasTemplate ? 64 : 46)) {
        doc.addPage({ size: [PAGE_W, PAGE_H], margin: 28 });
        drawBanner();
        y = topStart;
        drawTableHeader(y);
        y += 22;
      }
      const r = rows[i];
      if (i % 2 === 1) {
        doc.rect(28, y - 2, PAGE_W - 56, 17).fill(ADEEB_TINT_SOFT);
      }
      doc.fillColor(ADEEB_DARK).font('Helvetica-Bold').fontSize(7.6);
      doc.text(r.assetCode, 34, y + 2, { width: 78, ellipsis: true, lineBreak: false });
      doc.font('Helvetica').fillColor(ADEEB_DARK);
      doc.text(r.name, 114, y + 2, { width: 170, ellipsis: true, lineBreak: false });
      doc.fillColor('#3E5C5E');
      doc.text(r.categoryName, 288, y + 2, { width: 100, ellipsis: true, lineBreak: false });
      doc.text(`${r.branchName} / ${r.locationName}`, 392, y + 2, {
        width: 160,
        ellipsis: true,
        lineBreak: false,
      });
      doc.text(r.tagStateLabel, 556, y + 2, { width: 74, ellipsis: true, lineBreak: false });
      doc.text(r.statusLabel, 634, y + 2, { width: 80, ellipsis: true, lineBreak: false });
      const rightVal = meta.includeFinancial
        ? r.cost !== null
          ? `${r.currency ?? meta.baseCurrency ?? 'AED'} ${r.cost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
          : '-'
        : r.serialNumber ?? '-';
      doc.text(rightVal, 718, y + 2, { width: 90, align: 'right', ellipsis: true, lineBreak: false });
      y += 17;
    }

    const range = doc.bufferedPageRange();
    for (let p = 0; p < range.count; p++) {
      doc.switchToPage(range.start + p);
      doc.page.margins.bottom = 0;
      doc.fillColor('#5E7A7C').font('Helvetica').fontSize(7.5);
      if (!meta.hasTemplate) {
        doc.text(
          `${ADEEB_FOOTER_BRAND}  ·  Generated ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC by ${meta.generatedBy}`,
          28,
          PAGE_H - 24,
          { width: PAGE_W - 160, ellipsis: true, lineBreak: false },
        );
      }
      doc.text(`Page ${p + 1} of ${range.count}`, PAGE_W - 120, PAGE_H - 24, {
        width: 92,
        align: 'right',
        lineBreak: false,
      });
    }

    doc.end();
  });
}

/** Timeline text for history rows written by maintenance, disposals, write-offs and moves. */
function operationEvent(type: string, p: Record<string, unknown>): { category: AssetTimelineEvent['category']; badge: string; summary: string } | null {
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  if (type === 'maintenance') {
    const action = text(p.action);
    const summary = action === 'sent' ? 'Sent for service' : action === 'cancelled' ? 'Service visit cancelled' : 'Service recorded';
    const detail = text(p.note);
    return { category: 'maintenance', badge: 'Maintenance', summary: detail ? `${summary}: ${detail}` : summary };
  }
  if (type === 'disposal_requested') return { category: 'disposal', badge: 'Disposal requested', summary: `Put on ${p.method === 'write_off' ? 'write-off' : 'disposal'} request ${text(p.request)}` };
  if (type === 'disposed') return { category: 'disposal', badge: 'Disposed', summary: `Left the register on ${text(p.request)}${p.collectedBy ? ` · collected by ${text(p.collectedBy)}` : ''}` };
  if (type === 'written_off') return { category: 'disposal', badge: 'Written off', summary: `Written off on ${text(p.request)}` };
  if (type === 'moved' && p.to) return { category: 'transfer', badge: 'Moved', summary: `Moved to ${text(p.to)}` };
  return null;
}

/** Sort columns that can be empty. The others are never empty, so no NULLS clause is written and the table's own indexes can serve the order. */
const NULLABLE_SORT = new Set(['a.cost']);

export async function registerAssetRoutes(app: FastifyInstance) {
  // ---- GET /api/assets/lookups (dynamic dropdown lists from PostgreSQL) ----
  app.get(
    '/api/assets/lookups',
    { preHandler: [requireAuth, requirePermission('asset.read')] },
    async (request) => {
      const auth = request.auth!;
      const canViewFinancial = auth.permissions.includes('asset.view_financial');

      return withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const branches = auth.scopeAll
            ? await client.query<{ id: string; code: string; name: string }>(
                `SELECT id, code, name FROM app.branches WHERE is_active = true ORDER BY name ASC`,
              )
            : await client.query<{ id: string; code: string; name: string }>(
                `SELECT id, code, name FROM app.branches WHERE is_active = true AND id = ANY($1::uuid[]) ORDER BY name ASC`,
                [auth.branchIds],
              );
          const locations = await client.query<{
            id: string;
            branch_id: string;
            code: string;
            name: string;
            path: string;
          }>(
            `SELECT id, branch_id, code, name, path::text
               FROM app.locations
              WHERE is_active = true
              ORDER BY branch_id, depth ASC, name ASC`,
          );
          const categories = await client.query<{
            id: string;
            code: string;
            name: string;
            colour: string | null;
            default_depreciation_method: string;
            default_useful_life_months: number | null;
            default_gl_account_id: string | null;
          }>(
            `SELECT id, code, name, colour, default_depreciation_method::text, default_useful_life_months, default_gl_account_id
               FROM app.categories
              WHERE is_active = true
              ORDER BY sort_order ASC, name ASC`,
          );
          const subCategories = await client.query<{
            id: string;
            category_id: string;
            code: string;
            name: string;
          }>(
            `SELECT id, category_id, code, name
               FROM app.sub_categories
              WHERE is_active = true
              ORDER BY sort_order ASC, name ASC`,
          );
          const manufacturers = await client.query<{ id: string; name: string }>(
            `SELECT id, name FROM app.manufacturers WHERE is_active = true ORDER BY name ASC`,
          );
          const models = await client.query<{
            id: string;
            manufacturer_id: string;
            category_id: string | null;
            name: string;
          }>(
            `SELECT id, manufacturer_id, category_id, name
               FROM app.models
              WHERE is_active = true
              ORDER BY name ASC`,
          );
          const vendors = await client.query<{ id: string; code: string; name: string }>(
            `SELECT id, code, name FROM app.vendors WHERE is_active = true ORDER BY name ASC`,
          );
          const employees = await client.query<{
            id: string;
            employee_code: string;
            full_name: string;
            branch_id: string | null;
            job_title: string | null;
          }>(
            `SELECT id, employee_code, full_name, branch_id, job_title
               FROM app.employees
              WHERE is_active = true
              ORDER BY full_name ASC
              LIMIT 500`,
          );
          const costCentres = await client.query<{ id: string; code: string; name: string }>(
            `SELECT id, code, name FROM app.cost_centres WHERE is_active = true ORDER BY code ASC`,
          );
          const glAccounts = canViewFinancial
            ? await client.query<{ id: string; code: string; name: string }>(
                `SELECT id, code, name FROM app.gl_accounts WHERE is_active = true ORDER BY code ASC`,
              )
            : { rows: [] as Array<{ id: string; code: string; name: string }> };

          const companyCurrencyRes = await client.query<{ base_currency: string }>(
            `SELECT base_currency FROM app.companies LIMIT 1`,
          );
          const baseCurrency = companyCurrencyRes.rows[0]?.base_currency ?? 'AED';
          const allowedBranchSet = new Set(branches.rows.map((b) => b.id));
          return {
            baseCurrency,
            branches: branches.rows,
            locations: locations.rows
              .filter((l) => allowedBranchSet.has(l.branch_id))
              .map((l) => ({
                id: l.id,
                branchId: l.branch_id,
                code: l.code,
                name: l.name,
                path: l.path,
              })),
            categories: categories.rows.map((c) => ({
              id: c.id,
              code: c.code,
              name: c.name,
              colour: c.colour,
              defaultDepreciationMethod: c.default_depreciation_method,
              defaultUsefulLifeMonths: c.default_useful_life_months,
              defaultGlAccountId: c.default_gl_account_id,
            })),
            subCategories: subCategories.rows.map((s) => ({
              id: s.id,
              categoryId: s.category_id,
              code: s.code,
              name: s.name,
            })),
            manufacturers: manufacturers.rows,
            models: models.rows.map((m) => ({
              id: m.id,
              manufacturerId: m.manufacturer_id,
              categoryId: m.category_id,
              name: m.name,
            })),
            vendors: vendors.rows,
            employees: employees.rows.map((e) => ({
              id: e.id,
              code: e.employee_code,
              name: e.full_name,
              branchId: e.branch_id,
              jobTitle: e.job_title,
            })),
            costCentres: costCentres.rows,
            glAccounts: glAccounts.rows,
            canViewFinancial,
          };
        },
      );
    },
  );

  // ---- GET /api/assets (paginated live PostgreSQL register + view counts + soft-deleted tab) ----
  app.get(
    '/api/assets',
    { preHandler: [requireAuth, requirePermission('asset.read')] },
    async (request) => {
      const auth = request.auth!;
      const canViewFinancial = auth.permissions.includes('asset.view_financial');
      const qs = request.query as {
        page?: string;
        pageSize?: string;
        q?: string;
        branch?: string;
        categoryId?: string;
        categoryIds?: string;
        glAccountId?: string;
        warrantyDue?: string;
        missingAge?: string;
        subCategoryId?: string;
        locationId?: string;
        departmentId?: string;
        manufacturerId?: string;
        vendorId?: string;
        status?: string;
        tagState?: string;
        view?: string;
        sortBy?: string;
        sortDir?: string;
        includeFacets?: string;
      };

      const page = Math.max(1, Number(qs.page || '1') || 1);
      const pageSize = Math.min(100, Math.max(10, Number(qs.pageSize || '25') || 25));
      const offset = (page - 1) * pageSize;

      const sortMap: Record<string, string> = {
        updated_at: 'a.updated_at',
        created_at: 'a.created_at',
        asset_code: 'a.asset_code',
        name: 'a.name',
        status: 'a.status',
        ...(canViewFinancial ? { cost: 'a.cost' } : {}),
      };
      const orderCol = sortMap[qs.sortBy ?? 'updated_at'] ?? 'a.updated_at';
      const orderDir = qs.sortDir === 'asc' ? 'ASC' : 'DESC';

      const allowedBranches = auth.scopeAll ? null : auth.branchIds;
      const filterBranch =
        qs.branch && qs.branch !== 'all' && isUuid(qs.branch) ? qs.branch : null;

      return withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          // 1. Live view badge counts (scoped by branch)
          const countClause = filterBranch ? `AND branch_id = $1::uuid` : '';
          const countParams = filterBranch ? [filterBranch] : [];
          const scopeKey = `${auth.userId}|${auth.scopeAll}|${(auth.scopePaths ?? []).join(',')}`;
          const cnt = auth.scopeAll ? 'n' : '1';
          const countsRes = await memo(auth.companyId, `counts|${scopeKey}|${filterBranch ?? ''}`, 30_000, async () => (
            await client.query<{
              all_active: string;
              untagged: string;
              missing: string;
              checked_out: string;
              deleted: string;
              disposed: string;
            }>(
              `SELECT
                 coalesce(sum(${cnt}) FILTER (WHERE is_active = true AND status <> 'disposed'),0)::text AS all_active,
                 coalesce(sum(${cnt}) FILTER (WHERE is_active = true AND status <> 'disposed' AND tag_state NOT IN ('tagged', 'verified')),0)::text AS untagged,
                 coalesce(sum(${cnt}) FILTER (WHERE is_active = true AND status = 'disposed'),0)::text AS disposed,
                 coalesce(sum(${cnt}) FILTER (WHERE is_active = true AND status = 'missing'),0)::text AS missing,
                 coalesce(sum(${cnt}) FILTER (WHERE is_active = true AND status = 'checked_out'),0)::text AS checked_out,
                 coalesce(sum(${cnt}) FILTER (WHERE is_active = false AND status <> 'reverted'),0)::text AS deleted
               FROM ${auth.scopeAll ? 'app.asset_stats' : 'app.assets'}
               WHERE true ${countClause}`,
              countParams,
            )
          ).rows[0]);

          // 2. Filtered total + paginated rows
          const { whereSql, params } = buildAssetFilters(
            {
              view: qs.view ?? 'all',
              branch: qs.branch,
              categoryId: qs.categoryId,
              categoryIds: qs.categoryIds,
              glAccountId: canViewFinancial ? qs.glAccountId : undefined,
              warrantyDue: qs.warrantyDue,
              missingAge: qs.missingAge,
              subCategoryId: qs.subCategoryId,
              locationId: qs.locationId,
              departmentId: qs.departmentId,
              manufacturerId: qs.manufacturerId,
              vendorId: qs.vendorId,
              status: qs.status,
              tagState: qs.tagState,
              q: qs.q,
            },
            allowedBranches,
          );

          // 2b. Live facet counts in ONE single pass over app.assets via GROUPING SETS (~100ms for 105K rows!)
          const facets = await memo(auth.companyId, `facets|${scopeKey}|${qs.view ?? 'all'}|${filterBranch ?? ''}`, 30_000, async () => {
          const facetScope = buildAssetFilters(
            { view: qs.view ?? 'all', branch: qs.branch },
            allowedBranches,
          );
          const facetRows = (
            await client.query<{
              category_id: string | null;
              location_id: string | null;
              manufacturer_id: string | null;
              vendor_id: string | null;
              tag_state: string | null;
              status: string | null;
              cnt: number;
            }>(
              `SELECT
                 a.category_id,
                 a.location_id,
                 a.manufacturer_id,
                 a.vendor_id,
                 a.tag_state::text,
                 a.status,
                 count(*)::int AS cnt
               FROM app.assets a
               WHERE ${facetScope.whereSql}
               GROUP BY GROUPING SETS (
                 (a.category_id),
                 (a.location_id),
                 (a.manufacturer_id),
                 (a.vendor_id),
                 (a.tag_state),
                 (a.status)
               )`,
              facetScope.params,
            )
          ).rows;

          const catCountMap = new Map<string, number>();
          // The facet scope leaves disposed assets out, so their status count comes from the tab counts
          const disposedCount = Number(countsRes.disposed);
          const locCountMap = new Map<string, number>();
          const mfgCountMap = new Map<string, number>();
          const vendorCountMap = new Map<string, number>();
          const tagMap = new Map<string, number>();
          const statusMap = new Map<string, number>();

          for (const fr of facetRows) {
            if (fr.category_id) catCountMap.set(fr.category_id, fr.cnt);
            else if (fr.location_id) locCountMap.set(fr.location_id, fr.cnt);
            else if (fr.manufacturer_id) mfgCountMap.set(fr.manufacturer_id, fr.cnt);
            else if (fr.vendor_id) vendorCountMap.set(fr.vendor_id, fr.cnt);
            else if (fr.tag_state) tagMap.set(fr.tag_state, fr.cnt);
            else if (fr.status) statusMap.set(fr.status, fr.cnt);
          }

          // Fetch tiny master lookup lists (8 categories, ~60 locations, 15 manufacturers, 6 vendors -> <2ms total)
          const catMeta = (
            await client.query<{ id: string; name: string }>(
              `SELECT id, name FROM app.categories WHERE is_active = true ORDER BY sort_order ASC, name ASC`,
            )
          ).rows;
          const deptMeta = (
            await client.query<{
              id: string;
              code: string;
              name: string;
              type: string;
              path: string;
              depth: number;
              branch_name: string;
            }>(
              `SELECT l.id, l.code, l.name, l.type::text, l.path::text AS path, l.depth, b.name AS branch_name
                 FROM app.locations l
                 JOIN app.branches b ON b.id = l.branch_id
                WHERE l.is_active = true
                  AND ($1::uuid IS NULL OR l.branch_id = $1::uuid)
                ORDER BY CASE WHEN l.type = 'department' THEN 0 ELSE 1 END, l.depth ASC, l.name ASC`,
              [filterBranch],
            )
          ).rows;
          // Roll up direct location counts along ltree paths so Floors, Buildings & Branches show full subtree totals
          const rolledUpLocCount = new Map<string, number>();
          for (const d of deptMeta) {
            const prefix = `${d.path}.`;
            let sum = locCountMap.get(d.id) ?? 0;
            for (const other of deptMeta) {
              if (other.id !== d.id && other.path.startsWith(prefix)) {
                sum += locCountMap.get(other.id) ?? 0;
              }
            }
            rolledUpLocCount.set(d.id, sum);
          }
          const mfgMeta = (
            await client.query<{ id: string; name: string }>(
              `SELECT id, name FROM app.manufacturers WHERE is_active = true ORDER BY name ASC`,
            )
          ).rows;
          const vendorMeta = (
            await client.query<{ id: string; name: string }>(
              `SELECT id, name FROM app.vendors WHERE is_active = true ORDER BY name ASC`,
            )
          ).rows;

          const facets = {
            categories: catMeta
              .map((r) => ({ id: r.id, name: r.name, count: catCountMap.get(r.id) ?? 0 }))
              .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
            departments: deptMeta
              .map((r) => ({
                id: r.id,
                code: r.code,
                name: r.name,
                type: r.type,
                branchName: r.branch_name,
                count: rolledUpLocCount.get(r.id) ?? 0,
              }))
              .filter((d) => d.count > 0 || d.type === 'department')
              .sort((a, b) => {
                const aDept = a.type === 'department' ? 0 : 1;
                const bDept = b.type === 'department' ? 0 : 1;
                return aDept - bDept || b.count - a.count || a.name.localeCompare(b.name);
              }),
            manufacturers: mfgMeta
              .map((r) => ({ id: r.id, name: r.name, count: mfgCountMap.get(r.id) ?? 0 }))
              .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
            vendors: vendorMeta
              .map((r) => ({ id: r.id, name: r.name, count: vendorCountMap.get(r.id) ?? 0 }))
              .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
            tagStates: (['verified', 'tagged', 'printed', 'not_tagged'] as const).map((v) => ({
              value: v,
              label: formatTagStateLabel(v),
              count: tagMap.get(v) ?? 0,
            })),
            statuses: VALID_STATUSES.map((v) => ({
              value: v,
              label: formatStatusLabel(v),
              count: v === 'disposed' && (qs.view ?? 'all') === 'all' ? disposedCount : (statusMap.get(v) ?? 0),
            })),
          };
          return facets;
          });

          const total = await memo(auth.companyId, `total|${scopeKey}|${whereSql}|${JSON.stringify(params)}`, 30_000, async () =>
            Number((await client.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM app.assets a WHERE ${whereSql}`, params)).rows[0].cnt),
          );

          const dataParams = [...params, pageSize, offset];
          const rowsRes = await client.query<{
            id: string;
            asset_code: string;
            name: string;
            description: string | null;
            serial_number: string | null;
            barcode_value: string;
            status: string;
            condition: string | null;
            tag_state: string;
            current_epc: string | null;
            cost: string | null;
            book_value: string | null;
            currency: string | null;
            purchase_date: string | null;
            warranty_end: string | null;
            last_audited_at: Date | null;
            last_seen_at: Date | null;
            is_active: boolean;
            custom: Record<string, unknown>;
            version: number;
            created_at: Date;
            updated_at: Date;
            branch_id: string;
            branch_name: string;
            branch_code: string;
            location_id: string;
            location_name: string;
            location_code: string;
            category_id: string;
            category_name: string;
            category_colour: string | null;
            sub_category_name: string | null;
            manufacturer_name: string | null;
            model_name: string | null;
            vendor_name: string | null;
            custodian_name: string | null;
            custodian_code: string | null;
            gl_code: string | null;
            gl_name: string | null;
          }>(
            `SELECT
               a.id, a.asset_code, a.name, a.description, a.serial_number, a.barcode_value,
               a.status, a.condition, a.tag_state::text, a.current_epc,
               a.cost::text, a.book_value::text, a.currency,
               a.purchase_date::text, a.warranty_end::text,
               a.last_audited_at, a.last_seen_at, a.is_active, a.custom, a.version,
               a.created_at, a.updated_at,
               b.id AS branch_id, b.name AS branch_name, b.code AS branch_code,
               l.id AS location_id, l.name AS location_name, l.code AS location_code,
               c.id AS category_id, c.name AS category_name, c.colour AS category_colour,
               sc.name AS sub_category_name,
               mfg.name AS manufacturer_name,
               mdl.name AS model_name,
               v.name AS vendor_name,
               e.full_name AS custodian_name, e.employee_code AS custodian_code,
               gl.code AS gl_code, gl.name AS gl_name
             FROM (
               SELECT a.* FROM app.assets a
                WHERE ${whereSql}
                ORDER BY ${orderCol} ${orderDir}${NULLABLE_SORT.has(orderCol) ? ' NULLS LAST' : ''}, a.id DESC
                LIMIT $${params.length + 1} OFFSET $${params.length + 2}
             ) a
             JOIN app.branches b ON b.id = a.branch_id
             JOIN app.locations l ON l.id = a.location_id
             JOIN app.categories c ON c.id = a.category_id
             LEFT JOIN app.sub_categories sc ON sc.id = a.sub_category_id
             LEFT JOIN app.manufacturers mfg ON mfg.id = a.manufacturer_id
             LEFT JOIN app.models mdl ON mdl.id = a.model_id
             LEFT JOIN app.vendors v ON v.id = a.vendor_id
             LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
             LEFT JOIN app.gl_accounts gl ON gl.id = a.gl_account_id
             ORDER BY ${orderCol} ${orderDir}${NULLABLE_SORT.has(orderCol) ? ' NULLS LAST' : ''}, a.id DESC`,
            dataParams,
          );

          const items = rowsRes.rows.map((r) => {
            const softMeta = (r.custom?._softDelete ?? null) as {
              deletedAt?: string;
              deletedByName?: string;
              reason?: string;
            } | null;

            return {
              id: r.id,
              assetCode: r.asset_code,
              name: r.name,
              description: r.description,
              serialNumber: r.serial_number,
              barcodeValue: r.barcode_value,
              status: r.status,
              statusLabel: formatStatusLabel(r.status),
              condition: r.condition,
              tagState: r.tag_state,
              tagStateLabel: formatTagStateLabel(r.tag_state),
              currentEpc: r.current_epc,
              cost: canViewFinancial && r.cost !== null ? Number(r.cost) : null,
              bookValue: canViewFinancial && r.book_value !== null ? Number(r.book_value) : null,
              currency: r.currency ?? 'AED',
              purchaseDate: r.purchase_date,
              warrantyEnd: r.warranty_end,
              lastAuditedAt: r.last_audited_at,
              lastSeenAt: r.last_seen_at,
              isActive: r.is_active,
              softDelete: softMeta,
              version: r.version,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
              branch: { id: r.branch_id, name: r.branch_name, code: r.branch_code },
              location: { id: r.location_id, name: r.location_name, code: r.location_code },
              category: {
                id: r.category_id,
                name: r.category_name,
                subCategory: r.sub_category_name,
                colour: r.category_colour,
              },
              manufacturerName: r.manufacturer_name,
              modelName: r.model_name,
              vendorName: r.vendor_name,
              custodian: r.custodian_name
                ? { name: r.custodian_name, code: r.custodian_code }
                : null,
              glAccount:
                canViewFinancial && r.gl_code
                  ? { code: r.gl_code, name: r.gl_name }
                  : null,
            };
          });

          return {
            items,
            total,
            page,
            pageSize,
            totalPages: Math.max(1, Math.ceil(total / pageSize)),
            canViewFinancial,
            counts: {
              all: Number(countsRes.all_active),
              untagged: Number(countsRes.untagged),
              missing: Number(countsRes.missing),
              checkedOut: Number(countsRes.checked_out),
              deleted: Number(countsRes.deleted),
            },
            facets,
          };
        },
      );
    },
  );

  // ---- GET /api/assets/:idOrCode (single live asset detail + RFID tags + history) ----
  app.get(
    '/api/assets/:idOrCode',
    { preHandler: [requireAuth, requirePermission('asset.read')] },
    async (request, reply) => {
      const auth = request.auth!;
      const canViewFinancial = auth.permissions.includes('asset.view_financial');
      const rawParam = ((request.params as { idOrCode: string }).idOrCode ?? '').trim();

      const result = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const whereMatch = isUuid(rawParam) ? `a.id = $1::uuid` : `a.asset_code = $1`;
          const res = await client.query<{
            id: string;
            asset_code: string;
            name: string;
            description: string | null;
            category_id: string;
            sub_category_id: string | null;
            manufacturer_id: string | null;
            model_id: string | null;
            serial_number: string | null;
            branch_id: string;
            location_id: string;
            location_path: string;
            custodian_employee_id: string | null;
            status: string;
            condition: string | null;
            tag_state: string;
            current_epc: string | null;
            barcode_value: string;
            qr_value: string | null;
            vendor_id: string | null;
            po_number: string | null;
            invoice_number: string | null;
            purchase_date: string | null;
            in_service_date: string | null;
            cost: string | null;
            currency: string | null;
            gl_account_id: string | null;
            cost_centre_id: string | null;
            depreciation_method: string | null;
            useful_life_months: number | null;
            salvage_value: string | null;
            book_value: string | null;
            warranty_start: string | null;
            warranty_end: string | null;
            amc_end: string | null;
            insurance_end: string | null;
            custom: Record<string, unknown>;
            import_batch_id: string | null;
            import_file_name: string | null;
            missing_since: Date | null;
            last_audited_at: Date | null;
            last_seen_at: Date | null;
            last_seen_location_name: string | null;
            last_seen_device_name: string | null;
            created_by_name: string | null;
            is_active: boolean;
            version: number;
            created_at: Date;
            updated_at: Date;
            branch_name: string;
            branch_code: string;
            location_name: string;
            location_code: string;
            category_name: string;
            sub_category_name: string | null;
            manufacturer_name: string | null;
            model_name: string | null;
            vendor_name: string | null;
            custodian_name: string | null;
            custodian_code: string | null;
            gl_code: string | null;
            gl_name: string | null;
            cc_code: string | null;
            cc_name: string | null;
          }>(
            `SELECT
               a.id, a.asset_code, a.name, a.description,
               a.category_id, a.sub_category_id, a.manufacturer_id, a.model_id,
               a.serial_number, a.branch_id, a.location_id, a.location_path::text,
               a.custodian_employee_id, a.status, a.condition,
               a.tag_state::text, a.current_epc, a.barcode_value, a.qr_value,
               a.vendor_id, a.po_number, a.invoice_number,
               a.purchase_date::text, a.in_service_date::text,
               a.cost::text, a.currency, a.gl_account_id, a.cost_centre_id,
               a.depreciation_method::text, a.useful_life_months,
               a.salvage_value::text, a.book_value::text,
               a.warranty_start::text, a.warranty_end::text, a.amc_end::text, a.insurance_end::text,
               a.custom, a.import_batch_id,
               ib.options->>'fileName' AS import_file_name,
               a.missing_since, a.last_audited_at, a.last_seen_at,
               ls_loc.name AS last_seen_location_name,
               ls_dev.name AS last_seen_device_name,
               cu.full_name AS created_by_name,
               a.is_active, a.version, a.created_at, a.updated_at,
               b.name AS branch_name, b.code AS branch_code,
               l.name AS location_name, l.code AS location_code,
               c.name AS category_name,
               sc.name AS sub_category_name,
               mfg.name AS manufacturer_name,
               mdl.name AS model_name,
               v.name AS vendor_name,
               e.full_name AS custodian_name, e.employee_code AS custodian_code,
               gl.code AS gl_code, gl.name AS gl_name,
               cc.code AS cc_code, cc.name AS cc_name
             FROM app.assets a
             JOIN app.branches b ON b.id = a.branch_id
             JOIN app.locations l ON l.id = a.location_id
             JOIN app.categories c ON c.id = a.category_id
             LEFT JOIN app.sub_categories sc ON sc.id = a.sub_category_id
             LEFT JOIN app.manufacturers mfg ON mfg.id = a.manufacturer_id
             LEFT JOIN app.models mdl ON mdl.id = a.model_id
             LEFT JOIN app.vendors v ON v.id = a.vendor_id
             LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
             LEFT JOIN app.gl_accounts gl ON gl.id = a.gl_account_id
             LEFT JOIN app.cost_centres cc ON cc.id = a.cost_centre_id
             LEFT JOIN app.users cu ON cu.id = a.created_by
             LEFT JOIN app.import_batches ib ON ib.id = a.import_batch_id
             LEFT JOIN app.locations ls_loc ON ls_loc.id = a.last_seen_location_id
             LEFT JOIN app.devices ls_dev ON ls_dev.id = a.last_seen_device_id
             WHERE ${whereMatch}`,
            [rawParam],
          );

          const a = res.rows[0];
          if (!a) return null;

          // Fetch bound RFID tags (read-only view; tags are bound only by handheld!)
          const tagsRes = await client.query<{
            id: string;
            epc: string;
            tid: string | null;
            state: string;
            method: string;
            bound_at: Date;
            ended_at: Date | null;
            end_reason: string | null;
            device_name: string | null;
            user_name: string | null;
            tag_type_name: string | null;
          }>(
            `SELECT
               t.id, t.epc, t.tid, t.state::text, t.method::text,
               t.bound_at, t.ended_at, t.end_reason,
               d.name AS device_name, u.full_name AS user_name, tt.name AS tag_type_name
             FROM app.asset_tags t
             LEFT JOIN app.devices d ON d.id = t.bound_device_id
             LEFT JOIN app.users u ON u.id = t.bound_by
             LEFT JOIN app.tag_types tt ON tt.id = t.tag_type_id
             WHERE t.asset_id = $1
             ORDER BY t.bound_at DESC
             LIMIT 10`,
            [a.id],
          );

          // Fetch full live lifecycle timeline across asset_history, asset_tags, print batches,
          // audit_results, missing_cases, checkouts, and transfers
          const histRes = await client.query<{
            id: string;
            event_type: string;
            payload: Record<string, unknown>;
            occurred_at: Date;
            actor_name: string | null;
          }>(
            `SELECT h.id, h.event_type::text, h.payload, h.occurred_at, u.full_name AS actor_name
               FROM app.asset_history h
               LEFT JOIN app.users u ON u.id = h.actor_user_id
              WHERE h.asset_id = $1
              ORDER BY h.occurred_at DESC
              LIMIT 40`,
            [a.id],
          );

          const printRes = await client.query<{
            id: string;
            batch_code: string;
            state: string;
            created_at: Date;
            created_by_name: string | null;
          }>(
            `SELECT pbi.id, pb.batch_code, pbi.state::text, pbi.created_at, u.full_name AS created_by_name
               FROM app.print_batch_items pbi
               JOIN app.print_batches pb ON pb.id = pbi.print_batch_id
               LEFT JOIN app.users u ON u.id = pb.created_by
              WHERE pbi.asset_id = $1
              ORDER BY pbi.created_at DESC
              LIMIT 10`,
            [a.id],
          );

          const auditRes = await client.query<{
            id: string;
            result: string;
            action_taken: string;
            created_at: Date;
            session_code: string;
            location_name: string;
            device_name: string | null;
            auditor_name: string | null;
          }>(
            `SELECT
               ar.id, ar.result::text, ar.action_taken::text,
               COALESCE(ss.finished_at, ss.started_at, ar.created_at) AS created_at,
               ss.session_code, l.name AS location_name,
               d.name AS device_name, u.full_name AS auditor_name
             FROM app.audit_results ar
             JOIN app.scan_sessions ss ON ss.id = ar.session_id
             JOIN app.locations l ON l.id = ss.location_id
             LEFT JOIN app.devices d ON d.id = ss.device_id
             LEFT JOIN app.users u ON u.id = ss.started_by
             WHERE ar.asset_id = $1
             ORDER BY COALESCE(ss.finished_at, ss.started_at, ar.created_at) DESC
             LIMIT 20`,
            [a.id],
          );

          const missingRes = await client.query<{
            id: string;
            missing_since: Date;
            status: string;
            reason_code: string | null;
            last_seen_loc: string | null;
            session_code: string | null;
            recovered_at: Date | null;
            recovered_method: string | null;
            recovered_loc: string | null;
            recovered_by_name: string | null;
          }>(
            `SELECT
               mc.id, mc.missing_since, mc.status::text, mc.reason_code,
               l1.name AS last_seen_loc, ss.session_code,
               mc.recovered_at, mc.recovered_method::text,
               l2.name AS recovered_loc, ru.full_name AS recovered_by_name
             FROM app.missing_cases mc
             LEFT JOIN app.locations l1 ON l1.id = mc.last_seen_location_id
             LEFT JOIN app.locations l2 ON l2.id = mc.recovered_location_id
             LEFT JOIN app.scan_sessions ss ON ss.id = mc.opened_by_session_id
             LEFT JOIN app.users ru ON ru.id = mc.recovered_by
             WHERE mc.asset_id = $1
             ORDER BY mc.missing_since DESC
             LIMIT 10`,
            [a.id],
          );

          const checkoutRes = await client.query<{
            id: string;
            checkout_code: string;
            checked_out_at: Date;
            due_at: Date | null;
            checked_in_at: Date | null;
            status: string;
            checkin_condition: string | null;
            emp_name: string;
            emp_code: string;
            out_by_name: string | null;
            in_by_name: string | null;
          }>(
            `SELECT
               co.id, co.checkout_code, co.checked_out_at, co.due_at, co.checked_in_at,
               co.status::text, co.checkin_condition,
               e.full_name AS emp_name, e.employee_code AS emp_code,
               u1.full_name AS out_by_name, u2.full_name AS in_by_name
             FROM app.checkouts co
             JOIN app.employees e ON e.id = co.employee_id
             LEFT JOIN app.users u1 ON u1.id = co.checked_out_by
             LEFT JOIN app.users u2 ON u2.id = co.checked_in_by
             WHERE co.asset_id = $1
             ORDER BY co.checked_out_at DESC
             LIMIT 10`,
            [a.id],
          );

          const transferRes = await client.query<{
            id: string;
            transfer_code: string;
            from_branch: string;
            to_branch: string;
            status: string;
            dispatched_at: Date | null;
            received_at: Date | null;
            created_at: Date;
            requester_name: string | null;
          }>(
            `SELECT
               ti.id, tr.transfer_code, bf.name AS from_branch, bt.name AS to_branch,
               tr.status::text, COALESCE(ti.dispatched_at, tr.dispatched_at) AS dispatched_at,
               COALESCE(ti.received_at, tr.received_at) AS received_at, tr.created_at,
               u.full_name AS requester_name
             FROM app.transfer_items ti
             JOIN app.transfers tr ON tr.id = ti.transfer_id
             JOIN app.branches bf ON bf.id = tr.from_branch_id
             JOIN app.branches bt ON bt.id = tr.to_branch_id
             LEFT JOIN app.users u ON u.id = tr.requested_by
             WHERE ti.asset_id = $1
             ORDER BY tr.created_at DESC
             LIMIT 10`,
            [a.id],
          );

          const timeline: AssetTimelineEvent[] = [];
          let hasExplicitAdded = false;
          let hasAuditFound = false;
          let hasAuditMissing = false;

          // 1. Explicit asset_history entries (Added, Edited with field diffs, Soft Delete, Recover, etc.)
          for (const h of histRes.rows) {
            const p = h.payload ?? {};
            // Check-outs and transfers are listed from their own records below
            if (['checked_out', 'checked_in', 'transfer_dispatched', 'transfer_received'].includes(h.event_type)) continue;
            const operation = operationEvent(h.event_type, p);
            if (operation) {
              timeline.push({ id: `hist-${h.id}`, ...operation, actor: h.actor_name ?? 'System', source: 'Operations', occurredAt: new Date(h.occurred_at).toISOString() });
              continue;
            }
            const rawChanges = Array.isArray(p.changes) ? (p.changes as TimelineFieldChange[]) : [];
            const safeChanges = rawChanges.filter((c) => canViewFinancial || !c.financial);
            const summaryText =
              typeof p.summary === 'string' && p.summary.trim() !== ''
                ? p.summary
                : h.event_type.replace(/_/g, ' ');

            if (h.event_type === 'created') {
              hasExplicitAdded = true;
              timeline.push({
                id: `hist-${h.id}`,
                category: 'added',
                badge: 'Added',
                summary: summaryText,
                actor: h.actor_name ?? a.created_by_name ?? 'System',
                source: a.import_batch_id ? 'CSV Import' : 'Web admin',
                occurredAt: new Date(h.occurred_at).toISOString(),
                details: [
                  { label: 'Asset code', value: a.asset_code },
                  { label: 'Location', value: `${a.branch_name} › ${a.location_name}` },
                  { label: 'Category', value: a.sub_category_name ? `${a.category_name} › ${a.sub_category_name}` : a.category_name },
                  ...(a.import_file_name ? [{ label: 'Import file', value: a.import_file_name }] : []),
                ],
              });
            } else if (h.event_type === 'updated') {
              timeline.push({
                id: `hist-${h.id}`,
                category: 'edited',
                badge: 'Edited',
                summary:
                  safeChanges.length > 0
                    ? `Updated ${safeChanges.map((c) => c.label).join(', ')}`
                    : rawChanges.length > 0
                    ? 'Updated asset details'
                    : summaryText,
                actor: h.actor_name ?? 'Admin',
                source: 'Web admin',
                occurredAt: new Date(h.occurred_at).toISOString(),
                changes: safeChanges.length > 0 ? safeChanges : undefined,
              });
            } else if (
              h.event_type === 'status_changed' &&
              summaryText.toLowerCase().includes('soft deleted')
            ) {
              timeline.push({
                id: `hist-${h.id}`,
                category: 'deleted',
                badge: 'Soft deleted',
                summary: summaryText,
                actor: h.actor_name ?? 'Admin',
                source: 'Web admin',
                occurredAt: new Date(h.occurred_at).toISOString(),
                details:
                  typeof p.reason === 'string' && p.reason
                    ? [{ label: 'Reason', value: p.reason }]
                    : undefined,
              });
            } else if (h.event_type === 'recovered') {
              timeline.push({
                id: `hist-${h.id}`,
                category: 'recovered',
                badge: 'Recovered',
                summary: summaryText,
                actor: h.actor_name ?? 'Admin',
                source: 'Web admin',
                occurredAt: new Date(h.occurred_at).toISOString(),
              });
            } else if (h.event_type === 'audited_found') {
              hasAuditFound = true;
              timeline.push({
                id: `hist-${h.id}`,
                category: 'audited_found',
                badge: 'Audited · Found',
                summary: summaryText,
                actor: h.actor_name ?? 'Auditor',
                source: 'Chainway handheld',
                occurredAt: new Date(h.occurred_at).toISOString(),
              });
            } else if (h.event_type === 'audited_missing') {
              hasAuditMissing = true;
              timeline.push({
                id: `hist-${h.id}`,
                category: 'audited_missing',
                badge: 'Audited · Missing',
                summary: summaryText,
                actor: h.actor_name ?? 'Auditor',
                source: 'Chainway handheld',
                occurredAt: new Date(h.occurred_at).toISOString(),
              });
            } else {
              timeline.push({
                id: `hist-${h.id}`,
                category: 'edited',
                badge: h.event_type.replace(/_/g, ' '),
                summary: summaryText,
                actor: h.actor_name ?? 'System',
                occurredAt: new Date(h.occurred_at).toISOString(),
                changes: safeChanges.length > 0 ? safeChanges : undefined,
              });
            }
          }

          // 2. Guaranteed "Added" event for EVERY asset (even seeded assets without asset_history rows!)
          if (!hasExplicitAdded) {
            timeline.push({
              id: `added-${a.id}`,
              category: 'added',
              badge: 'Added',
              summary: a.import_file_name
                ? `Added via import (${a.import_file_name})`
                : `Added ${a.asset_code} to asset register`,
              actor: a.created_by_name ?? 'System Seed / Admin',
              source: a.import_batch_id ? 'CSV Import' : 'Asset Register',
              occurredAt: new Date(a.created_at).toISOString(),
              details: [
                { label: 'Asset code', value: a.asset_code },
                { label: 'Location', value: `${a.branch_name} › ${a.location_name}` },
                {
                  label: 'Category',
                  value: a.sub_category_name
                    ? `${a.category_name} › ${a.sub_category_name}`
                    : a.category_name,
                },
                ...(a.serial_number ? [{ label: 'Serial number', value: a.serial_number }] : []),
              ],
            });
          }

          // 3. ZPL Label Printed events from app.print_batch_items
          for (const pbi of printRes.rows) {
            timeline.push({
              id: `print-${pbi.id}`,
              category: 'printed',
              badge: 'Tag printed',
              summary: `RFID label printed in batch ${pbi.batch_code}`,
              actor: pbi.created_by_name ?? 'Admin',
              source: 'ZPL Print Batch',
              occurredAt: new Date(pbi.created_at).toISOString(),
              details: [
                { label: 'Print batch', value: pbi.batch_code },
                { label: 'Label state', value: pbi.state },
              ],
            });
          }

          // 4. RFID Tag Bound / Replaced events from app.asset_tags (guaranteed for every Tagged / Verified asset!)
          if (tagsRes.rows.length > 0) {
            for (const t of tagsRes.rows) {
              timeline.push({
                id: `tag-bind-${t.id}`,
                category: 'tagged',
                badge: 'Tagged',
                summary: `RFID tag bound (${t.epc})`,
                actor: t.user_name ?? 'Tagging operator',
                source: t.device_name ? `Handheld ${t.device_name}` : 'Chainway handheld',
                occurredAt: new Date(t.bound_at).toISOString(),
                details: [
                  { label: 'EPC', value: t.epc },
                  ...(t.tid ? [{ label: 'TID', value: t.tid }] : []),
                  { label: 'Method', value: t.method.replace(/_/g, ' ') },
                  ...(t.tag_type_name ? [{ label: 'Tag type', value: t.tag_type_name }] : []),
                  ...(t.device_name ? [{ label: 'Handheld', value: t.device_name }] : []),
                ],
              });
              if (t.ended_at) {
                timeline.push({
                  id: `tag-end-${t.id}`,
                  category: 'tagged',
                  badge: t.state === 'replaced' ? 'Tag replaced' : 'Tag voided',
                  summary: `RFID tag ${t.epc} ${t.state}${t.end_reason ? ` (${t.end_reason})` : ''}`,
                  actor: t.user_name ?? 'Operator',
                  source: t.device_name ? `Handheld ${t.device_name}` : 'Chainway handheld',
                  occurredAt: new Date(t.ended_at).toISOString(),
                });
              }
            }
          } else if (a.tag_state === 'tagged' || a.tag_state === 'verified') {
            // Fallback if asset is marked tagged/verified via direct seed without asset_tags row
            timeline.push({
              id: `tag-state-${a.id}`,
              category: 'tagged',
              badge: 'Tagged',
              summary: a.current_epc ? `RFID tag bound (${a.current_epc})` : 'RFID tag bound on handheld',
              actor: 'Tagging operator',
              source: 'Chainway handheld',
              occurredAt: new Date(a.created_at).toISOString(),
              details: a.current_epc ? [{ label: 'EPC', value: a.current_epc }] : undefined,
            });
          } else if (a.tag_state === 'printed' && printRes.rows.length === 0) {
            timeline.push({
              id: `print-state-${a.id}`,
              category: 'printed',
              badge: 'Tag printed',
              summary: 'RFID label printed and awaiting handheld scan-to-bind',
              actor: a.created_by_name ?? 'Admin',
              source: 'ZPL Print Batch',
              occurredAt: new Date(a.updated_at).toISOString(),
            });
          }

          // 5. Audit Results (Found / Missing / Misplaced) from app.audit_results
          for (const ar of auditRes.rows) {
            const isMiss = ar.result === 'missing';
            const isMisplaced = ar.result === 'misplaced';
            if (isMiss) hasAuditMissing = true;
            else hasAuditFound = true;
            timeline.push({
              id: `audit-${ar.id}`,
              category: isMiss ? 'audited_missing' : isMisplaced ? 'audited_misplaced' : 'audited_found',
              badge: isMiss
                ? 'Audited · Missing'
                : isMisplaced
                ? 'Audited · Misplaced'
                : 'Audited · Found',
              summary: isMiss
                ? `Not found during audit ${ar.session_code} at ${ar.location_name}`
                : isMisplaced
                ? `Found misplaced during audit ${ar.session_code} at ${ar.location_name}`
                : `Verified found during audit ${ar.session_code} at ${ar.location_name}`,
              actor: ar.auditor_name ?? 'Auditor',
              source: ar.device_name ? `Handheld ${ar.device_name}` : 'Chainway handheld',
              occurredAt: new Date(ar.created_at).toISOString(),
              details: [
                { label: 'Audit session', value: ar.session_code },
                { label: 'Audit location', value: ar.location_name },
                { label: 'Result', value: ar.result.toUpperCase() },
                ...(ar.action_taken && ar.action_taken !== 'none'
                  ? [{ label: 'Action taken', value: ar.action_taken.replace(/_/g, ' ') }]
                  : []),
              ],
            });
          }

          // 6. Missing Cases (ensures EVERY missing asset has an Audited · Missing timeline entry!)
          for (const mc of missingRes.rows) {
            hasAuditMissing = true;
            timeline.push({
              id: `missing-${mc.id}`,
              category: 'audited_missing',
              badge: 'Audited · Missing',
              summary: mc.session_code
                ? `Marked missing in audit ${mc.session_code}${mc.last_seen_loc ? ` (last seen at ${mc.last_seen_loc})` : ''}`
                : `Marked missing during audit${mc.last_seen_loc ? ` (last seen at ${mc.last_seen_loc})` : ''}`,
              actor: 'Audit review',
              source: 'Chainway audit',
              occurredAt: new Date(mc.missing_since).toISOString(),
              details: [
                { label: 'Case status', value: mc.status.replace(/_/g, ' ') },
                ...(mc.last_seen_loc ? [{ label: 'Last seen location', value: mc.last_seen_loc }] : []),
                ...(mc.reason_code ? [{ label: 'Reason', value: mc.reason_code }] : []),
              ],
            });
            if (mc.recovered_at) {
              timeline.push({
                id: `missing-rec-${mc.id}`,
                category: 'recovered',
                badge: 'Recovered',
                summary: `Missing asset recovered${mc.recovered_loc ? ` at ${mc.recovered_loc}` : ''}`,
                actor: mc.recovered_by_name ?? 'Auditor',
                source: mc.recovered_method ? mc.recovered_method.replace(/_/g, ' ') : 'Handheld scan',
                occurredAt: new Date(mc.recovered_at).toISOString(),
              });
            }
          }

          if (!hasAuditMissing && (a.status === 'missing' || a.missing_since)) {
            timeline.push({
              id: `missing-asset-${a.id}`,
              category: 'audited_missing',
              badge: 'Audited · Missing',
              summary: `Marked missing during audit at ${a.last_seen_location_name ?? a.location_name}`,
              actor: 'Audit team',
              source: a.last_seen_device_name ? `Handheld ${a.last_seen_device_name}` : 'Chainway audit',
              occurredAt: new Date(a.missing_since ?? a.last_audited_at ?? a.updated_at).toISOString(),
              details: [
                { label: 'Expected location', value: `${a.branch_name} › ${a.location_name}` },
                { label: 'Result', value: 'MISSING' },
              ],
            });
          }

          // 7. Guaranteed Verified / Audited Found entry when asset is verified or has last_audited_at
          if (!hasAuditFound && (a.tag_state === 'verified' || (a.last_audited_at && a.status !== 'missing'))) {
            const auditedTs = a.last_audited_at ?? a.last_seen_at ?? a.updated_at;
            timeline.push({
              id: `verified-${a.id}`,
              category: 'verified',
              badge: 'Verified · Found',
              summary: `Verified found in RFID audit at ${a.last_seen_location_name ?? a.location_name}`,
              actor: 'Audit team',
              source: a.last_seen_device_name ? `Handheld ${a.last_seen_device_name}` : 'Chainway handheld',
              occurredAt: new Date(auditedTs).toISOString(),
              details: [
                { label: 'Location', value: `${a.branch_name} › ${a.last_seen_location_name ?? a.location_name}` },
                { label: 'Audit result', value: 'Found & verified' },
                ...(a.current_epc ? [{ label: 'Verified EPC', value: a.current_epc }] : []),
              ],
            });
          }

          // 8. Check-outs & Check-ins
          for (const co of checkoutRes.rows) {
            timeline.push({
              id: `co-out-${co.id}`,
              category: 'checkout',
              badge: 'Checked out',
              summary: `Checked out to ${co.emp_name} (${co.emp_code}) · ${co.checkout_code}`,
              actor: co.out_by_name ?? 'Store keeper',
              source: 'Operations',
              occurredAt: new Date(co.checked_out_at).toISOString(),
              details: [
                { label: 'Custodian', value: `${co.emp_name} (${co.emp_code})` },
                { label: 'Status', value: co.status.replace(/_/g, ' ') },
              ],
            });
            if (co.checked_in_at) {
              timeline.push({
                id: `co-in-${co.id}`,
                category: 'checkout',
                badge: 'Checked in',
                summary: `Checked in from ${co.emp_name} · ${co.checkout_code}`,
                actor: co.in_by_name ?? 'Store keeper',
                source: 'Operations',
                occurredAt: new Date(co.checked_in_at).toISOString(),
                details: co.checkin_condition
                  ? [{ label: 'Return condition', value: co.checkin_condition }]
                  : undefined,
              });
            }
          }

          // 9. Transfers
          for (const tr of transferRes.rows) {
            timeline.push({
              id: `tr-${tr.id}`,
              category: 'transfer',
              badge: 'Transfer',
              summary: `Transfer ${tr.transfer_code}: ${tr.from_branch} → ${tr.to_branch} (${tr.status.replace(/_/g, ' ')})`,
              actor: tr.requester_name ?? 'Operations',
              source: 'Transfer',
              occurredAt: new Date(tr.received_at ?? tr.dispatched_at ?? tr.created_at).toISOString(),
              details: [
                { label: 'Transfer code', value: tr.transfer_code },
                { label: 'Route', value: `${tr.from_branch} → ${tr.to_branch}` },
                { label: 'Status', value: tr.status.replace(/_/g, ' ') },
              ],
            });
          }

          timeline.sort(
            (x, y) => new Date(y.occurredAt).getTime() - new Date(x.occurredAt).getTime(),
          );

          const softMeta = (a.custom?._softDelete ?? null) as {
            deletedAt?: string;
            deletedByName?: string;
            reason?: string;
          } | null;

          // Strip internal keys from custom fields displayed to user
          const cleanCustom: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(a.custom ?? {})) {
            if (!k.startsWith('_')) cleanCustom[k] = v;
          }

          return {
            id: a.id,
            assetCode: a.asset_code,
            name: a.name,
            description: a.description,
            categoryId: a.category_id,
            categoryName: a.category_name,
            subCategoryId: a.sub_category_id,
            subCategoryName: a.sub_category_name,
            manufacturerId: a.manufacturer_id,
            manufacturerName: a.manufacturer_name,
            modelId: a.model_id,
            modelName: a.model_name,
            serialNumber: a.serial_number,
            branchId: a.branch_id,
            branchName: a.branch_name,
            branchCode: a.branch_code,
            locationId: a.location_id,
            locationName: a.location_name,
            locationCode: a.location_code,
            locationPath: a.location_path,
            custodianEmployeeId: a.custodian_employee_id,
            custodianName: a.custodian_name,
            custodianCode: a.custodian_code,
            status: a.status,
            statusLabel: formatStatusLabel(a.status),
            condition: a.condition,
            tagState: a.tag_state,
            tagStateLabel: formatTagStateLabel(a.tag_state),
            currentEpc: a.current_epc,
            barcodeValue: a.barcode_value,
            qrValue: a.qr_value,
            vendorId: a.vendor_id,
            vendorName: a.vendor_name,
            poNumber: a.po_number,
            invoiceNumber: a.invoice_number,
            purchaseDate: a.purchase_date,
            inServiceDate: a.in_service_date,
            currency: a.currency ?? 'AED',
            cost: canViewFinancial && a.cost !== null ? Number(a.cost) : null,
            bookValue: canViewFinancial && a.book_value !== null ? Number(a.book_value) : null,
            salvageValue: canViewFinancial && a.salvage_value !== null ? Number(a.salvage_value) : null,
            glAccountId: canViewFinancial ? a.gl_account_id : null,
            glCode: canViewFinancial ? a.gl_code : null,
            glName: canViewFinancial ? a.gl_name : null,
            costCentreId: a.cost_centre_id,
            costCentreCode: a.cc_code,
            costCentreName: a.cc_name,
            depreciationMethod: canViewFinancial ? a.depreciation_method : null,
            usefulLifeMonths: canViewFinancial ? a.useful_life_months : null,
            warrantyStart: a.warranty_start,
            warrantyEnd: a.warranty_end,
            amcEnd: a.amc_end,
            insuranceEnd: a.insurance_end,
            custom: cleanCustom,
            importBatchId: a.import_batch_id,
            lastAuditedAt: a.last_audited_at,
            lastSeenAt: a.last_seen_at,
            isActive: a.is_active,
            softDelete: softMeta,
            version: a.version,
            createdAt: a.created_at,
            updatedAt: a.updated_at,
            canViewFinancial,
            tags: tagsRes.rows.map((t) => ({
              id: t.id,
              epc: t.epc,
              tid: t.tid,
              state: t.state,
              method: t.method,
              boundAt: t.bound_at,
              endedAt: t.ended_at,
              endReason: t.end_reason,
              deviceName: t.device_name,
              boundBy: t.user_name,
              tagTypeName: t.tag_type_name,
            })),
            timeline,
          };
        },
      );

      if (!result) {
        return reply.status(404).send({ error: 'Asset not found or outside your branch scope.' });
      }
      return reply.send(result);
    },
  );

  // ---- POST /api/assets (create 1..50 live assets in PostgreSQL) ----
  app.post(
    '/api/assets',
    { preHandler: [requireAuth, requirePermission('asset.create')] },
    async (request, reply) => {
      const auth = request.auth!;
      const parsed = createAssetSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid asset details.',
          issues: parsed.error.issues,
        });
      }

      const d = parsed.data;
      const canViewFinancial = auth.permissions.includes('asset.view_financial');
      const managed = d.status ? managedStatusError(null, d.status) : null;
      if (managed) return reply.status(409).send({ error: managed });
      const ip = request.ip || null;
      const costVal = canViewFinancial ? cleanOptionalNumber(d.cost) : null;
      const salvageVal = canViewFinancial ? cleanOptionalNumber(d.salvageValue) : null;
      const usefulLifeVal = canViewFinancial ? cleanOptionalNumber(d.usefulLifeMonths) : null;
      if (costVal !== null && costVal < 0) {
        return reply.status(400).send({ error: 'Purchase cost cannot be negative.' });
      }
      if (salvageVal !== null && salvageVal < 0) {
        return reply.status(400).send({ error: 'Salvage value cannot be negative.' });
      }
      if (usefulLifeVal !== null && usefulLifeVal < 1) {
        return reply.status(400).send({ error: 'Useful life must be at least 1 month.' });
      }

      try {
        const created = await withTenantContext(
          {
            companyId: auth.companyId,
            userId: auth.userId,
            scopeAll: auth.scopeAll,
            scopePaths: auth.scopePaths,
          },
          async (client) => {
            // Verify location belongs to branch (and passes user scope)
            const locRes = await client.query<{ id: string; branch_id: string; path: string }>(
              `SELECT id, branch_id, path::text FROM app.locations WHERE id = $1 AND is_active = true`,
              [d.locationId],
            );
            const loc = locRes.rows[0];
            if (!loc) {
              throw Object.assign(new Error('Selected location not found or outside your permitted scope.'), {
                statusCode: 400,
              });
            }
            if (loc.branch_id !== d.branchId) {
              throw Object.assign(new Error('Selected location does not belong to the chosen branch.'), {
                statusCode: 400,
              });
            }

            const qty = d.quantity ?? 1;
            const companyBaseCurrency =
              (await client.query<{ c: string }>(`SELECT base_currency AS c FROM app.companies LIMIT 1`)).rows[0]?.c ?? 'AED';
            const effectiveCurrency = (canViewFinancial && d.currency ? d.currency.toUpperCase() : null) ?? companyBaseCurrency;
            const safeCustomJson = JSON.stringify(stripInternalCustom(d.custom));
            const createdRows: Array<{ id: string; assetCode: string; name: string }> = [];

            for (let i = 0; i < qty; i++) {
              const code =
                d.assetCode && d.assetCode.trim() !== ''
                  ? qty === 1
                    ? d.assetCode.trim().toUpperCase()
                    : `${d.assetCode.trim().toUpperCase()}-${String(i + 1).padStart(2, '0')}`
                  : await generateNextAssetCode(client, d.branchId);

              const serial =
                qty === 1
                  ? cleanOptionalText(d.serialNumber)
                  : cleanOptionalText(d.serialNumber)
                  ? `${d.serialNumber!.trim()}-${i + 1}`
                  : null;

              const insRes = await client.query<{ id: string; asset_code: string; name: string }>(
                `INSERT INTO app.assets (
                   company_id, asset_code, name, description,
                   category_id, sub_category_id, manufacturer_id, model_id, serial_number,
                   branch_id, location_id, location_path, custodian_employee_id,
                   status, condition, tag_state, barcode_value, qr_value,
                   vendor_id, po_number, invoice_number, purchase_date, in_service_date,
                   cost, currency, gl_account_id, cost_centre_id,
                   depreciation_method, useful_life_months, salvage_value, book_value,
                   warranty_start, warranty_end, amc_end, custom,
                   is_active, created_by, updated_by
                 ) VALUES (
                   $1, $2, $3, $4,
                   $5, $6, $7, $8, $9,
                   $10, $11, $12::ltree, $13,
                   $14, $15, 'not_tagged', $2, $2,
                   $16, $17, $18, $19::date, $20::date,
                   $21, $22, $23, $24,
                   $25::app.depreciation_method, $26, $27, $21,
                   $28::date, $29::date, $30::date, $31::jsonb,
                   true, $32, $32
                 ) RETURNING id, asset_code, name`,
                [
                  auth.companyId,
                  code,
                  d.name,
                  cleanOptionalText(d.description),
                  d.categoryId,
                  cleanOptionalUuid(d.subCategoryId),
                  cleanOptionalUuid(d.manufacturerId),
                  cleanOptionalUuid(d.modelId),
                  serial,
                  loc.branch_id,
                  loc.id,
                  loc.path,
                  cleanOptionalUuid(d.custodianEmployeeId),
                  d.status ?? 'in_use',
                  cleanOptionalText(d.condition),
                  cleanOptionalUuid(d.vendorId),
                  cleanOptionalText(d.poNumber),
                  cleanOptionalText(d.invoiceNumber),
                  cleanOptionalDate(d.purchaseDate),
                  cleanOptionalDate(d.inServiceDate),
                  costVal,
                  effectiveCurrency,
                  canViewFinancial ? cleanOptionalUuid(d.glAccountId) : null,
                  cleanOptionalUuid(d.costCentreId),
                  canViewFinancial ? (d.depreciationMethod ?? 'straight_line') : 'straight_line',
                  usefulLifeVal ? Math.round(usefulLifeVal) : null,
                  salvageVal,
                  cleanOptionalDate(d.warrantyStart),
                  cleanOptionalDate(d.warrantyEnd),
                  cleanOptionalDate(d.amcEnd),
                  safeCustomJson,
                  auth.userId,
                ],
              );

              const row = insRes.rows[0];
              createdRows.push({ id: row.id, assetCode: row.asset_code, name: row.name });
              await emitEvent(client, auth.companyId, 'asset.created', { id: row.id, code: row.asset_code, name: row.name });

              await client.query(
                `INSERT INTO app.asset_history (
                   company_id, asset_id, event_type, payload, actor_user_id
                 ) VALUES ($1, $2, 'created', $3::jsonb, $4)`,
                [
                  auth.companyId,
                  row.id,
                  JSON.stringify({ summary: `Created asset ${row.asset_code} (${row.name})` }),
                  auth.userId,
                ],
              );
            }

            await client.query(
              `INSERT INTO app.activity_log (
                 company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary
               ) VALUES ($1, $2, $3, $4::inet, 'data', 'assets', 'asset.create', 'asset', $5, $6)`,
              [
                auth.companyId,
                auth.userId,
                loc.branch_id,
                ip,
                createdRows[0].id,
                qty === 1
                  ? `Created asset ${createdRows[0].assetCode} (${createdRows[0].name})`
                  : `Created ${qty} assets starting at ${createdRows[0].assetCode} (${d.name})`,
              ],
            );

            return createdRows;
          },
        );

        return reply.status(201).send({
          asset: created[0],
          created,
          count: created.length,
        });
      } catch (err: unknown) {
        const pgErr = err as { code?: string; statusCode?: number; message?: string };
        if (pgErr.code === '23505') {
          return reply.status(409).send({ error: 'An asset with that Asset Code already exists.' });
        }
        if (pgErr.code === '42501') {
          return reply.status(403).send({ error: 'Location is outside your permitted branch scope.' });
        }
        if (pgErr.statusCode) {
          return reply.status(pgErr.statusCode).send({ error: pgErr.message });
        }
        throw err;
      }
    },
  );

  // ---- PUT /api/assets/:idOrCode (edit existing asset in PostgreSQL) ----
  app.put(
    '/api/assets/:idOrCode',
    { preHandler: [requireAuth, requirePermission('asset.update')] },
    async (request, reply) => {
      const auth = request.auth!;
      const rawParam = ((request.params as { idOrCode: string }).idOrCode ?? '').trim();
      const parsed = updateAssetSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid asset update payload.',
        });
      }
      const d = parsed.data;
      const canViewFinancial = auth.permissions.includes('asset.view_financial');
      const ip = request.ip || null;

      const costVal = canViewFinancial && d.cost !== undefined ? cleanOptionalNumber(d.cost) : undefined;
      const salvageVal =
        canViewFinancial && d.salvageValue !== undefined ? cleanOptionalNumber(d.salvageValue) : undefined;
      const lifeVal =
        canViewFinancial && d.usefulLifeMonths !== undefined ? cleanOptionalNumber(d.usefulLifeMonths) : undefined;
      if (costVal !== undefined && costVal !== null && costVal < 0) {
        return reply.status(400).send({ error: 'Purchase cost cannot be negative.' });
      }
      if (salvageVal !== undefined && salvageVal !== null && salvageVal < 0) {
        return reply.status(400).send({ error: 'Salvage value cannot be negative.' });
      }
      if (lifeVal !== undefined && lifeVal !== null && lifeVal < 1) {
        return reply.status(400).send({ error: 'Useful life must be at least 1 month.' });
      }

      try {
        const updated = await withTenantContext(
          {
            companyId: auth.companyId,
            userId: auth.userId,
            scopeAll: auth.scopeAll,
            scopePaths: auth.scopePaths,
          },
          async (client) => {
            const whereMatch = isUuid(rawParam) ? `id = $1::uuid` : `asset_code = $1`;
            const curRes = await client.query<{
              id: string;
              asset_code: string;
              name: string;
              branch_id: string;
              location_id: string;
              status: string;
              custom: Record<string, unknown>;
              version: number;
              custodian_employee_id: string | null;
            }>(`SELECT id, asset_code, name, branch_id, location_id, status, custom, version, custodian_employee_id FROM app.assets WHERE ${whereMatch} FOR UPDATE`, [
              rawParam,
            ]);
            const cur = curRes.rows[0];
            if (!cur) return null;

            if (d.version !== undefined && d.version !== cur.version) {
              throw Object.assign(
                new Error('This asset was modified by someone else. Reload and try again.'),
                { statusCode: 409 },
              );
            }

            const managedChange = d.status ? managedStatusError(cur.status, d.status) : null;
            if (managedChange) throw Object.assign(new Error(managedChange), { statusCode: 409 });
            if (d.custodianEmployeeId !== undefined && (d.custodianEmployeeId || null) !== cur.custodian_employee_id) {
              await assertNotLocked(client, [cur.id], ['checkout'], 'change the custodian');
            }

            // Capture human-readable BEFORE snapshot for field-level timeline diffing
            const beforeSnap = await loadAssetDiffSnapshot(client, cur.id);

            let nextBranchId = cur.branch_id;
            let nextLocationId = cur.location_id;
            if (d.locationId) {
              const locRes = await client.query<{ id: string; branch_id: string }>(
                `SELECT id, branch_id FROM app.locations WHERE id = $1 AND is_active = true`,
                [d.locationId],
              );
              const loc = locRes.rows[0];
              if (!loc) {
                throw Object.assign(new Error('Selected location not found or outside your branch scope.'), {
                  statusCode: 400,
                });
              }
              nextBranchId = loc.branch_id;
              nextLocationId = loc.id;
            }
            if (nextLocationId !== cur.location_id) {
              await assertNotLocked(client, [cur.id], ['transfer', 'disposal'], 'move the asset');
              const pathsRes = await client.query<{ path: string }>(`SELECT path::text FROM app.locations WHERE id = ANY($1::uuid[])`, [
                [cur.location_id, nextLocationId],
              ]);
              const frozen = await findMoveFreeze(client, pathsRes.rows.map((r) => r.path));
              if (frozen) throw Object.assign(new Error(frozen), { statusCode: 409 });
            }

            // Preserve internal keys (e.g. _softDelete) while updating user custom fields
            const mergedCustom: Record<string, unknown> = { ...(cur.custom ?? {}) };
            if (d.custom) {
              for (const key of Object.keys(mergedCustom)) {
                if (!key.startsWith('_')) delete mergedCustom[key];
              }
              for (const [k, v] of Object.entries(d.custom)) {
                if (!k.startsWith('_')) mergedCustom[k] = v;
              }
            }

            const upRes = await client.query<{
              id: string;
              asset_code: string;
              name: string;
              version: number;
            }>(
              `UPDATE app.assets
                  SET name = COALESCE($2, name),
                      description = CASE WHEN $3::boolean THEN $4 ELSE description END,
                      category_id = COALESCE($5::uuid, category_id),
                      sub_category_id = CASE WHEN $6::boolean THEN $7::uuid ELSE sub_category_id END,
                      manufacturer_id = CASE WHEN $8::boolean THEN $9::uuid ELSE manufacturer_id END,
                      model_id = CASE WHEN $10::boolean THEN $11::uuid ELSE model_id END,
                      serial_number = CASE WHEN $12::boolean THEN $13 ELSE serial_number END,
                      branch_id = $14::uuid,
                      location_id = $15::uuid,
                      custodian_employee_id = CASE WHEN $16::boolean THEN $17::uuid ELSE custodian_employee_id END,
                      status = COALESCE($18, status),
                      condition = CASE WHEN $19::boolean THEN $20 ELSE condition END,
                      vendor_id = CASE WHEN $21::boolean THEN $22::uuid ELSE vendor_id END,
                      po_number = CASE WHEN $23::boolean THEN $24 ELSE po_number END,
                      invoice_number = CASE WHEN $25::boolean THEN $26 ELSE invoice_number END,
                      purchase_date = CASE WHEN $27::boolean THEN $28::date ELSE purchase_date END,
                      in_service_date = CASE WHEN $29::boolean THEN $30::date ELSE in_service_date END,
                      cost = CASE WHEN $31::boolean THEN $32::numeric ELSE cost END,
                      book_value = CASE
                        WHEN NOT $31::boolean THEN book_value
                        WHEN $32::numeric IS NULL THEN NULL
                        WHEN book_value IS NULL OR book_value = cost THEN $32::numeric
                        ELSE book_value
                      END,
                      currency = COALESCE($33, currency),
                      gl_account_id = CASE WHEN $34::boolean THEN $35::uuid ELSE gl_account_id END,
                      cost_centre_id = CASE WHEN $36::boolean THEN $37::uuid ELSE cost_centre_id END,
                      depreciation_method = COALESCE($38::app.depreciation_method, depreciation_method),
                      useful_life_months = CASE WHEN $39::boolean THEN $40::int ELSE useful_life_months END,
                      salvage_value = CASE WHEN $41::boolean THEN $42::numeric ELSE salvage_value END,
                      warranty_start = CASE WHEN $43::boolean THEN $44::date ELSE warranty_start END,
                      warranty_end = CASE WHEN $45::boolean THEN $46::date ELSE warranty_end END,
                      amc_end = CASE WHEN $47::boolean THEN $48::date ELSE amc_end END,
                      custom = $49::jsonb,
                      updated_by = $50::uuid
                WHERE id = $1::uuid
                RETURNING id, asset_code, name, version`,
              [
                cur.id,
                d.name ?? null,
                d.description !== undefined,
                cleanOptionalText(d.description),
                d.categoryId ?? null,
                d.subCategoryId !== undefined,
                cleanOptionalUuid(d.subCategoryId),
                d.manufacturerId !== undefined,
                cleanOptionalUuid(d.manufacturerId),
                d.modelId !== undefined,
                cleanOptionalUuid(d.modelId),
                d.serialNumber !== undefined,
                cleanOptionalText(d.serialNumber),
                nextBranchId,
                nextLocationId,
                d.custodianEmployeeId !== undefined,
                cleanOptionalUuid(d.custodianEmployeeId),
                d.status ?? null,
                d.condition !== undefined,
                cleanOptionalText(d.condition),
                d.vendorId !== undefined,
                cleanOptionalUuid(d.vendorId),
                d.poNumber !== undefined,
                cleanOptionalText(d.poNumber),
                d.invoiceNumber !== undefined,
                cleanOptionalText(d.invoiceNumber),
                d.purchaseDate !== undefined,
                cleanOptionalDate(d.purchaseDate),
                d.inServiceDate !== undefined,
                cleanOptionalDate(d.inServiceDate),
                costVal !== undefined,
                costVal ?? null,
                canViewFinancial ? (d.currency ?? null) : null,
                canViewFinancial && d.glAccountId !== undefined,
                canViewFinancial ? cleanOptionalUuid(d.glAccountId) : null,
                d.costCentreId !== undefined,
                cleanOptionalUuid(d.costCentreId),
                canViewFinancial ? (d.depreciationMethod ?? null) : null,
                lifeVal !== undefined,
                lifeVal ? Math.round(lifeVal) : null,
                salvageVal !== undefined,
                salvageVal ?? null,
                d.warrantyStart !== undefined,
                cleanOptionalDate(d.warrantyStart),
                d.warrantyEnd !== undefined,
                cleanOptionalDate(d.warrantyEnd),
                d.amcEnd !== undefined,
                cleanOptionalDate(d.amcEnd),
                JSON.stringify(mergedCustom),
                auth.userId,
              ],
            );

            const row = upRes.rows[0];
            const afterSnap = await loadAssetDiffSnapshot(client, row.id);
            const fieldChanges =
              beforeSnap && afterSnap ? computeAssetFieldDiffs(beforeSnap, afterSnap) : [];
            const changedLabels = fieldChanges.map((c) => c.label);
            const editSummary =
              changedLabels.length > 0
                ? `Updated ${row.asset_code}: ${changedLabels.join(', ')}`
                : `Updated asset ${row.asset_code} (${row.name})`;

            await client.query(
              `INSERT INTO app.asset_history (
                 company_id, asset_id, event_type, payload, actor_user_id
               ) VALUES ($1, $2, 'updated', $3::jsonb, $4)`,
              [
                auth.companyId,
                row.id,
                JSON.stringify({ summary: editSummary, changes: fieldChanges }),
                auth.userId,
              ],
            );

            await client.query(
              `INSERT INTO app.activity_log (
                 company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary, after
               ) VALUES ($1, $2, $3, $4::inet, 'data', 'assets', 'asset.update', 'asset', $5, $6, $7::jsonb)`,
              [
                auth.companyId,
                auth.userId,
                nextBranchId,
                ip,
                row.id,
                editSummary,
                JSON.stringify({ changes: fieldChanges }),
              ],
            );
            await emitEvent(client, auth.companyId, 'asset.updated', { id: row.id, summary: editSummary });

            return {
              id: row.id,
              assetCode: row.asset_code,
              name: row.name,
              version: row.version,
              changes: fieldChanges.filter((c) => canViewFinancial || !c.financial),
            };
          },
        );

        if (!updated) {
          return reply.status(404).send({ error: 'Asset not found or outside your branch scope.' });
        }
        return reply.send({ ok: true, asset: updated });
      } catch (err: unknown) {
        const pgErr = err as { code?: string; statusCode?: number; message?: string };
        if (pgErr.code === '42501') {
          return reply.status(403).send({ error: 'Target location is outside your permitted branch scope.' });
        }
        if (pgErr.statusCode) {
          return reply.status(pgErr.statusCode).send({ error: pgErr.message });
        }
        throw err;
      }
    },
  );

  // ---- POST /api/assets/:idOrCode/soft-delete (Soft Delete - recoverable!) ----
  app.post(
    '/api/assets/:idOrCode/soft-delete',
    { preHandler: [requireAuth, requirePermission('asset.update')] },
    async (request, reply) => {
      const auth = request.auth!;
      const rawParam = ((request.params as { idOrCode: string }).idOrCode ?? '').trim();
      const parsed = softDeleteSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Provide a reason.' });
      }
      const reason = parsed.data.reason;
      const ip = request.ip || null;

      const result = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const whereMatch = isUuid(rawParam) ? `id = $1::uuid` : `asset_code = $1`;
          const curRes = await client.query<{
            id: string;
            asset_code: string;
            name: string;
            branch_id: string;
            status: string;
            is_active: boolean;
          }>(`SELECT id, asset_code, name, branch_id, status, is_active FROM app.assets WHERE ${whereMatch}`, [
            rawParam,
          ]);
          const cur = curRes.rows[0];
          if (!cur) return { status: 'not_found' as const };
          if (!cur.is_active) return { status: 'already_deleted' as const };
          await assertNotLocked(client, [cur.id], ['transfer', 'checkout', 'service', 'disposal'], 'delete the asset');

          const softMeta = {
            deletedAt: new Date().toISOString(),
            deletedBy: auth.userId,
            deletedByName: auth.fullName,
            reason,
            previousStatus: cur.status,
          };

          await client.query(
            `UPDATE app.assets
                SET is_active = false,
                    custom = COALESCE(custom, '{}'::jsonb) || jsonb_build_object('_softDelete', $2::jsonb),
                    updated_by = $3
              WHERE id = $1`,
            [cur.id, JSON.stringify(softMeta), auth.userId],
          );

          await client.query(
            `INSERT INTO app.asset_history (
               company_id, asset_id, event_type, payload, actor_user_id
             ) VALUES ($1, $2, 'status_changed', $3::jsonb, $4)`,
            [
              auth.companyId,
              cur.id,
              JSON.stringify({ summary: `Soft deleted (${reason})`, reason }),
              auth.userId,
            ],
          );

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary, after
             ) VALUES ($1, $2, $3, $4::inet, 'data', 'assets', 'asset.soft_delete', 'asset', $5, $6, $7::jsonb)`,
            [
              auth.companyId,
              auth.userId,
              cur.branch_id,
              ip,
              cur.id,
              `Soft deleted asset ${cur.asset_code} (${cur.name}) — ${reason}`,
              JSON.stringify({ reason }),
            ],
          );

          return { status: 'ok' as const, id: cur.id, assetCode: cur.asset_code, softDelete: softMeta };
        },
      );

      if (result.status === 'not_found') {
        return reply.status(404).send({ error: 'Asset not found or outside your branch scope.' });
      }
      if (result.status === 'already_deleted') {
        return reply.status(409).send({ error: 'Asset is already soft deleted.' });
      }
      return reply.send({ ok: true, ...result });
    },
  );

  // ---- POST /api/assets/:idOrCode/recover (Restore soft-deleted asset!) ----
  app.post(
    '/api/assets/:idOrCode/recover',
    { preHandler: [requireAuth, requirePermission('asset.update')] },
    async (request, reply) => {
      const auth = request.auth!;
      const rawParam = ((request.params as { idOrCode: string }).idOrCode ?? '').trim();
      const ip = request.ip || null;

      const result = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const whereMatch = isUuid(rawParam) ? `id = $1::uuid` : `asset_code = $1`;
          const curRes = await client.query<{
            id: string;
            asset_code: string;
            name: string;
            branch_id: string;
            status: string;
            is_active: boolean;
            custom: Record<string, unknown>;
          }>(`SELECT id, asset_code, name, branch_id, status, is_active, custom FROM app.assets WHERE ${whereMatch}`, [
            rawParam,
          ]);
          const cur = curRes.rows[0];
          if (!cur) return { status: 'not_found' as const };
          if (cur.is_active) return { status: 'already_active' as const };
          if (cur.status === 'reverted') {
            return { status: 'reverted_cannot_recover' as const };
          }

          const softMeta = (cur.custom?._softDelete ?? {}) as { previousStatus?: string };
          const restoredStatus =
            softMeta.previousStatus && softMeta.previousStatus !== 'reverted'
              ? softMeta.previousStatus
              : cur.status;

          await client.query(
            `UPDATE app.assets
                SET is_active = true,
                    status = $2,
                    custom = COALESCE(custom, '{}'::jsonb) - '_softDelete',
                    updated_by = $3
              WHERE id = $1`,
            [cur.id, restoredStatus, auth.userId],
          );

          await client.query(
            `INSERT INTO app.asset_history (
               company_id, asset_id, event_type, payload, actor_user_id
             ) VALUES ($1, $2, 'recovered', $3::jsonb, $4)`,
            [
              auth.companyId,
              cur.id,
              JSON.stringify({ summary: `Recovered soft-deleted asset ${cur.asset_code}` }),
              auth.userId,
            ],
          );

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3, $4::inet, 'data', 'assets', 'asset.recover', 'asset', $5, $6)`,
            [
              auth.companyId,
              auth.userId,
              cur.branch_id,
              ip,
              cur.id,
              `Recovered soft-deleted asset ${cur.asset_code} (${cur.name})`,
            ],
          );

          return { status: 'ok' as const, id: cur.id, assetCode: cur.asset_code };
        },
      );

      if (result.status === 'not_found') {
        return reply.status(404).send({ error: 'Asset not found or outside your branch scope.' });
      }
      if (result.status === 'already_active') {
        return reply.status(409).send({ error: 'Asset is already active.' });
      }
      if (result.status === 'reverted_cannot_recover') {
        return reply.status(409).send({ error: 'Reverted import rows cannot be recovered individually.' });
      }
      return reply.send({ ok: true, id: result.id, assetCode: result.assetCode });
    },
  );

  // ---- POST /api/assets/bulk-soft-delete & /api/assets/bulk-recover ----
  app.post(
    '/api/assets/bulk-soft-delete',
    { preHandler: [requireAuth, requirePermission('asset.update')] },
    async (request, reply) => {
      const auth = request.auth!;
      const parsed = bulkIdsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Provide at least one asset ID.' });
      }
      const reason = parsed.data.reason?.trim() || 'Bulk soft delete from Asset Register';
      const ip = request.ip || null;

      const count = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const softMeta = {
            deletedAt: new Date().toISOString(),
            deletedBy: auth.userId,
            deletedByName: auth.fullName,
            reason,
          };
          const scopedRes = await client.query<{ id: string }>(
            `SELECT id FROM app.assets WHERE id = ANY($1::uuid[]) AND is_active = true`,
            [parsed.data.ids],
          );
          const scopedIds = scopedRes.rows.map((r) => r.id);
          if (scopedIds.length === 0) return 0;
          await assertNotLocked(client, scopedIds, ['transfer', 'checkout', 'service', 'disposal'], 'delete these assets');
          const res = await client.query<{ id: string }>(
            `UPDATE app.assets
                SET is_active = false,
                    custom = COALESCE(custom, '{}'::jsonb) || jsonb_build_object('_softDelete', $2::jsonb || jsonb_build_object('previousStatus', status)),
                    updated_by = $3
              WHERE id = ANY($1::uuid[]) AND is_active = true
              RETURNING id`,
            [scopedIds, JSON.stringify(softMeta), auth.userId],
          );
          if (res.rowCount && res.rowCount > 0) {
            await client.query(
              `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id)
               SELECT $1, id, 'status_changed', $2::jsonb, $3 FROM unnest($4::uuid[]) AS id`,
              [
                auth.companyId,
                JSON.stringify({ summary: `Soft deleted (${reason})`, reason }),
                auth.userId,
                res.rows.map((r) => r.id),
              ],
            );
            await client.query(
              `INSERT INTO app.activity_log (
                 company_id, actor_user_id, ip, category, module, action, entity_type, summary, after
               ) VALUES ($1, $2, $3::inet, 'data', 'assets', 'asset.bulk_soft_delete', 'asset', $4, $5::jsonb)`,
              [
                auth.companyId,
                auth.userId,
                ip,
                `Soft deleted ${res.rowCount} asset(s) — ${reason}`,
                JSON.stringify({ reason }),
              ],
            );
          }
          return res.rowCount ?? 0;
        },
      );

      return reply.send({ ok: true, affected: count });
    },
  );

  app.post(
    '/api/assets/bulk-recover',
    { preHandler: [requireAuth, requirePermission('asset.update')] },
    async (request, reply) => {
      const auth = request.auth!;
      const parsed = bulkIdsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Provide at least one asset ID.' });
      }
      const ip = request.ip || null;

      const count = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const res = await client.query<{ id: string }>(
            `UPDATE app.assets
                SET is_active = true,
                    status = COALESCE(custom->'_softDelete'->>'previousStatus', status),
                    custom = COALESCE(custom, '{}'::jsonb) - '_softDelete',
                    updated_by = $2
              WHERE id = ANY($1::uuid[]) AND is_active = false AND status <> 'reverted'
              RETURNING id`,
            [parsed.data.ids, auth.userId],
          );
          if (res.rowCount && res.rowCount > 0) {
            await client.query(
              `INSERT INTO app.activity_log (
                 company_id, actor_user_id, ip, category, module, action, entity_type, summary
               ) VALUES ($1, $2, $3::inet, 'data', 'assets', 'asset.bulk_recover', 'asset', $4)`,
              [auth.companyId, auth.userId, ip, `Recovered ${res.rowCount} soft-deleted asset(s)`],
            );
          }
          return res.rowCount ?? 0;
        },
      );

      return reply.send({ ok: true, affected: count });
    },
  );

  // ---- POST /api/assets/bulk-update (Bulk assign custodian, move department/location, or edit status/condition) ----
  app.post(
    '/api/assets/bulk-update',
    { preHandler: [requireAuth, requirePermission('asset.update')] },
    async (request, reply) => {
      const auth = request.auth!;
      const parsed = bulkUpdateSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Invalid bulk update payload.' });
      }
      const d = parsed.data;
      const ip = request.ip || null;

      try {
        const affected = await withTenantContext(
          {
            companyId: auth.companyId,
            userId: auth.userId,
            scopeAll: auth.scopeAll,
            scopePaths: auth.scopePaths,
          },
          async (client) => {
            const scopedRes = await client.query<{ id: string; status: string }>(
              `SELECT id, status FROM app.assets WHERE id = ANY($1::uuid[]) AND is_active = true`,
              [d.ids],
            );
            const scopedIds = scopedRes.rows.map((r) => r.id);
            if (scopedIds.length === 0) return 0;
            if (d.status) {
              const blocked = scopedRes.rows.map((r) => managedStatusError(r.status, d.status!)).find(Boolean);
              if (blocked) throw Object.assign(new Error(blocked), { statusCode: 409 });
            }
            if (d.custodianEmployeeId !== undefined) await assertNotLocked(client, scopedIds, ['checkout'], 'change the custodian');
            if (d.locationId) await assertNotLocked(client, scopedIds, ['transfer', 'disposal'], 'move these assets');
            let targetBranchId: string | null = null;
            if (d.locationId) {
              const locRes = await client.query<{ branch_id: string }>(
                `SELECT branch_id FROM app.locations WHERE id = $1 AND is_active = true`,
                [d.locationId],
              );
              if (!locRes.rows[0]) {
                throw Object.assign(new Error('Target location not found or outside branch scope.'), {
                  statusCode: 400,
                });
              }
              targetBranchId = locRes.rows[0].branch_id;

              const pathsRes = await client.query<{ path: string }>(
                `WITH moving AS (
                   SELECT location_path FROM app.assets WHERE id = ANY($1::uuid[]) AND is_active = true AND location_id <> $2
                 )
                 SELECT location_path::text AS path FROM moving
                 UNION SELECT path::text FROM app.locations WHERE id = $2 AND EXISTS (SELECT 1 FROM moving)`,
                [scopedIds, d.locationId],
              );
              const frozen = await findMoveFreeze(client, pathsRes.rows.map((r) => r.path));
              if (frozen) throw Object.assign(new Error(frozen), { statusCode: 409 });
            }

            const res = await client.query<{ id: string }>(
              `UPDATE app.assets
                  SET custodian_employee_id = CASE WHEN $2::boolean THEN $3::uuid ELSE custodian_employee_id END,
                      branch_id = COALESCE($4::uuid, branch_id),
                      location_id = COALESCE($5::uuid, location_id),
                      status = COALESCE($6, status),
                      condition = COALESCE($7, condition),
                      updated_by = $8::uuid
                WHERE id = ANY($1::uuid[]) AND is_active = true
                RETURNING id`,
              [
                scopedIds,
                d.custodianEmployeeId !== undefined,
                d.custodianEmployeeId ?? null,
                targetBranchId,
                d.locationId ?? null,
                d.status ?? null,
                d.condition ?? null,
                auth.userId,
              ],
            );

            const n = res.rowCount ?? 0;
            if (n > 0) {
              const changedParts: string[] = [];
              if (d.custodianEmployeeId !== undefined) changedParts.push('custodian');
              if (d.locationId) changedParts.push('location/department');
              if (d.status) changedParts.push(`status → ${formatStatusLabel(d.status)}`);
              if (d.condition) changedParts.push(`condition → ${d.condition}`);
              await client.query(
                `INSERT INTO app.asset_history (company_id, asset_id, event_type, payload, actor_user_id)
                 SELECT $1, id, 'updated', $2::jsonb, $3 FROM unnest($4::uuid[]) AS id`,
                [
                  auth.companyId,
                  JSON.stringify({ summary: `Bulk updated (${changedParts.join(', ') || 'fields'})` }),
                  auth.userId,
                  res.rows.map((r) => r.id),
                ],
              );
              await client.query(
                `INSERT INTO app.activity_log (
                   company_id, actor_user_id, ip, category, module, action, entity_type, summary
                 ) VALUES ($1, $2, $3::inet, 'data', 'assets', 'asset.bulk_update', 'asset', $4)`,
                [
                  auth.companyId,
                  auth.userId,
                  ip,
                  `Bulk updated ${n} asset(s) (${changedParts.join(', ') || 'fields'})`,
                ],
              );
            }
            return n;
          },
        );

        return reply.send({ ok: true, affected });
      } catch (err: unknown) {
        const pgErr = err as { code?: string; statusCode?: number; message?: string };
        if (pgErr.code === '42501') {
          return reply.status(403).send({ error: 'Target location is outside your permitted branch scope.' });
        }
        if (pgErr.statusCode) {
          return reply.status(pgErr.statusCode).send({ error: pgErr.message });
        }
        throw err;
      }
    },
  );

  // ---- POST /api/assets/export & GET /api/assets/export/:id/download (Formula-safe CSV or PDF) ----
  app.post(
    '/api/assets/export',
    { preHandler: [requireAuth, requirePermission('asset.export')] },
    async (request, reply) => {
      const auth = request.auth!;
      const canViewFinancial = auth.permissions.includes('asset.view_financial');
      const parsed = exportAssetsSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Invalid export filters.' });
      }
      const f = parsed.data;
      const ip = request.ip || null;
      const allowedBranches = auth.scopeAll ? null : auth.branchIds;

      const result = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const { whereSql, params } = buildAssetFilters(
            canViewFinancial ? f : { ...f, glAccountId: undefined },
            allowedBranches,
          );
          const totalRes = await client.query<{ cnt: string }>(
            `SELECT count(*)::text AS cnt FROM app.assets a WHERE ${whereSql}`,
            params,
          );
          const totalCount = Number(totalRes.rows[0].cnt);

          // Cap PDF register at 500 rows (readable report) and CSV at 50,000 rows for instant download
          const rowLimit = f.format === 'pdf' ? 500 : 50_000;
          const rowsRes = await client.query<{
            asset_code: string;
            name: string;
            serial_number: string | null;
            barcode_value: string;
            category_name: string;
            sub_category_name: string | null;
            manufacturer_name: string | null;
            model_name: string | null;
            branch_name: string;
            location_code: string;
            location_name: string;
            custodian_name: string | null;
            status: string;
            tag_state: string;
            current_epc: string | null;
            cost: string | null;
            book_value: string | null;
            currency: string | null;
            purchase_date: string | null;
            warranty_end: string | null;
            gl_code: string | null;
          }>(
            `SELECT
               a.asset_code, a.name, a.serial_number, a.barcode_value,
               c.name AS category_name, sc.name AS sub_category_name,
               mfg.name AS manufacturer_name, mdl.name AS model_name,
               b.name AS branch_name, l.code AS location_code, l.name AS location_name,
               e.full_name AS custodian_name,
               a.status, a.tag_state::text, a.current_epc,
               a.cost::text, a.book_value::text, a.currency,
               a.purchase_date::text, a.warranty_end::text, gl.code AS gl_code
             FROM app.assets a
             JOIN app.branches b ON b.id = a.branch_id
             JOIN app.locations l ON l.id = a.location_id
             JOIN app.categories c ON c.id = a.category_id
             LEFT JOIN app.sub_categories sc ON sc.id = a.sub_category_id
             LEFT JOIN app.manufacturers mfg ON mfg.id = a.manufacturer_id
             LEFT JOIN app.models mdl ON mdl.id = a.model_id
             LEFT JOIN app.employees e ON e.id = a.custodian_employee_id
             LEFT JOIN app.gl_accounts gl ON gl.id = a.gl_account_id
             WHERE ${whereSql}
             ORDER BY a.asset_code ASC
             LIMIT $${params.length + 1}`,
            [...params, rowLimit],
          );

          const dateStr = new Date().toISOString().slice(0, 10);
          const ext = f.format === 'pdf' ? 'pdf' : 'csv';
          const fileName = `rfidams-assets-${f.view}-${dateStr}.${ext}`;
          let buffer: Buffer;

          const companyBaseCurrency =
            (await client.query<{ c: string }>(`SELECT base_currency AS c FROM app.companies LIMIT 1`)).rows[0]?.c ?? 'AED';

          if (f.format === 'pdf') {
            const branding = await loadCompanyPdfBranding(client);
            const rawPdf = await generateAssetsRegisterPdf(
              rowsRes.rows.map((r) => ({
                assetCode: r.asset_code,
                name: r.name,
                categoryName: r.category_name,
                branchName: r.branch_name,
                locationName: r.location_name,
                statusLabel: formatStatusLabel(r.status),
                tagStateLabel: formatTagStateLabel(r.tag_state),
                serialNumber: r.serial_number,
                cost: canViewFinancial && r.cost !== null ? Number(r.cost) : null,
                currency: r.currency ?? companyBaseCurrency,
              })),
              {
                companyName: branding.companyName || auth.companyName,
                generatedBy: auth.fullName,
                scopeLabel:
                  f.view === 'deleted'
                    ? 'Soft-Deleted Assets'
                    : f.view === 'missing'
                    ? 'Missing Assets'
                    : f.view === 'untagged'
                    ? 'Untagged Assets'
                    : f.view === 'checked-out'
                    ? 'Checked-Out Assets'
                    : f.branch === 'all' && auth.scopeAll
                    ? 'All Branches'
                    : 'Filtered Branch',
                totalCount,
                includeFinancial: canViewFinancial,
                primaryColour: branding.primaryColour,
                baseCurrency: companyBaseCurrency,
                hasTemplate: Boolean(branding.templateBuffer),
              },
            );
            buffer = branding.templateBuffer
              ? await applyCompanyPdfTemplate(rawPdf, branding.templateBuffer)
              : rawPdf;
          } else {
            const headers = [
              'Asset Code',
              'Asset Name',
              'Category',
              'Sub-Category',
              'Manufacturer',
              'Model',
              'Serial Number',
              'Branch',
              'Location Code',
              'Location Name',
              'Custodian',
              'Status',
              'Tag State',
              'RFID EPC',
              ...(canViewFinancial ? ['Cost', 'Book Value', 'Currency', 'GL Account'] : []),
              'Purchase Date',
              'Warranty End',
            ];
            const lines = [
              toCsvRow(headers),
              ...rowsRes.rows.map((r) =>
                toCsvRow([
                  r.asset_code,
                  r.name,
                  r.category_name,
                  r.sub_category_name ?? '',
                  r.manufacturer_name ?? '',
                  r.model_name ?? '',
                  r.serial_number ?? '',
                  r.branch_name,
                  r.location_code,
                  r.location_name,
                  r.custodian_name ?? '',
                  formatStatusLabel(r.status),
                  formatTagStateLabel(r.tag_state),
                  r.current_epc ?? '',
                  ...(canViewFinancial
                    ? [r.cost ?? '', r.book_value ?? '', r.currency ?? companyBaseCurrency, r.gl_code ?? '']
                    : []),
                  r.purchase_date ?? '',
                  r.warranty_end ?? '',
                ]),
              ),
            ];
            // UTF-8 BOM so Excel opens cleanly with zero encoding issues
            buffer = Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8');
          }

          const expRes = await client.query<{ id: string; expires_at: Date }>(
            `INSERT INTO app.exports (
               company_id, kind, filters, format, include_asset_rows, status, progress_pct, row_count, requested_by, created_by
             ) VALUES (
               $1, 'asset_register', $2::jsonb, $3::app.export_format, true, 'completed', 100, $4, $5, $5
             ) RETURNING id, expires_at`,
            [
              auth.companyId,
              JSON.stringify({ ...f, fileName, mimeType: f.format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8' }),
              f.format,
              rowsRes.rows.length,
              auth.userId,
            ],
          );

          const exportId = expRes.rows[0].id;
          await mkdir(EXPORT_DIR, { recursive: true });
          await writeFile(path.join(EXPORT_DIR, `${exportId}.${ext}`), buffer);

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3::inet, 'export', 'assets', 'asset.export', 'export', $4, $5)`,
            [
              auth.companyId,
              auth.userId,
              ip,
              exportId,
              `Exported ${rowsRes.rows.length.toLocaleString('en-US')} assets (${f.format.toUpperCase()})`,
            ],
          );

          return {
            id: exportId,
            format: f.format,
            fileName,
            rowCount: rowsRes.rows.length,
            totalMatching: totalCount,
            fileSizeBytes: buffer.length,
            downloadUrl: `/api/assets/export/${exportId}/download`,
            expiresAt: expRes.rows[0].expires_at,
          };
        },
      );

      return reply.status(201).send(result);
    },
  );

  app.get(
    '/api/assets/export/:id/download',
    { preHandler: [requireAuth, requirePermission('asset.export')] },
    async (request, reply) => {
      const auth = request.auth!;
      const exportId = ((request.params as { id: string }).id ?? '').trim();
      if (!isUuid(exportId)) {
        return reply.status(400).send({ error: 'Invalid export ID.' });
      }

      const row = await withTenantContext(
        { companyId: auth.companyId, userId: auth.userId, scopeAll: true },
        async (client) => {
          const res = await client.query<{
            id: string;
            format: string;
            filters: { fileName?: string; mimeType?: string };
            expires_at: Date;
          }>(
            `SELECT id, format::text, filters, expires_at
               FROM app.exports
              WHERE id = $1 AND kind = 'asset_register' AND requested_by = $2`,
            [exportId, auth.userId],
          );
          return res.rows[0] ?? null;
        },
      );

      if (!row) return reply.status(404).send({ error: 'Export not found.' });
      if (new Date(row.expires_at).getTime() < Date.now()) {
        return reply.status(410).send({ error: 'Export link expired. Generate a fresh export.' });
      }

      const ext = row.format === 'pdf' ? 'pdf' : 'csv';
      const fileName = row.filters?.fileName ?? `rfidams-assets-${exportId.slice(0, 8)}.${ext}`;
      const mimeType =
        row.filters?.mimeType ?? (ext === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8');

      try {
        const buffer = await readFile(path.join(EXPORT_DIR, `${exportId}.${ext}`));
        return reply
          .header('Content-Type', mimeType)
          .header('Content-Disposition', `attachment; filename="${fileName}"`)
          .header('Cache-Control', 'no-store')
          .send(buffer);
      } catch {
        return reply.status(404).send({ error: 'Export file is no longer cached. Generate a fresh export.' });
      }
    },
  );

  // ---- POST /api/assets/:id/duplicate (quickly add 1..50 identical copies of an existing asset) ----
  const duplicateAssetSchema = z.object({
    quantity: z.number().int().min(1, 'Quantity must be at least 1').max(50, 'Maximum 50 copies at once'),
    codePrefix: z.string().trim().max(48).optional().or(z.literal('')),
    locationId: z.string().uuid().optional().nullable().or(z.literal('')),
  });

  app.post(
    '/api/assets/:id/duplicate',
    { preHandler: [requireAuth, requirePermission('asset.create')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { id } = request.params as { id: string };
      if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid asset ID.' });

      const parsed = duplicateAssetSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid duplicate request.',
        });
      }

      const { quantity, codePrefix, locationId } = parsed.data;
      const ip = request.ip || null;

      try {
        const result = await withTenantContext(
          {
            companyId: auth.companyId,
            userId: auth.userId,
            scopeAll: auth.scopeAll,
            scopePaths: auth.scopePaths,
          },
          async (client) => {
            const srcRes = await client.query<{
              id: string;
              asset_code: string;
              name: string;
              description: string | null;
              category_id: string;
              sub_category_id: string | null;
              manufacturer_id: string | null;
              model_id: string | null;
              branch_id: string;
              location_id: string;
              location_path: string;
              status: string;
              condition: string | null;
              vendor_id: string | null;
              po_number: string | null;
              invoice_number: string | null;
              purchase_date: string | null;
              in_service_date: string | null;
              cost: string | null;
              currency: string;
              gl_account_id: string | null;
              cost_centre_id: string | null;
              depreciation_method: string;
              useful_life_months: number | null;
              salvage_value: string | null;
              book_value: string | null;
              warranty_start: string | null;
              warranty_end: string | null;
              amc_end: string | null;
              custom: Record<string, unknown> | null;
            }>(
              `SELECT id, asset_code, name, description,
                      category_id, sub_category_id, manufacturer_id, model_id,
                      branch_id, location_id, location_path::text AS location_path,
                      status::text AS status, condition,
                      vendor_id, po_number, invoice_number,
                      purchase_date::text AS purchase_date, in_service_date::text AS in_service_date,
                      cost::text AS cost, currency, gl_account_id, cost_centre_id,
                      depreciation_method::text AS depreciation_method, useful_life_months,
                      salvage_value::text AS salvage_value, book_value::text AS book_value,
                      warranty_start::text AS warranty_start, warranty_end::text AS warranty_end,
                      amc_end::text AS amc_end, custom
                 FROM app.assets
                WHERE id = $1 AND is_active = true`,
              [id],
            );
            const src = srcRes.rows[0];
            if (!src) {
              throw Object.assign(new Error('Source asset not found or outside your permitted scope.'), {
                statusCode: 404,
              });
            }

            let targetBranchId = src.branch_id;
            let targetLocationId = src.location_id;
            let targetLocationPath = src.location_path;

            const overrideLocId = cleanOptionalUuid(locationId);
            if (overrideLocId && overrideLocId !== src.location_id) {
              const locRes = await client.query<{ id: string; branch_id: string; path: string }>(
                `SELECT id, branch_id, path::text FROM app.locations WHERE id = $1 AND is_active = true`,
                [overrideLocId],
              );
              const loc = locRes.rows[0];
              if (!loc) {
                throw Object.assign(new Error('Selected location not found or outside your permitted scope.'), {
                  statusCode: 400,
                });
              }
              targetBranchId = loc.branch_id;
              targetLocationId = loc.id;
              targetLocationPath = loc.path;
            }

            // Use a clean operational default if source is in a managed/lifecycle state
            const safeStatus = ['in_use', 'in_store'].includes(src.status) ? src.status : 'in_use';

            // If a custom prefix is supplied (e.g. "MON" or "BCHAIR"), find the next free sequential suffix
            const cleanPrefix = codePrefix?.trim().replace(/-+$/, '').toUpperCase() || '';
            let nextSeq = 1;
            let padWidth = 2;
            if (cleanPrefix) {
              const escapedPrefix = cleanPrefix.replace(/[\\%_]/g, (c) => `\\${c}`);
              const existing = await client.query<{ asset_code: string }>(
                `SELECT asset_code FROM app.assets WHERE asset_code LIKE $1`,
                [`${escapedPrefix}-%`],
              );
              for (const r of existing.rows) {
                const m = r.asset_code.slice(cleanPrefix.length + 1).match(/^(\d+)$/);
                if (m) {
                  const n = Number(m[1]);
                  if (Number.isFinite(n) && n >= nextSeq) nextSeq = n + 1;
                  if (m[1].length > padWidth) padWidth = m[1].length;
                }
              }
            }

            const createdRows: Array<{ id: string; assetCode: string; name: string }> = [];
            for (let i = 0; i < quantity; i++) {
              let code: string;
              if (cleanPrefix) {
                let candidate = '';
                for (let tries = 0; tries < 200; tries++) {
                  const c = `${cleanPrefix}-${String(nextSeq).padStart(padWidth, '0')}`;
                  nextSeq++;
                  const dup = await assetCodeExistsCompanyWide(client, c);
                  if (!dup) {
                    candidate = c;
                    break;
                  }
                }
                if (!candidate) {
                  throw Object.assign(new Error(`Could not find a free code for prefix "${cleanPrefix}".`), {
                    statusCode: 409,
                  });
                }
                code = candidate;
              } else {
                code = await generateNextAssetCode(client, targetBranchId);
              }

              const insRes = await client.query<{ id: string; asset_code: string; name: string }>(
                `INSERT INTO app.assets (
                   company_id, asset_code, name, description,
                   category_id, sub_category_id, manufacturer_id, model_id, serial_number,
                   branch_id, location_id, location_path, custodian_employee_id,
                   status, condition, tag_state, barcode_value, qr_value,
                   vendor_id, po_number, invoice_number, purchase_date, in_service_date,
                   cost, currency, gl_account_id, cost_centre_id,
                   depreciation_method, useful_life_months, salvage_value, book_value,
                   warranty_start, warranty_end, amc_end, custom,
                   is_active, created_by, updated_by
                 ) VALUES (
                   $1, $2, $3, $4,
                   $5, $6, $7, $8, NULL,
                   $9, $10, $11::ltree, NULL,
                   $12, $13, 'not_tagged', $2, $2,
                   $14, $15, $16, $17::date, $18::date,
                   $19, $20, $21, $22,
                   $23::app.depreciation_method, $24, $25, $26,
                   $27::date, $28::date, $29::date, $30::jsonb,
                   true, $31, $31
                 ) RETURNING id, asset_code, name`,
                [
                  auth.companyId,
                  code,
                  src.name,
                  src.description,
                  src.category_id,
                  src.sub_category_id,
                  src.manufacturer_id,
                  src.model_id,
                  targetBranchId,
                  targetLocationId,
                  targetLocationPath,
                  safeStatus,
                  src.condition,
                  src.vendor_id,
                  src.po_number,
                  src.invoice_number,
                  src.purchase_date,
                  src.in_service_date,
                  src.cost,
                  src.currency,
                  src.gl_account_id,
                  src.cost_centre_id,
                  src.depreciation_method || 'straight_line',
                  src.useful_life_months,
                  src.salvage_value,
                  src.book_value ?? src.cost,
                  src.warranty_start,
                  src.warranty_end,
                  src.amc_end,
                  JSON.stringify(stripInternalCustom(src.custom)),
                  auth.userId,
                ],
              );

              const row = insRes.rows[0];
              createdRows.push({ id: row.id, assetCode: row.asset_code, name: row.name });
              await emitEvent(client, auth.companyId, 'asset.created', {
                id: row.id,
                code: row.asset_code,
                name: row.name,
              });

              await client.query(
                `INSERT INTO app.asset_history (
                   company_id, asset_id, event_type, payload, actor_user_id
                 ) VALUES ($1, $2, 'created', $3::jsonb, $4)`,
                [
                  auth.companyId,
                  row.id,
                  JSON.stringify({ summary: `Added copy ${row.asset_code} from ${src.asset_code} (${row.name})` }),
                  auth.userId,
                ],
              );
            }

            await client.query(
              `INSERT INTO app.activity_log (
                 company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary
               ) VALUES ($1, $2, $3, $4::inet, 'data', 'assets', 'asset.duplicate', 'asset', $5, $6)`,
              [
                auth.companyId,
                auth.userId,
                targetBranchId,
                ip,
                src.id,
                `Added ${createdRows.length} cop${createdRows.length === 1 ? 'y' : 'ies'} of ${src.asset_code} (${src.name}): ${createdRows.map((r) => r.assetCode).join(', ')}`,
              ],
            );

            return { count: createdRows.length, created: createdRows, sourceCode: src.asset_code, sourceName: src.name };
          },
        );

        return reply.status(201).send(result);
      } catch (err) {
        const e = err as { statusCode?: number; code?: string; message?: string };
        if (e.statusCode) return reply.status(e.statusCode).send({ error: e.message });
        if (e.code === '42501') return reply.status(403).send({ error: 'Target location is outside your permitted branch scope.' });
        if (e.code === '23505') return reply.status(409).send({ error: 'Duplicate asset code conflict. Try again.' });
        request.log.error(err, 'POST /api/assets/:id/duplicate failed');
        return reply.status(500).send({ error: 'Could not duplicate asset.' });
      }
    },
  );
}
