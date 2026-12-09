import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { generateRevertKey, normalizeRevertKey, parseCsv, toCsvRow } from '../lib/csv.js';
import { takeNumber } from '../lib/numbering.js';
import { assertNotLocked } from '../lib/operations-engine.js';
import { AuditHttpError, findMoveFreeze } from '../lib/audit-engine.js';
import { requireAuth, requirePermission, type AuthSessionContext } from '../middleware/auth.js';
import { sha256Hex } from '../security/crypto.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

export const IMPORT_TARGET_FIELDS = [
  'assetCode',
  'name',
  'category',
  'subCategory',
  'locationCode',
  'serialNumber',
  'manufacturer',
  'model',
  'vendor',
  'cost',
  'purchaseDate',
  'warrantyEnd',
  'condition',
  'description',
] as const;

export type ImportTargetField = (typeof IMPORT_TARGET_FIELDS)[number];

const HEADER_ALIASES: Record<ImportTargetField, string[]> = {
  assetCode: ['asset code', 'asset_code', 'code', 'asset id', 'asset_id'],
  name: ['asset name', 'asset_name', 'name', 'asset description', 'title'],
  category: ['category', 'cat', 'asset category'],
  subCategory: ['sub-category', 'sub category', 'sub_category', 'sub cat', 'subcategory'],
  locationCode: ['location code', 'location_code', 'loc code', 'location', 'room code'],
  serialNumber: ['serial number', 'serial_number', 'serial no', 'serial', 's/n'],
  manufacturer: ['manufacturer', 'brand', 'make', 'mfg'],
  model: ['model', 'model name'],
  vendor: ['vendor', 'supplier', 'vendor code'],
  cost: ['cost', 'purchase value', 'purchase cost', 'price', 'value'],
  purchaseDate: ['purchase date', 'purchase_date', 'acquired date', 'invoice date'],
  warrantyEnd: ['warranty end', 'warranty_end', 'warranty expiry'],
  condition: ['condition', 'asset condition'],
  description: ['description', 'notes', 'remarks'],
};

const previewSchema = z.object({
  fileName: z.string().trim().min(1).max(200).default('assets_import.csv'),
  csvText: z.string().min(1, 'Upload a CSV file with at least a header row and one data row'),
  mapping: z.record(z.string()).optional(),
  options: z
    .object({
      skipErrors: z.boolean().optional().default(true),
      updateExisting: z.boolean().optional().default(false),
      queueTagging: z.boolean().optional().default(true),
    })
    .optional()
    .default({ skipErrors: true, updateExisting: false, queueTagging: true }),
});

const commitSchema = previewSchema.extend({
  revertWindowMinutes: z.number().int().min(1).max(10_080).optional().default(24 * 60), // default 24 hours
});

const revertSchema = z.object({
  revertKey: z.string().trim().min(4, 'Enter the Revert Key issued when this import was committed'),
  reason: z.string().trim().max(500).optional(),
});

function autoDetectMapping(headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  const normalized = headers.map((h) => h.trim().toLowerCase());
  for (const field of IMPORT_TARGET_FIELDS) {
    const aliases = HEADER_ALIASES[field];
    const idx = normalized.findIndex((h) => aliases.includes(h));
    if (idx !== -1) {
      mapping[field] = headers[idx];
    }
  }
  return mapping;
}

interface ValidationProblem {
  row: number;
  column: string;
  value: string;
  message: string;
  severity: 'error' | 'warning';
  resolution: string;
}

interface ValidatedImportRow {
  rowNumber: number;
  status: 'valid' | 'warning' | 'error';
  messages: string[];
  assetCode: string | null;
  name: string;
  categoryId: string | null;
  categoryName: string;
  subCategoryId: string | null;
  subCategoryName: string | null;
  branchId: string | null;
  branchName: string;
  locationId: string | null;
  locationCode: string;
  locationName: string;
  locationPath: string | null;
  serialNumber: string | null;
  manufacturerId: string | null;
  modelId: string | null;
  vendorId: string | null;
  cost: number | null;
  purchaseDate: string | null;
  warrantyEnd: string | null;
  condition: string | null;
  description: string | null;
  existingAssetId: string | null;
}

const FORMULA_PREFIX = /^[=+\-@\t\r]+/;

function sanitizeFormulaCell(raw: string): { value: string; warned: boolean } {
  const trimmed = raw.trim();
  if (FORMULA_PREFIX.test(trimmed)) {
    return { value: trimmed.replace(FORMULA_PREFIX, '').trim(), warned: true };
  }
  return { value: trimmed, warned: false };
}

async function importCodeExistsCompanyWide(client: PoolClient, code: string): Promise<boolean> {
  const prev = (await client.query<{ v: string }>(`SELECT current_setting('app.scope_all', true) AS v`)).rows[0]?.v ?? 'false';
  await client.query(`SELECT set_config('app.scope_all', 'true', true)`);
  try {
    const res = await client.query(`SELECT 1 FROM app.assets WHERE asset_code = $1 LIMIT 1`, [code]);
    return (res.rowCount ?? 0) > 0;
  } finally {
    await client.query(`SELECT set_config('app.scope_all', $1, true)`, [prev]);
  }
}

async function generateImportAssetCode(client: PoolClient, branchId: string): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const code = await takeNumber(client, 'asset', 'AST-', branchId);
    if (!(await importCodeExistsCompanyWide(client, code))) return code;
  }
  throw new Error('Could not find a free asset ID. Check the numbering rule in Settings.');
}

function parseFlexibleNumber(raw: string): { value: number | null; warned: boolean; invalid: boolean } {
  const t = raw.trim();
  if (!t) return { value: null, warned: false, invalid: false };
  if (/^\d+(\.\d+)?$/.test(t)) {
    return { value: Number(t), warned: false, invalid: false };
  }
  const stripped = t.replace(/[^0-9.-]/g, '');
  const n = Number(stripped);
  if (stripped !== '' && Number.isFinite(n) && n >= 0) {
    return { value: n, warned: true, invalid: false };
  }
  return { value: null, warned: false, invalid: true };
}

function parseFlexibleDate(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const d = new Date(t);
  if (!Number.isNaN(d.getTime())) {
    return d.toISOString().slice(0, 10);
  }
  return null;
}

async function validateCsvAgainstDb(
  client: PoolClient,
  auth: AuthSessionContext,
  csvText: string,
  userMapping: Record<string, string> | undefined,
  options: { skipErrors: boolean; updateExisting: boolean; queueTagging: boolean },
) {
  const parsed = parseCsv(csvText);
  if (parsed.length < 2) {
    return {
      empty: true as const,
      headers: parsed[0] ?? [],
      mapping: {},
      totalRows: 0,
      validCount: 0,
      warningCount: 0,
      errorCount: 0,
      duplicateCount: 0,
      canCommit: false,
      previewRows: [] as ValidatedImportRow[],
      allRows: [] as ValidatedImportRow[],
      problems: [] as ValidationProblem[],
    };
  }

  const headers = parsed[0].map((h) => h.trim());
  const dataRows = parsed.slice(1);
  const autoMap = autoDetectMapping(headers);
  const mapping: Record<string, string> = { ...autoMap, ...(userMapping ?? {}) };

  // Build column index map
  const colIndex: Record<string, number> = {};
  for (const field of IMPORT_TARGET_FIELDS) {
    const headerName = mapping[field];
    if (headerName) {
      const idx = headers.findIndex((h) => h.toLowerCase() === headerName.trim().toLowerCase());
      if (idx !== -1) colIndex[field] = idx;
    }
  }

  // Load company lookup tables sequentially on the tenant transaction client
  const branchesRes = auth.scopeAll
    ? await client.query<{ id: string; code: string; name: string }>(
        `SELECT id, code, name FROM app.branches WHERE is_active = true`,
      )
    : await client.query<{ id: string; code: string; name: string }>(
        `SELECT id, code, name FROM app.branches WHERE is_active = true AND id = ANY($1::uuid[])`,
        [auth.branchIds],
      );
  const locsRes = await client.query<{
    id: string;
    branch_id: string;
    code: string;
    name: string;
    path: string;
  }>(`SELECT id, branch_id, code, name, path::text FROM app.locations WHERE is_active = true`);
  const catsRes = await client.query<{ id: string; code: string; name: string }>(
    `SELECT id, code, name FROM app.categories WHERE is_active = true`,
  );
  const subCatsRes = await client.query<{ id: string; category_id: string; code: string; name: string }>(
    `SELECT id, category_id, code, name FROM app.sub_categories WHERE is_active = true`,
  );
  const mfgsRes = await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM app.manufacturers WHERE is_active = true`,
  );
  const modelsRes = await client.query<{ id: string; manufacturer_id: string; name: string }>(
    `SELECT id, manufacturer_id, name FROM app.models WHERE is_active = true`,
  );
  const vendorsRes = await client.query<{ id: string; code: string; name: string }>(
    `SELECT id, code, name FROM app.vendors WHERE is_active = true`,
  );

  const branchById = new Map(branchesRes.rows.map((b) => [b.id, b]));
  const locByCode = new Map<string, (typeof locsRes.rows)[number]>();
  const locByName = new Map<string, (typeof locsRes.rows)[number]>();
  for (const l of locsRes.rows) {
    if (!branchById.has(l.branch_id)) continue;
    locByCode.set(l.code.toLowerCase(), l);
    locByName.set(l.name.toLowerCase(), l);
  }

  const catByKey = new Map<string, (typeof catsRes.rows)[number]>();
  for (const c of catsRes.rows) {
    catByKey.set(c.name.toLowerCase(), c);
    catByKey.set(c.code.toLowerCase(), c);
  }
  const subByCatAndKey = new Map<string, (typeof subCatsRes.rows)[number]>();
  for (const sc of subCatsRes.rows) {
    subByCatAndKey.set(`${sc.category_id}:${sc.name.toLowerCase()}`, sc);
    subByCatAndKey.set(`${sc.category_id}:${sc.code.toLowerCase()}`, sc);
  }
  const mfgByName = new Map(mfgsRes.rows.map((m) => [m.name.toLowerCase(), m]));
  const modelByKey = new Map<string, (typeof modelsRes.rows)[number]>();
  for (const m of modelsRes.rows) {
    modelByKey.set(`${m.manufacturer_id}:${m.name.toLowerCase()}`, m);
    modelByKey.set(`*:${m.name.toLowerCase()}`, m);
  }
  const vendorByKey = new Map<string, (typeof vendorsRes.rows)[number]>();
  for (const v of vendorsRes.rows) {
    vendorByKey.set(v.name.toLowerCase(), v);
    vendorByKey.set(v.code.toLowerCase(), v);
  }

  // Collect candidate codes & serials to check duplicates in a single batch query
  const candidateCodes = new Set<string>();
  const candidateSerials = new Set<string>();
  const getCell = (row: string[], field: ImportTargetField): string => {
    const idx = colIndex[field];
    return idx !== undefined ? (row[idx] ?? '').trim() : '';
  };

  for (const r of dataRows) {
    const c = getCell(r, 'assetCode');
    if (c) candidateCodes.add(c.toUpperCase());
    const s = getCell(r, 'serialNumber');
    if (s) candidateSerials.add(s);
  }

  const existingByCode = new Map<string, string>();
  const existingBySerial = new Map<string, string>();
  if (candidateCodes.size > 0) {
    const res = await client.query<{ id: string; asset_code: string }>(
      `SELECT id, asset_code
         FROM app.assets
        WHERE is_active = true AND status <> 'disposed' AND asset_code = ANY($1::text[])`,
      [Array.from(candidateCodes)],
    );
    for (const r of res.rows) existingByCode.set(r.asset_code.toUpperCase(), r.id);
  }
  if (candidateSerials.size > 0) {
    const res = await client.query<{ id: string; asset_code: string; serial_number: string }>(
      `SELECT id, asset_code, serial_number FROM app.assets WHERE is_active = true AND serial_number = ANY($1::text[])`,
      [Array.from(candidateSerials)],
    );
    for (const r of res.rows) existingBySerial.set(r.serial_number.toLowerCase(), r.asset_code);
  }

  const seenCodesInFile = new Set<string>();
  const seenSerialsInFile = new Set<string>();
  const problems: ValidationProblem[] = [];
  const allRows: ValidatedImportRow[] = [];
  let validCount = 0;
  let warningCount = 0;
  let errorCount = 0;
  let duplicateCount = 0;

  for (let i = 0; i < dataRows.length; i++) {
    const rowNum = i + 2; // 1-indexed including header row
    const rawRow = dataRows[i];
    const rowMessages: string[] = [];
    let hasError = false;
    let hasWarning = false;

    const rawName = getCell(rawRow, 'name');
    const nameClean = sanitizeFormulaCell(rawName);
    if (!nameClean.value) {
      hasError = true;
      rowMessages.push('Asset name is required');
      problems.push({
        row: rowNum,
        column: mapping.name || 'Asset Name',
        value: '(blank)',
        message: 'Asset name is required',
        severity: 'error',
        resolution: 'Skipped',
      });
    } else if (nameClean.warned) {
      hasWarning = true;
      rowMessages.push('Formula prefix stripped and stored as plain text');
      problems.push({
        row: rowNum,
        column: mapping.name || 'Asset Name',
        value: rawName.slice(0, 40),
        message: 'Starts with formula character; sanitized to plain text',
        severity: 'warning',
        resolution: 'Imported with warning',
      });
    }

    const rawCat = getCell(rawRow, 'category');
    const cat = rawCat ? catByKey.get(rawCat.toLowerCase()) : undefined;
    if (!cat) {
      hasError = true;
      rowMessages.push(rawCat ? `Unknown category "${rawCat}"` : 'Category is required');
      problems.push({
        row: rowNum,
        column: mapping.category || 'Category',
        value: rawCat || '(blank)',
        message: rawCat ? `No active category matching "${rawCat}"` : 'Category is required',
        severity: 'error',
        resolution: 'Skipped',
      });
    }

    const rawSub = getCell(rawRow, 'subCategory');
    const subCat =
      cat && rawSub ? subByCatAndKey.get(`${cat.id}:${rawSub.toLowerCase()}`) ?? null : null;
    if (cat && rawSub && !subCat) {
      hasWarning = true;
      rowMessages.push(`Sub-category "${rawSub}" not matched; imported without sub-category`);
      problems.push({
        row: rowNum,
        column: mapping.subCategory || 'Sub-Category',
        value: rawSub,
        message: `Sub-category "${rawSub}" not found under ${cat.name}`,
        severity: 'warning',
        resolution: 'Imported with warning',
      });
    }

    const rawLoc = getCell(rawRow, 'locationCode');
    const loc = rawLoc
      ? locByCode.get(rawLoc.toLowerCase()) ?? locByName.get(rawLoc.toLowerCase())
      : undefined;
    if (!loc) {
      hasError = true;
      rowMessages.push(
        rawLoc
          ? `Location "${rawLoc}" not found or outside your branch scope`
          : 'Location code is required',
      );
      problems.push({
        row: rowNum,
        column: mapping.locationCode || 'Location Code',
        value: rawLoc || '(blank)',
        message: rawLoc
          ? `Location "${rawLoc}" not found in permitted branches`
          : 'Location code is required',
        severity: 'error',
        resolution: 'Skipped',
      });
    }

    const rawCode = getCell(rawRow, 'assetCode').toUpperCase();
    let existingAssetId: string | null = null;
    if (rawCode) {
      if (seenCodesInFile.has(rawCode)) {
        hasError = true;
        duplicateCount++;
        rowMessages.push(`Duplicate Asset Code "${rawCode}" within uploaded file`);
        problems.push({
          row: rowNum,
          column: mapping.assetCode || 'Asset Code',
          value: rawCode,
          message: `Duplicate Asset Code "${rawCode}" appears multiple times in file`,
          severity: 'error',
          resolution: 'Skipped',
        });
      } else {
        seenCodesInFile.add(rawCode);
        const foundId = existingByCode.get(rawCode);
        if (foundId) {
          duplicateCount++;
          if (options.updateExisting) {
            existingAssetId = foundId;
            hasWarning = true;
            rowMessages.push(`Matches existing asset ${rawCode}; will update existing record`);
            problems.push({
              row: rowNum,
              column: mapping.assetCode || 'Asset Code',
              value: rawCode,
              message: `Asset ${rawCode} already exists; will be updated`,
              severity: 'warning',
              resolution: 'Will update',
            });
          } else {
            hasError = true;
            rowMessages.push(`Asset Code "${rawCode}" already exists in register`);
            problems.push({
              row: rowNum,
              column: mapping.assetCode || 'Asset Code',
              value: rawCode,
              message: `Asset Code "${rawCode}" already exists (enable "Update existing" to overwrite)`,
              severity: 'error',
              resolution: 'Skipped',
            });
          }
        }
      }
    }

    const rawSerial = getCell(rawRow, 'serialNumber');
    if (rawSerial) {
      const sKey = rawSerial.toLowerCase();
      if (seenSerialsInFile.has(sKey)) {
        hasWarning = true;
        duplicateCount++;
        rowMessages.push(`Duplicate serial "${rawSerial}" in file`);
        problems.push({
          row: rowNum,
          column: mapping.serialNumber || 'Serial Number',
          value: rawSerial,
          message: `Serial "${rawSerial}" appears more than once in this file`,
          severity: 'warning',
          resolution: 'Imported with warning',
        });
      } else {
        seenSerialsInFile.add(sKey);
        const usedBy = existingBySerial.get(sKey);
        if (usedBy && usedBy !== rawCode) {
          hasWarning = true;
          duplicateCount++;
          rowMessages.push(`Serial "${rawSerial}" already used by ${usedBy}`);
          problems.push({
            row: rowNum,
            column: mapping.serialNumber || 'Serial Number',
            value: rawSerial,
            message: `Serial already used by ${usedBy}`,
            severity: 'warning',
            resolution: 'Imported with warning',
          });
        }
      }
    }

    const rawCost = getCell(rawRow, 'cost');
    const costParsed = parseFlexibleNumber(rawCost);
    if (costParsed.invalid) {
      hasError = true;
      rowMessages.push(`Invalid cost "${rawCost}"`);
      problems.push({
        row: rowNum,
        column: mapping.cost || 'Cost',
        value: rawCost,
        message: 'Could not read a valid positive number for Cost',
        severity: 'error',
        resolution: 'Skipped',
      });
    } else if (costParsed.warned) {
      hasWarning = true;
      rowMessages.push(`Parsed "${rawCost}" as ${costParsed.value?.toFixed(2)}`);
      problems.push({
        row: rowNum,
        column: mapping.cost || 'Cost',
        value: rawCost,
        message: `Text in number column; read as ${costParsed.value?.toFixed(2)}`,
        severity: 'warning',
        resolution: 'Imported with warning',
      });
    }

    const rawMfg = getCell(rawRow, 'manufacturer');
    const mfg = rawMfg ? mfgByName.get(rawMfg.toLowerCase()) ?? null : null;
    const rawModel = getCell(rawRow, 'model');
    const model = rawModel
      ? (mfg ? modelByKey.get(`${mfg.id}:${rawModel.toLowerCase()}`) : undefined) ??
        modelByKey.get(`*:${rawModel.toLowerCase()}`) ??
        null
      : null;
    const rawVendor = getCell(rawRow, 'vendor');
    const vendor = rawVendor ? vendorByKey.get(rawVendor.toLowerCase()) ?? null : null;

    const status: 'valid' | 'warning' | 'error' = hasError
      ? 'error'
      : hasWarning
      ? 'warning'
      : 'valid';

    if (status === 'error') errorCount++;
    else if (status === 'warning') warningCount++;
    else validCount++;

    const branch = loc ? branchById.get(loc.branch_id) : undefined;
    allRows.push({
      rowNumber: rowNum,
      status,
      messages: rowMessages,
      assetCode: rawCode || null,
      name: nameClean.value,
      categoryId: cat?.id ?? null,
      categoryName: cat?.name ?? rawCat,
      subCategoryId: subCat?.id ?? null,
      subCategoryName: subCat?.name ?? null,
      branchId: branch?.id ?? null,
      branchName: branch?.name ?? '',
      locationId: loc?.id ?? null,
      locationCode: loc?.code ?? rawLoc,
      locationName: loc?.name ?? rawLoc,
      locationPath: loc?.path ?? null,
      serialNumber: rawSerial || null,
      manufacturerId: mfg?.id ?? null,
      modelId: model?.id ?? null,
      vendorId: vendor?.id ?? null,
      cost: costParsed.value,
      purchaseDate: parseFlexibleDate(getCell(rawRow, 'purchaseDate')),
      warrantyEnd: parseFlexibleDate(getCell(rawRow, 'warrantyEnd')),
      condition: getCell(rawRow, 'condition') || null,
      description: sanitizeFormulaCell(getCell(rawRow, 'description')).value || null,
      existingAssetId,
    });
  }

  const readyRows = validCount + warningCount;
  const canCommit = readyRows > 0 && (options.skipErrors || errorCount === 0);

  return {
    empty: false as const,
    headers,
    mapping,
    totalRows: dataRows.length,
    validCount,
    warningCount,
    errorCount,
    duplicateCount,
    canCommit,
    previewRows: allRows.slice(0, 100),
    allRows,
    problems: problems.slice(0, 200),
  };
}

export async function registerAssetImportRoutes(app: FastifyInstance) {
  // ---- GET /api/assets/import/template (Dynamic ready-to-fill CSV Sample Template) ----
  app.get(
    '/api/assets/import/template',
    { preHandler: [requireAuth, requirePermission('asset.import')] },
    async (request, reply) => {
      const auth = request.auth!;

      const sample = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const locRes = await client.query<{ code: string; name: string }>(
            `SELECT l.code, l.name
               FROM app.locations l
              WHERE l.is_active = true
                AND ($1::boolean OR l.branch_id = ANY($2::uuid[]))
              ORDER BY l.depth DESC, l.name ASC
              LIMIT 2`,
            [auth.scopeAll, auth.branchIds],
          );
          const catRes = await client.query<{ cat_name: string; sub_name: string | null }>(
            `SELECT c.name AS cat_name, sc.name AS sub_name
               FROM app.categories c
               LEFT JOIN app.sub_categories sc ON sc.category_id = c.id AND sc.is_active = true
              WHERE c.is_active = true
              ORDER BY c.sort_order ASC, c.name ASC
              LIMIT 2`,
          );
          const mfgRes = await client.query<{ mfg_name: string; model_name: string | null }>(
            `SELECT m.name AS mfg_name, mdl.name AS model_name
               FROM app.manufacturers m
               LEFT JOIN app.models mdl ON mdl.manufacturer_id = m.id AND mdl.is_active = true
              WHERE m.is_active = true
              ORDER BY m.name ASC
              LIMIT 2`,
          );
          const vendorRes = await client.query<{ name: string }>(
            `SELECT name FROM app.vendors WHERE is_active = true ORDER BY name ASC LIMIT 1`,
          );

          const loc1 = locRes.rows[0]?.code ?? 'DXB-TA-F3-IT';
          const loc2 = locRes.rows[1]?.code ?? loc1;
          const cat1 = catRes.rows[0]?.cat_name ?? 'IT equipment';
          const sub1 = catRes.rows[0]?.sub_name ?? '';
          const cat2 = catRes.rows[1]?.cat_name ?? cat1;
          const sub2 = catRes.rows[1]?.sub_name ?? '';
          const mfg1 = mfgRes.rows[0]?.mfg_name ?? 'Dell';
          const mdl1 = mfgRes.rows[0]?.model_name ?? '';
          const vendor1 = vendorRes.rows[0]?.name ?? '';

          const headers = [
            'Asset Code',
            'Asset Name',
            'Category',
            'Sub-Category',
            'Location Code',
            'Serial Number',
            'Manufacturer',
            'Model',
            'Vendor',
            'Cost',
            'Purchase Date',
            'Warranty End',
            'Condition',
            'Description',
          ];

          const rows = [
            toCsvRow(headers),
            toCsvRow([
              '',
              'Dell Latitude 7450 Laptop',
              cat1,
              sub1,
              loc1,
              'SN-DEMO-7450-01',
              mfg1,
              mdl1,
              vendor1,
              '5850.00',
              '2026-03-15',
              '2029-03-14',
              'Good',
              'Sample row 1 - leave Asset Code blank to auto-generate',
            ]),
            toCsvRow([
              '',
              'Ergonomic Executive Desk',
              cat2,
              sub2,
              loc2,
              'SN-DEMO-DESK-02',
              mfg1,
              '',
              vendor1,
              '1450.00',
              '2026-04-01',
              '2028-04-01',
              'New',
              'Sample row 2 - replace with your assets before uploading',
            ]),
          ];

          return '\uFEFF' + rows.join('\r\n');
        },
      );

      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', 'attachment; filename="rfidams-asset-import-template.csv"')
        .header('Cache-Control', 'no-store')
        .send(sample);
    },
  );

  // ---- POST /api/assets/import/preview (Dry-run validation; writes ZERO rows to DB!) ----
  app.post(
    '/api/assets/import/preview',
    { preHandler: [requireAuth, requirePermission('asset.import')] },
    async (request, reply) => {
      const auth = request.auth!;
      const parsed = previewSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid import preview payload.',
        });
      }

      const { fileName, csvText, mapping, options } = parsed.data;
      const { result, currency } = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const [res, curRes] = await Promise.all([
            validateCsvAgainstDb(client, auth, csvText, mapping, options),
            client.query<{ c: string }>(`SELECT base_currency AS c FROM app.companies LIMIT 1`),
          ]);
          return { result: res, currency: curRes.rows[0]?.c ?? 'AED' };
        },
      );

      if (result.empty) {
        return reply.status(400).send({
          error: 'The CSV file contains no data rows. Download the sample template and add at least one asset row.',
        });
      }
      if (result.totalRows > 10_000) {
        return reply.status(400).send({
          error: `Import files are limited to 10,000 rows per batch (this file has ${result.totalRows.toLocaleString('en-US')}). Split it into smaller batches.`,
        });
      }

      return reply.send({
        fileName,
        currency,
        headers: result.headers,
        mapping: result.mapping,
        totalRows: result.totalRows,
        validCount: result.validCount,
        warningCount: result.warningCount,
        errorCount: result.errorCount,
        duplicateCount: result.duplicateCount,
        canCommit: result.canCommit,
        previewRows: result.previewRows,
        problems: result.problems,
      });
    },
  );

  // ---- POST /api/assets/import/commit (Commits confirmed preview & issues time-limited Revert Key!) ----
  app.post(
    '/api/assets/import/commit',
    { preHandler: [requireAuth, requirePermission('asset.import')] },
    async (request, reply) => {
      const auth = request.auth!;
      const parsed = commitSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? 'Invalid import commit payload.',
        });
      }

      const { fileName, csvText, mapping, options, revertWindowMinutes } = parsed.data;
      const canViewFinancial = auth.permissions.includes('asset.view_financial');
      const ip = request.ip || null;

      try {
      const committed = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const check = await validateCsvAgainstDb(client, auth, csvText, mapping, options);
          if (check.empty || !check.canCommit) {
            return {
              failed: true as const,
              error: check.empty
                ? 'CSV file has no data rows.'
                : 'Cannot commit import while error rows exist and "Skip rows with errors" is turned off.',
            };
          }
          if (check.totalRows > 10_000) {
            return {
              failed: true as const,
              error: `Import files are limited to 10,000 rows per batch (this file has ${check.totalRows.toLocaleString('en-US')}).`,
            };
          }

          // Updating existing assets can move them: respect audits that freeze moves
          const targets = options.updateExisting
            ? check.allRows.filter((r) => r.status !== 'error' && r.existingAssetId && r.locationId && r.locationPath)
            : [];
          if (targets.length > 0) {
            const changing = await client.query<{ id: string }>(
              `SELECT a.id FROM unnest($1::uuid[], $2::uuid[]) AS m(asset_id, to_id) JOIN app.assets a ON a.id = m.asset_id AND a.location_id <> m.to_id`,
              [targets.map((r) => r.existingAssetId), targets.map((r) => r.locationId)],
            );
            try {
              await assertNotLocked(client, changing.rows.map((r) => r.id), ['transfer', 'disposal'], 'move assets by import');
            } catch (e) {
              if (e instanceof AuditHttpError) return { failed: true as const, error: e.message };
              throw e;
            }
            const moving = await client.query<{ path: string }>(
              `SELECT DISTINCT unnest(ARRAY[a.location_path::text, m.to_path]) AS path
                 FROM unnest($1::uuid[], $2::uuid[], $3::text[]) AS m(asset_id, to_id, to_path)
                 JOIN app.assets a ON a.id = m.asset_id AND a.location_id <> m.to_id`,
              [targets.map((r) => r.existingAssetId), targets.map((r) => r.locationId), targets.map((r) => r.locationPath)],
            );
            const frozen = await findMoveFreeze(client, moving.rows.map((r) => r.path));
            if (frozen) return { failed: true as const, error: frozen };
          }

          // 1. Register uploaded CSV metadata in app.files
          const fileHash = sha256Hex(csvText);
          const objectKey = `imports/${auth.companyId}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          const fileRes = await client.query<{ id: string }>(
            `INSERT INTO app.files (
               company_id, bucket, object_key, original_name, mime_type, size_bytes, sha256, scanned_status, uploaded_by, created_by
             ) VALUES (
               $1, 'imports', $2, $3, 'text/csv', $4, $5, 'clean', $6, $6
             ) RETURNING id`,
            [auth.companyId, objectKey, fileName, Buffer.byteLength(csvText, 'utf8'), fileHash, auth.userId],
          );
          const fileId = fileRes.rows[0].id;

          // 2. Generate time-limited Revert Key (stored ONLY as SHA-256 hash in import_batches.options)
          const revertKey = generateRevertKey();
          const revertKeyHash = sha256Hex(normalizeRevertKey(revertKey));
          const revertExpiresAt = new Date(Date.now() + revertWindowMinutes * 60 * 1000).toISOString();

          const batchRes = await client.query<{ id: string; created_at: Date }>(
            `INSERT INTO app.import_batches (
               company_id, kind, file_id, mapping, options, status, total_rows, ok_rows, error_rows, created_by, updated_by
             ) VALUES (
               $1, 'assets', $2, $3::jsonb, $4::jsonb, 'running', $5, 0, $6, $7, $7
             ) RETURNING id, created_at`,
            [
              auth.companyId,
              fileId,
              JSON.stringify(check.mapping),
              JSON.stringify({
                fileName,
                skipErrors: options.skipErrors,
                updateExisting: options.updateExisting,
                queueTagging: options.queueTagging,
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

          const companyBaseCurrency =
            (await client.query<{ c: string }>(`SELECT base_currency AS c FROM app.companies LIMIT 1`)).rows[0]?.c ?? 'AED';

          let importedCount = 0;
          let updatedCount = 0;
          const insertedIds: string[] = [];

          for (const row of check.allRows) {
            if (row.status === 'error') continue;
            if (!row.categoryId || !row.branchId || !row.locationId || !row.locationPath) continue;
            const effectiveCost = canViewFinancial ? row.cost : null;

            if (row.existingAssetId && options.updateExisting) {
              await client.query(
                `UPDATE app.assets
                    SET name = $2,
                        category_id = $3,
                        sub_category_id = COALESCE($4, sub_category_id),
                        branch_id = $5,
                        location_id = $6,
                        serial_number = COALESCE($7, serial_number),
                        manufacturer_id = COALESCE($8, manufacturer_id),
                        model_id = COALESCE($9, model_id),
                        vendor_id = COALESCE($10, vendor_id),
                        cost = COALESCE($11, cost),
                        book_value = CASE WHEN $11 IS NOT NULL AND (book_value IS NULL OR book_value = cost) THEN $11 ELSE book_value END,
                        purchase_date = COALESCE($12::date, purchase_date),
                        warranty_end = COALESCE($13::date, warranty_end),
                        condition = COALESCE($14, condition),
                        description = COALESCE($15, description),
                        updated_by = $16
                  WHERE id = $1 AND is_active = true AND status <> 'disposed'`,
                [
                  row.existingAssetId,
                  row.name,
                  row.categoryId,
                  row.subCategoryId,
                  row.branchId,
                  row.locationId,
                  row.serialNumber,
                  row.manufacturerId,
                  row.modelId,
                  row.vendorId,
                  effectiveCost,
                  row.purchaseDate,
                  row.warrantyEnd,
                  row.condition,
                  row.description,
                  auth.userId,
                ],
              );
              await client.query(
                `INSERT INTO app.asset_history (
                   company_id, asset_id, event_type, payload, actor_user_id
                 ) VALUES ($1, $2, 'updated', $3::jsonb, $4)`,
                [
                  auth.companyId,
                  row.existingAssetId,
                  JSON.stringify({ summary: `Updated by import (${fileName})`, batchId }),
                  auth.userId,
                ],
              );
              updatedCount++;
            } else {
              const code = row.assetCode || (await generateImportAssetCode(client, row.branchId));
              const insRes = await client.query<{ id: string }>(
                `INSERT INTO app.assets (
                   company_id, asset_code, name, description,
                   category_id, sub_category_id, manufacturer_id, model_id, serial_number,
                   branch_id, location_id, location_path,
                   status, condition, tag_state, barcode_value, qr_value,
                   vendor_id, purchase_date, cost, book_value, currency,
                   warranty_end, import_batch_id, is_active, created_by, updated_by
                 ) VALUES (
                   $1, $2, $3, $4,
                   $5, $6, $7, $8, $9,
                   $10, $11, $12::ltree,
                   'in_use', $13, 'not_tagged', $2, $2,
                   $14, $15::date, $16, $16, $20,
                   $17::date, $18, true, $19, $19
                 ) RETURNING id`,
                [
                  auth.companyId,
                  code,
                  row.name,
                  row.description,
                  row.categoryId,
                  row.subCategoryId,
                  row.manufacturerId,
                  row.modelId,
                  row.serialNumber,
                  row.branchId,
                  row.locationId,
                  row.locationPath,
                  row.condition,
                  row.vendorId,
                  row.purchaseDate,
                  effectiveCost,
                  row.warrantyEnd,
                  batchId,
                  auth.userId,
                  companyBaseCurrency,
                ],
              );
              const newId = insRes.rows[0].id;
              insertedIds.push(newId);
              importedCount++;

              await client.query(
                `INSERT INTO app.asset_history (
                   company_id, asset_id, event_type, payload, actor_user_id
                 ) VALUES ($1, $2, 'created', $3::jsonb, $4)`,
                [
                  auth.companyId,
                  newId,
                  JSON.stringify({ summary: `Created by import (${fileName})`, batchId }),
                  auth.userId,
                ],
              );
            }
          }

          await client.query(
            `UPDATE app.import_batches
                SET status = 'completed',
                    ok_rows = $2,
                    error_rows = $3,
                    finished_at = now(),
                    options = options || jsonb_build_object(
                      'importedCount', $4::int,
                      'updatedCount', $5::int,
                      'skippedCount', $3::int
                    ),
                    updated_by = $6
              WHERE id = $1`,
            [batchId, importedCount + updatedCount, check.errorCount, importedCount, updatedCount, auth.userId],
          );

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3::inet, 'data', 'assets', 'asset.import', 'import_batch', $4, $5)`,
            [
              auth.companyId,
              auth.userId,
              ip,
              batchId,
              `Imported ${importedCount} new asset(s)${updatedCount > 0 ? ` and updated ${updatedCount}` : ''} from ${fileName}`,
            ],
          );

          return {
            failed: false as const,
            batchId,
            fileName,
            status: 'completed' as const,
            totalRows: check.totalRows,
            importedCount,
            updatedCount,
            skippedCount: check.errorCount,
            errorCount: check.errorCount,
            revertKey, // Shown ONCE so admin can revert within revertWindowMinutes
            revertExpiresAt,
            revertWindowMinutes,
            insertedCount: insertedIds.length,
          };
        },
      );

      if (committed.failed) {
        return reply.status(400).send({ error: committed.error });
      }
      return reply.status(201).send(committed);
      } catch (err: unknown) {
        const pgErr = err as { code?: string; message?: string };
        if (pgErr.code === '23505') {
          return reply.status(409).send({ error: 'Duplicate asset code conflict during import. Re-run preview and try again.' });
        }
        throw err;
      }
    },
  );

  // ---- GET /api/assets/import/batches (Recent import history with live Revert eligibility) ----
  app.get(
    '/api/assets/import/batches',
    { preHandler: [requireAuth, requirePermission('asset.import')] },
    async (request) => {
      const auth = request.auth!;

      const batches = await withTenantContext(
        { companyId: auth.companyId, userId: auth.userId, scopeAll: true },
        async (client) => {
          const res = await client.query<{
            id: string;
            status: string;
            total_rows: number;
            ok_rows: number;
            error_rows: number;
            options: {
              fileName?: string;
              importedCount?: number;
              updatedCount?: number;
              revertKeyHash?: string;
              revertExpiresAt?: string;
              revertedAt?: string;
              revertedByName?: string;
              revertedCount?: number;
              createdByName?: string;
            };
            created_at: Date;
            finished_at: Date | null;
            user_name: string | null;
          }>(
            `SELECT
               ib.id, ib.status::text, ib.total_rows, ib.ok_rows, ib.error_rows,
               ib.options, ib.created_at, ib.finished_at, u.full_name AS user_name
             FROM app.import_batches ib
             LEFT JOIN app.users u ON u.id = ib.created_by
             WHERE ib.kind = 'assets'
               ${auth.scopeAll ? '' : 'AND ib.created_by = $1'}
             ORDER BY ib.created_at DESC
             LIMIT 20`,
            auth.scopeAll ? [] : [auth.userId],
          );

          const nowMs = Date.now();
          return res.rows.map((b) => {
            const opts = b.options ?? {};
            const expiresMs = opts.revertExpiresAt ? new Date(opts.revertExpiresAt).getTime() : 0;
            const isReverted = Boolean(opts.revertedAt) || b.status === 'cancelled';
            const hasRevertKey = Boolean(opts.revertKeyHash);
            const importedCount = opts.importedCount ?? b.ok_rows;
            const secondsRemaining = expiresMs > nowMs ? Math.floor((expiresMs - nowMs) / 1000) : 0;
            const revertExpired = hasRevertKey && !isReverted && secondsRemaining <= 0;
            const canRevert = hasRevertKey && !isReverted && secondsRemaining > 0 && importedCount > 0;

            return {
              id: b.id,
              fileName: opts.fileName ?? 'assets_import.csv',
              status: isReverted ? 'reverted' : b.status,
              totalRows: b.total_rows,
              importedCount,
              updatedCount: opts.updatedCount ?? 0,
              errorRows: b.error_rows,
              createdAt: b.created_at,
              finishedAt: b.finished_at,
              createdByName: opts.createdByName ?? b.user_name ?? 'Admin',
              revertExpiresAt: opts.revertExpiresAt ?? null,
              secondsRemaining,
              canRevert,
              revertExpired,
              revertedAt: opts.revertedAt ?? null,
              revertedByName: opts.revertedByName ?? null,
              revertedCount: opts.revertedCount ?? 0,
            };
          });
        },
      );

      return { batches };
    },
  );

  // ---- POST /api/assets/import/:id/revert (Key-verified, time-limited batch revert!) ----
  app.post(
    '/api/assets/import/:id/revert',
    { preHandler: [requireAuth, requirePermission('asset.import')] },
    async (request, reply) => {
      const auth = request.auth!;
      const batchId = ((request.params as { id: string }).id ?? '').trim();
      if (!isUuid(batchId)) {
        return reply.status(400).send({ error: 'Invalid import batch ID.' });
      }
      const parsed = revertSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Enter the Revert Key.' });
      }

      const providedHash = sha256Hex(normalizeRevertKey(parsed.data.revertKey));
      const reason = parsed.data.reason?.trim() || 'Admin reverted import batch using Revert Key';
      const ip = request.ip || null;

      const result = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const res = await client.query<{
            id: string;
            status: string;
            created_by: string | null;
            options: {
              fileName?: string;
              revertKeyHash?: string;
              revertExpiresAt?: string;
              revertedAt?: string;
            };
          }>(
            `SELECT id, status::text, created_by, options
               FROM app.import_batches
              WHERE id = $1 AND kind = 'assets'
              FOR UPDATE`,
            [batchId],
          );
          const batch = res.rows[0];
          if (!batch) return { kind: 'not_found' as const };
          if (!auth.scopeAll && batch.created_by !== auth.userId) {
            return { kind: 'forbidden' as const };
          }

          const opts = batch.options ?? {};
          if (opts.revertedAt || batch.status === 'cancelled') {
            return { kind: 'already_reverted' as const };
          }
          if (!opts.revertKeyHash || !opts.revertExpiresAt) {
            return { kind: 'no_key' as const };
          }

          // Enforce time window strictly on server!
          if (Date.now() >= new Date(opts.revertExpiresAt).getTime()) {
            return { kind: 'expired' as const };
          }

          // Constant-time comparison of Revert Key SHA-256 hash
          const expectedBuf = Buffer.from(opts.revertKeyHash, 'hex');
          const actualBuf = Buffer.from(providedHash, 'hex');
          if (
            expectedBuf.length !== actualBuf.length ||
            !crypto.timingSafeEqual(expectedBuf, actualBuf)
          ) {
            return { kind: 'bad_key' as const };
          }

          // Guard: verify all active assets in batch are within caller's scope & none are tagged/audited or locked
          const scopedAssetsRes = await client.query<{ id: string }>(
            `SELECT id FROM app.assets WHERE import_batch_id = $1 AND is_active = true`,
            [batchId],
          );
          const scopedIds = scopedAssetsRes.rows.map((r) => r.id);

          const prevScope = (await client.query<{ v: string }>(`SELECT current_setting('app.scope_all', true) AS v`)).rows[0]?.v ?? 'false';
          await client.query(`SELECT set_config('app.scope_all', 'true', true)`);
          let totalActiveInBatch = 0;
          let touchedCount = 0;
          try {
            const checkRes = await client.query<{ total: string; touched: string }>(
              `SELECT
                 count(*)::text AS total,
                 count(*) FILTER (WHERE tag_state <> 'not_tagged' OR last_audited_at IS NOT NULL)::text AS touched
               FROM app.assets
              WHERE import_batch_id = $1 AND is_active = true`,
              [batchId],
            );
            totalActiveInBatch = Number(checkRes.rows[0]?.total ?? 0);
            touchedCount = Number(checkRes.rows[0]?.touched ?? 0);
          } finally {
            await client.query(`SELECT set_config('app.scope_all', $1, true)`, [prevScope]);
          }

          if (!auth.scopeAll && totalActiveInBatch > scopedIds.length) {
            return { kind: 'forbidden' as const };
          }
          if (touchedCount > 0) {
            return { kind: 'already_tagged' as const, touchedCount };
          }
          if (scopedIds.length > 0) {
            try {
              await assertNotLocked(client, scopedIds, ['transfer', 'checkout', 'service', 'disposal'], 'revert this import batch');
            } catch (e) {
              if (e instanceof AuditHttpError) return { kind: 'locked' as const, message: e.message };
              throw e;
            }
          }

          // Soft-revert all imported assets & release their codes so fixed CSV can be re-imported
          const revertRes = await client.query<{ id: string }>(
            `UPDATE app.assets
                SET is_active = false,
                    status = 'reverted',
                    asset_code = asset_code || '__reverted_' || left(id::text, 6),
                    barcode_value = barcode_value || '__reverted_' || left(id::text, 6),
                    custom = COALESCE(custom, '{}'::jsonb) || jsonb_build_object('_revertedBatchId', $1::text),
                    updated_by = $2
              WHERE import_batch_id = $1
                AND is_active = true
              RETURNING id`,
            [batchId, auth.userId],
          );
          const revertedCount = revertRes.rowCount ?? 0;
          const revertedAt = new Date().toISOString();

          await client.query(
            `UPDATE app.import_batches
                SET status = 'cancelled',
                    options = options || jsonb_build_object(
                      'revertedAt', $2::text,
                      'revertedBy', $3::text,
                      'revertedByName', $4::text,
                      'revertedCount', $5::int,
                      'revertReason', $6::text
                    ),
                    updated_by = $3::uuid
              WHERE id = $1`,
            [batchId, revertedAt, auth.userId, auth.fullName, revertedCount, reason],
          );

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary, after
             ) VALUES ($1, $2, $3::inet, 'data', 'assets', 'asset.import_revert', 'import_batch', $4, $5, $6::jsonb)`,
            [
              auth.companyId,
              auth.userId,
              ip,
              batchId,
              `Reverted import batch ${opts.fileName ?? batchId.slice(0, 8)} (${revertedCount} asset(s) removed) — ${reason}`,
              JSON.stringify({ reason }),
            ],
          );

          return { kind: 'ok' as const, batchId, revertedCount, revertedAt };
        },
      );

      if (result.kind === 'not_found') {
        return reply.status(404).send({ error: 'Import batch not found.' });
      }
      if (result.kind === 'forbidden') {
        return reply.status(403).send({ error: 'You do not have permission to revert this import batch.' });
      }
      if (result.kind === 'locked') {
        return reply.status(409).send({ error: result.message });
      }
      if (result.kind === 'already_reverted') {
        return reply.status(409).send({ error: 'This import batch has already been reverted.' });
      }
      if (result.kind === 'no_key') {
        return reply.status(400).send({ error: 'This import batch does not support key-based revert.' });
      }
      if (result.kind === 'expired') {
        return reply
          .status(410)
          .send({ error: 'Revert window has expired. This import can no longer be reverted.' });
      }
      if (result.kind === 'bad_key') {
        return reply
          .status(403)
          .send({ error: 'Invalid Revert Key. Enter the exact key issued when the import completed.' });
      }
      if (result.kind === 'already_tagged') {
        return reply.status(409).send({
          error: `Cannot revert: ${result.touchedCount} imported asset(s) have already been tagged or audited on a handheld.`,
        });
      }

      return reply.send({
        ok: true,
        batchId: result.batchId,
        revertedCount: result.revertedCount,
        revertedAt: result.revertedAt,
      });
    },
  );
}
