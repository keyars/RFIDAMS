import { memoQuery } from '../lib/memo.js';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { generateRevertKey, normalizeRevertKey, parseCsv, toCsvRow } from '../lib/csv.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { sha256Hex } from '../security/crypto.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

const VALID_LISTS = [
  'categories',
  'sub-categories',
  'manufacturers',
  'models',
  'vendors',
  'general-ledgers',
  'cost-centres',
  'employees',
  'custom-fields',
  'lookup-lists',
  'tag-types',
] as const;

type MasterSlug = (typeof VALID_LISTS)[number];

function isValidMasterSlug(v: string): v is MasterSlug {
  return (VALID_LISTS as readonly string[]).includes(v);
}

const LOOKUP_LIST_META: Array<{ listType: string; name: string; usedIn: string }> = [
  { listType: 'asset_status', name: 'Asset status', usedIn: 'Assets, audits' },
  { listType: 'condition', name: 'Condition', usedIn: 'Assets' },
  { listType: 'disposal_reason', name: 'Disposal reason', usedIn: 'Disposals' },
  { listType: 'missing_reason', name: 'Missing reason', usedIn: 'Missing workbench' },
  { listType: 'transfer_reason', name: 'Transfer reason', usedIn: 'Transfers' },
  { listType: 'move_reason', name: 'Move reason', usedIn: 'Moves' },
  { listType: 'write_off_reason', name: 'Write-off reason', usedIn: 'Write-offs' },
  { listType: 'issue_reason', name: 'Issue reason', usedIn: 'Asset issues' },
  { listType: 'maintenance_type', name: 'Maintenance type', usedIn: 'Maintenance' },
];

const LOOKUP_TYPES = LOOKUP_LIST_META.map((m) => m.listType) as [string, ...string[]];

const DEPRECIATION_METHODS = ['none', 'straight_line', 'declining_balance'] as const;
const GL_TYPES = ['asset', 'accumulated_depreciation', 'depreciation_expense', 'disposal'] as const;
const FIELD_TYPES = ['text', 'number', 'date', 'dropdown', 'boolean', 'file'] as const;
const TAG_SURFACES = ['on_metal', 'label', 'hard_tag', 'cable_tie', 'laundry', 'high_temp', 'other'] as const;

const GL_TYPE_LABELS: Record<string, string> = {
  asset: 'Asset',
  accumulated_depreciation: 'Accum. depreciation',
  depreciation_expense: 'Expense',
  disposal: 'Disposal',
};

const SURFACE_LABELS: Record<string, string> = {
  on_metal: 'Metal (on-metal)',
  label: 'Paper / plastic label',
  hard_tag: 'Hard tag (screw-mount)',
  cable_tie: 'Cable-tie',
  laundry: 'Laundry / textile',
  high_temp: 'High-temp / autoclave',
  other: 'Other',
};

const FIELD_TYPE_LABELS: Record<string, string> = {
  text: 'Text',
  number: 'Number',
  date: 'Date',
  dropdown: 'Dropdown',
  boolean: 'Yes / No',
  file: 'File',
};

function formatDepreciationLabel(method: string | null, months: number | null): string {
  if (!method || method === 'none') return 'None';
  const label = method === 'straight_line' ? 'Straight-line' : 'Declining';
  return months ? `${label} · ${months} mo` : label;
}

function cleanOptStr(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t === '' ? null : t;
}

function cleanOptUuid(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return isUuid(t) ? t : null;
}

function cleanOptInt(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function cleanOptNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function mapRouteError(err: unknown, duplicateMsg?: string): { status: number; error: string } | null {
  if (err instanceof HttpError) {
    return { status: err.status, error: err.message };
  }
  if (err instanceof z.ZodError) {
    return { status: 400, error: err.issues[0]?.message ?? 'Validation failed.' };
  }
  const pgErr = err as { code?: string };
  switch (pgErr.code) {
    case '23505':
      return { status: 409, error: duplicateMsg ?? 'A record with that code, name, or key already exists.' };
    case '23503':
      return { status: 400, error: 'One of the referenced parent/lookup IDs was not found.' };
    case '23514':
    case '22P02':
    case '22007':
    case '22008':
      return { status: 400, error: 'Invalid field value or format.' };
    case '42501':
      return { status: 403, error: 'Permission denied by database policy.' };
    default:
      return null;
  }
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, '\\$&');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const MAX_CSV_BYTES = 2 * 1024 * 1024;

// ---- Zod schemas per master ----
const categorySchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(2).max(120),
  icon: z.string().trim().max(40).nullable().optional(),
  colour: z.string().trim().max(24).nullable().optional(),
  defaultDepreciationMethod: z.enum(DEPRECIATION_METHODS).optional().default('none'),
  defaultUsefulLifeMonths: z.number().int().min(1).max(600).nullable().optional(),
  defaultSalvagePct: z.number().min(0).max(100).nullable().optional(),
  defaultGlAccountId: z.string().uuid().nullable().optional(),
  defaultTagTypeId: z.string().uuid().nullable().optional(),
  defaultAuditFrequencyDays: z.number().int().min(1).max(730).nullable().optional(),
  version: z.number().int().positive().optional(),
});

const subCategorySchema = z.object({
  categoryId: z.string().uuid('Select a parent category'),
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(2).max(120),
  depreciationMethod: z.enum(DEPRECIATION_METHODS).nullable().optional(),
  usefulLifeMonths: z.number().int().min(1).max(600).nullable().optional(),
  salvagePct: z.number().min(0).max(100).nullable().optional(),
  glAccountId: z.string().uuid().nullable().optional(),
  tagTypeId: z.string().uuid().nullable().optional(),
  auditFrequencyDays: z.number().int().min(1).max(730).nullable().optional(),
  version: z.number().int().positive().optional(),
});

const manufacturerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  country: z.string().trim().max(2).nullable().optional(),
  website: z.string().trim().max(200).nullable().optional(),
  supportEmail: z.string().trim().max(160).nullable().optional(),
  supportPhone: z.string().trim().max(60).nullable().optional(),
  supportPortal: z.string().trim().max(200).nullable().optional(),
  version: z.number().int().positive().optional(),
});

const modelSchema = z.object({
  manufacturerId: z.string().uuid('Select a manufacturer'),
  name: z.string().trim().min(1).max(140),
  categoryId: z.string().uuid().nullable().optional(),
  specsText: z.string().trim().max(500).nullable().optional(),
  version: z.number().int().positive().optional(),
});

const vendorSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(2).max(140),
  contactPerson: z.string().trim().max(120).nullable().optional(),
  contactEmail: z.string().trim().max(160).nullable().optional(),
  contactPhone: z.string().trim().max(60).nullable().optional(),
  taxNumber: z.string().trim().max(60).nullable().optional(),
  paymentTerms: z.string().trim().max(60).nullable().optional(),
  isServiceProvider: z.boolean().optional().default(false),
  notes: z.string().trim().max(1000).nullable().optional(),
  version: z.number().int().positive().optional(),
});

const glAccountSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(2).max(140),
  type: z.enum(GL_TYPES),
  externalRef: z.string().trim().max(80).nullable().optional(),
  version: z.number().int().positive().optional(),
});

const costCentreSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(2).max(140),
  version: z.number().int().positive().optional(),
});

const employeeSchema = z.object({
  employeeCode: z.string().trim().min(1).max(40),
  fullName: z.string().trim().min(2).max(140),
  branchId: z.string().uuid().nullable().optional(),
  departmentLocationId: z.string().uuid().nullable().optional(),
  jobTitle: z.string().trim().max(120).nullable().optional(),
  email: z.string().trim().max(160).nullable().optional(),
  phone: z.string().trim().max(60).nullable().optional(),
  badgeValue: z.string().trim().max(80).nullable().optional(),
  leftOn: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  version: z.number().int().positive().optional(),
});

const customFieldSchema = z
  .object({
    scopeType: z.enum(['category', 'sub_category']).default('category'),
    scopeId: z.string().uuid('Select a category or sub-category'),
    key: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{1,40}$/, 'Key must start with a lowercase letter and use only a-z, 0-9, _ (2–41 chars)'),
    label: z.string().trim().min(1).max(100),
    fieldType: z.enum(FIELD_TYPES),
    options: z.array(z.string().trim().min(1)).nullable().optional(),
    isMandatory: z.boolean().optional().default(false),
    showOnMobile: z.boolean().optional().default(false),
    sortOrder: z.number().int().min(0).max(999).optional(),
    version: z.number().int().positive().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.fieldType === 'dropdown' && (!val.options || val.options.length < 1)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['options'],
        message: 'Dropdown fields require at least one option.',
      });
    }
  });

const lookupValueSchema = z.object({
  listType: z.enum(LOOKUP_TYPES),
  code: z.string().trim().min(1).max(60),
  label: z.string().trim().min(1).max(120),
  colour: z.string().trim().max(24).nullable().optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
  version: z.number().int().positive().optional(),
});

const tagTypeSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(2).max(120),
  surface: z.enum(TAG_SURFACES),
  widthMm: z.number().positive().max(1000),
  heightMm: z.number().positive().max(1000),
  chip: z.string().trim().max(80).nullable().optional(),
  epcBits: z.number().int().min(64).max(512).optional().default(96),
  userMemoryBits: z.number().int().min(0).max(4096).nullable().optional(),
  supportsLock: z.boolean().optional().default(true),
  notes: z.string().trim().max(500).nullable().optional(),
  version: z.number().int().positive().optional(),
});

const reorderFieldsSchema = z.object({
  scopeType: z.enum(['category', 'sub_category']),
  scopeId: z.string().uuid(),
  orderedIds: z.array(z.string().uuid()).min(1).max(200),
});

const importPreviewSchema = z.object({
  fileName: z.string().trim().min(1).max(200).default('masters_import.csv'),
  csvText: z
    .string()
    .min(1, 'Upload or paste a CSV file with a header row and at least one row')
    .refine((s) => Buffer.byteLength(s, 'utf8') <= MAX_CSV_BYTES, 'CSV file exceeds maximum size of 2 MB'),
});

const importCommitSchema = importPreviewSchema.extend({
  skipErrors: z.boolean().optional().default(true),
  revertWindowMinutes: z.number().int().min(1).max(10_080).optional().default(24 * 60),
});

const importRevertSchema = z.object({
  revertKey: z.string().trim().min(4, 'Enter the Revert Key issued on commit'),
});

function tableForSlug(slug: MasterSlug): string {
  const map: Record<MasterSlug, string> = {
    categories: 'app.categories',
    'sub-categories': 'app.sub_categories',
    manufacturers: 'app.manufacturers',
    models: 'app.models',
    vendors: 'app.vendors',
    'general-ledgers': 'app.gl_accounts',
    'cost-centres': 'app.cost_centres',
    employees: 'app.employees',
    'custom-fields': 'app.custom_field_defs',
    'lookup-lists': 'app.lookup_values',
    'tag-types': 'app.tag_types',
  };
  return map[slug];
}

function importKindForSlug(slug: MasterSlug): string {
  const map: Record<MasterSlug, string> = {
    categories: 'categories',
    'sub-categories': 'sub_categories',
    manufacturers: 'manufacturers',
    models: 'models',
    vendors: 'vendors',
    'general-ledgers': 'gl_accounts',
    'cost-centres': 'cost_centres',
    employees: 'employees',
    'custom-fields': 'categories',
    'lookup-lists': 'categories',
    'tag-types': 'categories',
  };
  return map[slug];
}

interface MasterImportRow {
  rowNumber: number;
  action: 'new' | 'update' | 'error';
  keyLabel: string;
  nameLabel: string;
  message: string;
  data: Record<string, unknown>;
  existingId?: string;
}

async function validateMasterImport(
  client: PoolClient,
  slug: MasterSlug,
  csvText: string,
  scope: { scopeAll: boolean; branchIds: string[] },
): Promise<{
  headers: string[];
  totalRows: number;
  newCount: number;
  updateCount: number;
  errorCount: number;
  rows: MasterImportRow[];
  errorCsvText: string;
}> {
  const parsed = parseCsv(csvText);
  if (parsed.length < 2) {
    return {
      headers: parsed[0] ?? [],
      totalRows: 0,
      newCount: 0,
      updateCount: 0,
      errorCount: 0,
      rows: [],
      errorCsvText: '',
    };
  }

  const headers = parsed[0].map((h) => h.trim());
  const norm = headers.map((h) => h.toLowerCase());
  const col = (aliases: string[]) => norm.findIndex((h) => aliases.includes(h));
  const val = (cells: string[], idx: number) => (idx >= 0 ? (cells[idx] ?? '').trim() : '');

  const rows: MasterImportRow[] = [];
  const errorLines: string[] = [toCsvRow([...headers, 'Import Error'])];

  // Preload lookups depending on slug
  const existingMap = new Map<string, string>();
  const existingBranchMap = new Map<string, string | null>();
  const parentMap = new Map<string, string>();
  const branchMap = new Map<string, string>();

  if (slug === 'categories') {
    const r = await client.query<{ id: string; code: string }>(`SELECT id, code FROM app.categories`);
    r.rows.forEach((x) => existingMap.set(x.code.toUpperCase(), x.id));
  } else if (slug === 'sub-categories') {
    const c = await client.query<{ id: string; code: string; name: string }>(`SELECT id, code, name FROM app.categories`);
    c.rows.forEach((x) => {
      parentMap.set(x.code.toUpperCase(), x.id);
      parentMap.set(x.name.toLowerCase(), x.id);
    });
    const r = await client.query<{ id: string; category_id: string; code: string }>(
      `SELECT id, category_id, code FROM app.sub_categories`,
    );
    r.rows.forEach((x) => existingMap.set(`${x.category_id}:${x.code.toUpperCase()}`, x.id));
  } else if (slug === 'manufacturers') {
    const r = await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.manufacturers`);
    r.rows.forEach((x) => existingMap.set(x.name.toLowerCase(), x.id));
  } else if (slug === 'models') {
    const m = await client.query<{ id: string; name: string }>(`SELECT id, name FROM app.manufacturers`);
    m.rows.forEach((x) => parentMap.set(x.name.toLowerCase(), x.id));
    const c = await client.query<{ id: string; code: string; name: string }>(`SELECT id, code, name FROM app.categories`);
    c.rows.forEach((x) => {
      branchMap.set(x.code.toUpperCase(), x.id);
      branchMap.set(x.name.toLowerCase(), x.id);
    });
    const r = await client.query<{ id: string; manufacturer_id: string; name: string }>(
      `SELECT id, manufacturer_id, name FROM app.models`,
    );
    r.rows.forEach((x) => existingMap.set(`${x.manufacturer_id}:${x.name.toLowerCase()}`, x.id));
  } else if (slug === 'vendors') {
    const r = await client.query<{ id: string; code: string }>(`SELECT id, code FROM app.vendors`);
    r.rows.forEach((x) => existingMap.set(x.code.toUpperCase(), x.id));
  } else if (slug === 'general-ledgers') {
    const r = await client.query<{ id: string; code: string }>(`SELECT id, code FROM app.gl_accounts`);
    r.rows.forEach((x) => existingMap.set(x.code.toUpperCase(), x.id));
  } else if (slug === 'cost-centres') {
    const r = await client.query<{ id: string; code: string }>(`SELECT id, code FROM app.cost_centres`);
    r.rows.forEach((x) => existingMap.set(x.code.toUpperCase(), x.id));
  } else if (slug === 'employees') {
    const b = await client.query<{ id: string; code: string; name: string }>(`SELECT id, code, name FROM app.branches`);
    b.rows.forEach((x) => {
      branchMap.set(x.code.toUpperCase(), x.id);
      branchMap.set(x.name.toLowerCase(), x.id);
    });
    const r = await client.query<{ id: string; employee_code: string; branch_id: string | null }>(
      `SELECT id, employee_code, branch_id FROM app.employees`,
    );
    r.rows.forEach((x) => {
      existingMap.set(x.employee_code.toUpperCase(), x.id);
      existingBranchMap.set(x.id, x.branch_id);
    });
  } else if (slug === 'tag-types') {
    const r = await client.query<{ id: string; code: string }>(`SELECT id, code FROM app.tag_types`);
    r.rows.forEach((x) => existingMap.set(x.code.toUpperCase(), x.id));
  }

  const seenKeys = new Set<string>();

  for (let i = 1; i < parsed.length; i++) {
    const cells = parsed[i];
    const rowNumber = i + 1;

    const pushErr = (keyLabel: string, nameLabel: string, msg: string) => {
      rows.push({ rowNumber, action: 'error', keyLabel, nameLabel, message: msg, data: {} });
      errorLines.push(toCsvRow([...cells, msg]));
    };

    if (slug === 'categories') {
      const code = val(cells, col(['code', 'category code'])).toUpperCase();
      const name = val(cells, col(['name', 'category', 'category name']));
      const depRaw = val(cells, col(['depreciation', 'depreciation method', 'default_depreciation_method'])).toLowerCase();
      const life = cleanOptInt(val(cells, col(['useful life months', 'useful_life_months', 'life months'])));
      const audit = cleanOptInt(val(cells, col(['audit frequency days', 'audit_frequency_days', 'audit every'])));
      if (!code || !name) {
        pushErr(code || '—', name || '—', 'Required column "Code" or "Name" is empty.');
        continue;
      }
      if (seenKeys.has(code)) {
        pushErr(code, name, `Duplicate code "${code}" inside this CSV.`);
        continue;
      }
      seenKeys.add(code);
      const dep = (DEPRECIATION_METHODS as readonly string[]).includes(depRaw) ? depRaw : 'none';
      const existingId = existingMap.get(code);
      rows.push({
        rowNumber,
        action: existingId ? 'update' : 'new',
        keyLabel: code,
        nameLabel: name,
        message: existingId ? 'Updates existing category' : 'Creates new category',
        existingId,
        data: { code, name, dep, life, audit },
      });
    } else if (slug === 'sub-categories') {
      const catRef = val(cells, col(['category code', 'category', 'category_code']));
      const code = val(cells, col(['code', 'sub-category code', 'sub_category_code'])).toUpperCase();
      const name = val(cells, col(['name', 'sub-category', 'sub-category name']));
      const audit = cleanOptInt(val(cells, col(['audit frequency days', 'audit_frequency_days'])));
      const categoryId = parentMap.get(catRef.toUpperCase()) ?? parentMap.get(catRef.toLowerCase());
      if (!code || !name || !categoryId) {
        pushErr(code || '—', name || '—', !categoryId ? `Category "${catRef}" not found.` : 'Code and Name are required.');
        continue;
      }
      const key = `${categoryId}:${code}`;
      if (seenKeys.has(key)) {
        pushErr(code, name, `Duplicate sub-category "${code}" inside CSV.`);
        continue;
      }
      seenKeys.add(key);
      const existingId = existingMap.get(key);
      rows.push({
        rowNumber,
        action: existingId ? 'update' : 'new',
        keyLabel: code,
        nameLabel: name,
        message: existingId ? 'Updates existing sub-category' : 'Creates new sub-category',
        existingId,
        data: { categoryId, code, name, audit },
      });
    } else if (slug === 'manufacturers') {
      const name = val(cells, col(['name', 'manufacturer', 'manufacturer name']));
      const country = val(cells, col(['country'])).toUpperCase().slice(0, 2) || null;
      const website = val(cells, col(['website'])) || null;
      if (!name) {
        pushErr('—', '—', 'Required column "Name" is empty.');
        continue;
      }
      const key = name.toLowerCase();
      if (seenKeys.has(key)) {
        pushErr(name, name, `Duplicate manufacturer "${name}" inside CSV.`);
        continue;
      }
      seenKeys.add(key);
      const existingId = existingMap.get(key);
      rows.push({
        rowNumber,
        action: existingId ? 'update' : 'new',
        keyLabel: country ?? '—',
        nameLabel: name,
        message: existingId ? 'Updates existing manufacturer' : 'Creates new manufacturer',
        existingId,
        data: { name, country, website },
      });
    } else if (slug === 'models') {
      const mfgRef = val(cells, col(['manufacturer', 'manufacturer name']));
      const name = val(cells, col(['name', 'model', 'model name']));
      const catRef = val(cells, col(['category', 'category code']));
      const mfgId = parentMap.get(mfgRef.toLowerCase());
      if (!name || !mfgId) {
        pushErr(mfgRef || '—', name || '—', !mfgId ? `Manufacturer "${mfgRef}" not found.` : 'Model name is required.');
        continue;
      }
      const key = `${mfgId}:${name.toLowerCase()}`;
      if (seenKeys.has(key)) {
        pushErr(mfgRef, name, `Duplicate model "${name}" inside CSV.`);
        continue;
      }
      seenKeys.add(key);
      const categoryId = catRef ? (branchMap.get(catRef.toUpperCase()) ?? branchMap.get(catRef.toLowerCase()) ?? null) : null;
      const existingId = existingMap.get(key);
      rows.push({
        rowNumber,
        action: existingId ? 'update' : 'new',
        keyLabel: mfgRef,
        nameLabel: name,
        message: existingId ? 'Updates existing model' : 'Creates new model',
        existingId,
        data: { manufacturerId: mfgId, name, categoryId },
      });
    } else if (slug === 'vendors') {
      const code = val(cells, col(['code', 'vendor code'])).toUpperCase();
      const name = val(cells, col(['name', 'vendor', 'vendor name']));
      const taxNumber = val(cells, col(['tax number', 'tax_number'])) || null;
      const paymentTerms = val(cells, col(['payment terms', 'payment_terms'])) || null;
      if (!code || !name) {
        pushErr(code || '—', name || '—', 'Required column "Code" or "Name" is empty.');
        continue;
      }
      if (seenKeys.has(code)) {
        pushErr(code, name, `Duplicate vendor code "${code}" inside CSV.`);
        continue;
      }
      seenKeys.add(code);
      const existingId = existingMap.get(code);
      rows.push({
        rowNumber,
        action: existingId ? 'update' : 'new',
        keyLabel: code,
        nameLabel: name,
        message: existingId ? 'Updates existing vendor' : 'Creates new vendor',
        existingId,
        data: { code, name, taxNumber, paymentTerms },
      });
    } else if (slug === 'general-ledgers') {
      const code = val(cells, col(['code', 'gl code', 'gl_code'])).toUpperCase();
      const name = val(cells, col(['name', 'account name']));
      const typeRaw = val(cells, col(['type', 'account type'])).toLowerCase() || 'asset';
      const externalRef = val(cells, col(['external ref', 'external_ref', 'erp ref'])) || null;
      if (!code || !name) {
        pushErr(code || '—', name || '—', 'Required column "Code" or "Name" is empty.');
        continue;
      }
      if (!(GL_TYPES as readonly string[]).includes(typeRaw)) {
        pushErr(code, name, `Invalid GL type "${typeRaw}". Use: ${GL_TYPES.join(', ')}.`);
        continue;
      }
      if (seenKeys.has(code)) {
        pushErr(code, name, `Duplicate GL code "${code}" inside CSV.`);
        continue;
      }
      seenKeys.add(code);
      const existingId = existingMap.get(code);
      rows.push({
        rowNumber,
        action: existingId ? 'update' : 'new',
        keyLabel: code,
        nameLabel: name,
        message: existingId ? 'Updates existing GL account' : 'Creates new GL account',
        existingId,
        data: { code, name, type: typeRaw, externalRef },
      });
    } else if (slug === 'cost-centres') {
      const code = val(cells, col(['code', 'cost centre code'])).toUpperCase();
      const name = val(cells, col(['name', 'cost centre', 'cost centre name']));
      if (!code || !name) {
        pushErr(code || '—', name || '—', 'Required column "Code" or "Name" is empty.');
        continue;
      }
      if (seenKeys.has(code)) {
        pushErr(code, name, `Duplicate cost centre code "${code}" inside CSV.`);
        continue;
      }
      seenKeys.add(code);
      const existingId = existingMap.get(code);
      rows.push({
        rowNumber,
        action: existingId ? 'update' : 'new',
        keyLabel: code,
        nameLabel: name,
        message: existingId ? 'Updates existing cost centre' : 'Creates new cost centre',
        existingId,
        data: { code, name },
      });
    } else if (slug === 'employees') {
      const code = val(cells, col(['employee code', 'employee_code', 'code'])).toUpperCase();
      const fullName = val(cells, col(['full name', 'full_name', 'name']));
      const branchRef = val(cells, col(['branch', 'branch code']));
      const jobTitle = val(cells, col(['job title', 'job_title', 'title'])) || null;
      const email = val(cells, col(['email', 'work email'])) || null;
      const phone = val(cells, col(['phone'])) || null;
      const badgeValue = val(cells, col(['badge', 'badge value', 'badge_value'])) || null;
      if (!code || !fullName) {
        pushErr(code || '—', fullName || '—', 'Required column "Employee Code" or "Full Name" is empty.');
        continue;
      }
      if (seenKeys.has(code)) {
        pushErr(code, fullName, `Duplicate employee code "${code}" inside CSV.`);
        continue;
      }
      seenKeys.add(code);
      const branchId = branchRef
        ? (branchMap.get(branchRef.toUpperCase()) ?? branchMap.get(branchRef.toLowerCase()) ?? null)
        : null;
      if (branchRef && !branchId) {
        pushErr(code, fullName, `Branch "${branchRef}" not found.`);
        continue;
      }
      const existingId = existingMap.get(code);
      if (!scope.scopeAll) {
        if (existingId) {
          const existingBranchId = existingBranchMap.get(existingId) ?? null;
          if (!existingBranchId || !scope.branchIds.includes(existingBranchId)) {
            pushErr(code, fullName, 'Existing employee belongs to a branch outside your scope.');
            continue;
          }
        }
        const effectiveBranchId = branchId ?? (existingId ? (existingBranchMap.get(existingId) ?? null) : null);
        if (!effectiveBranchId || !scope.branchIds.includes(effectiveBranchId)) {
          pushErr(code, fullName, 'Branch is required and must be within your assigned branches.');
          continue;
        }
      }
      rows.push({
        rowNumber,
        action: existingId ? 'update' : 'new',
        keyLabel: code,
        nameLabel: fullName,
        message: existingId ? 'Updates existing employee' : 'Creates new employee',
        existingId,
        data: { code, fullName, branchId, jobTitle, email, phone, badgeValue },
      });
    } else if (slug === 'tag-types') {
      const code = val(cells, col(['code', 'tag type code'])).toUpperCase();
      const name = val(cells, col(['name', 'tag type']));
      const surfaceRaw = val(cells, col(['surface'])).toLowerCase() || 'label';
      const widthMm = cleanOptNum(val(cells, col(['width mm', 'width_mm', 'width']))) ?? 50;
      const heightMm = cleanOptNum(val(cells, col(['height mm', 'height_mm', 'height']))) ?? 20;
      const chip = val(cells, col(['chip'])) || null;
      if (!code || !name) {
        pushErr(code || '—', name || '—', 'Required column "Code" or "Name" is empty.');
        continue;
      }
      if (!(TAG_SURFACES as readonly string[]).includes(surfaceRaw)) {
        pushErr(code, name, `Invalid surface "${surfaceRaw}". Use: ${TAG_SURFACES.join(', ')}.`);
        continue;
      }
      if (seenKeys.has(code)) {
        pushErr(code, name, `Duplicate tag type code "${code}" inside CSV.`);
        continue;
      }
      seenKeys.add(code);
      const existingId = existingMap.get(code);
      rows.push({
        rowNumber,
        action: existingId ? 'update' : 'new',
        keyLabel: code,
        nameLabel: name,
        message: existingId ? 'Updates existing tag type' : 'Creates new tag type',
        existingId,
        data: { code, name, surface: surfaceRaw, widthMm, heightMm, chip },
      });
    } else {
      pushErr('—', '—', `Bulk CSV import is not supported for ${slug}. Use the inline editor instead.`);
    }
  }

  let newCount = 0;
  let updateCount = 0;
  let errorCount = 0;
  for (const r of rows) {
    if (r.action === 'new') newCount++;
    else if (r.action === 'update') updateCount++;
    else errorCount++;
  }

  return {
    headers,
    totalRows: rows.length,
    newCount,
    updateCount,
    errorCount,
    rows,
    errorCsvText: errorCount > 0 ? `\uFEFF${errorLines.join('\r\n')}\r\n` : '',
  };
}

export async function registerMasterRoutes(app: FastifyInstance) {
  // ---- GET /api/masters/summary (Live counts for all 11 lists + shared form dropdown lookups) ----
  app.get(
    '/api/masters/summary',
    { preHandler: [requireAuth, requirePermission('master.read')] },
    async (request) => {
      const auth = request.auth!;
      const canManage = auth.permissions.includes('master.manage') && auth.scopeAll;
      const canViewFinancial = auth.permissions.includes('asset.view_financial');

      return withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const companyRes = await client.query<{ base_currency: string | null }>(
            `SELECT base_currency FROM app.companies WHERE id = $1`,
            [auth.companyId],
          );
          const currency = companyRes.rows[0]?.base_currency ?? 'AED';

          const countsRes = (
            await client.query<{
              categories: number;
              sub_categories: number;
              manufacturers: number;
              models: number;
              vendors: number;
              gl_accounts: number;
              cost_centres: number;
              employees: number;
              custom_fields: number;
              lookup_lists: number;
              tag_types: number;
            }>(
              `SELECT
                (SELECT count(*)::int FROM app.categories WHERE is_active = true) AS categories,
                (SELECT count(*)::int FROM app.sub_categories WHERE is_active = true) AS sub_categories,
                (SELECT count(*)::int FROM app.manufacturers WHERE is_active = true) AS manufacturers,
                (SELECT count(*)::int FROM app.models WHERE is_active = true) AS models,
                (SELECT count(*)::int FROM app.vendors WHERE is_active = true) AS vendors,
                (CASE WHEN $1::boolean THEN (SELECT count(*)::int FROM app.gl_accounts WHERE is_active = true) ELSE 0 END) AS gl_accounts,
                (SELECT count(*)::int FROM app.cost_centres WHERE is_active = true) AS cost_centres,
                (SELECT count(*)::int FROM app.employees WHERE is_active = true AND ($2::boolean OR branch_id = ANY($3::uuid[]))) AS employees,
                (SELECT count(*)::int FROM app.custom_field_defs WHERE is_active = true) AS custom_fields,
                (SELECT count(DISTINCT list_type)::int FROM app.lookup_values WHERE is_active = true) AS lookup_lists,
                (SELECT count(*)::int FROM app.tag_types WHERE is_active = true) AS tag_types`,
              [canViewFinancial, auth.scopeAll, auth.branchIds],
            )
          ).rows[0];

          const cats = (
            await client.query<{ id: string; code: string; name: string }>(
              `SELECT id, code, name FROM app.categories WHERE is_active = true ORDER BY sort_order, name`,
            )
          ).rows;
          const subCats = (
            await client.query<{ id: string; category_id: string; code: string; name: string }>(
              `SELECT id, category_id, code, name FROM app.sub_categories WHERE is_active = true ORDER BY sort_order, name`,
            )
          ).rows;
          const mfgs = (
            await client.query<{ id: string; name: string }>(
              `SELECT id, name FROM app.manufacturers WHERE is_active = true ORDER BY name`,
            )
          ).rows;
          const gls = canViewFinancial
            ? (
                await client.query<{ id: string; code: string; name: string; type: string }>(
                  `SELECT id, code, name, type::text FROM app.gl_accounts WHERE is_active = true ORDER BY code`,
                )
              ).rows
            : null;
          const tagTypes = (
            await client.query<{ id: string; code: string; name: string }>(
              `SELECT id, code, name FROM app.tag_types WHERE is_active = true ORDER BY name`,
            )
          ).rows;
          const branches = (
            await client.query<{ id: string; code: string; name: string }>(
              `SELECT id, code, name FROM app.branches WHERE is_active = true AND ($1::boolean OR id = ANY($2::uuid[])) ORDER BY name`,
              [auth.scopeAll, auth.branchIds],
            )
          ).rows;
          const departments = (
            await client.query<{ id: string; branch_id: string; code: string; name: string; branch_name: string }>(
              `SELECT l.id, l.branch_id, l.code, l.name, b.name AS branch_name
                 FROM app.locations l
                 JOIN app.branches b ON b.id = l.branch_id
                WHERE l.is_active = true AND l.depth >= 3
                  AND ($1::boolean OR l.branch_id = ANY($2::uuid[]))
                ORDER BY CASE WHEN l.type = 'department' THEN 0 ELSE 1 END, l.name`,
              [auth.scopeAll, auth.branchIds],
            )
          ).rows;

          return {
            lists: [
              { slug: 'categories', name: 'Categories', singular: 'category', activeCount: countsRes.categories },
              { slug: 'sub-categories', name: 'Sub-categories', singular: 'sub-category', activeCount: countsRes.sub_categories },
              { slug: 'manufacturers', name: 'Manufacturers', singular: 'manufacturer', activeCount: countsRes.manufacturers },
              { slug: 'models', name: 'Models', singular: 'model', activeCount: countsRes.models },
              { slug: 'vendors', name: 'Vendors', singular: 'vendor', activeCount: countsRes.vendors },
              { slug: 'general-ledgers', name: 'General ledgers', singular: 'GL account', activeCount: countsRes.gl_accounts },
              { slug: 'cost-centres', name: 'Cost centres', singular: 'cost centre', activeCount: countsRes.cost_centres },
              { slug: 'employees', name: 'Employees', singular: 'employee', activeCount: countsRes.employees },
              { slug: 'custom-fields', name: 'Custom fields', singular: 'field', activeCount: countsRes.custom_fields },
              { slug: 'lookup-lists', name: 'Lookup lists', singular: 'value', activeCount: countsRes.lookup_lists },
              { slug: 'tag-types', name: 'Tag types', singular: 'tag type', activeCount: countsRes.tag_types },
            ],
            lookups: {
              categories: cats,
              subCategories: subCats.map((s) => ({ id: s.id, categoryId: s.category_id, code: s.code, name: s.name })),
              manufacturers: mfgs,
              ...(gls !== null ? { glAccounts: gls } : {}),
              tagTypes,
              branches,
              departments: departments.map((d) => ({
                id: d.id,
                branchId: d.branch_id,
                code: d.code,
                name: d.name,
                branchName: d.branch_name,
              })),
            },
            currency,
            canManage,
            canViewFinancial,
          };
        },
      );
    },
  );

  // ---- PUT /api/masters/custom-fields/reorder ----
  app.put(
    '/api/masters/custom-fields/reorder',
    { preHandler: [requireAuth, requirePermission('master.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      if (!auth.scopeAll) {
        return reply.status(403).send({ error: 'Company-wide scope is required to reorder custom fields.' });
      }
      const parsed = reorderFieldsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid reorder payload.' });
      }
      const { scopeType, scopeId, orderedIds } = parsed.data;

      await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          await client.query(
            `UPDATE app.custom_field_defs AS cfd
                SET sort_order = (u.ord * 10)::int,
                    updated_by = $2::uuid
               FROM unnest($1::uuid[]) WITH ORDINALITY AS u(id, ord)
              WHERE cfd.id = u.id
                AND cfd.scope_type = $3::app.custom_field_scope
                AND cfd.scope_id = $4`,
            [orderedIds, auth.userId, scopeType, scopeId],
          );
        },
      );

      return reply.send({ ok: true });
    },
  );

  // ---- POST /api/masters/import/:batchId/revert ----
  app.post(
    '/api/masters/import/:batchId/revert',
    { preHandler: [requireAuth, requirePermission('master.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { batchId } = request.params as { batchId: string };
      if (!isUuid(batchId)) return reply.status(400).send({ error: 'Invalid import batch ID.' });
      const parsed = importRevertSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid revert key.' });
      }
      const ip = request.ip || null;
      const canViewFinancial = auth.permissions.includes('asset.view_financial');

      try {
        const result = await withTenantContext(
          {
            companyId: auth.companyId,
            userId: auth.userId,
            scopeAll: auth.scopeAll,
            scopePaths: auth.scopePaths,
          },
          async (client) => {
            const batchRes = await client.query<{
              id: string;
              options: {
                masterSlug?: MasterSlug;
                revertKeyHash?: string;
                revertExpiresAt?: string;
                revertedAt?: string;
                insertedIds?: string[];
              };
            }>(`SELECT id, options FROM app.import_batches WHERE id = $1 FOR UPDATE`, [batchId]);
            const batch = batchRes.rows[0];
            if (!batch || !batch.options.masterSlug || !isValidMasterSlug(batch.options.masterSlug)) {
              return { status: 404, error: 'Master import batch not found.' };
            }
            const slug = batch.options.masterSlug;
            if (slug === 'general-ledgers' && !canViewFinancial) {
              return { status: 403, error: 'Financial view permission is required to revert General Ledger imports.' };
            }
            if (slug !== 'employees' && !auth.scopeAll) {
              return { status: 403, error: 'Company-wide scope is required to revert company-wide master imports.' };
            }
            if (batch.options.revertedAt) {
              return { status: 409, error: 'This import batch was already reverted.' };
            }
            if (
              batch.options.revertExpiresAt &&
              Date.now() > new Date(batch.options.revertExpiresAt).getTime()
            ) {
              return { status: 410, error: 'Revert window has expired for this import batch.' };
            }
            const suppliedHash = sha256Hex(normalizeRevertKey(parsed.data.revertKey));
            if (!batch.options.revertKeyHash || !timingSafeHexEqual(suppliedHash, batch.options.revertKeyHash)) {
              return { status: 403, error: 'Invalid Revert Key.' };
            }

            const ids = batch.options.insertedIds ?? [];
            const tbl = tableForSlug(slug);
            let revertedCount = 0;
            if (ids.length > 0) {
              if (slug === 'employees' && !auth.scopeAll) {
                const outOfScope = await client.query<{ cnt: number }>(
                  `SELECT count(*)::int AS cnt FROM app.employees WHERE id = ANY($1::uuid[]) AND (branch_id IS NULL OR NOT (branch_id = ANY($2::uuid[])))`,
                  [ids, auth.branchIds],
                );
                if ((outOfScope.rows[0]?.cnt ?? 0) > 0) {
                  return { status: 403, error: 'Import batch contains employees outside your branch scope.' };
                }
              }
              // Soft-deactivate newly inserted rows (or delete if unreferenced) — safe with FKs
              const up = await client.query(
                `UPDATE ${tbl} SET is_active = false, updated_by = $2::uuid WHERE id = ANY($1::uuid[]) AND is_active = true`,
                [ids, auth.userId],
              );
              revertedCount = up.rowCount ?? 0;
            }

            await client.query(
              `UPDATE app.import_batches
                  SET options = options || jsonb_build_object(
                        'revertedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                        'revertedByName', $2::text,
                        'revertedCount', $3::int
                      ),
                      updated_by = $4::uuid
                WHERE id = $1`,
              [batchId, auth.fullName, revertedCount, auth.userId],
            );

            await client.query(
              `INSERT INTO app.activity_log (
                 company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
               ) VALUES ($1, $2, $3::inet, 'data', 'masters', 'master.import_revert', 'import_batch', $4, $5)`,
              [
                auth.companyId,
                auth.userId,
                ip,
                batchId,
                `Reverted ${slug} import (${revertedCount} record(s) deactivated)`,
              ],
            );

            return { status: 200, revertedCount };
          },
        );

        if (result.status !== 200) {
          return reply.status(result.status).send({ error: result.error });
        }
        return reply.send({ ok: true, revertedCount: result.revertedCount });
      } catch (err: unknown) {
        const mapped = mapRouteError(err);
        if (mapped) return reply.status(mapped.status).send({ error: mapped.error });
        throw err;
      }
    },
  );

  // ---- GET /api/masters/:list (Live rows for any of the 11 master lists) ----
  app.get(
    '/api/masters/:list',
    { preHandler: [requireAuth, requirePermission('master.read')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { list } = request.params as { list: string };
      if (!isValidMasterSlug(list)) {
        return reply.status(404).send({ error: `Unknown master list "${list}".` });
      }
      const qs = request.query as {
        q?: string;
        status?: string;
        page?: string;
        pageSize?: string;
      };
      const q = (qs.q ?? '').trim().toLowerCase();
      const status = qs.status === 'inactive' || qs.status === 'all' ? qs.status : 'active';
      const page = Math.max(1, Number(qs.page || '1') || 1);
      const pageSize = Math.min(100, Math.max(10, Number(qs.pageSize || '50') || 50));
      const canViewFinancial = auth.permissions.includes('asset.view_financial');
      if (list === 'general-ledgers' && !canViewFinancial) {
        return reply.status(403).send({ error: 'Financial view permission (asset.view_financial) is required to view General Ledgers.' });
      }
      const hasMasterManage = auth.permissions.includes('master.manage');
      const canManage =
        list === 'employees'
          ? hasMasterManage && (auth.scopeAll || auth.branchIds.length > 0)
          : list === 'general-ledgers'
            ? hasMasterManage && auth.scopeAll && canViewFinancial
            : hasMasterManage && auth.scopeAll;

      const data = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const statusSql =
            status === 'active'
              ? 'is_active = true'
              : status === 'inactive'
                ? 'is_active = false'
                : 'true';

          if (list === 'categories') {
            const catRes = await client.query<{
              id: string;
              code: string;
              name: string;
              icon: string | null;
              colour: string | null;
              default_depreciation_method: string;
              default_useful_life_months: number | null;
              default_salvage_pct: string | null;
              default_gl_account_id: string | null;
              gl_code: string | null;
              gl_name: string | null;
              default_tag_type_id: string | null;
              tag_type_name: string | null;
              default_audit_frequency_days: number | null;
              is_active: boolean;
              version: number;
            }>(
              `SELECT c.id, c.code, c.name, c.icon, c.colour,
                      c.default_depreciation_method::text, c.default_useful_life_months,
                      c.default_salvage_pct::text, c.default_gl_account_id,
                      gl.code AS gl_code, gl.name AS gl_name,
                      c.default_tag_type_id, tt.name AS tag_type_name,
                      c.default_audit_frequency_days, c.is_active, c.version
                 FROM app.categories c
                 LEFT JOIN app.gl_accounts gl ON gl.id = c.default_gl_account_id
                 LEFT JOIN app.tag_types tt ON tt.id = c.default_tag_type_id
                WHERE c.${statusSql}
                ORDER BY c.sort_order ASC, c.name ASC`,
            );
            const subCntRes = await client.query<{ category_id: string; cnt: number }>(
              `SELECT category_id, count(*)::int AS cnt FROM app.sub_categories WHERE is_active = true GROUP BY category_id`,
            );
            const assetCntRes = await memoQuery<{ category_id: string; cnt: number }>(client, 
              `SELECT category_id, count(*)::int AS cnt FROM app.assets WHERE is_active = true AND status <> 'disposed' GROUP BY category_id`,
            );
            const cfRes = await client.query<{
              id: string;
              scope_id: string;
              key: string;
              label: string;
              field_type: string;
              options: unknown;
              is_mandatory: boolean;
              show_on_mobile: boolean;
              sort_order: number;
              is_active: boolean;
              version: number;
            }>(
              `SELECT id, scope_id, key, label, field_type::text, options, is_mandatory, show_on_mobile, sort_order, is_active, version
                 FROM app.custom_field_defs
                WHERE scope_type = 'category' AND is_active = true
                ORDER BY sort_order ASC, label ASC`,
            );

            const subMap = new Map(subCntRes.rows.map((r) => [r.category_id, r.cnt]));
            const assetMap = new Map(assetCntRes.rows.map((r) => [r.category_id, r.cnt]));
            const cfByCat = new Map<string, Array<Record<string, unknown>>>();
            for (const f of cfRes.rows) {
              const arr = cfByCat.get(f.scope_id) ?? [];
              arr.push({
                id: f.id,
                scopeType: 'category',
                scopeId: f.scope_id,
                key: f.key,
                label: f.label,
                fieldType: f.field_type,
                fieldTypeLabel: FIELD_TYPE_LABELS[f.field_type] ?? f.field_type,
                options: Array.isArray(f.options) ? f.options : [],
                isMandatory: f.is_mandatory,
                showOnMobile: f.show_on_mobile,
                sortOrder: f.sort_order,
                isActive: f.is_active,
                version: f.version,
              });
              cfByCat.set(f.scope_id, arr);
            }

            const items = catRes.rows
              .filter((r) => !q || r.name.toLowerCase().includes(q) || r.code.toLowerCase().includes(q))
              .map((r) => ({
                id: r.id,
                code: r.code,
                name: r.name,
                icon: r.icon,
                colour: r.colour,
                subCategoryCount: subMap.get(r.id) ?? 0,
                assetCount: assetMap.get(r.id) ?? 0,
                defaultDepreciationMethod: r.default_depreciation_method,
                defaultUsefulLifeMonths: r.default_useful_life_months,
                defaultSalvagePct: r.default_salvage_pct ? Number(r.default_salvage_pct) : null,
                depreciationLabel: formatDepreciationLabel(
                  r.default_depreciation_method,
                  r.default_useful_life_months,
                ),
                defaultGlAccountId: r.default_gl_account_id,
                defaultGlLabel: r.gl_code ? `${r.gl_code} · ${r.gl_name}` : 'None',
                defaultTagTypeId: r.default_tag_type_id,
                defaultTagTypeName: r.tag_type_name ?? 'None',
                defaultAuditFrequencyDays: r.default_audit_frequency_days,
                auditLabel: r.default_audit_frequency_days ? `${r.default_audit_frequency_days} days` : 'Default (30d)',
                isActive: r.is_active,
                version: r.version,
                customFields: cfByCat.get(r.id) ?? [],
              }));
            return { items, total: items.length };
          }

          if (list === 'sub-categories') {
            const rowsRes = await client.query<{
              id: string;
              category_id: string;
              category_name: string;
              category_code: string;
              code: string;
              name: string;
              depreciation_method: string | null;
              useful_life_months: number | null;
              salvage_pct: string | null;
              gl_account_id: string | null;
              tag_type_id: string | null;
              audit_frequency_days: number | null;
              cat_audit_days: number | null;
              cat_tag_name: string | null;
              cat_dep_method: string;
              cat_life_months: number | null;
              is_active: boolean;
              version: number;
            }>(
              `SELECT sc.id, sc.category_id, c.name AS category_name, c.code AS category_code,
                      sc.code, sc.name, sc.depreciation_method::text, sc.useful_life_months,
                      sc.salvage_pct::text, sc.gl_account_id, sc.tag_type_id, sc.audit_frequency_days,
                      c.default_audit_frequency_days AS cat_audit_days,
                      tt.name AS cat_tag_name, c.default_depreciation_method::text AS cat_dep_method,
                      c.default_useful_life_months AS cat_life_months,
                      sc.is_active, sc.version
                 FROM app.sub_categories sc
                 JOIN app.categories c ON c.id = sc.category_id
                 LEFT JOIN app.tag_types tt ON tt.id = c.default_tag_type_id
                WHERE sc.${statusSql}
                ORDER BY c.sort_order ASC, sc.sort_order ASC, sc.name ASC`,
            );
            const assetCntRes = await client.query<{ sub_category_id: string; cnt: number }>(
              `SELECT sub_category_id, count(*)::int AS cnt FROM app.assets WHERE is_active = true AND status <> 'disposed' AND sub_category_id IS NOT NULL GROUP BY sub_category_id`,
            );
            const cfRes = await client.query<{
              id: string;
              scope_id: string;
              key: string;
              label: string;
              field_type: string;
              options: unknown;
              is_mandatory: boolean;
              show_on_mobile: boolean;
              sort_order: number;
              is_active: boolean;
              version: number;
            }>(
              `SELECT id, scope_id, key, label, field_type::text, options, is_mandatory, show_on_mobile, sort_order, is_active, version
                 FROM app.custom_field_defs
                WHERE scope_type = 'sub_category' AND is_active = true
                ORDER BY sort_order ASC, label ASC`,
            );
            const assetMap = new Map(assetCntRes.rows.map((r) => [r.sub_category_id, r.cnt]));
            const cfBySub = new Map<string, Array<Record<string, unknown>>>();
            for (const f of cfRes.rows) {
              const arr = cfBySub.get(f.scope_id) ?? [];
              arr.push({
                id: f.id,
                scopeType: 'sub_category',
                scopeId: f.scope_id,
                key: f.key,
                label: f.label,
                fieldType: f.field_type,
                fieldTypeLabel: FIELD_TYPE_LABELS[f.field_type] ?? f.field_type,
                options: Array.isArray(f.options) ? f.options : [],
                isMandatory: f.is_mandatory,
                showOnMobile: f.show_on_mobile,
                sortOrder: f.sort_order,
                isActive: f.is_active,
                version: f.version,
              });
              cfBySub.set(f.scope_id, arr);
            }

            const items = rowsRes.rows
              .filter(
                (r) =>
                  !q ||
                  r.name.toLowerCase().includes(q) ||
                  r.code.toLowerCase().includes(q) ||
                  r.category_name.toLowerCase().includes(q),
              )
              .map((r) => {
                const cfs = cfBySub.get(r.id) ?? [];
                return {
                  id: r.id,
                  categoryId: r.category_id,
                  categoryName: r.category_name,
                  code: r.code,
                  name: r.name,
                  assetCount: assetMap.get(r.id) ?? 0,
                  depreciationMethod: r.depreciation_method,
                  usefulLifeMonths: r.useful_life_months,
                  salvagePct: r.salvage_pct ? Number(r.salvage_pct) : null,
                  glAccountId: r.gl_account_id,
                  tagTypeId: r.tag_type_id,
                  auditFrequencyDays: r.audit_frequency_days,
                  auditMode: r.audit_frequency_days ? 'Override' : 'Inherit',
                  inheritedAuditDays: r.cat_audit_days,
                  inheritedTagName: r.cat_tag_name,
                  inheritedDepLabel: formatDepreciationLabel(r.cat_dep_method, r.cat_life_months),
                  extraFieldCount: cfs.length,
                  customFields: cfs,
                  isActive: r.is_active,
                  version: r.version,
                };
              });
            return { items, total: items.length };
          }

          if (list === 'manufacturers') {
            const rowsRes = await client.query<{
              id: string;
              name: string;
              country: string | null;
              website: string | null;
              support_contact: Record<string, string> | null;
              is_active: boolean;
              version: number;
            }>(
              `SELECT id, name, country, website, support_contact, is_active, version
                 FROM app.manufacturers
                WHERE ${statusSql}
                ORDER BY name ASC`,
            );
            const modelCnt = await client.query<{ manufacturer_id: string; cnt: number }>(
              `SELECT manufacturer_id, count(*)::int AS cnt FROM app.models WHERE is_active = true GROUP BY manufacturer_id`,
            );
            const assetCnt = await client.query<{ manufacturer_id: string; cnt: number }>(
              `SELECT manufacturer_id, count(*)::int AS cnt FROM app.assets WHERE is_active = true AND status <> 'disposed' AND manufacturer_id IS NOT NULL GROUP BY manufacturer_id`,
            );
            const mMap = new Map(modelCnt.rows.map((r) => [r.manufacturer_id, r.cnt]));
            const aMap = new Map(assetCnt.rows.map((r) => [r.manufacturer_id, r.cnt]));

            const items = rowsRes.rows
              .filter(
                (r) =>
                  !q ||
                  r.name.toLowerCase().includes(q) ||
                  (r.country ?? '').toLowerCase().includes(q) ||
                  (r.website ?? '').toLowerCase().includes(q),
              )
              .map((r) => ({
                id: r.id,
                name: r.name,
                country: r.country?.trim() ?? null,
                website: r.website,
                supportEmail: r.support_contact?.email ?? null,
                supportPhone: r.support_contact?.phone ?? null,
                supportPortal: r.support_contact?.portal ?? null,
                modelCount: mMap.get(r.id) ?? 0,
                assetCount: aMap.get(r.id) ?? 0,
                isActive: r.is_active,
                version: r.version,
              }));
            return { items, total: items.length };
          }

          if (list === 'models') {
            const rowsRes = await client.query<{
              id: string;
              manufacturer_id: string;
              manufacturer_name: string;
              name: string;
              category_id: string | null;
              category_name: string | null;
              specs: Record<string, unknown> | null;
              is_active: boolean;
              version: number;
            }>(
              `SELECT m.id, m.manufacturer_id, mfg.name AS manufacturer_name, m.name,
                      m.category_id, c.name AS category_name, m.specs, m.is_active, m.version
                 FROM app.models m
                 JOIN app.manufacturers mfg ON mfg.id = m.manufacturer_id
                 LEFT JOIN app.categories c ON c.id = m.category_id
                WHERE m.${statusSql}
                ORDER BY mfg.name ASC, m.name ASC`,
            );
            const assetCnt = await client.query<{ model_id: string; cnt: number }>(
              `SELECT model_id, count(*)::int AS cnt FROM app.assets WHERE is_active = true AND status <> 'disposed' AND model_id IS NOT NULL GROUP BY model_id`,
            );
            const aMap = new Map(assetCnt.rows.map((r) => [r.model_id, r.cnt]));
            const items = rowsRes.rows
              .filter(
                (r) =>
                  !q ||
                  r.name.toLowerCase().includes(q) ||
                  r.manufacturer_name.toLowerCase().includes(q) ||
                  (r.category_name ?? '').toLowerCase().includes(q),
              )
              .map((r) => ({
                id: r.id,
                manufacturerId: r.manufacturer_id,
                manufacturerName: r.manufacturer_name,
                name: r.name,
                categoryId: r.category_id,
                categoryName: r.category_name ?? '—',
                specsText:
                  typeof r.specs?.summary === 'string'
                    ? r.specs.summary
                    : r.specs
                      ? Object.entries(r.specs)
                          .map(([k, v]) => `${k}: ${String(v)}`)
                          .join(', ')
                      : null,
                assetCount: aMap.get(r.id) ?? 0,
                isActive: r.is_active,
                version: r.version,
              }));
            return { items, total: items.length };
          }

          if (list === 'vendors') {
            const rowsRes = await client.query<{
              id: string;
              code: string;
              name: string;
              contact: Record<string, string> | null;
              tax_number: string | null;
              payment_terms: string | null;
              is_service_provider: boolean;
              notes: string | null;
              is_active: boolean;
              version: number;
            }>(
              `SELECT id, code, name, contact, tax_number, payment_terms, is_service_provider, notes, is_active, version
                 FROM app.vendors
                WHERE ${statusSql}
                ORDER BY name ASC`,
            );
            const assetCnt = await client.query<{ vendor_id: string; cnt: number }>(
              `SELECT vendor_id, count(*)::int AS cnt FROM app.assets WHERE is_active = true AND status <> 'disposed' AND vendor_id IS NOT NULL GROUP BY vendor_id`,
            );
            const aMap = new Map(assetCnt.rows.map((r) => [r.vendor_id, r.cnt]));
            const items = rowsRes.rows
              .filter(
                (r) =>
                  !q ||
                  r.name.toLowerCase().includes(q) ||
                  r.code.toLowerCase().includes(q) ||
                  (r.tax_number ?? '').toLowerCase().includes(q),
              )
              .map((r) => ({
                id: r.id,
                code: r.code,
                name: r.name,
                contactPerson: r.contact?.person ?? null,
                contactEmail: r.contact?.email ?? null,
                contactPhone: r.contact?.phone ?? null,
                taxNumber: r.tax_number,
                paymentTerms: r.payment_terms,
                isServiceProvider: r.is_service_provider,
                notes: r.notes,
                assetCount: aMap.get(r.id) ?? 0,
                isActive: r.is_active,
                version: r.version,
              }));
            return { items, total: items.length };
          }

          if (list === 'general-ledgers') {
            const rowsRes = await client.query<{
              id: string;
              code: string;
              name: string;
              type: string;
              external_ref: string | null;
              is_active: boolean;
              version: number;
            }>(
              `SELECT id, code, name, type::text, external_ref, is_active, version
                 FROM app.gl_accounts
                WHERE ${statusSql}
                ORDER BY code ASC`,
            );
            const catsByGl = await client.query<{ default_gl_account_id: string; names: string[] }>(
              `SELECT default_gl_account_id, array_agg(name ORDER BY sort_order) AS names
                 FROM app.categories
                WHERE is_active = true AND default_gl_account_id IS NOT NULL
                GROUP BY default_gl_account_id`,
            );
            const glAgg = await client.query<{ gl_account_id: string; cnt: number; book_val: string }>(
              `SELECT gl_account_id, count(*)::int AS cnt, COALESCE(SUM(book_value), 0)::text AS book_val
                 FROM app.assets
                WHERE is_active = true AND status <> 'disposed' AND gl_account_id IS NOT NULL
                GROUP BY gl_account_id`,
            );
            const catMap = new Map(catsByGl.rows.map((r) => [r.default_gl_account_id, r.names]));
            const aggMap = new Map(glAgg.rows.map((r) => [r.gl_account_id, { cnt: r.cnt, val: Number(r.book_val) }]));

            const items = rowsRes.rows
              .filter((r) => !q || r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q))
              .map((r) => {
                const agg = aggMap.get(r.id);
                return {
                  id: r.id,
                  code: r.code,
                  name: r.name,
                  type: r.type,
                  typeLabel: GL_TYPE_LABELS[r.type] ?? r.type,
                  externalRef: r.external_ref,
                  categoriesLabel:
                    catMap.get(r.id)?.join(', ') ?? (r.type === 'asset' ? 'Unassigned' : 'All'),
                  assetCount: agg?.cnt ?? 0,
                  bookValue: canViewFinancial ? (agg ? agg.val : null) : null,
                  isActive: r.is_active,
                  version: r.version,
                };
              });
            return { items, total: items.length };
          }

          if (list === 'cost-centres') {
            const rowsRes = await client.query<{
              id: string;
              code: string;
              name: string;
              is_active: boolean;
              version: number;
            }>(
              `SELECT id, code, name, is_active, version
                 FROM app.cost_centres
                WHERE ${statusSql}
                ORDER BY code ASC`,
            );
            const assetCnt = await client.query<{ cost_centre_id: string; cnt: number }>(
              `SELECT cost_centre_id, count(*)::int AS cnt FROM app.assets WHERE is_active = true AND status <> 'disposed' AND cost_centre_id IS NOT NULL GROUP BY cost_centre_id`,
            );
            const aMap = new Map(assetCnt.rows.map((r) => [r.cost_centre_id, r.cnt]));
            const items = rowsRes.rows
              .filter((r) => !q || r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q))
              .map((r) => ({
                id: r.id,
                code: r.code,
                name: r.name,
                assetCount: aMap.get(r.id) ?? 0,
                isActive: r.is_active,
                version: r.version,
              }));
            return { items, total: items.length };
          }

          if (list === 'employees') {
            const params: unknown[] = [];
            const whereClauses: string[] = [`e.${statusSql}`];
            if (!auth.scopeAll) {
              params.push(auth.branchIds);
              whereClauses.push(`e.branch_id = ANY($${params.length}::uuid[])`);
            }
            if (q) {
              params.push(`%${escapeLike(q)}%`);
              const p = `$${params.length}`;
              whereClauses.push(
                `(lower(e.employee_code) LIKE ${p} ESCAPE '\\' OR lower(e.full_name) LIKE ${p} ESCAPE '\\' OR lower(COALESCE(e.email::text,'')) LIKE ${p} ESCAPE '\\' OR lower(COALESCE(e.job_title,'')) LIKE ${p} ESCAPE '\\')`,
              );
            }
            const whereSql = whereClauses.join(' AND ');
            const totalRes = await client.query<{ cnt: number }>(
              `SELECT count(*)::int AS cnt FROM app.employees e WHERE ${whereSql}`,
              params,
            );
            const total = totalRes.rows[0]?.cnt ?? 0;

            const offset = (page - 1) * pageSize;
            const rowsRes = await client.query<{
              id: string;
              employee_code: string;
              full_name: string;
              branch_id: string | null;
              branch_name: string | null;
              department_location_id: string | null;
              dept_name: string | null;
              job_title: string | null;
              email: string | null;
              phone: string | null;
              badge_value: string | null;
              left_on: string | null;
              has_left: boolean | null;
              is_active: boolean;
              version: number;
            }>(
              `SELECT e.id, e.employee_code, e.full_name, e.branch_id, b.name AS branch_name,
                      e.department_location_id, l.name AS dept_name,
                      e.job_title, e.email::text AS email, e.phone, e.badge_value,
                      e.left_on::text AS left_on, (e.left_on < current_date) AS has_left, e.is_active, e.version
                 FROM app.employees e
                 LEFT JOIN app.branches b ON b.id = e.branch_id
                 LEFT JOIN app.locations l ON l.id = e.department_location_id
                WHERE ${whereSql}
                ORDER BY e.employee_code ASC
                LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
              [...params, pageSize, offset],
            );

            const pageIds = rowsRes.rows.map((r) => r.id);
            const heldRes =
              pageIds.length > 0
                ? await client.query<{ custodian_employee_id: string; cnt: number }>(
                    `SELECT custodian_employee_id, count(*)::int AS cnt
                       FROM app.assets
                      WHERE is_active = true AND status <> 'disposed' AND custodian_employee_id = ANY($1::uuid[])
                      GROUP BY custodian_employee_id`,
                    [pageIds],
                  )
                : { rows: [] };
            const heldMap = new Map(heldRes.rows.map((r) => [r.custodian_employee_id, r.cnt]));

            const items = rowsRes.rows.map((r) => ({
              id: r.id,
              employeeCode: r.employee_code,
              fullName: r.full_name,
              branchId: r.branch_id,
              branchName: r.branch_name ?? '—',
              departmentLocationId: r.department_location_id,
              departmentName: r.dept_name
                ? `${r.dept_name}${r.branch_name ? ` · ${r.branch_name}` : ''}`
                : r.branch_name ?? '—',
              jobTitle: r.job_title,
              email: r.email,
              phone: r.phone,
              badgeValue: r.badge_value,
              leftOn: r.left_on,
              assetsHeld: heldMap.get(r.id) ?? 0,
              statusLabel: !r.is_active ? 'Inactive' : r.has_left ? 'Left company' : r.left_on ? `Leaving ${r.left_on}` : 'Active',
              isActive: r.is_active,
              version: r.version,
            }));
            return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
          }

          if (list === 'custom-fields') {
            const rowsRes = await client.query<{
              id: string;
              scope_type: 'category' | 'sub_category';
              scope_id: string;
              key: string;
              label: string;
              field_type: string;
              options: unknown;
              is_mandatory: boolean;
              show_on_mobile: boolean;
              sort_order: number;
              is_active: boolean;
              version: number;
              cat_name: string | null;
              sub_name: string | null;
              sub_parent_name: string | null;
            }>(
              `SELECT f.id, f.scope_type::text, f.scope_id, f.key, f.label, f.field_type::text,
                      f.options, f.is_mandatory, f.show_on_mobile, f.sort_order, f.is_active, f.version,
                      c.name AS cat_name, sc.name AS sub_name, pc.name AS sub_parent_name
                 FROM app.custom_field_defs f
                 LEFT JOIN app.categories c ON f.scope_type = 'category' AND c.id = f.scope_id
                 LEFT JOIN app.sub_categories sc ON f.scope_type = 'sub_category' AND sc.id = f.scope_id
                 LEFT JOIN app.categories pc ON pc.id = sc.category_id
                WHERE f.${statusSql}
                ORDER BY COALESCE(c.name, pc.name), f.sort_order ASC, f.label ASC`,
            );
            const items = rowsRes.rows
              .map((r) => {
                const scopeLabel =
                  r.scope_type === 'category'
                    ? r.cat_name ?? 'Category'
                    : `${r.sub_parent_name ?? 'Category'} › ${r.sub_name ?? 'Sub-category'}`;
                return {
                  id: r.id,
                  scopeType: r.scope_type,
                  scopeId: r.scope_id,
                  scopeLabel,
                  key: r.key,
                  label: r.label,
                  fieldType: r.field_type,
                  fieldTypeLabel: FIELD_TYPE_LABELS[r.field_type] ?? r.field_type,
                  options: Array.isArray(r.options) ? r.options : [],
                  isMandatory: r.is_mandatory,
                  showOnMobile: r.show_on_mobile,
                  sortOrder: r.sort_order,
                  isActive: r.is_active,
                  version: r.version,
                };
              })
              .filter(
                (r) =>
                  !q ||
                  r.label.toLowerCase().includes(q) ||
                  r.key.toLowerCase().includes(q) ||
                  r.scopeLabel.toLowerCase().includes(q),
              );
            return { items, total: items.length };
          }

          if (list === 'lookup-lists') {
            const valsRes = await client.query<{
              id: string;
              list_type: string;
              code: string;
              label: string;
              colour: string | null;
              sort_order: number;
              is_system: boolean;
              is_active: boolean;
              version: number;
            }>(
              `SELECT id, list_type, code, label, colour, sort_order, is_system, is_active, version
                 FROM app.lookup_values
                WHERE ${statusSql}
                ORDER BY list_type ASC, sort_order ASC, label ASC`,
            );
            const byType = new Map<string, Array<Record<string, unknown>>>();
            for (const v of valsRes.rows) {
              const arr = byType.get(v.list_type) ?? [];
              arr.push({
                id: v.id,
                listType: v.list_type,
                code: v.code,
                label: v.label,
                colour: v.colour,
                sortOrder: v.sort_order,
                isSystem: v.is_system,
                isActive: v.is_active,
                version: v.version,
              });
              byType.set(v.list_type, arr);
            }

            const items = LOOKUP_LIST_META.map((m) => {
              const values = byType.get(m.listType) ?? [];
              return {
                id: m.listType,
                listType: m.listType,
                name: m.name,
                usedIn: m.usedIn,
                valueCount: values.length,
                valuesPreview: values.map((v) => String(v.label)).join(', '),
                values,
              };
            }).filter(
              (g) =>
                !q ||
                g.name.toLowerCase().includes(q) ||
                g.valuesPreview.toLowerCase().includes(q) ||
                g.usedIn.toLowerCase().includes(q),
            );
            return { items, total: items.length };
          }

          // tag-types
          const ttRes = await client.query<{
            id: string;
            code: string;
            name: string;
            surface: string;
            width_mm: string;
            height_mm: string;
            chip: string | null;
            epc_bits: number;
            user_memory_bits: number | null;
            supports_lock: boolean;
            notes: string | null;
            is_active: boolean;
            version: number;
            tpl_name: string | null;
            tpl_version: number | null;
            tpl_epc: boolean | null;
          }>(
            `SELECT tt.id, tt.code, tt.name, tt.surface::text, tt.width_mm::text, tt.height_mm::text,
                    tt.chip, tt.epc_bits, tt.user_memory_bits, tt.supports_lock, tt.notes,
                    tt.is_active, tt.version,
                    zt.name AS tpl_name, zt.version_number AS tpl_version, zt.encodes_epc AS tpl_epc
               FROM app.tag_types tt
               LEFT JOIN app.zpl_templates zt ON zt.tag_type_id = tt.id AND zt.is_current = true
              WHERE tt.${statusSql}
              ORDER BY tt.code ASC`,
          );
          const tagCntRes = await client.query<{ tag_type_id: string; cnt: number }>(
            `SELECT tag_type_id, count(*)::int AS cnt FROM app.asset_tags WHERE state = 'active' AND tag_type_id IS NOT NULL GROUP BY tag_type_id`,
          );
          const defaultCatCntRes = await client.query<{ default_tag_type_id: string; cnt: number }>(
            `SELECT c.default_tag_type_id, count(a.id)::int AS cnt
               FROM app.categories c
               JOIN app.assets a ON a.category_id = c.id AND a.is_active = true AND a.status <> 'disposed'
              WHERE c.default_tag_type_id IS NOT NULL
              GROUP BY c.default_tag_type_id`,
          );
          const boundMap = new Map(tagCntRes.rows.map((r) => [r.tag_type_id, r.cnt]));
          const defMap = new Map(defaultCatCntRes.rows.map((r) => [r.default_tag_type_id, r.cnt]));

          const items = ttRes.rows
            .filter((r) => !q || r.name.toLowerCase().includes(q) || r.code.toLowerCase().includes(q))
            .map((r) => ({
              id: r.id,
              code: r.code,
              name: r.name,
              surface: r.surface,
              surfaceLabel: SURFACE_LABELS[r.surface] ?? r.surface,
              widthMm: Number(r.width_mm),
              heightMm: Number(r.height_mm),
              sizeLabel: `${Number(r.width_mm)} × ${Number(r.height_mm)} mm`,
              chip: r.chip,
              epcBits: r.epc_bits,
              userMemoryBits: r.user_memory_bits,
              supportsLock: r.supports_lock,
              notes: r.notes,
              templateLabel: r.tpl_name
                ? `v${r.tpl_version} · ${r.tpl_epc ? 'encodes EPC' : 'barcode/QR'}`
                : 'Not configured',
              assetCount: boundMap.get(r.id) || defMap.get(r.id) || 0,
              isActive: r.is_active,
              version: r.version,
            }));
          return { items, total: items.length };
        },
      );

      return reply.send({ list, canManage, canViewFinancial, ...data });
    },
  );

  // ---- POST /api/masters/:list (Create new record in any of the 11 lists) ----
  app.post(
    '/api/masters/:list',
    { preHandler: [requireAuth, requirePermission('master.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { list } = request.params as { list: string };
      if (!isValidMasterSlug(list)) {
        return reply.status(404).send({ error: `Unknown master list "${list}".` });
      }
      if (list === 'general-ledgers' && !auth.permissions.includes('asset.view_financial')) {
        return reply.status(403).send({ error: 'Financial view permission (asset.view_financial) is required to manage General Ledgers.' });
      }
      if (list !== 'employees' && !auth.scopeAll) {
        return reply.status(403).send({ error: 'Company-wide scope is required to create company-wide master records.' });
      }
      const ip = request.ip || null;

      try {
        const created = await withTenantContext(
          {
            companyId: auth.companyId,
            userId: auth.userId,
            scopeAll: auth.scopeAll,
            scopePaths: auth.scopePaths,
          },
          async (client) => {
            let id = '';
            let summary = '';

            if (list === 'categories') {
              const d = categorySchema.parse(request.body);
              const res = await client.query<{ id: string }>(
                `INSERT INTO app.categories (
                   company_id, code, name, icon, colour,
                   default_depreciation_method, default_useful_life_months, default_salvage_pct,
                   default_gl_account_id, default_tag_type_id, default_audit_frequency_days,
                   created_by, updated_by
                 ) VALUES ($1, $2, $3, $4, $5, $6::app.depreciation_method, $7, $8, $9, $10, $11, $12, $12)
                 RETURNING id`,
                [
                  auth.companyId,
                  d.code.toUpperCase(),
                  d.name,
                  cleanOptStr(d.icon),
                  cleanOptStr(d.colour) ?? '#CA8A04',
                  d.defaultDepreciationMethod,
                  d.defaultUsefulLifeMonths ?? null,
                  d.defaultSalvagePct ?? null,
                  cleanOptUuid(d.defaultGlAccountId),
                  cleanOptUuid(d.defaultTagTypeId),
                  d.defaultAuditFrequencyDays ?? null,
                  auth.userId,
                ],
              );
              id = res.rows[0].id;
              summary = `Created category ${d.name} (${d.code.toUpperCase()})`;
            } else if (list === 'sub-categories') {
              const d = subCategorySchema.parse(request.body);
              const res = await client.query<{ id: string }>(
                `INSERT INTO app.sub_categories (
                   company_id, category_id, code, name,
                   depreciation_method, useful_life_months, salvage_pct,
                   gl_account_id, tag_type_id, audit_frequency_days,
                   created_by, updated_by
                 ) VALUES ($1, $2, $3, $4, $5::app.depreciation_method, $6, $7, $8, $9, $10, $11, $11)
                 RETURNING id`,
                [
                  auth.companyId,
                  d.categoryId,
                  d.code.toUpperCase(),
                  d.name,
                  d.depreciationMethod ?? null,
                  d.usefulLifeMonths ?? null,
                  d.salvagePct ?? null,
                  cleanOptUuid(d.glAccountId),
                  cleanOptUuid(d.tagTypeId),
                  d.auditFrequencyDays ?? null,
                  auth.userId,
                ],
              );
              id = res.rows[0].id;
              summary = `Created sub-category ${d.name} (${d.code.toUpperCase()})`;
            } else if (list === 'manufacturers') {
              const d = manufacturerSchema.parse(request.body);
              const contact =
                d.supportEmail || d.supportPhone || d.supportPortal
                  ? {
                      email: cleanOptStr(d.supportEmail),
                      phone: cleanOptStr(d.supportPhone),
                      portal: cleanOptStr(d.supportPortal),
                    }
                  : null;
              const res = await client.query<{ id: string }>(
                `INSERT INTO app.manufacturers (
                   company_id, name, country, website, support_contact, created_by, updated_by
                 ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6)
                 RETURNING id`,
                [
                  auth.companyId,
                  d.name,
                  d.country ? d.country.toUpperCase() : null,
                  cleanOptStr(d.website),
                  contact ? JSON.stringify(contact) : null,
                  auth.userId,
                ],
              );
              id = res.rows[0].id;
              summary = `Created manufacturer ${d.name}`;
            } else if (list === 'models') {
              const d = modelSchema.parse(request.body);
              const specs = cleanOptStr(d.specsText) ? { summary: cleanOptStr(d.specsText) } : null;
              const res = await client.query<{ id: string }>(
                `INSERT INTO app.models (
                   company_id, manufacturer_id, name, category_id, specs, created_by, updated_by
                 ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6)
                 RETURNING id`,
                [
                  auth.companyId,
                  d.manufacturerId,
                  d.name,
                  cleanOptUuid(d.categoryId),
                  specs ? JSON.stringify(specs) : null,
                  auth.userId,
                ],
              );
              id = res.rows[0].id;
              summary = `Created model ${d.name}`;
            } else if (list === 'vendors') {
              const d = vendorSchema.parse(request.body);
              const contact =
                d.contactPerson || d.contactEmail || d.contactPhone
                  ? {
                      person: cleanOptStr(d.contactPerson),
                      email: cleanOptStr(d.contactEmail),
                      phone: cleanOptStr(d.contactPhone),
                    }
                  : null;
              const res = await client.query<{ id: string }>(
                `INSERT INTO app.vendors (
                   company_id, code, name, contact, tax_number, payment_terms, is_service_provider, notes, created_by, updated_by
                 ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $9)
                 RETURNING id`,
                [
                  auth.companyId,
                  d.code.toUpperCase(),
                  d.name,
                  contact ? JSON.stringify(contact) : null,
                  cleanOptStr(d.taxNumber),
                  cleanOptStr(d.paymentTerms),
                  d.isServiceProvider,
                  cleanOptStr(d.notes),
                  auth.userId,
                ],
              );
              id = res.rows[0].id;
              summary = `Created vendor ${d.name} (${d.code.toUpperCase()})`;
            } else if (list === 'general-ledgers') {
              const d = glAccountSchema.parse(request.body);
              const res = await client.query<{ id: string }>(
                `INSERT INTO app.gl_accounts (
                   company_id, code, name, type, external_ref, created_by, updated_by
                 ) VALUES ($1, $2, $3, $4::app.gl_account_type, $5, $6, $6)
                 RETURNING id`,
                [auth.companyId, d.code.toUpperCase(), d.name, d.type, cleanOptStr(d.externalRef), auth.userId],
              );
              id = res.rows[0].id;
              summary = `Created GL account ${d.code.toUpperCase()} · ${d.name}`;
            } else if (list === 'cost-centres') {
              const d = costCentreSchema.parse(request.body);
              const res = await client.query<{ id: string }>(
                `INSERT INTO app.cost_centres (
                   company_id, code, name, created_by, updated_by
                 ) VALUES ($1, $2, $3, $4, $4)
                 RETURNING id`,
                [auth.companyId, d.code.toUpperCase(), d.name, auth.userId],
              );
              id = res.rows[0].id;
              summary = `Created cost centre ${d.code.toUpperCase()} · ${d.name}`;
            } else if (list === 'employees') {
              const d = employeeSchema.parse(request.body);
              const branchId = cleanOptUuid(d.branchId);
              const deptId = cleanOptUuid(d.departmentLocationId);
              if (!auth.scopeAll) {
                if (!branchId || !auth.branchIds.includes(branchId)) {
                  throw new HttpError(403, 'You can only create employees in your assigned branches.');
                }
              }
              if (deptId) {
                if (!branchId) {
                  throw new HttpError(400, 'Select a branch before assigning a department.');
                }
                const deptRes = await client.query(
                  `SELECT 1 FROM app.locations WHERE id = $1 AND branch_id = $2 AND is_active = true`,
                  [deptId, branchId],
                );
                if ((deptRes.rowCount ?? 0) === 0) {
                  throw new HttpError(400, 'Selected department does not belong to the chosen branch or is inactive.');
                }
              }
              const res = await client.query<{ id: string }>(
                `INSERT INTO app.employees (
                   company_id, employee_code, full_name, branch_id, department_location_id,
                   job_title, email, phone, badge_value, left_on, created_by, updated_by
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, $11)
                 RETURNING id`,
                [
                  auth.companyId,
                  d.employeeCode.toUpperCase(),
                  d.fullName,
                  branchId,
                  deptId,
                  cleanOptStr(d.jobTitle),
                  cleanOptStr(d.email),
                  cleanOptStr(d.phone),
                  cleanOptStr(d.badgeValue),
                  d.leftOn ?? null,
                  auth.userId,
                ],
              );
              id = res.rows[0].id;
              summary = `Created employee ${d.fullName} (${d.employeeCode.toUpperCase()})`;
            } else if (list === 'custom-fields') {
              const d = customFieldSchema.parse(request.body);
              const scopeTable = d.scopeType === 'category' ? 'app.categories' : 'app.sub_categories';
              const scopeCheck = await client.query(`SELECT 1 FROM ${scopeTable} WHERE id = $1`, [d.scopeId]);
              if ((scopeCheck.rowCount ?? 0) === 0) {
                throw new HttpError(
                  400,
                  `Referenced ${d.scopeType === 'category' ? 'category' : 'sub-category'} was not found.`,
                );
              }
              const maxSort = (
                await client.query<{ mx: number }>(
                  `SELECT COALESCE(MAX(sort_order), 0)::int AS mx FROM app.custom_field_defs WHERE scope_type = $1::app.custom_field_scope AND scope_id = $2`,
                  [d.scopeType, d.scopeId],
                )
              ).rows[0]?.mx ?? 0;
              const opts = d.fieldType === 'dropdown' ? (d.options ?? []) : null;
              const res = await client.query<{ id: string }>(
                `INSERT INTO app.custom_field_defs (
                   company_id, scope_type, scope_id, key, label, field_type, options,
                   is_mandatory, show_on_mobile, sort_order, created_by, updated_by
                 ) VALUES ($1, $2::app.custom_field_scope, $3, $4, $5, $6::app.custom_field_type, $7::jsonb, $8, $9, $10, $11, $11)
                 RETURNING id`,
                [
                  auth.companyId,
                  d.scopeType,
                  d.scopeId,
                  d.key,
                  d.label,
                  d.fieldType,
                  opts ? JSON.stringify(opts) : null,
                  d.isMandatory,
                  d.showOnMobile,
                  d.sortOrder ?? maxSort + 10,
                  auth.userId,
                ],
              );
              id = res.rows[0].id;
              summary = `Added custom field "${d.label}" (${d.key})`;
            } else if (list === 'lookup-lists') {
              const d = lookupValueSchema.parse(request.body);
              const maxSort = (
                await client.query<{ mx: number }>(
                  `SELECT COALESCE(MAX(sort_order), 0)::int AS mx FROM app.lookup_values WHERE list_type = $1`,
                  [d.listType],
                )
              ).rows[0]?.mx ?? 0;
              const res = await client.query<{ id: string }>(
                `INSERT INTO app.lookup_values (
                   company_id, list_type, code, label, colour, sort_order, is_system, created_by, updated_by
                 ) VALUES ($1, $2, $3, $4, $5, $6, false, $7, $7)
                 RETURNING id`,
                [
                  auth.companyId,
                  d.listType,
                  d.code.toLowerCase().replace(/\s+/g, '_'),
                  d.label,
                  cleanOptStr(d.colour),
                  d.sortOrder ?? maxSort + 10,
                  auth.userId,
                ],
              );
              id = res.rows[0].id;
              summary = `Added lookup value "${d.label}" to ${d.listType}`;
            } else {
              const d = tagTypeSchema.parse(request.body);
              const res = await client.query<{ id: string }>(
                `INSERT INTO app.tag_types (
                   company_id, code, name, surface, width_mm, height_mm, chip, epc_bits,
                   user_memory_bits, supports_lock, notes, created_by, updated_by
                 ) VALUES ($1, $2, $3, $4::app.tag_surface, $5, $6, $7, $8, $9, $10, $11, $12, $12)
                 RETURNING id`,
                [
                  auth.companyId,
                  d.code.toUpperCase(),
                  d.name,
                  d.surface,
                  d.widthMm,
                  d.heightMm,
                  cleanOptStr(d.chip),
                  d.epcBits,
                  d.userMemoryBits ?? null,
                  d.supportsLock,
                  cleanOptStr(d.notes),
                  auth.userId,
                ],
              );
              id = res.rows[0].id;
              summary = `Created tag type ${d.name} (${d.code.toUpperCase()})`;
            }

            await client.query(
              `INSERT INTO app.activity_log (
                 company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
               ) VALUES ($1, $2, $3::inet, 'data', 'masters', $4, $5, $6, $7)`,
              [auth.companyId, auth.userId, ip, `master.${list}.create`, list, id, summary],
            );

            return { id, summary };
          },
        );

        return reply.status(201).send({ ok: true, id: created.id, summary: created.summary });
      } catch (err: unknown) {
        const mapped = mapRouteError(err);
        if (mapped) return reply.status(mapped.status).send({ error: mapped.error });
        throw err;
      }
    },
  );

  // ---- PUT /api/masters/:list/:id (Update record in any of the 11 lists) ----
  app.put(
    '/api/masters/:list/:id',
    { preHandler: [requireAuth, requirePermission('master.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { list, id } = request.params as { list: string; id: string };
      if (!isValidMasterSlug(list)) return reply.status(404).send({ error: `Unknown master list "${list}".` });
      if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid record ID.' });
      if (list === 'general-ledgers' && !auth.permissions.includes('asset.view_financial')) {
        return reply.status(403).send({ error: 'Financial view permission (asset.view_financial) is required to manage General Ledgers.' });
      }
      if (list !== 'employees' && !auth.scopeAll) {
        return reply.status(403).send({ error: 'Company-wide scope is required to update company-wide master records.' });
      }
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
            let rowCount = 0;
            let summary = '';
            let expectedVersion: number | undefined;

            const withVersion = (baseSql: string, baseParams: unknown[], version?: number) => {
              expectedVersion = version;
              if (version !== undefined) {
                return {
                  sql: `${baseSql} AND version = $${baseParams.length + 1}`,
                  params: [...baseParams, version],
                };
              }
              return { sql: baseSql, params: baseParams };
            };

            if (list === 'categories') {
              const d = categorySchema.parse(request.body);
              const q = withVersion(
                `UPDATE app.categories
                    SET code = $2, name = $3, icon = COALESCE($4, icon), colour = COALESCE($5, colour),
                        default_depreciation_method = $6::app.depreciation_method,
                        default_useful_life_months = $7, default_salvage_pct = $8,
                        default_gl_account_id = $9, default_tag_type_id = $10,
                        default_audit_frequency_days = $11, updated_by = $12::uuid
                  WHERE id = $1`,
                [
                  id,
                  d.code.toUpperCase(),
                  d.name,
                  cleanOptStr(d.icon),
                  cleanOptStr(d.colour),
                  d.defaultDepreciationMethod,
                  d.defaultUsefulLifeMonths ?? null,
                  d.defaultSalvagePct ?? null,
                  cleanOptUuid(d.defaultGlAccountId),
                  cleanOptUuid(d.defaultTagTypeId),
                  d.defaultAuditFrequencyDays ?? null,
                  auth.userId,
                ],
                d.version,
              );
              const res = await client.query(q.sql, q.params);
              rowCount = res.rowCount ?? 0;
              summary = `Updated category ${d.name} (${d.code.toUpperCase()})`;
            } else if (list === 'sub-categories') {
              const d = subCategorySchema.parse(request.body);
              const q = withVersion(
                `UPDATE app.sub_categories
                    SET category_id = $2, code = $3, name = $4,
                        depreciation_method = $5::app.depreciation_method,
                        useful_life_months = $6, salvage_pct = $7,
                        gl_account_id = $8, tag_type_id = $9,
                        audit_frequency_days = $10, updated_by = $11::uuid
                  WHERE id = $1`,
                [
                  id,
                  d.categoryId,
                  d.code.toUpperCase(),
                  d.name,
                  d.depreciationMethod ?? null,
                  d.usefulLifeMonths ?? null,
                  d.salvagePct ?? null,
                  cleanOptUuid(d.glAccountId),
                  cleanOptUuid(d.tagTypeId),
                  d.auditFrequencyDays ?? null,
                  auth.userId,
                ],
                d.version,
              );
              const res = await client.query(q.sql, q.params);
              rowCount = res.rowCount ?? 0;
              summary = `Updated sub-category ${d.name} (${d.code.toUpperCase()})`;
            } else if (list === 'manufacturers') {
              const d = manufacturerSchema.parse(request.body);
              const contact =
                d.supportEmail || d.supportPhone || d.supportPortal
                  ? {
                      email: cleanOptStr(d.supportEmail),
                      phone: cleanOptStr(d.supportPhone),
                      portal: cleanOptStr(d.supportPortal),
                    }
                  : null;
              const q = withVersion(
                `UPDATE app.manufacturers
                    SET name = $2, country = $3, website = $4, support_contact = $5::jsonb, updated_by = $6::uuid
                  WHERE id = $1`,
                [
                  id,
                  d.name,
                  d.country ? d.country.toUpperCase() : null,
                  cleanOptStr(d.website),
                  contact ? JSON.stringify(contact) : null,
                  auth.userId,
                ],
                d.version,
              );
              const res = await client.query(q.sql, q.params);
              rowCount = res.rowCount ?? 0;
              summary = `Updated manufacturer ${d.name}`;
            } else if (list === 'models') {
              const d = modelSchema.parse(request.body);
              const specs = cleanOptStr(d.specsText) ? { summary: cleanOptStr(d.specsText) } : null;
              const q = withVersion(
                `UPDATE app.models
                    SET manufacturer_id = $2, name = $3, category_id = $4, specs = $5::jsonb, updated_by = $6::uuid
                  WHERE id = $1`,
                [
                  id,
                  d.manufacturerId,
                  d.name,
                  cleanOptUuid(d.categoryId),
                  specs ? JSON.stringify(specs) : null,
                  auth.userId,
                ],
                d.version,
              );
              const res = await client.query(q.sql, q.params);
              rowCount = res.rowCount ?? 0;
              summary = `Updated model ${d.name}`;
            } else if (list === 'vendors') {
              const d = vendorSchema.parse(request.body);
              const contact =
                d.contactPerson || d.contactEmail || d.contactPhone
                  ? {
                      person: cleanOptStr(d.contactPerson),
                      email: cleanOptStr(d.contactEmail),
                      phone: cleanOptStr(d.contactPhone),
                    }
                  : null;
              const q = withVersion(
                `UPDATE app.vendors
                    SET code = $2, name = $3, contact = $4::jsonb, tax_number = $5,
                        payment_terms = $6, is_service_provider = $7, notes = $8, updated_by = $9::uuid
                  WHERE id = $1`,
                [
                  id,
                  d.code.toUpperCase(),
                  d.name,
                  contact ? JSON.stringify(contact) : null,
                  cleanOptStr(d.taxNumber),
                  cleanOptStr(d.paymentTerms),
                  d.isServiceProvider,
                  cleanOptStr(d.notes),
                  auth.userId,
                ],
                d.version,
              );
              const res = await client.query(q.sql, q.params);
              rowCount = res.rowCount ?? 0;
              summary = `Updated vendor ${d.name} (${d.code.toUpperCase()})`;
            } else if (list === 'general-ledgers') {
              const d = glAccountSchema.parse(request.body);
              const q = withVersion(
                `UPDATE app.gl_accounts
                    SET code = $2, name = $3, type = $4::app.gl_account_type, external_ref = $5, updated_by = $6::uuid
                  WHERE id = $1`,
                [id, d.code.toUpperCase(), d.name, d.type, cleanOptStr(d.externalRef), auth.userId],
                d.version,
              );
              const res = await client.query(q.sql, q.params);
              rowCount = res.rowCount ?? 0;
              summary = `Updated GL account ${d.code.toUpperCase()} · ${d.name}`;
            } else if (list === 'cost-centres') {
              const d = costCentreSchema.parse(request.body);
              const q = withVersion(
                `UPDATE app.cost_centres SET code = $2, name = $3, updated_by = $4::uuid WHERE id = $1`,
                [id, d.code.toUpperCase(), d.name, auth.userId],
                d.version,
              );
              const res = await client.query(q.sql, q.params);
              rowCount = res.rowCount ?? 0;
              summary = `Updated cost centre ${d.code.toUpperCase()} · ${d.name}`;
            } else if (list === 'employees') {
              const d = employeeSchema.parse(request.body);
              const branchId = cleanOptUuid(d.branchId);
              const deptId = cleanOptUuid(d.departmentLocationId);
              if (!auth.scopeAll) {
                const existingRes = await client.query<{ branch_id: string | null }>(
                  `SELECT branch_id FROM app.employees WHERE id = $1`,
                  [id],
                );
                if (existingRes.rows.length === 0) return null;
                const existingBranchId = existingRes.rows[0].branch_id;
                if (!existingBranchId || !auth.branchIds.includes(existingBranchId)) {
                  throw new HttpError(403, 'Employee belongs to a branch outside your scope.');
                }
                if (!branchId || !auth.branchIds.includes(branchId)) {
                  throw new HttpError(403, 'You can only assign employees to your assigned branches.');
                }
              }
              if (deptId) {
                if (!branchId) {
                  throw new HttpError(400, 'Select a branch before assigning a department.');
                }
                const deptRes = await client.query(
                  `SELECT 1 FROM app.locations WHERE id = $1 AND branch_id = $2 AND is_active = true`,
                  [deptId, branchId],
                );
                if ((deptRes.rowCount ?? 0) === 0) {
                  throw new HttpError(400, 'Selected department does not belong to the chosen branch or is inactive.');
                }
              }
              const q = withVersion(
                `UPDATE app.employees
                    SET employee_code = $2, full_name = $3, branch_id = $4, department_location_id = $5,
                        job_title = $6, email = $7, phone = $8, badge_value = $9, left_on = $10::date,
                        updated_by = $11::uuid
                  WHERE id = $1`,
                [
                  id,
                  d.employeeCode.toUpperCase(),
                  d.fullName,
                  branchId,
                  deptId,
                  cleanOptStr(d.jobTitle),
                  cleanOptStr(d.email),
                  cleanOptStr(d.phone),
                  cleanOptStr(d.badgeValue),
                  d.leftOn ?? null,
                  auth.userId,
                ],
                d.version,
              );
              const res = await client.query(q.sql, q.params);
              rowCount = res.rowCount ?? 0;
              summary = `Updated employee ${d.fullName} (${d.employeeCode.toUpperCase()})`;
            } else if (list === 'custom-fields') {
              const d = customFieldSchema.parse(request.body);
              const scopeTable = d.scopeType === 'category' ? 'app.categories' : 'app.sub_categories';
              const scopeCheck = await client.query(`SELECT 1 FROM ${scopeTable} WHERE id = $1`, [d.scopeId]);
              if ((scopeCheck.rowCount ?? 0) === 0) {
                throw new HttpError(
                  400,
                  `Referenced ${d.scopeType === 'category' ? 'category' : 'sub-category'} was not found.`,
                );
              }
              const opts = d.fieldType === 'dropdown' ? (d.options ?? []) : null;
              const q = withVersion(
                `UPDATE app.custom_field_defs
                    SET scope_type = $2::app.custom_field_scope, scope_id = $3, key = $4, label = $5,
                        field_type = $6::app.custom_field_type, options = $7::jsonb,
                        is_mandatory = $8, show_on_mobile = $9, updated_by = $10::uuid
                  WHERE id = $1`,
                [
                  id,
                  d.scopeType,
                  d.scopeId,
                  d.key,
                  d.label,
                  d.fieldType,
                  opts ? JSON.stringify(opts) : null,
                  d.isMandatory,
                  d.showOnMobile,
                  auth.userId,
                ],
                d.version,
              );
              const res = await client.query(q.sql, q.params);
              rowCount = res.rowCount ?? 0;
              summary = `Updated custom field "${d.label}" (${d.key})`;
            } else if (list === 'lookup-lists') {
              const d = lookupValueSchema.partial({ listType: true, code: true }).parse(request.body);
              const q = withVersion(
                `UPDATE app.lookup_values
                    SET label = COALESCE($2, label), colour = COALESCE($3, colour),
                        sort_order = COALESCE($4, sort_order), updated_by = $5::uuid
                  WHERE id = $1`,
                [id, d.label ?? null, d.colour ?? null, d.sortOrder ?? null, auth.userId],
                d.version,
              );
              const res = await client.query(q.sql, q.params);
              rowCount = res.rowCount ?? 0;
              summary = `Updated lookup value "${d.label ?? id}"`;
            } else {
              const d = tagTypeSchema.parse(request.body);
              const q = withVersion(
                `UPDATE app.tag_types
                    SET code = $2, name = $3, surface = $4::app.tag_surface, width_mm = $5,
                        height_mm = $6, chip = $7, epc_bits = $8, user_memory_bits = $9,
                        supports_lock = $10, notes = $11, updated_by = $12::uuid
                  WHERE id = $1`,
                [
                  id,
                  d.code.toUpperCase(),
                  d.name,
                  d.surface,
                  d.widthMm,
                  d.heightMm,
                  cleanOptStr(d.chip),
                  d.epcBits,
                  d.userMemoryBits ?? null,
                  d.supportsLock,
                  cleanOptStr(d.notes),
                  auth.userId,
                ],
                d.version,
              );
              const res = await client.query(q.sql, q.params);
              rowCount = res.rowCount ?? 0;
              summary = `Updated tag type ${d.name} (${d.code.toUpperCase()})`;
            }

            if (rowCount === 0) {
              if (expectedVersion !== undefined) {
                const exists = await client.query(`SELECT 1 FROM ${tableForSlug(list)} WHERE id = $1`, [id]);
                if ((exists.rowCount ?? 0) > 0) {
                  throw new HttpError(409, 'Record was modified by another user. Reload and try again.');
                }
              }
              return null;
            }

            await client.query(
              `INSERT INTO app.activity_log (
                 company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
               ) VALUES ($1, $2, $3::inet, 'data', 'masters', $4, $5, $6, $7)`,
              [auth.companyId, auth.userId, ip, `master.${list}.update`, list, id, summary],
            );
            return { id, summary };
          },
        );

        if (!result) return reply.status(404).send({ error: 'Record not found.' });
        return reply.send({ ok: true, id: result.id, summary: result.summary });
      } catch (err: unknown) {
        const mapped = mapRouteError(err, 'Another record already uses that code, name, or key.');
        if (mapped) return reply.status(mapped.status).send({ error: mapped.error });
        throw err;
      }
    },
  );

  // ---- POST /api/masters/:list/:id/deactivate & /reactivate ----
  app.post(
    '/api/masters/:list/:id/deactivate',
    { preHandler: [requireAuth, requirePermission('master.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { list, id } = request.params as { list: string; id: string };
      if (!isValidMasterSlug(list)) return reply.status(404).send({ error: `Unknown master list "${list}".` });
      if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid record ID.' });
      if (list === 'general-ledgers' && !auth.permissions.includes('asset.view_financial')) {
        return reply.status(403).send({ error: 'Financial view permission (asset.view_financial) is required to manage General Ledgers.' });
      }
      if (list !== 'employees' && !auth.scopeAll) {
        return reply.status(403).send({ error: 'Company-wide scope is required to deactivate company-wide master records.' });
      }
      const tbl = tableForSlug(list);
      const ip = request.ip || null;

      const res = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          if (list === 'employees' && !auth.scopeAll) {
            const empRes = await client.query<{ branch_id: string | null }>(
              `SELECT branch_id FROM app.employees WHERE id = $1`,
              [id],
            );
            if (!empRes.rows[0]) return { status: 404, error: 'Active record not found.' };
            const empBranchId = empRes.rows[0].branch_id;
            if (!empBranchId || !auth.branchIds.includes(empBranchId)) {
              return { status: 403, error: 'Employee belongs to a branch outside your scope.' };
            }
          }

          if (list === 'lookup-lists') {
            const sysCheck = await client.query<{ is_system: boolean; label: string }>(
              `SELECT is_system, label FROM app.lookup_values WHERE id = $1`,
              [id],
            );
            if (!sysCheck.rows[0]) return { status: 404, error: 'Lookup value not found.' };
            if (sysCheck.rows[0].is_system) {
              return {
                status: 409,
                error: `"${sysCheck.rows[0].label}" is a system lookup value and cannot be deactivated (you may rename it).`,
              };
            }
          }

          // Deactivation reference guards
          if (list === 'categories') {
            const subCnt = (
              await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM app.sub_categories WHERE category_id = $1 AND is_active = true`,
                [id],
              )
            ).rows[0]?.cnt ?? 0;
            if (subCnt > 0) {
              return {
                status: 409,
                error: `Cannot deactivate category: ${subCnt} active sub-categor${subCnt === 1 ? 'y' : 'ies'} still reference it.`,
              };
            }
            const assetCnt = (
              await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM app.assets WHERE category_id = $1 AND is_active = true AND status <> 'disposed'`,
                [id],
              )
            ).rows[0]?.cnt ?? 0;
            if (assetCnt > 0) {
              return {
                status: 409,
                error: `Cannot deactivate category: ${assetCnt} active asset${assetCnt === 1 ? '' : 's'} still reference it.`,
              };
            }
          } else if (list === 'sub-categories') {
            const assetCnt = (
              await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM app.assets WHERE sub_category_id = $1 AND is_active = true AND status <> 'disposed'`,
                [id],
              )
            ).rows[0]?.cnt ?? 0;
            if (assetCnt > 0) {
              return {
                status: 409,
                error: `Cannot deactivate sub-category: ${assetCnt} active asset${assetCnt === 1 ? '' : 's'} still reference it.`,
              };
            }
          } else if (list === 'manufacturers') {
            const modelCnt = (
              await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM app.models WHERE manufacturer_id = $1 AND is_active = true`,
                [id],
              )
            ).rows[0]?.cnt ?? 0;
            if (modelCnt > 0) {
              return {
                status: 409,
                error: `Cannot deactivate manufacturer: ${modelCnt} active model${modelCnt === 1 ? '' : 's'} still reference it.`,
              };
            }
            const assetCnt = (
              await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM app.assets WHERE manufacturer_id = $1 AND is_active = true AND status <> 'disposed'`,
                [id],
              )
            ).rows[0]?.cnt ?? 0;
            if (assetCnt > 0) {
              return {
                status: 409,
                error: `Cannot deactivate manufacturer: ${assetCnt} active asset${assetCnt === 1 ? '' : 's'} still reference it.`,
              };
            }
          } else if (list === 'models') {
            const assetCnt = (
              await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM app.assets WHERE model_id = $1 AND is_active = true AND status <> 'disposed'`,
                [id],
              )
            ).rows[0]?.cnt ?? 0;
            if (assetCnt > 0) {
              return {
                status: 409,
                error: `Cannot deactivate model: ${assetCnt} active asset${assetCnt === 1 ? '' : 's'} still reference it.`,
              };
            }
          } else if (list === 'vendors') {
            const assetCnt = (
              await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM app.assets WHERE vendor_id = $1 AND is_active = true AND status <> 'disposed'`,
                [id],
              )
            ).rows[0]?.cnt ?? 0;
            if (assetCnt > 0) {
              return {
                status: 409,
                error: `Cannot deactivate vendor: ${assetCnt} active asset${assetCnt === 1 ? '' : 's'} still reference it.`,
              };
            }
          } else if (list === 'general-ledgers') {
            const assetCnt = (
              await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM app.assets WHERE gl_account_id = $1 AND is_active = true AND status <> 'disposed'`,
                [id],
              )
            ).rows[0]?.cnt ?? 0;
            if (assetCnt > 0) {
              return {
                status: 409,
                error: `Cannot deactivate GL account: ${assetCnt} active asset${assetCnt === 1 ? '' : 's'} still reference it.`,
              };
            }
          } else if (list === 'cost-centres') {
            const assetCnt = (
              await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM app.assets WHERE cost_centre_id = $1 AND is_active = true AND status <> 'disposed'`,
                [id],
              )
            ).rows[0]?.cnt ?? 0;
            if (assetCnt > 0) {
              return {
                status: 409,
                error: `Cannot deactivate cost centre: ${assetCnt} active asset${assetCnt === 1 ? '' : 's'} still reference it.`,
              };
            }
          } else if (list === 'employees') {
            const assetCnt = (
              await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM app.assets WHERE custodian_employee_id = $1 AND is_active = true AND status <> 'disposed'`,
                [id],
              )
            ).rows[0]?.cnt ?? 0;
            if (assetCnt > 0) {
              return {
                status: 409,
                error: `Cannot deactivate employee: ${assetCnt} active asset${assetCnt === 1 ? '' : 's'} are still assigned to this custodian.`,
              };
            }
          } else if (list === 'tag-types') {
            const tagCnt = (
              await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt FROM app.asset_tags WHERE tag_type_id = $1 AND state = 'active'`,
                [id],
              )
            ).rows[0]?.cnt ?? 0;
            if (tagCnt > 0) {
              return {
                status: 409,
                error: `Cannot deactivate tag type: ${tagCnt} active asset tag${tagCnt === 1 ? '' : 's'} still use it.`,
              };
            }
          }

          const up = await client.query(
            `UPDATE ${tbl} SET is_active = false, updated_by = $2::uuid WHERE id = $1 AND is_active = true`,
            [id, auth.userId],
          );
          if ((up.rowCount ?? 0) === 0) {
            return { status: 404, error: 'Active record not found.' };
          }
          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3::inet, 'data', 'masters', $4, $5, $6, $7)`,
            [auth.companyId, auth.userId, ip, `master.${list}.deactivate`, list, id, `Deactivated ${list} record`],
          );
          return { status: 200 };
        },
      );

      if (res.status !== 200) return reply.status(res.status).send({ error: res.error });
      return reply.send({ ok: true });
    },
  );

  app.post(
    '/api/masters/:list/:id/reactivate',
    { preHandler: [requireAuth, requirePermission('master.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { list, id } = request.params as { list: string; id: string };
      if (!isValidMasterSlug(list)) return reply.status(404).send({ error: `Unknown master list "${list}".` });
      if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid record ID.' });
      if (list === 'general-ledgers' && !auth.permissions.includes('asset.view_financial')) {
        return reply.status(403).send({ error: 'Financial view permission (asset.view_financial) is required to manage General Ledgers.' });
      }
      if (list !== 'employees' && !auth.scopeAll) {
        return reply.status(403).send({ error: 'Company-wide scope is required to reactivate company-wide master records.' });
      }
      const tbl = tableForSlug(list);
      const ip = request.ip || null;

      const res = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          if (list === 'employees' && !auth.scopeAll) {
            const empRes = await client.query<{ branch_id: string | null }>(
              `SELECT branch_id FROM app.employees WHERE id = $1`,
              [id],
            );
            if (!empRes.rows[0]) return { status: 404, error: 'Inactive record not found.' };
            const empBranchId = empRes.rows[0].branch_id;
            if (!empBranchId || !auth.branchIds.includes(empBranchId)) {
              return { status: 403, error: 'Employee belongs to a branch outside your scope.' };
            }
          }
          const up = await client.query(
            `UPDATE ${tbl} SET is_active = true, updated_by = $2::uuid WHERE id = $1 AND is_active = false`,
            [id, auth.userId],
          );
          if ((up.rowCount ?? 0) === 0) return { status: 404, error: 'Inactive record not found.' };
          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3::inet, 'data', 'masters', $4, $5, $6, $7)`,
            [auth.companyId, auth.userId, ip, `master.${list}.reactivate`, list, id, `Reactivated ${list} record`],
          );
          return { status: 200 };
        },
      );

      if (res.status !== 200) return reply.status(res.status).send({ error: res.error });
      return reply.send({ ok: true });
    },
  );

  // ---- GET /api/masters/:list/export (Formula-safe CSV export) ----
  app.get(
    '/api/masters/:list/export',
    { preHandler: [requireAuth, requirePermission('master.read')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { list } = request.params as { list: string };
      if (!isValidMasterSlug(list)) return reply.status(404).send({ error: `Unknown master list "${list}".` });
      const canViewFinancial = auth.permissions.includes('asset.view_financial');
      if (list === 'general-ledgers' && !canViewFinancial) {
        return reply.status(403).send({ error: 'Financial view permission (asset.view_financial) is required to export General Ledgers.' });
      }
      const qs = request.query as { status?: string };
      const status = qs.status === 'inactive' || qs.status === 'all' ? qs.status : 'active';
      const statusSql =
        status === 'active' ? 'is_active = true' : status === 'inactive' ? 'is_active = false' : 'true';

      const csvBody = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const lines: string[] = [];

          if (list === 'categories') {
            lines.push(toCsvRow(['Code', 'Name', 'Depreciation', 'Useful Life Months', 'Audit Frequency Days', 'Status']));
            const r = await client.query(`SELECT code, name, default_depreciation_method::text, default_useful_life_months, default_audit_frequency_days, is_active FROM app.categories WHERE ${statusSql} ORDER BY sort_order, name`);
            for (const x of r.rows) lines.push(toCsvRow([x.code, x.name, x.default_depreciation_method, x.default_useful_life_months ?? '', x.default_audit_frequency_days ?? '', x.is_active ? 'Active' : 'Inactive']));
          } else if (list === 'sub-categories') {
            lines.push(toCsvRow(['Code', 'Name', 'Category Code', 'Audit Frequency Days', 'Status']));
            const r = await client.query(`SELECT sc.code, sc.name, c.code AS cat_code, sc.audit_frequency_days, sc.is_active FROM app.sub_categories sc JOIN app.categories c ON c.id = sc.category_id WHERE sc.${statusSql} ORDER BY c.code, sc.code`);
            for (const x of r.rows) lines.push(toCsvRow([x.code, x.name, x.cat_code, x.audit_frequency_days ?? '', x.is_active ? 'Active' : 'Inactive']));
          } else if (list === 'manufacturers') {
            lines.push(toCsvRow(['Name', 'Country', 'Website', 'Status']));
            const r = await client.query(`SELECT name, country, website, is_active FROM app.manufacturers WHERE ${statusSql} ORDER BY name`);
            for (const x of r.rows) lines.push(toCsvRow([x.name, x.country ?? '', x.website ?? '', x.is_active ? 'Active' : 'Inactive']));
          } else if (list === 'models') {
            lines.push(toCsvRow(['Manufacturer', 'Model', 'Category', 'Status']));
            const r = await client.query(`SELECT mfg.name AS mfg, m.name, c.name AS cat, m.is_active FROM app.models m JOIN app.manufacturers mfg ON mfg.id = m.manufacturer_id LEFT JOIN app.categories c ON c.id = m.category_id WHERE m.${statusSql} ORDER BY mfg.name, m.name`);
            for (const x of r.rows) lines.push(toCsvRow([x.mfg, x.name, x.cat ?? '', x.is_active ? 'Active' : 'Inactive']));
          } else if (list === 'vendors') {
            lines.push(toCsvRow(['Code', 'Name', 'Tax Number', 'Payment Terms', 'Service Provider', 'Status']));
            const r = await client.query(`SELECT code, name, tax_number, payment_terms, is_service_provider, is_active FROM app.vendors WHERE ${statusSql} ORDER BY code`);
            for (const x of r.rows) lines.push(toCsvRow([x.code, x.name, x.tax_number ?? '', x.payment_terms ?? '', x.is_service_provider ? 'Yes' : 'No', x.is_active ? 'Active' : 'Inactive']));
          } else if (list === 'general-ledgers') {
            lines.push(toCsvRow(['Code', 'Name', 'Type', 'External Ref', 'Status', 'Book Value']));
            const r = await client.query(
              `SELECT gl.code, gl.name, gl.type::text, gl.external_ref, gl.is_active,
                      COALESCE(agg.bv, 0)::text AS bv
                 FROM app.gl_accounts gl
                 LEFT JOIN (
                   SELECT gl_account_id, SUM(book_value) AS bv
                     FROM app.assets
                    WHERE is_active = true AND status <> 'disposed' AND gl_account_id IS NOT NULL
                    GROUP BY gl_account_id
                 ) agg ON agg.gl_account_id = gl.id
                WHERE gl.${statusSql}
                ORDER BY gl.code`,
            );
            for (const x of r.rows) {
              lines.push(toCsvRow([x.code, x.name, x.type, x.external_ref ?? '', x.is_active ? 'Active' : 'Inactive', x.bv]));
            }
          } else if (list === 'cost-centres') {
            lines.push(toCsvRow(['Code', 'Name', 'Status']));
            const r = await client.query(`SELECT code, name, is_active FROM app.cost_centres WHERE ${statusSql} ORDER BY code`);
            for (const x of r.rows) lines.push(toCsvRow([x.code, x.name, x.is_active ? 'Active' : 'Inactive']));
          } else if (list === 'employees') {
            lines.push(toCsvRow(['Employee Code', 'Full Name', 'Branch', 'Job Title', 'Email', 'Phone', 'Badge', 'Status']));
            const r = auth.scopeAll
              ? await client.query(
                  `SELECT e.employee_code, e.full_name, b.code AS branch_code, e.job_title, e.email::text, e.phone, e.badge_value, e.is_active
                     FROM app.employees e
                     LEFT JOIN app.branches b ON b.id = e.branch_id
                    WHERE e.${statusSql}
                    ORDER BY e.employee_code`,
                )
              : await client.query(
                  `SELECT e.employee_code, e.full_name, b.code AS branch_code, e.job_title, e.email::text, e.phone, e.badge_value, e.is_active
                     FROM app.employees e
                     LEFT JOIN app.branches b ON b.id = e.branch_id
                    WHERE e.${statusSql} AND e.branch_id = ANY($1::uuid[])
                    ORDER BY e.employee_code`,
                  [auth.branchIds],
                );
            for (const x of r.rows) lines.push(toCsvRow([x.employee_code, x.full_name, x.branch_code ?? '', x.job_title ?? '', x.email ?? '', x.phone ?? '', x.badge_value ?? '', x.is_active ? 'Active' : 'Inactive']));
          } else if (list === 'custom-fields') {
            lines.push(toCsvRow(['Scope', 'Key', 'Label', 'Type', 'Required', 'Show on Handheld', 'Status']));
            const r = await client.query(`SELECT scope_type::text, key, label, field_type::text, is_mandatory, show_on_mobile, is_active FROM app.custom_field_defs WHERE ${statusSql} ORDER BY sort_order`);
            for (const x of r.rows) lines.push(toCsvRow([x.scope_type, x.key, x.label, x.field_type, x.is_mandatory ? 'Yes' : 'No', x.show_on_mobile ? 'Yes' : 'No', x.is_active ? 'Active' : 'Inactive']));
          } else if (list === 'lookup-lists') {
            lines.push(toCsvRow(['List Type', 'Code', 'Label', 'System', 'Status']));
            const r = await client.query(`SELECT list_type, code, label, is_system, is_active FROM app.lookup_values WHERE ${statusSql} ORDER BY list_type, sort_order`);
            for (const x of r.rows) lines.push(toCsvRow([x.list_type, x.code, x.label, x.is_system ? 'Yes' : 'No', x.is_active ? 'Active' : 'Inactive']));
          } else {
            lines.push(toCsvRow(['Code', 'Name', 'Surface', 'Width mm', 'Height mm', 'Chip', 'EPC Bits', 'Status']));
            const r = await client.query(`SELECT code, name, surface::text, width_mm::text, height_mm::text, chip, epc_bits, is_active FROM app.tag_types WHERE ${statusSql} ORDER BY code`);
            for (const x of r.rows) lines.push(toCsvRow([x.code, x.name, x.surface, x.width_mm, x.height_mm, x.chip ?? '', x.epc_bits, x.is_active ? 'Active' : 'Inactive']));
          }

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, summary
             ) VALUES ($1, $2, $3::inet, 'export', 'masters', $4, $5, $6)`,
            [auth.companyId, auth.userId, request.ip || null, `master.${list}.export`, list, `Exported ${list} (${lines.length - 1} rows)`],
          );

          return `\uFEFF${lines.join('\r\n')}\r\n`;
        },
      );

      const dateStr = new Date().toISOString().slice(0, 10);
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="rfidams-${list}-${dateStr}.csv"`);
      return reply.send(csvBody);
    },
  );

  // ---- GET /api/masters/:list/import/template ----
  app.get(
    '/api/masters/:list/import/template',
    { preHandler: [requireAuth, requirePermission('master.read')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { list } = request.params as { list: string };
      if (!isValidMasterSlug(list)) return reply.status(404).send({ error: `Unknown master list "${list}".` });
      if (list === 'general-ledgers' && !auth.permissions.includes('asset.view_financial')) {
        return reply.status(403).send({ error: 'Financial view permission (asset.view_financial) is required for General Ledgers.' });
      }

      const templates: Record<MasterSlug, string[][]> = {
        categories: [
          ['Code', 'Name', 'Depreciation Method', 'Useful Life Months', 'Audit Frequency Days'],
          ['LAB', 'Laboratory Instruments', 'straight_line', '60', '30'],
        ],
        'sub-categories': [
          ['Category Code', 'Code', 'Name', 'Audit Frequency Days'],
          ['IT', 'IT-TAB', 'Tablets', '14'],
        ],
        manufacturers: [
          ['Name', 'Country', 'Website'],
          ['Zebra Technologies', 'US', 'zebra.com'],
        ],
        models: [
          ['Manufacturer', 'Name', 'Category'],
          ['Dell Technologies', 'Latitude 9450', 'IT'],
        ],
        vendors: [
          ['Code', 'Name', 'Tax Number', 'Payment Terms'],
          ['V-9001', 'Emirates RFID Solutions LLC', '100099988800003', 'Net 30'],
        ],
        'general-ledgers': [
          ['Code', 'Name', 'Type', 'External Ref'],
          ['1560', 'Lab & Testing Equipment', 'asset', 'ERP-1560-00'],
        ],
        'cost-centres': [
          ['Code', 'Name'],
          ['CC-RND', 'Research & Development'],
        ],
        employees: [
          ['Employee Code', 'Full Name', 'Branch Code', 'Job Title', 'Email', 'Phone', 'Badge Value'],
          ['EMP-9001', 'Tariq Al Hashimi', 'DXB', 'Asset Coordinator', 'tariq@company.example', '+971501234567', 'BADGE-9001'],
        ],
        'custom-fields': [['Scope', 'Key', 'Label', 'Type']],
        'lookup-lists': [['List Type', 'Code', 'Label']],
        'tag-types': [
          ['Code', 'Name', 'Surface', 'Width mm', 'Height mm', 'Chip'],
          ['ONM-60x25', 'On-metal 60 × 25 mm', 'on_metal', '60', '25', 'Impinj M781'],
        ],
      };

      const csvBody = `\uFEFF${templates[list].map(toCsvRow).join('\r\n')}\r\n`;
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="rfidams-${list}-template.csv"`);
      return reply.send(csvBody);
    },
  );

  // ---- POST /api/masters/:list/import/preview ----
  app.post(
    '/api/masters/:list/import/preview',
    { preHandler: [requireAuth, requirePermission('master.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { list } = request.params as { list: string };
      if (!isValidMasterSlug(list)) return reply.status(404).send({ error: `Unknown master list "${list}".` });
      if (list === 'general-ledgers' && !auth.permissions.includes('asset.view_financial')) {
        return reply.status(403).send({ error: 'Financial view permission (asset.view_financial) is required to import General Ledgers.' });
      }
      if (list !== 'employees' && !auth.scopeAll) {
        return reply.status(403).send({ error: 'Company-wide scope is required to import company-wide master records.' });
      }
      const parsed = importPreviewSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid import payload.' });
      }

      const result = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const check = await validateMasterImport(client, list, parsed.data.csvText, {
            scopeAll: auth.scopeAll,
            branchIds: auth.branchIds,
          });
          return {
            fileName: parsed.data.fileName,
            totalRows: check.totalRows,
            newCount: check.newCount,
            updateCount: check.updateCount,
            errorCount: check.errorCount,
            canCommit: check.newCount + check.updateCount > 0,
            previewRows: check.rows.slice(0, 100).map((r) => ({
              rowNumber: r.rowNumber,
              action: r.action,
              keyLabel: r.keyLabel,
              nameLabel: r.nameLabel,
              message: r.message,
            })),
            errorCsvText: check.errorCsvText,
          };
        },
      );

      return reply.send(result);
    },
  );

  // ---- POST /api/masters/:list/import/commit ----
  app.post(
    '/api/masters/:list/import/commit',
    { preHandler: [requireAuth, requirePermission('master.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { list } = request.params as { list: string };
      if (!isValidMasterSlug(list)) return reply.status(404).send({ error: `Unknown master list "${list}".` });
      if (list === 'general-ledgers' && !auth.permissions.includes('asset.view_financial')) {
        return reply.status(403).send({ error: 'Financial view permission (asset.view_financial) is required to import General Ledgers.' });
      }
      if (list !== 'employees' && !auth.scopeAll) {
        return reply.status(403).send({ error: 'Company-wide scope is required to import company-wide master records.' });
      }
      const parsed = importCommitSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid commit payload.' });
      }
      const { fileName, csvText, skipErrors, revertWindowMinutes } = parsed.data;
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
            const check = await validateMasterImport(client, list, csvText, {
              scopeAll: auth.scopeAll,
              branchIds: auth.branchIds,
            });
          if (check.totalRows === 0) {
            return { failed: true as const, status: 400, error: 'CSV has no data rows.' };
          }
          if (check.errorCount > 0 && !skipErrors) {
            return {
              failed: true as const,
              status: 400,
              error: `Cannot commit while ${check.errorCount} error row(s) exist and Skip Errors is off.`,
            };
          }
          if (check.newCount + check.updateCount === 0) {
            return { failed: true as const, status: 400, error: 'No valid rows to import.' };
          }

          const fileHash = sha256Hex(csvText);
          const objectKey = `imports/${auth.companyId}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          const fileRes = await client.query<{ id: string }>(
            `INSERT INTO app.files (
               company_id, bucket, object_key, original_name, mime_type, size_bytes, sha256, scanned_status, uploaded_by, created_by
             ) VALUES ($1, 'imports', $2, $3, 'text/csv', $4, $5, 'clean', $6, $6)
             RETURNING id`,
            [auth.companyId, objectKey, fileName, Buffer.byteLength(csvText, 'utf8'), fileHash, auth.userId],
          );

          const revertKey = generateRevertKey();
          const revertKeyHash = sha256Hex(normalizeRevertKey(revertKey));
          const revertExpiresAt = new Date(Date.now() + revertWindowMinutes * 60 * 1000).toISOString();

          const batchRes = await client.query<{ id: string }>(
            `INSERT INTO app.import_batches (
               company_id, kind, file_id, mapping, options, status, total_rows, ok_rows, error_rows, created_by, updated_by
             ) VALUES ($1, $2::app.import_kind, $3, '{}'::jsonb, $4::jsonb, 'running', $5, 0, $6, $7, $7)
             RETURNING id`,
            [
              auth.companyId,
              importKindForSlug(list),
              fileRes.rows[0].id,
              JSON.stringify({
                masterSlug: list,
                fileName,
                revertKeyHash,
                revertExpiresAt,
                revertWindowMinutes,
                createdByName: auth.fullName,
              }),
              check.totalRows,
              check.errorCount,
              auth.userId,
            ],
          );
          const batchId = batchRes.rows[0].id;

          const insertedIds: string[] = [];
          let updatedCount = 0;

          for (const r of check.rows) {
            if (r.action === 'error') continue;
            const d = r.data;

            if (list === 'categories') {
              if (r.existingId) {
                await client.query(
                  `UPDATE app.categories SET name = $2, default_depreciation_method = $3::app.depreciation_method, default_useful_life_months = $4, default_audit_frequency_days = $5, is_active = true, updated_by = $6::uuid WHERE id = $1`,
                  [r.existingId, d.name, d.dep, d.life ?? null, d.audit ?? null, auth.userId],
                );
                updatedCount++;
              } else {
                const ins = await client.query<{ id: string }>(
                  `INSERT INTO app.categories (company_id, code, name, default_depreciation_method, default_useful_life_months, default_audit_frequency_days, created_by, updated_by)
                   VALUES ($1, $2, $3, $4::app.depreciation_method, $5, $6, $7, $7) RETURNING id`,
                  [auth.companyId, d.code, d.name, d.dep, d.life ?? null, d.audit ?? null, auth.userId],
                );
                insertedIds.push(ins.rows[0].id);
              }
            } else if (list === 'sub-categories') {
              if (r.existingId) {
                await client.query(
                  `UPDATE app.sub_categories SET name = $2, audit_frequency_days = $3, is_active = true, updated_by = $4::uuid WHERE id = $1`,
                  [r.existingId, d.name, d.audit ?? null, auth.userId],
                );
                updatedCount++;
              } else {
                const ins = await client.query<{ id: string }>(
                  `INSERT INTO app.sub_categories (company_id, category_id, code, name, audit_frequency_days, created_by, updated_by)
                   VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
                  [auth.companyId, d.categoryId, d.code, d.name, d.audit ?? null, auth.userId],
                );
                insertedIds.push(ins.rows[0].id);
              }
            } else if (list === 'manufacturers') {
              if (r.existingId) {
                await client.query(
                  `UPDATE app.manufacturers SET country = COALESCE($2, country), website = COALESCE($3, website), is_active = true, updated_by = $4::uuid WHERE id = $1`,
                  [r.existingId, d.country ?? null, d.website ?? null, auth.userId],
                );
                updatedCount++;
              } else {
                const ins = await client.query<{ id: string }>(
                  `INSERT INTO app.manufacturers (company_id, name, country, website, created_by, updated_by)
                   VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
                  [auth.companyId, d.name, d.country ?? null, d.website ?? null, auth.userId],
                );
                insertedIds.push(ins.rows[0].id);
              }
            } else if (list === 'models') {
              if (r.existingId) {
                await client.query(
                  `UPDATE app.models SET category_id = COALESCE($2, category_id), is_active = true, updated_by = $3::uuid WHERE id = $1`,
                  [r.existingId, d.categoryId ?? null, auth.userId],
                );
                updatedCount++;
              } else {
                const ins = await client.query<{ id: string }>(
                  `INSERT INTO app.models (company_id, manufacturer_id, name, category_id, created_by, updated_by)
                   VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
                  [auth.companyId, d.manufacturerId, d.name, d.categoryId ?? null, auth.userId],
                );
                insertedIds.push(ins.rows[0].id);
              }
            } else if (list === 'vendors') {
              if (r.existingId) {
                await client.query(
                  `UPDATE app.vendors SET name = $2, tax_number = COALESCE($3, tax_number), payment_terms = COALESCE($4, payment_terms), is_active = true, updated_by = $5::uuid WHERE id = $1`,
                  [r.existingId, d.name, d.taxNumber ?? null, d.paymentTerms ?? null, auth.userId],
                );
                updatedCount++;
              } else {
                const ins = await client.query<{ id: string }>(
                  `INSERT INTO app.vendors (company_id, code, name, tax_number, payment_terms, created_by, updated_by)
                   VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
                  [auth.companyId, d.code, d.name, d.taxNumber ?? null, d.paymentTerms ?? null, auth.userId],
                );
                insertedIds.push(ins.rows[0].id);
              }
            } else if (list === 'general-ledgers') {
              if (r.existingId) {
                await client.query(
                  `UPDATE app.gl_accounts SET name = $2, type = $3::app.gl_account_type, external_ref = COALESCE($4, external_ref), is_active = true, updated_by = $5::uuid WHERE id = $1`,
                  [r.existingId, d.name, d.type, d.externalRef ?? null, auth.userId],
                );
                updatedCount++;
              } else {
                const ins = await client.query<{ id: string }>(
                  `INSERT INTO app.gl_accounts (company_id, code, name, type, external_ref, created_by, updated_by)
                   VALUES ($1, $2, $3, $4::app.gl_account_type, $5, $6, $6) RETURNING id`,
                  [auth.companyId, d.code, d.name, d.type, d.externalRef ?? null, auth.userId],
                );
                insertedIds.push(ins.rows[0].id);
              }
            } else if (list === 'cost-centres') {
              if (r.existingId) {
                await client.query(
                  `UPDATE app.cost_centres SET name = $2, is_active = true, updated_by = $3::uuid WHERE id = $1`,
                  [r.existingId, d.name, auth.userId],
                );
                updatedCount++;
              } else {
                const ins = await client.query<{ id: string }>(
                  `INSERT INTO app.cost_centres (company_id, code, name, created_by, updated_by)
                   VALUES ($1, $2, $3, $4, $4) RETURNING id`,
                  [auth.companyId, d.code, d.name, auth.userId],
                );
                insertedIds.push(ins.rows[0].id);
              }
            } else if (list === 'employees') {
              if (r.existingId) {
                await client.query(
                  `UPDATE app.employees SET full_name = $2, branch_id = COALESCE($3, branch_id), job_title = COALESCE($4, job_title), email = COALESCE($5, email), phone = COALESCE($6, phone), badge_value = COALESCE($7, badge_value), is_active = true, updated_by = $8::uuid WHERE id = $1`,
                  [r.existingId, d.fullName, d.branchId ?? null, d.jobTitle ?? null, d.email ?? null, d.phone ?? null, d.badgeValue ?? null, auth.userId],
                );
                updatedCount++;
              } else {
                const ins = await client.query<{ id: string }>(
                  `INSERT INTO app.employees (company_id, employee_code, full_name, branch_id, job_title, email, phone, badge_value, created_by, updated_by)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id`,
                  [auth.companyId, d.code, d.fullName, d.branchId ?? null, d.jobTitle ?? null, d.email ?? null, d.phone ?? null, d.badgeValue ?? null, auth.userId],
                );
                insertedIds.push(ins.rows[0].id);
              }
            } else if (list === 'tag-types') {
              if (r.existingId) {
                await client.query(
                  `UPDATE app.tag_types SET name = $2, surface = $3::app.tag_surface, width_mm = $4, height_mm = $5, chip = COALESCE($6, chip), is_active = true, updated_by = $7::uuid WHERE id = $1`,
                  [r.existingId, d.name, d.surface, d.widthMm, d.heightMm, d.chip ?? null, auth.userId],
                );
                updatedCount++;
              } else {
                const ins = await client.query<{ id: string }>(
                  `INSERT INTO app.tag_types (company_id, code, name, surface, width_mm, height_mm, chip, created_by, updated_by)
                   VALUES ($1, $2, $3, $4::app.tag_surface, $5, $6, $7, $8, $8) RETURNING id`,
                  [auth.companyId, d.code, d.name, d.surface, d.widthMm, d.heightMm, d.chip ?? null, auth.userId],
                );
                insertedIds.push(ins.rows[0].id);
              }
            }
          }

          await client.query(
            `UPDATE app.import_batches
                SET status = 'completed',
                    ok_rows = $2,
                    finished_at = now(),
                    options = options || jsonb_build_object('insertedIds', $3::jsonb, 'updatedCount', $4::int),
                    updated_by = $5::uuid
              WHERE id = $1`,
            [batchId, insertedIds.length + updatedCount, JSON.stringify(insertedIds), updatedCount, auth.userId],
          );

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3::inet, 'data', 'masters', $4, 'import_batch', $5, $6)`,
            [
              auth.companyId,
              auth.userId,
              ip,
              `master.${list}.import`,
              batchId,
              `Imported ${list}: ${insertedIds.length} new, ${updatedCount} updated (${check.errorCount} skipped)`,
            ],
          );

            return {
              failed: false as const,
              batchId,
              fileName,
              importedCount: insertedIds.length,
              updatedCount,
              skippedCount: check.errorCount,
              revertKey,
              revertExpiresAt,
              revertWindowMinutes,
            };
          },
        );

        if (result.failed) return reply.status(result.status).send({ error: result.error });
        return reply.status(201).send(result);
      } catch (err: unknown) {
        const mapped = mapRouteError(err);
        if (mapped) return reply.status(mapped.status).send({ error: mapped.error });
        throw err;
      }
    },
  );
}
