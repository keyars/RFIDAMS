import { loadPublicLinks, qrPayload } from '../lib/public-links.js';
import { memoQuery } from '../lib/memo.js';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantContext } from '../db.js';
import { generateRevertKey, normalizeRevertKey, parseCsv, toCsvRow } from '../lib/csv.js';
import { findMoveFreeze } from '../lib/audit-engine.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { sha256Hex } from '../security/crypto.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

const VALID_LOCATION_TYPES = [
  'department',
  'building',
  'floor',
  'room',
  'rack',
  'shelf',
  'cabinet',
  'store',
  'yard',
  'other',
] as const;

type LocationType = (typeof VALID_LOCATION_TYPES)[number];

const TYPE_LABEL_MAP: Record<LocationType, string> = {
  department: 'Department',
  building: 'Building',
  floor: 'Floor',
  room: 'Room',
  rack: 'Rack',
  shelf: 'Shelf',
  cabinet: 'Cabinet',
  store: 'Store',
  yard: 'Yard',
  other: 'Other',
};

function formatLocationTypeLabel(type: string, depth: number, levelNames: Map<number, string>): string {
  if (depth === 1) return levelNames.get(1) ?? 'Branch';
  return TYPE_LABEL_MAP[type as LocationType] ?? type;
}

function generateLocationEpc(): string {
  // 24-hex-char 96-bit UHF EPC prefixed with E280LOC0
  return `E280LOC0${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

function defaultLocationQr(code: string): string {
  return `LOC:${code.trim().toUpperCase()}`;
}

function sanitizeZplText(text: string): string {
  return text.replace(/[\^~\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

function buildLocationZpl(params: {
  name: string;
  code: string;
  branchName: string;
  breadcrumb: string;
  epc: string | null;
  qr: string;
}): string {
  const safeName = sanitizeZplText(params.name);
  const safeCode = sanitizeZplText(params.code);
  const safeBranch = sanitizeZplText(params.branchName);
  const safePath = sanitizeZplText(params.breadcrumb);
  const safeQr = params.qr.replace(/[\^~\r\n]/g, '').trim();
  const safeEpc = params.epc ? params.epc.replace(/[^0-9A-Fa-f]/g, '').toUpperCase() : null;

  const lines = [
    '^XA',
    '^CI28',
    '^PW640',
    '^LL340',
    `^FO28,22^A0N,30,30^FD${safeName}^FS`,
    `^FO28,60^A0N,22,22^FD${safeCode} - ${safeBranch}^FS`,
    `^FO28,90^A0N,18,18^FD${safePath}^FS`,
    `^FO28,128^BQN,2,5^FDQA,${safeQr}^FS`,
    `^FO196,144^A0N,20,20^FDQR: ${safeQr}^FS`,
  ];
  if (safeEpc) {
    lines.push(`^FO196,178^A0N,18,18^FDEPC: ${safeEpc}^FS`);
    lines.push(`^RFW,H,2,12,1^FD${safeEpc}^FS`);
  }
  lines.push('^XZ', '');
  return lines.join('\n');
}

function tagSummaryLabel(epc: string | null, qr: string | null): 'RFID + QR' | 'RFID only' | 'QR only' | 'Not set' {
  if (epc && qr) return 'RFID + QR';
  if (epc) return 'RFID only';
  if (qr) return 'QR only';
  return 'Not set';
}

const createBranchSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, 'Branch code must be at least 2 characters')
    .max(24, 'Branch code must be 24 characters or fewer')
    .regex(/^[A-Za-z0-9_-]+$/, 'Branch code may only contain letters, numbers, hyphens, and underscores'),
  name: z.string().trim().min(2, 'Branch name is required').max(120),
  timeZone: z.string().trim().min(2).max(60).optional(),
  custodianEmployeeId: z.string().uuid().nullable().optional(),
  auditFrequencyDays: z.number().int().min(1).max(365).nullable().optional(),
  createTag: z.boolean().optional().default(true),
  notes: z.string().trim().max(1000).nullable().optional(),
});

const createLocationSchema = z.object({
  parentId: z.string().uuid('Select a valid parent location'),
  type: z.enum(VALID_LOCATION_TYPES).default('room'),
  code: z
    .string()
    .trim()
    .min(2, 'Location code is required')
    .max(40)
    .regex(/^[A-Za-z0-9_.-]+$/, 'Code may only contain letters, numbers, dots, hyphens, and underscores'),
  name: z.string().trim().min(2, 'Location name is required').max(140),
  custodianEmployeeId: z.string().uuid().nullable().optional(),
  auditFrequencyDays: z.number().int().min(1).max(365).nullable().optional(),
  createTag: z.boolean().optional().default(true),
  notes: z.string().trim().max(1000).nullable().optional(),
});

const updateLocationSchema = z.object({
  name: z.string().trim().min(2).max(140).optional(),
  code: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[A-Za-z0-9_.-]+$/)
    .optional(),
  type: z.enum(VALID_LOCATION_TYPES).optional(),
  custodianEmployeeId: z.string().uuid().nullable().optional(),
  auditFrequencyDays: z.number().int().min(1).max(365).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  timeZone: z.string().trim().min(2).max(60).optional(),
  tagAction: z.enum(['keep', 'create', 'remove']).optional().default('keep'),
  version: z.number().int().positive().optional(),
});

const moveLocationSchema = z.object({
  targetParentId: z.string().uuid('Select a target parent location'),
  confirmCode: z.string().trim().min(1, 'Type the location code to confirm'),
});

const replaceTagSchema = z.object({
  reason: z.string().trim().min(2).max(200),
  mode: z.enum(['rfid_qr', 'qr_only']).optional().default('rfid_qr'),
});

const updateLevelsSchema = z.object({
  levels: z
    .array(
      z.object({
        level: z.number().int().min(1).max(8),
        name: z.string().trim().min(1, 'Level name cannot be empty').max(40),
      }),
    )
    .min(1)
    .max(8),
});

const importPreviewSchema = z.object({
  fileName: z.string().trim().min(1).max(200).default('locations_import.csv'),
  csvText: z
    .string()
    .min(1, 'Provide a CSV file with a header row and at least one location row')
    .max(2_000_000, 'Location CSV is too large (max 2 MB per batch)'),
});

const importCommitSchema = importPreviewSchema.extend({
  skipErrors: z.boolean().optional().default(true),
  revertWindowMinutes: z.number().int().min(1).max(10_080).optional().default(24 * 60),
});

const importRevertSchema = z.object({
  revertKey: z.string().trim().min(4, 'Enter the Revert Key issued on commit'),
  reason: z.string().trim().max(300).optional(),
});

interface LocationRow {
  id: string;
  branch_id: string;
  branch_code: string;
  branch_name: string;
  branch_tz: string | null;
  parent_id: string | null;
  path: string;
  depth: number;
  code: string;
  name: string;
  type: LocationType;
  location_tag_epc: string | null;
  location_tag_qr: string | null;
  custodian_employee_id: string | null;
  custodian_name: string | null;
  custodian_code: string | null;
  audit_frequency_days: number | null;
  next_audit_due: string | null;
  last_audited_at: Date | null;
  notes: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  created_by_name: string | null;
  version: number;
}

interface TreeNodeDto {
  id: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  parentId: string | null;
  depth: number;
  code: string;
  name: string;
  type: LocationType;
  typeLabel: string;
  isBranchRoot: boolean;
  isActive: boolean;
  directAssetCount: number;
  assetCount: number;
  childCount: number;
  locationTagEpc: string | null;
  locationTagQr: string | null;
  tagSummary: 'RFID + QR' | 'RFID only' | 'QR only' | 'Not set';
  lastAuditedAt: string | null;
  children: TreeNodeDto[];
}

async function resolveLocationByIdOrCode(
  client: PoolClient,
  idOrCode: string,
): Promise<LocationRow | null> {
  const selectSql = `
    SELECT
      l.id,
      l.branch_id,
      b.code AS branch_code,
      b.name AS branch_name,
      b.time_zone AS branch_tz,
      l.parent_id,
      l.path::text AS path,
      l.depth,
      l.code,
      l.name,
      l.type::text AS type,
      l.location_tag_epc,
      l.location_tag_qr,
      l.custodian_employee_id,
      e.full_name AS custodian_name,
      e.employee_code AS custodian_code,
      l.audit_frequency_days,
      l.next_audit_due::text AS next_audit_due,
      l.last_audited_at,
      l.notes,
      l.is_active,
      l.created_at,
      l.updated_at,
      u.full_name AS created_by_name,
      l.version
    FROM app.locations l
    JOIN app.branches b ON b.id = l.branch_id
    LEFT JOIN app.employees e ON e.id = l.custodian_employee_id
    LEFT JOIN app.users u ON u.id = l.created_by`;

  if (isUuid(idOrCode)) {
    const res = await client.query<LocationRow>(`${selectSql} WHERE l.id = $1::uuid`, [idOrCode]);
    return res.rows[0] ?? null;
  }

  const trimmed = idOrCode.trim();
  const res = await client.query<LocationRow>(
    `${selectSql}
     WHERE lower(l.code) = lower($1)
        OR (l.parent_id IS NULL AND lower(b.code) = lower($1))
     ORDER BY CASE WHEN lower(l.code) = lower($1) THEN 0 ELSE 1 END
     LIMIT 1`,
    [trimmed],
  );
  return res.rows[0] ?? null;
}

interface ParsedLocImportRow {
  rowNumber: number;
  code: string;
  name: string;
  type: LocationType;
  parentCode: string;
  auditFrequencyDays: number | null;
  createTag: boolean;
  notes: string | null;
  status: 'valid' | 'warning' | 'error';
  messages: string[];
}

async function validateLocationImportCsv(
  client: PoolClient,
  csvText: string,
): Promise<{
  headers: string[];
  totalRows: number;
  validCount: number;
  warningCount: number;
  errorCount: number;
  rows: ParsedLocImportRow[];
  existingByCode: Map<string, { id: string; branchId: string; code: string; depth: number; isActive: boolean }>;
}> {
  const parsed = parseCsv(csvText);
  if (parsed.length < 2) {
    return {
      headers: parsed[0] ?? [],
      totalRows: 0,
      validCount: 0,
      warningCount: 0,
      errorCount: 0,
      rows: [],
      existingByCode: new Map(),
    };
  }

  const headers = parsed[0].map((h) => h.trim());
  const norm = headers.map((h) => h.toLowerCase());
  const findCol = (aliases: string[]) => norm.findIndex((h) => aliases.includes(h));

  const codeIdx = findCol(['code', 'location code', 'location_code']);
  const nameIdx = findCol(['name', 'location name', 'location_name']);
  const typeIdx = findCol(['type', 'location type', 'location_type']);
  const parentIdx = findCol(['parent code', 'parent_code', 'parent', 'parent location code']);
  const freqIdx = findCol(['audit frequency days', 'audit_frequency_days', 'audit frequency', 'frequency']);
  const tagIdx = findCol(['create tag', 'create_tag', 'location tag', 'tag']);
  const notesIdx = findCol(['notes', 'description', 'remarks']);

  const existingRes = await client.query<{
    id: string;
    branch_id: string;
    code: string;
    depth: number;
    is_active: boolean;
  }>(`SELECT id, branch_id, code, depth, is_active FROM app.locations`);

  const existingByCode = new Map<
    string,
    { id: string; branchId: string; code: string; depth: number; isActive: boolean }
  >();
  for (const r of existingRes.rows) {
    existingByCode.set(r.code.toUpperCase(), {
      id: r.id,
      branchId: r.branch_id,
      code: r.code,
      depth: r.depth,
      isActive: r.is_active,
    });
  }

  const seenInCsv = new Set<string>();
  const rows: ParsedLocImportRow[] = [];

  for (let i = 1; i < parsed.length; i++) {
    const cells = parsed[i];
    const rawCode = codeIdx >= 0 ? (cells[codeIdx] ?? '').trim() : '';
    const rawName = nameIdx >= 0 ? (cells[nameIdx] ?? '').trim() : '';
    const rawType = typeIdx >= 0 ? (cells[typeIdx] ?? '').trim().toLowerCase() : 'room';
    const rawParent = parentIdx >= 0 ? (cells[parentIdx] ?? '').trim() : '';
    const rawFreq = freqIdx >= 0 ? (cells[freqIdx] ?? '').trim() : '';
    const rawTag = tagIdx >= 0 ? (cells[tagIdx] ?? '').trim().toLowerCase() : 'yes';
    const rawNotes = notesIdx >= 0 ? (cells[notesIdx] ?? '').trim() : '';

    const messages: string[] = [];
    let status: 'valid' | 'warning' | 'error' = 'valid';

    const codeKey = rawCode.toUpperCase();
    if (!rawCode) {
      status = 'error';
      messages.push('Location code is required.');
    } else if (!/^[A-Za-z0-9_.-]{2,40}$/.test(rawCode)) {
      status = 'error';
      messages.push('Code must be 2–40 chars (letters, numbers, dot, hyphen, underscore).');
    } else if (existingByCode.has(codeKey)) {
      status = 'error';
      messages.push(`Location code "${rawCode}" already exists in the register.`);
    } else if (seenInCsv.has(codeKey)) {
      status = 'error';
      messages.push(`Duplicate location code "${rawCode}" inside this CSV.`);
    }

    if (!rawName || rawName.length < 2) {
      status = 'error';
      messages.push('Location name is required (at least 2 characters).');
    } else if (rawName.length > 140) {
      status = 'error';
      messages.push('Location name must be 140 characters or fewer.');
    }
    if (rawNotes.length > 1000) {
      status = 'error';
      messages.push('Notes must be 1,000 characters or fewer.');
    }

    let resolvedType: LocationType = 'room';
    if (rawType && (VALID_LOCATION_TYPES as readonly string[]).includes(rawType)) {
      resolvedType = rawType as LocationType;
    } else if (rawType) {
      status = 'warning';
      messages.push(`Unknown type "${rawType}" — defaulted to "room".`);
    }

    const parentKey = rawParent.toUpperCase();
    const existingParent = existingByCode.get(parentKey);
    if (!rawParent) {
      status = 'error';
      messages.push('Parent code is required (use an existing branch/floor code or an earlier CSV row).');
    } else if (!existingParent && !seenInCsv.has(parentKey)) {
      status = 'error';
      messages.push(`Parent code "${rawParent}" was not found (must exist in DB or appear earlier in CSV).`);
    } else if (existingParent && !existingParent.isActive) {
      status = 'error';
      messages.push(`Parent location "${rawParent}" is inactive.`);
    }

    let auditFrequencyDays: number | null = null;
    if (rawFreq) {
      const n = Number(rawFreq);
      if (!Number.isInteger(n) || n < 1 || n > 365) {
        if (status !== 'error') status = 'warning';
        messages.push(`Invalid audit frequency "${rawFreq}" — will inherit parent frequency.`);
      } else {
        auditFrequencyDays = n;
      }
    }

    const createTag = rawTag === '' || ['yes', 'true', '1', 'y', 'rfid+qr'].includes(rawTag);

    if (status !== 'error' && codeKey) {
      seenInCsv.add(codeKey);
    }

    rows.push({
      rowNumber: i + 1,
      code: rawCode,
      name: rawName,
      type: resolvedType,
      parentCode: rawParent,
      auditFrequencyDays,
      createTag,
      notes: rawNotes || null,
      status,
      messages,
    });
  }

  let validCount = 0;
  let warningCount = 0;
  let errorCount = 0;
  for (const r of rows) {
    if (r.status === 'valid') validCount++;
    else if (r.status === 'warning') warningCount++;
    else errorCount++;
  }

  return {
    headers,
    totalRows: rows.length,
    validCount,
    warningCount,
    errorCount,
    rows,
    existingByCode,
  };
}

export async function registerLocationRoutes(app: FastifyInstance) {
  // ---- GET /api/locations/tree (Full live hierarchy + rolled-up asset counts + level names) ----
  app.get(
    '/api/locations/tree',
    { preHandler: [requireAuth, requirePermission('location.read')] },
    async (request) => {
      const auth = request.auth!;
      const qs = request.query as {
        branch?: string;
        q?: string;
        includeInactive?: string;
      };

      const filterBranch =
        qs.branch && qs.branch !== 'all' && isUuid(qs.branch) ? qs.branch : null;
      const includeInactive = qs.includeInactive === 'true' || qs.includeInactive === '1';
      const searchQ = (qs.q ?? '').trim().toLowerCase();

      return withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          // 1. Level names from app.location_level_names
          const levelsRes = await client.query<{ level: number; name: string }>(
            `SELECT level, name FROM app.location_level_names ORDER BY level ASC`,
          );
          const levelNameMap = new Map<number, string>();
          for (const l of levelsRes.rows) levelNameMap.set(l.level, l.name);

          // 2. All permitted locations (RLS enforces tenant + user branch/location scope)
          const locsRes = await client.query<{
            id: string;
            branch_id: string;
            branch_name: string;
            branch_code: string;
            parent_id: string | null;
            depth: number;
            code: string;
            name: string;
            type: LocationType;
            location_tag_epc: string | null;
            location_tag_qr: string | null;
            last_audited_at: Date | null;
            is_active: boolean;
          }>(
            `SELECT
               l.id, l.branch_id, b.name AS branch_name, b.code AS branch_code,
               l.parent_id, l.depth, l.code, l.name, l.type::text AS type,
               l.location_tag_epc, l.location_tag_qr, l.last_audited_at, l.is_active
             FROM app.locations l
             JOIN app.branches b ON b.id = l.branch_id
             WHERE ($1::uuid IS NULL OR l.branch_id = $1::uuid)
             ORDER BY l.depth ASC, l.name ASC`,
            [filterBranch],
          );

          // 3. Direct active asset count per location_id (single fast pass)
          const assetCountsRes = await memoQuery<{ location_id: string; cnt: number }>(client, 
            `SELECT location_id, count(*)::int AS cnt
               FROM app.assets
              WHERE is_active = true AND status <> 'disposed'
                AND ($1::uuid IS NULL OR branch_id = $1::uuid)
              GROUP BY location_id`,
            [filterBranch],
          );
          const directAssetMap = new Map<string, number>();
          for (const r of assetCountsRes.rows) directAssetMap.set(r.location_id, r.cnt);

          // 4. Lookups for Add/Edit modals
          const employeesRes = await client.query<{
            id: string;
            employee_code: string;
            full_name: string;
            job_title: string | null;
          }>(
            `SELECT id, employee_code, full_name, job_title
               FROM app.employees
              WHERE is_active = true
              ORDER BY full_name ASC
              LIMIT 500`,
          );

          // Count per depth & active/inactive totals
          const depthCountMap = new Map<number, number>();
          let activeLocationCount = 0;
          let inactiveLocationCount = 0;
          let activeBranchCount = 0;

          const visibleRows = locsRes.rows.filter((r) => {
            if (r.is_active) {
              activeLocationCount++;
              depthCountMap.set(r.depth, (depthCountMap.get(r.depth) ?? 0) + 1);
              if (r.parent_id === null) activeBranchCount++;
              return true;
            }
            inactiveLocationCount++;
            return includeInactive;
          });

          // Build node map & hierarchy
          const nodeMap = new Map<string, TreeNodeDto>();
          for (const r of visibleRows) {
            const direct = directAssetMap.get(r.id) ?? 0;
            nodeMap.set(r.id, {
              id: r.id,
              branchId: r.branch_id,
              branchName: r.branch_name,
              branchCode: r.branch_code,
              parentId: r.parent_id,
              depth: r.depth,
              code: r.code,
              name: r.name,
              type: r.type,
              typeLabel: formatLocationTypeLabel(r.type, r.depth, levelNameMap),
              isBranchRoot: r.parent_id === null,
              isActive: r.is_active,
              directAssetCount: direct,
              assetCount: direct,
              childCount: 0,
              locationTagEpc: r.location_tag_epc,
              locationTagQr: r.location_tag_qr,
              tagSummary: tagSummaryLabel(r.location_tag_epc, r.location_tag_qr),
              lastAuditedAt: r.last_audited_at ? r.last_audited_at.toISOString() : null,
              children: [],
            });
          }

          const roots: TreeNodeDto[] = [];
          for (const node of nodeMap.values()) {
            if (node.parentId && nodeMap.has(node.parentId)) {
              nodeMap.get(node.parentId)!.children.push(node);
            } else {
              roots.push(node);
            }
          }

          // Roll up asset counts & direct/descendant counts bottom-up
          function rollup(node: TreeNodeDto): number {
            node.children.sort((a, b) => a.name.localeCompare(b.name));
            node.childCount = node.children.length;
            let total = node.directAssetCount;
            for (const child of node.children) {
              total += rollup(child);
            }
            node.assetCount = total;
            return total;
          }
          roots.sort((a, b) => a.name.localeCompare(b.name));
          for (const root of roots) rollup(root);

          // Optional search filtering: keep matching nodes + their ancestors
          let filteredTree = roots;
          const matchedIds: string[] = [];
          if (searchQ) {
            const filterNode = (node: TreeNodeDto): TreeNodeDto | null => {
              const selfMatches =
                node.name.toLowerCase().includes(searchQ) ||
                node.code.toLowerCase().includes(searchQ) ||
                (node.locationTagEpc ?? '').toLowerCase().includes(searchQ) ||
                (node.locationTagQr ?? '').toLowerCase().includes(searchQ);
              const keptChildren = node.children
                .map(filterNode)
                .filter((c): c is TreeNodeDto => c !== null);
              if (selfMatches) matchedIds.push(node.id);
              if (selfMatches || keptChildren.length > 0) {
                return { ...node, children: keptChildren };
              }
              return null;
            };
            filteredTree = roots
              .map(filterNode)
              .filter((n): n is TreeNodeDto => n !== null);
          }

          // Merge levels from DB (ensure at least levels up to max depth)
          const maxDepth = Math.max(
            5,
            ...levelsRes.rows.map((l) => l.level),
            ...Array.from(depthCountMap.keys()),
          );
          const defaultNames: Record<number, string> = {
            1: 'Branch',
            2: 'Building',
            3: 'Floor',
            4: 'Room',
            5: 'Rack',
            6: 'Shelf',
            7: 'Cabinet',
            8: 'Zone',
          };
          const levels = [];
          for (let lvl = 1; lvl <= maxDepth; lvl++) {
            const dbName = levelNameMap.get(lvl);
            if (!dbName && lvl > levelsRes.rows.length && !depthCountMap.has(lvl)) continue;
            levels.push({
              level: lvl,
              name: dbName ?? defaultNames[lvl] ?? `Level ${lvl}`,
              count: depthCountMap.get(lvl) ?? 0,
            });
          }

          return {
            summary: {
              branchCount: activeBranchCount,
              locationCount: activeLocationCount,
              inactiveCount: inactiveLocationCount,
            },
            levels,
            tree: filteredTree,
            matchedIds,
            employees: employeesRes.rows.map((e) => ({
              id: e.id,
              code: e.employee_code,
              name: e.full_name,
              jobTitle: e.job_title,
            })),
            locationTypes: VALID_LOCATION_TYPES.map((value) => ({
              value,
              label: TYPE_LABEL_MAP[value],
            })),
            canManage: auth.permissions.includes('location.manage'),
            canViewFinancial: auth.permissions.includes('asset.view_financial'),
          };
        },
      );
    },
  );

  // ---- GET /api/locations/export (Formula-safe CSV of live locations) ----
  app.get(
    '/api/locations/export',
    { preHandler: [requireAuth, requirePermission('location.read')] },
    async (request, reply) => {
      const auth = request.auth!;
      const qs = request.query as { branch?: string; includeInactive?: string };
      const filterBranch =
        qs.branch && qs.branch !== 'all' && isUuid(qs.branch) ? qs.branch : null;
      const includeInactive = qs.includeInactive === 'true' || qs.includeInactive === '1';

      const csvBody = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const rowsRes = await client.query<{
            id: string;
            parent_id: string | null;
            path: string;
            code: string;
            name: string;
            type: string;
            depth: number;
            parent_code: string | null;
            branch_name: string;
            location_tag_epc: string | null;
            location_tag_qr: string | null;
            audit_frequency_days: number | null;
            last_audited_at: Date | null;
            custodian_name: string | null;
            is_active: boolean;
          }>(
            `SELECT
               l.id, l.parent_id, l.path::text AS path, l.code, l.name, l.type::text AS type, l.depth,
               p.code AS parent_code, b.name AS branch_name,
               l.location_tag_epc, l.location_tag_qr, l.audit_frequency_days,
               l.last_audited_at, e.full_name AS custodian_name, l.is_active
             FROM app.locations l
             JOIN app.branches b ON b.id = l.branch_id
             LEFT JOIN app.locations p ON p.id = l.parent_id
             LEFT JOIN app.employees e ON e.id = l.custodian_employee_id
             WHERE ($1::uuid IS NULL OR l.branch_id = $1::uuid)
               AND ($2::boolean OR l.is_active = true)
             ORDER BY l.path ASC`,
            [filterBranch, includeInactive],
          );

          // Single-pass asset counts rolled up in-memory (~25ms instead of correlated N*105K subqueries)
          const assetCountsRes = await client.query<{ location_id: string; cnt: number }>(
            `SELECT location_id, count(*)::int AS cnt
               FROM app.assets
              WHERE is_active = true AND status <> 'disposed'
                AND ($1::uuid IS NULL OR branch_id = $1::uuid)
              GROUP BY location_id`,
            [filterBranch],
          );
          const directMap = new Map<string, number>();
          for (const a of assetCountsRes.rows) directMap.set(a.location_id, a.cnt);

          const rolledUpMap = new Map<string, number>();
          for (const r of rowsRes.rows) rolledUpMap.set(r.id, directMap.get(r.id) ?? 0);
          const byDepthDesc = [...rowsRes.rows].sort((a, b) => b.depth - a.depth);
          for (const r of byDepthDesc) {
            if (r.parent_id && rolledUpMap.has(r.parent_id)) {
              rolledUpMap.set(r.parent_id, (rolledUpMap.get(r.parent_id) ?? 0) + (rolledUpMap.get(r.id) ?? 0));
            }
          }

          const lines = [
            toCsvRow([
              'Code',
              'Name',
              'Type',
              'Depth',
              'Parent Code',
              'Branch',
              'Assets Inside',
              'RFID EPC',
              'QR Value',
              'Custodian',
              'Audit Frequency (Days)',
              'Last Audited',
              'Status',
            ]),
          ];

          for (const r of rowsRes.rows) {
            lines.push(
              toCsvRow([
                r.code,
                r.name,
                r.type,
                r.depth,
                r.parent_code ?? '',
                r.branch_name,
                rolledUpMap.get(r.id) ?? 0,
                r.location_tag_epc ?? '',
                r.location_tag_qr ?? '',
                r.custodian_name ?? '',
                r.audit_frequency_days ?? '',
                r.last_audited_at ? r.last_audited_at.toISOString().slice(0, 10) : '',
                r.is_active ? 'Active' : 'Inactive',
              ]),
            );
          }

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, summary
             ) VALUES ($1, $2, $3::inet, 'export', 'locations', 'location.export', 'location', $4)`,
            [auth.companyId, auth.userId, request.ip || null, `Exported ${rowsRes.rows.length} locations to CSV`],
          );

          return `\uFEFF${lines.join('\r\n')}\r\n`;
        },
      );

      const dateStr = new Date().toISOString().slice(0, 10);
      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="rfidams-locations-${dateStr}.csv"`);
      return reply.send(csvBody);
    },
  );

  // ---- GET /api/locations/import/template (Dynamic sample CSV template) ----
  app.get(
    '/api/locations/import/template',
    { preHandler: [requireAuth, requirePermission('location.read')] },
    async (request, reply) => {
      const auth = request.auth!;
      const csvBody = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const sampleParent = (
            await client.query<{ code: string }>(
              `SELECT code FROM app.locations WHERE is_active = true AND depth IN (2, 3) ORDER BY depth DESC, code ASC LIMIT 1`,
            )
          ).rows[0]?.code ?? 'DXB-TA-F03';

          const lines = [
            toCsvRow(['Code', 'Name', 'Type', 'Parent Code', 'Audit Frequency Days', 'Create Tag', 'Notes']),
            toCsvRow([`${sampleParent}-NEW1`, 'New Conference Room', 'room', sampleParent, '14', 'yes', 'Sample room row']),
            toCsvRow([`${sampleParent}-NEW1-R1`, 'AV Equipment Rack', 'rack', `${sampleParent}-NEW1`, '', 'yes', 'Child of row above']),
          ];
          return `\uFEFF${lines.join('\r\n')}\r\n`;
        },
      );

      reply.header('Content-Type', 'text/csv; charset=utf-8');
      reply.header('Content-Disposition', 'attachment; filename="rfidams-locations-import-template.csv"');
      return reply.send(csvBody);
    },
  );

  // ---- POST /api/locations/import/preview (Dry-run CSV validation before commit) ----
  app.post(
    '/api/locations/import/preview',
    { preHandler: [requireAuth, requirePermission('location.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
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
          const check = await validateLocationImportCsv(client, parsed.data.csvText);
          return {
            fileName: parsed.data.fileName,
            headers: check.headers,
            totalRows: check.totalRows,
            validCount: check.validCount,
            warningCount: check.warningCount,
            errorCount: check.errorCount,
            canCommit: check.validCount + check.warningCount > 0,
            previewRows: check.rows.slice(0, 100),
          };
        },
      );

      return reply.send(result);
    },
  );

  // ---- POST /api/locations/import/commit (Transactional commit with one-time Revert Key) ----
  app.post(
    '/api/locations/import/commit',
    { preHandler: [requireAuth, requirePermission('location.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const parsed = importCommitSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid commit payload.' });
      }
      const { fileName, csvText, skipErrors, revertWindowMinutes } = parsed.data;
      const ip = request.ip || null;

      const result = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const check = await validateLocationImportCsv(client, csvText);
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
          if (check.validCount + check.warningCount === 0) {
            return { failed: true as const, status: 400, error: 'No valid rows available to import.' };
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
             ) VALUES ($1, 'locations', $2, '{}'::jsonb, $3::jsonb, 'running', $4, 0, $5, $6, $6)
             RETURNING id`,
            [
              auth.companyId,
              fileRes.rows[0].id,
              JSON.stringify({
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

          const lookupMap = new Map(check.existingByCode);
          const insertedIds: string[] = [];

          for (const row of check.rows) {
            if (row.status === 'error') continue;
            const parent = lookupMap.get(row.parentCode.toUpperCase());
            if (!parent) continue;

            const normalizedCode = row.code.trim().toUpperCase();
            const epc = row.createTag ? generateLocationEpc() : null;
            const qr = row.createTag ? defaultLocationQr(normalizedCode) : null;

            await client.query(`SAVEPOINT loc_import_row`);
            let inserted: { id: string; depth: number };
            try {
              const ins = await client.query<{ id: string; depth: number }>(
                `INSERT INTO app.locations (
                   company_id, branch_id, parent_id, code, name, type,
                   location_tag_epc, location_tag_qr, audit_frequency_days, notes,
                   created_by, updated_by
                 ) VALUES ($1, $2, $3, $4, $5, $6::app.location_type, $7, $8, $9, $10, $11, $11)
                 RETURNING id, depth`,
                [
                  auth.companyId,
                  parent.branchId,
                  parent.id,
                  normalizedCode,
                  row.name,
                  row.type,
                  epc,
                  qr,
                  row.auditFrequencyDays,
                  row.notes,
                  auth.userId,
                ],
              );
              await client.query(`RELEASE SAVEPOINT loc_import_row`);
              inserted = ins.rows[0];
            } catch (rowErr: unknown) {
              await client.query(`ROLLBACK TO SAVEPOINT loc_import_row`);
              const pgErr = rowErr as { code?: string };
              if (pgErr.code === '23505' || pgErr.code === '42501') {
                if (skipErrors) continue;
                return {
                  failed: true as const,
                  status: pgErr.code === '42501' ? 403 : 409,
                  error:
                    pgErr.code === '42501'
                      ? `Location "${normalizedCode}" is outside your permitted branch scope.`
                      : `Location code "${normalizedCode}" already exists in another branch.`,
                };
              }
              throw rowErr;
            }

            insertedIds.push(inserted.id);
            lookupMap.set(normalizedCode, {
              id: inserted.id,
              branchId: parent.branchId,
              code: normalizedCode,
              depth: inserted.depth,
              isActive: true,
            });
          }

          await client.query(
            `UPDATE app.import_batches
                SET status = 'completed',
                    ok_rows = $2,
                    finished_at = now(),
                    options = options || jsonb_build_object('insertedLocationIds', $3::jsonb),
                    updated_by = $4::uuid
              WHERE id = $1`,
            [batchId, insertedIds.length, JSON.stringify(insertedIds), auth.userId],
          );

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3::inet, 'data', 'locations', 'location.import', 'import_batch', $4, $5)`,
            [
              auth.companyId,
              auth.userId,
              ip,
              batchId,
              `Imported ${insertedIds.length} location(s) from ${fileName}`,
            ],
          );

          return {
            failed: false as const,
            batchId,
            fileName,
            importedCount: insertedIds.length,
            skippedCount: check.errorCount,
            revertKey,
            revertExpiresAt,
            revertWindowMinutes,
          };
        },
      );

      if (result.failed) {
        return reply.status(result.status).send({ error: result.error });
      }
      return reply.status(201).send(result);
    },
  );

  // ---- POST /api/locations/import/:batchId/revert (Time-limited Revert Key) ----
  app.post(
    '/api/locations/import/:batchId/revert',
    { preHandler: [requireAuth, requirePermission('location.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { batchId } = request.params as { batchId: string };
      if (!isUuid(batchId)) {
        return reply.status(400).send({ error: 'Invalid import batch ID.' });
      }
      const parsed = importRevertSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid revert key.' });
      }
      const ip = request.ip || null;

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
            kind: string;
            options: {
              fileName?: string;
              revertKeyHash?: string;
              revertExpiresAt?: string;
              revertedAt?: string;
              insertedLocationIds?: string[];
            };
          }>(
            `SELECT id, kind::text, options FROM app.import_batches WHERE id = $1 AND kind = 'locations' FOR UPDATE`,
            [batchId],
          );
          const batch = batchRes.rows[0];
          if (!batch) {
            return { status: 404, error: 'Location import batch not found.' };
          }
          if (batch.options.revertedAt) {
            return { status: 409, error: 'This location import batch has already been reverted.' };
          }
          if (
            batch.options.revertExpiresAt &&
            Date.now() > new Date(batch.options.revertExpiresAt).getTime()
          ) {
            return { status: 410, error: 'Revert window has expired for this import batch.' };
          }
          const suppliedHash = sha256Hex(normalizeRevertKey(parsed.data.revertKey));
          const expectedBuf = batch.options.revertKeyHash ? Buffer.from(batch.options.revertKeyHash, 'hex') : null;
          const suppliedBuf = Buffer.from(suppliedHash, 'hex');
          if (!expectedBuf || expectedBuf.length !== suppliedBuf.length || !crypto.timingSafeEqual(expectedBuf, suppliedBuf)) {
            return { status: 403, error: 'Invalid Revert Key. Check the key issued when the import ran.' };
          }

          const ids = batch.options.insertedLocationIds ?? [];
          if (ids.length > 0) {
            // Verify caller has scope over every location in this batch
            const orderedRes = await client.query<{ id: string }>(
              `SELECT id FROM app.locations WHERE id = ANY($1::uuid[]) ORDER BY depth DESC`,
              [ids],
            );
            if (!auth.scopeAll && orderedRes.rows.length !== ids.length) {
              return {
                status: 403,
                error: 'Cannot revert: this import batch contains locations outside your branch scope.',
              };
            }

            // Check if any assets or non-batch child locations now reference these locations
            const assetCheck = await client.query<{ cnt: number }>(
              `SELECT count(*)::int AS cnt FROM app.assets WHERE location_id = ANY($1::uuid[])`,
              [ids],
            );
            if ((assetCheck.rows[0]?.cnt ?? 0) > 0) {
              return {
                status: 409,
                error: 'Cannot revert: assets have already been assigned to one or more imported locations.',
              };
            }

            const nonBatchChildCheck = await client.query<{ cnt: number }>(
              `SELECT count(*)::int AS cnt
                 FROM app.locations
                WHERE parent_id = ANY($1::uuid[])
                  AND NOT (id = ANY($1::uuid[]))`,
              [ids],
            );
            if ((nonBatchChildCheck.rows[0]?.cnt ?? 0) > 0) {
              return {
                status: 409,
                error: 'Cannot revert: additional sub-locations have been added under one or more imported locations.',
              };
            }

            // Delete deepest children first so parent_id FK RESTRICT is satisfied cleanly
            try {
              for (const row of orderedRes.rows) {
                await client.query(`DELETE FROM app.locations WHERE id = $1`, [row.id]);
              }
            } catch (delErr: unknown) {
              const pgErr = delErr as { code?: string };
              if (pgErr.code === '23503') {
                return {
                  status: 409,
                  error: 'Cannot revert: one or more imported locations are referenced by audits, scans, or transfers.',
                };
              }
              throw delErr;
            }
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
            [batchId, auth.fullName, ids.length, auth.userId],
          );

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3::inet, 'data', 'locations', 'location.import_revert', 'import_batch', $4, $5)`,
            [
              auth.companyId,
              auth.userId,
              ip,
              batchId,
              `Reverted location import (${ids.length} location(s) removed)`,
            ],
          );

          return { status: 200, ok: true, revertedCount: ids.length };
        },
      );

      if (result.status !== 200) {
        return reply.status(result.status).send({ error: result.error });
      }
      return reply.send({ ok: true, revertedCount: result.revertedCount });
    },
  );

  // ---- PUT /api/locations/levels (Rename or add company location level names) ----
  app.put(
    '/api/locations/levels',
    { preHandler: [requireAuth, requirePermission('location.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      if (!auth.scopeAll) {
        return reply.status(403).send({ error: 'Only company-wide administrators can modify hierarchy level names.' });
      }
      const parsed = updateLevelsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid level names.' });
      }
      const ip = request.ip || null;

      // Ensure unique sequential levels starting at 1
      const sorted = [...parsed.data.levels].sort((a, b) => a.level - b.level);
      const uniqueLevels = new Set(sorted.map((l) => l.level));
      if (uniqueLevels.size !== sorted.length) {
        return reply.status(400).send({ error: 'Duplicate level numbers are not allowed.' });
      }

      const updatedLevels = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          for (const lvl of sorted) {
            await client.query(
              `INSERT INTO app.location_level_names (company_id, level, name, created_by, updated_by)
               VALUES ($1, $2, $3, $4, $4)
               ON CONFLICT (company_id, level)
               DO UPDATE SET name = EXCLUDED.name, updated_by = EXCLUDED.updated_by`,
              [auth.companyId, lvl.level, lvl.name, auth.userId],
            );
          }

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, ip, category, module, action, entity_type, summary, after
             ) VALUES ($1, $2, $3::inet, 'settings', 'locations', 'location.levels_update', 'location_level_names', $4, $5::jsonb)`,
            [
              auth.companyId,
              auth.userId,
              ip,
              `Updated location level names (${sorted.map((l) => l.name).join(' › ')})`,
              JSON.stringify({ levels: sorted }),
            ],
          );

          const res = await client.query<{ level: number; name: string }>(
            `SELECT level, name FROM app.location_level_names ORDER BY level ASC`,
          );
          return res.rows;
        },
      );

      return reply.send({ ok: true, levels: updatedLevels });
    },
  );

  // ---- POST /api/locations/branches (Create top-level Branch + root location) ----
  app.post(
    '/api/locations/branches',
    { preHandler: [requireAuth, requirePermission('location.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      if (!auth.scopeAll) {
        return reply.status(403).send({ error: 'You do not have scope permission to create a top-level branch.' });
      }
      const parsed = createBranchSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid branch payload.' });
      }
      const d = parsed.data;
      const branchCode = d.code.toUpperCase();
      const rootLocCode = branchCode.endsWith('-ROOT') ? branchCode : `${branchCode}-ROOT`;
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
            const effectiveTimeZone =
              d.timeZone ??
              (await client.query<{ tz: string }>(`SELECT time_zone AS tz FROM app.companies LIMIT 1`)).rows[0]?.tz ??
              'UTC';
            const branchRes = await client.query<{ id: string; code: string; name: string }>(
              `INSERT INTO app.branches (
                 company_id, code, name, time_zone, is_active, created_by, updated_by
               ) VALUES ($1, $2, $3, $4, true, $5, $5)
               RETURNING id, code, name`,
              [auth.companyId, branchCode, d.name, effectiveTimeZone, auth.userId],
            );
            const branch = branchRes.rows[0];

            const epc = d.createTag ? generateLocationEpc() : null;
            const qr = d.createTag ? defaultLocationQr(rootLocCode) : null;

            const locRes = await client.query<{ id: string; code: string; name: string; depth: number }>(
              `INSERT INTO app.locations (
                 company_id, branch_id, parent_id, code, name, type,
                 location_tag_epc, location_tag_qr, custodian_employee_id,
                 audit_frequency_days, notes, is_active, created_by, updated_by
               ) VALUES ($1, $2, NULL, $3, $4, 'building', $5, $6, $7, $8, $9, true, $10, $10)
               RETURNING id, code, name, depth`,
              [
                auth.companyId,
                branch.id,
                rootLocCode,
                d.name,
                epc,
                qr,
                d.custodianEmployeeId ?? null,
                d.auditFrequencyDays ?? null,
                d.notes ?? null,
                auth.userId,
              ],
            );
            const loc = locRes.rows[0];

            await client.query(
              `UPDATE app.branches SET location_root_id = $2, updated_by = $3 WHERE id = $1`,
              [branch.id, loc.id, auth.userId],
            );

            await client.query(
              `INSERT INTO app.activity_log (
                 company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary
               ) VALUES ($1, $2, $3, $4::inet, 'data', 'locations', 'branch.create', 'branch', $5, $6)`,
              [
                auth.companyId,
                auth.userId,
                branch.id,
                ip,
                branch.id,
                `Created branch ${branch.name} (${branch.code})`,
              ],
            );

            return {
              branchId: branch.id,
              locationId: loc.id,
              code: loc.code,
              branchCode: branch.code,
              name: loc.name,
              locationTagEpc: epc,
              locationTagQr: qr,
            };
          },
        );

        return reply.status(201).send({ ok: true, branch: created });
      } catch (err: unknown) {
        const pgErr = err as { code?: string; constraint?: string };
        if (pgErr.code === '23505') {
          return reply.status(409).send({ error: `A branch or location with code "${branchCode}" already exists.` });
        }
        if (pgErr.code === '23503') {
          return reply.status(400).send({ error: 'Selected custodian employee was not found.' });
        }
        if (pgErr.code === '42501') {
          return reply.status(403).send({ error: 'You do not have scope permission to create a top-level branch.' });
        }
        throw err;
      }
    },
  );

  // ---- POST /api/locations (Create child location under any parent) ----
  app.post(
    '/api/locations',
    { preHandler: [requireAuth, requirePermission('location.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const parsed = createLocationSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid location payload.' });
      }
      const d = parsed.data;
      const locCode = d.code.toUpperCase();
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
            const parentRes = await client.query<{
              id: string;
              branch_id: string;
              name: string;
              is_active: boolean;
            }>(`SELECT id, branch_id, name, is_active FROM app.locations WHERE id = $1`, [d.parentId]);
            const parent = parentRes.rows[0];
            if (!parent) {
              throw Object.assign(new Error('Parent location not found or outside your branch scope.'), {
                statusCode: 404,
              });
            }
            if (!parent.is_active) {
              throw Object.assign(new Error('Cannot add a child inside an inactive location.'), {
                statusCode: 409,
              });
            }

            const epc = d.createTag ? generateLocationEpc() : null;
            const qr = d.createTag ? defaultLocationQr(locCode) : null;

            const insRes = await client.query<{
              id: string;
              code: string;
              name: string;
              type: LocationType;
              depth: number;
              branch_id: string;
            }>(
              `INSERT INTO app.locations (
                 company_id, branch_id, parent_id, code, name, type,
                 location_tag_epc, location_tag_qr, custodian_employee_id,
                 audit_frequency_days, notes, is_active, created_by, updated_by
               ) VALUES ($1, $2, $3, $4, $5, $6::app.location_type, $7, $8, $9, $10, $11, true, $12, $12)
               RETURNING id, code, name, type::text AS type, depth, branch_id`,
              [
                auth.companyId,
                parent.branch_id,
                parent.id,
                locCode,
                d.name,
                d.type,
                epc,
                qr,
                d.custodianEmployeeId ?? null,
                d.auditFrequencyDays ?? null,
                d.notes ?? null,
                auth.userId,
              ],
            );
            const loc = insRes.rows[0];

            await client.query(
              `INSERT INTO app.activity_log (
                 company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary
               ) VALUES ($1, $2, $3, $4::inet, 'data', 'locations', 'location.create', 'location', $5, $6)`,
              [
                auth.companyId,
                auth.userId,
                loc.branch_id,
                ip,
                loc.id,
                `Added ${loc.name} (${loc.code}) inside ${parent.name}`,
              ],
            );

            return {
              id: loc.id,
              code: loc.code,
              name: loc.name,
              type: loc.type,
              depth: loc.depth,
              branchId: loc.branch_id,
              locationTagEpc: epc,
              locationTagQr: qr,
            };
          },
        );

        return reply.status(201).send({ ok: true, location: created });
      } catch (err: unknown) {
        const pgErr = err as { code?: string; statusCode?: number; message?: string };
        if (pgErr.code === '23505') {
          return reply.status(409).send({ error: `Location code "${locCode}" already exists.` });
        }
        if (pgErr.code === '23503') {
          return reply.status(400).send({ error: 'Selected custodian employee was not found.' });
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

  // ---- GET /api/locations/:idOrCode (Detailed KPIs, tag, settings, children, active audits) ----
  app.get(
    '/api/locations/:idOrCode',
    { preHandler: [requireAuth, requirePermission('location.read')] },
    async (request, reply) => {
      const auth = request.auth!;
      const canViewFinancial = auth.permissions.includes('asset.view_financial');
      const { idOrCode } = request.params as { idOrCode: string };

      const detail = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const loc = await resolveLocationByIdOrCode(client, idOrCode);
          if (!loc) return null;

          // Level names map
          const levelsRes = await client.query<{ level: number; name: string }>(
            `SELECT level, name FROM app.location_level_names ORDER BY level ASC`,
          );
          const levelNameMap = new Map<number, string>();
          for (const l of levelsRes.rows) levelNameMap.set(l.level, l.name);

          // 1. Breadcrumb ancestors (root -> current)
          const ancestorsRes = await client.query<{
            id: string;
            code: string;
            name: string;
            depth: number;
            audit_frequency_days: number | null;
          }>(
            `SELECT id, code, name, depth, audit_frequency_days
               FROM app.locations
              WHERE path @> $1::ltree
              ORDER BY depth ASC`,
            [loc.path],
          );

          // Inherited audit frequency from nearest ancestor if own is null
          let inheritedFrequencyDays: number | null = null;
          let inheritedFromName: string | null = null;
          if (loc.audit_frequency_days === null) {
            for (let i = ancestorsRes.rows.length - 2; i >= 0; i--) {
              const anc = ancestorsRes.rows[i];
              if (anc.audit_frequency_days !== null) {
                inheritedFrequencyDays = anc.audit_frequency_days;
                inheritedFromName = anc.name;
                break;
              }
            }
          }

          // 2. All descendant locations (for sub-location count & child rollups)
          const descRes = await client.query<{
            id: string;
            parent_id: string | null;
            path: string;
            depth: number;
            code: string;
            name: string;
            type: LocationType;
            location_tag_epc: string | null;
            location_tag_qr: string | null;
            last_audited_at: Date | null;
            is_active: boolean;
          }>(
            `SELECT id, parent_id, path::text AS path, depth, code, name, type::text AS type,
                    location_tag_epc, location_tag_qr, last_audited_at, is_active
               FROM app.locations
              WHERE path <@ $1::ltree
              ORDER BY depth ASC, name ASC`,
            [loc.path],
          );

          const activeDescendantsCount = descRes.rows.filter(
            (r) => r.id !== loc.id && r.is_active,
          ).length;

          // 3. Single-pass asset KPI aggregation over the subtree grouped by location_id
          const assetAggRes = await client.query<{
            location_id: string;
            total: number;
            tagged: number;
            not_tagged: number;
            missing: number;
            missing_value: string;
          }>(
            `SELECT
               location_id,
               count(*)::int AS total,
               count(*) FILTER (WHERE tag_state IN ('tagged', 'verified'))::int AS tagged,
               count(*) FILTER (WHERE tag_state NOT IN ('tagged', 'verified'))::int AS not_tagged,
               count(*) FILTER (WHERE status = 'missing')::int AS missing,
               COALESCE(SUM(cost) FILTER (WHERE status = 'missing'), 0)::text AS missing_value
             FROM app.assets
             WHERE is_active = true AND status <> 'disposed'
               AND location_path <@ $1::ltree
             GROUP BY location_id`,
            [loc.path],
          );

          let totalAssets = 0;
          let taggedAssets = 0;
          let notTaggedAssets = 0;
          let missingAssets = 0;
          let missingValue = 0;

          const statsByLocId = new Map<
            string,
            { total: number; tagged: number; missing: number }
          >();
          for (const row of assetAggRes.rows) {
            totalAssets += row.total;
            taggedAssets += row.tagged;
            notTaggedAssets += row.not_tagged;
            missingAssets += row.missing;
            missingValue += Number(row.missing_value);
            statsByLocId.set(row.location_id, {
              total: row.total,
              tagged: row.tagged,
              missing: row.missing,
            });
          }

          // 4. Latest completed/submitted scan session in subtree (for "Last full audit" handheld info)
          const latestAuditRes = await client.query<{
            finished_at: Date | null;
            started_at: Date;
            device_name: string | null;
          }>(
            `SELECT s.finished_at, s.started_at, d.name AS device_name
               FROM app.scan_sessions s
               LEFT JOIN app.devices d ON d.id = s.device_id
              WHERE s.location_path <@ $1::ltree
                AND s.status IN ('finished', 'submitted', 'approved')
              ORDER BY COALESCE(s.finished_at, s.started_at) DESC
              LIMIT 1`,
            [loc.path],
          );
          const latestAudit = latestAuditRes.rows[0] ?? null;

          // 5. In-progress audits / live handheld scans inside subtree (for Move safety warning)
          const activeScansRes = await client.query<{
            id: string;
            session_code: string;
            status: string;
            location_name: string;
            device_name: string | null;
          }>(
            `SELECT s.id, s.session_code, s.status::text AS status,
                    l.name AS location_name, d.name AS device_name
               FROM app.scan_sessions s
               JOIN app.locations l ON l.id = s.location_id
               LEFT JOIN app.devices d ON d.id = s.device_id
              WHERE s.location_path <@ $1::ltree
                AND s.status IN ('scanning', 'paused')
              ORDER BY s.started_at DESC
              LIMIT 5`,
            [loc.path],
          );

          const activeTasksRes = await client.query<{
            id: string;
            status: string;
            location_name: string;
            device_name: string | null;
          }>(
            `SELECT t.id, t.status::text AS status,
                    l.name AS location_name, d.name AS device_name
               FROM app.audit_tasks t
               JOIN app.locations l ON l.id = t.location_id
               LEFT JOIN app.devices d ON d.id = t.assigned_device_id
              WHERE t.location_path <@ $1::ltree
                AND t.status = 'in_progress'
              ORDER BY t.due_date ASC
              LIMIT 5`,
            [loc.path],
          );

          // 6. Direct children with O(N) bottom-up rolled-up subtree asset & tag stats
          const subTotalMap = new Map<string, number>();
          const subTaggedMap = new Map<string, number>();
          const subAuditMap = new Map<string, Date | null>();
          for (const d of descRes.rows) {
            const st = statsByLocId.get(d.id);
            subTotalMap.set(d.id, st?.total ?? 0);
            subTaggedMap.set(d.id, st?.tagged ?? 0);
            subAuditMap.set(d.id, d.last_audited_at);
          }
          const descByDepth = [...descRes.rows].sort((a, b) => b.depth - a.depth);
          for (const d of descByDepth) {
            if (d.parent_id && subTotalMap.has(d.parent_id)) {
              subTotalMap.set(d.parent_id, (subTotalMap.get(d.parent_id) ?? 0) + (subTotalMap.get(d.id) ?? 0));
              subTaggedMap.set(d.parent_id, (subTaggedMap.get(d.parent_id) ?? 0) + (subTaggedMap.get(d.id) ?? 0));
              const childAudit = subAuditMap.get(d.id);
              const parentAudit = subAuditMap.get(d.parent_id);
              if (childAudit && (!parentAudit || childAudit > parentAudit)) {
                subAuditMap.set(d.parent_id, childAudit);
              }
            }
          }
          const directChildren = descRes.rows.filter(
            (r) => r.parent_id === loc.id && r.is_active,
          );
          const children = directChildren.map((child) => {
            const childAssets = subTotalMap.get(child.id) ?? 0;
            const childTagged = subTaggedMap.get(child.id) ?? 0;
            const latestChildAudit = subAuditMap.get(child.id) ?? child.last_audited_at;
            const taggedPct =
              childAssets > 0 ? Math.round((childTagged / childAssets) * 100) : 0;
            return {
              id: child.id,
              code: child.code,
              name: child.name,
              type: child.type,
              typeLabel: formatLocationTypeLabel(child.type, child.depth, levelNameMap),
              depth: child.depth,
              assetCount: childAssets,
              taggedPct,
              lastAuditedAt: latestChildAudit ? latestChildAudit.toISOString() : null,
              locationTagEpc: child.location_tag_epc,
              locationTagQr: child.location_tag_qr,
              tagSummary: tagSummaryLabel(child.location_tag_epc, child.location_tag_qr),
            };
          });

          const companyDefaults = (
            await client.query<{ base_currency: string; time_zone: string }>(
              `SELECT base_currency, time_zone FROM app.companies LIMIT 1`,
            )
          ).rows[0];
          const companyCurrency = companyDefaults?.base_currency ?? 'AED';
          const companyTimeZone = companyDefaults?.time_zone ?? 'UTC';

          const taggedPct =
            totalAssets > 0 ? Number(((taggedAssets / totalAssets) * 100).toFixed(1)) : 0;

          const effectiveLastAudit =
            latestAudit?.finished_at ?? latestAudit?.started_at ?? loc.last_audited_at;

          const nextLevelName =
            levelNameMap.get(loc.depth + 1) ??
            (loc.depth === 1
              ? 'Building'
              : loc.depth === 2
                ? 'Floor'
                : loc.depth === 3
                  ? 'Room'
                  : loc.depth === 4
                    ? 'Rack'
                    : 'Sub-location');

          return {
            id: loc.id,
            branchId: loc.branch_id,
            branchCode: loc.branch_code,
            branchName: loc.branch_name,
            timeZone: loc.branch_tz ?? companyTimeZone,
            parentId: loc.parent_id,
            path: loc.path,
            depth: loc.depth,
            code: loc.code,
            name: loc.name,
            type: loc.type,
            typeLabel: formatLocationTypeLabel(loc.type, loc.depth, levelNameMap),
            nextLevelName,
            isBranchRoot: loc.parent_id === null,
            isActive: loc.is_active,
            version: loc.version,
            notes: loc.notes,
            custodian: loc.custodian_employee_id
              ? {
                  id: loc.custodian_employee_id,
                  name: loc.custodian_name ?? 'Assigned employee',
                  code: loc.custodian_code ?? '',
                }
              : null,
            auditFrequencyDays: loc.audit_frequency_days,
            inheritedFrequencyDays,
            inheritedFromName,
            nextAuditDue: loc.next_audit_due,
            createdAt: loc.created_at.toISOString(),
            updatedAt: loc.updated_at.toISOString(),
            createdByName: loc.created_by_name ?? 'System',
            locationTag: {
              epc: loc.location_tag_epc,
              qr: loc.location_tag_qr,
              qrPayload: loc.location_tag_qr ? qrPayload(await loadPublicLinks(client), 'LOC', loc.code, loc.location_tag_qr) : null,
              summary: tagSummaryLabel(loc.location_tag_epc, loc.location_tag_qr),
              isActive: Boolean(loc.location_tag_epc || loc.location_tag_qr),
            },
            breadcrumbs: ancestorsRes.rows.map((a) => ({
              id: a.id,
              code: a.code,
              name: a.name,
              depth: a.depth,
            })),
            stats: {
              assetsInside: totalAssets,
              subLocationCount: activeDescendantsCount,
              taggedCount: taggedAssets,
              taggedPct,
              notTaggedCount: notTaggedAssets,
              lastAuditedAt: effectiveLastAudit ? effectiveLastAudit.toISOString() : null,
              lastAuditDevice: latestAudit?.device_name ?? null,
              missingCount: missingAssets,
              missingValue: canViewFinancial ? missingValue : null,
              currency: companyCurrency,
            },
            inProgressAudits: {
              liveScanningCount: activeScansRes.rows.length,
              inProgressTaskCount: activeTasksRes.rows.length,
              items: [
                ...activeScansRes.rows.map((s) => ({
                  kind: 'scan_session' as const,
                  label: s.location_name,
                  deviceCode: s.device_name,
                  status: s.status,
                })),
                ...activeTasksRes.rows.map((t) => ({
                  kind: 'audit_task' as const,
                  label: t.location_name,
                  deviceCode: t.device_name,
                  status: t.status,
                })),
              ],
            },
            canDeactivate: totalAssets === 0 && activeDescendantsCount === 0,
            deactivateBlockReason:
              totalAssets > 0
                ? `Not possible while ${totalAssets.toLocaleString('en-US')} active asset(s) are inside`
                : activeDescendantsCount > 0
                  ? `Not possible while ${activeDescendantsCount} active child location(s) are inside`
                  : null,
            children,
            canViewFinancial,
            canManage: auth.permissions.includes('location.manage'),
          };
        },
      );

      if (!detail) {
        return reply.status(404).send({ error: 'Location not found or outside your branch scope.' });
      }
      return reply.send(detail);
    },
  );

  // ---- PUT /api/locations/:id (Edit location details + optional branch sync) ----
  app.put(
    '/api/locations/:id',
    { preHandler: [requireAuth, requirePermission('location.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { id } = request.params as { id: string };
      if (!isUuid(id)) {
        return reply.status(400).send({ error: 'Invalid location ID.' });
      }
      const parsed = updateLocationSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload.' });
      }
      const d = parsed.data;
      const ip = request.ip || null;

      try {
        const updated = await withTenantContext(
          {
            companyId: auth.companyId,
            userId: auth.userId,
            scopeAll: auth.scopeAll,
            scopePaths: auth.scopePaths,
          },
          async (client) => {
            const curRes = await client.query<{
              id: string;
              branch_id: string;
              parent_id: string | null;
              code: string;
              name: string;
              type: LocationType;
              location_tag_epc: string | null;
              location_tag_qr: string | null;
              custodian_employee_id: string | null;
              audit_frequency_days: number | null;
              notes: string | null;
              version: number;
            }>(
              `SELECT id, branch_id, parent_id, code, name, type::text AS type,
                      location_tag_epc, location_tag_qr, custodian_employee_id,
                      audit_frequency_days, notes, version
                 FROM app.locations
                WHERE id = $1
                FOR UPDATE`,
              [id],
            );
            const cur = curRes.rows[0];
            if (!cur) return { status: 404 as const, error: 'Location not found.' };
            if (cur.parent_id === null && !auth.scopeAll) {
              return { status: 403 as const, error: 'Only company-wide administrators can edit a top-level branch.' };
            }
            if (d.version !== undefined && d.version !== cur.version) {
              return { status: 409 as const, error: 'Location was modified by another user. Refresh and try again.' };
            }

            const nextCode = d.code ? d.code.toUpperCase() : cur.code;
            const nextName = d.name ?? cur.name;
            const nextType = d.type ?? cur.type;
            let nextEpc = cur.location_tag_epc;
            let nextQr = cur.location_tag_qr;

            if (d.tagAction === 'create') {
              nextEpc = cur.location_tag_epc ?? generateLocationEpc();
              nextQr = cur.location_tag_qr ?? defaultLocationQr(nextCode);
            } else if (d.tagAction === 'remove') {
              nextEpc = null;
              nextQr = null;
            }

            const upRes = await client.query<{ id: string; code: string; name: string; version: number }>(
              `UPDATE app.locations
                  SET code = $2,
                      name = $3,
                      type = $4::app.location_type,
                      custodian_employee_id = CASE WHEN $5::boolean THEN $6::uuid ELSE custodian_employee_id END,
                      audit_frequency_days = CASE WHEN $7::boolean THEN $8::int ELSE audit_frequency_days END,
                      notes = CASE WHEN $9::boolean THEN $10 ELSE notes END,
                      location_tag_epc = $11,
                      location_tag_qr = $12,
                      updated_by = $13::uuid
                WHERE id = $1
                RETURNING id, code, name, version`,
              [
                cur.id,
                nextCode,
                nextName,
                nextType,
                d.custodianEmployeeId !== undefined,
                d.custodianEmployeeId ?? null,
                d.auditFrequencyDays !== undefined,
                d.auditFrequencyDays ?? null,
                d.notes !== undefined,
                d.notes ?? null,
                nextEpc,
                nextQr,
                auth.userId,
              ],
            );

            // Keep branch name / code / timezone synced when editing a branch root
            if (cur.parent_id === null) {
              const nextBranchCode = nextCode.endsWith('-ROOT') ? nextCode.slice(0, -5) : nextCode;
              await client.query(
                `UPDATE app.branches
                    SET name = $2,
                        code = $5,
                        time_zone = COALESCE($3, time_zone),
                        updated_by = $4::uuid
                  WHERE location_root_id = $1`,
                [cur.id, nextName, d.timeZone ?? null, auth.userId, nextBranchCode],
              );
            }

            await client.query(
              `INSERT INTO app.activity_log (
                 company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary, before, after
               ) VALUES ($1, $2, $3, $4::inet, 'data', 'locations', 'location.update', 'location', $5, $6, $7::jsonb, $8::jsonb)`,
              [
                auth.companyId,
                auth.userId,
                cur.branch_id,
                ip,
                cur.id,
                `Updated location ${nextName} (${nextCode})`,
                JSON.stringify({ name: cur.name, code: cur.code, type: cur.type, auditFrequencyDays: cur.audit_frequency_days }),
                JSON.stringify({ name: nextName, code: nextCode, type: nextType, auditFrequencyDays: d.auditFrequencyDays ?? cur.audit_frequency_days }),
              ],
            );

            return { status: 200 as const, location: upRes.rows[0] };
          },
        );

        if (updated.status !== 200) {
          return reply.status(updated.status).send({ error: updated.error });
        }
        return reply.send({ ok: true, location: updated.location });
      } catch (err: unknown) {
        const pgErr = err as { code?: string };
        if (pgErr.code === '23505') {
          return reply.status(409).send({ error: 'Another location already uses that code or tag.' });
        }
        if (pgErr.code === '23503') {
          return reply.status(400).send({ error: 'Selected custodian employee was not found.' });
        }
        if (pgErr.code === '42501') {
          return reply.status(403).send({ error: 'Location is outside your permitted branch scope.' });
        }
        throw err;
      }
    },
  );

  // ---- POST /api/locations/:id/move (Move location subtree + assets to a new parent) ----
  app.post(
    '/api/locations/:id/move',
    { preHandler: [requireAuth, requirePermission('location.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { id } = request.params as { id: string };
      if (!isUuid(id)) {
        return reply.status(400).send({ error: 'Invalid location ID.' });
      }
      const parsed = moveLocationSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid move request.' });
      }
      const { targetParentId, confirmCode } = parsed.data;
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
          const locRes = await client.query<{
            id: string;
            branch_id: string;
            parent_id: string | null;
            path: string;
            code: string;
            name: string;
            is_active: boolean;
          }>(
            `SELECT id, branch_id, parent_id, path::text AS path, code, name, is_active
               FROM app.locations
              WHERE id = $1
              FOR UPDATE`,
            [id],
          );
          const loc = locRes.rows[0];
          if (!loc) return { status: 404 as const, error: 'Location not found.' };
          if (!loc.is_active) {
            return { status: 409 as const, error: 'Inactive locations cannot be moved. Reactivate it first.' };
          }
          if (loc.parent_id === null) {
            return { status: 400 as const, error: 'Top-level branches cannot be moved under another location.' };
          }
          if (confirmCode.trim().toUpperCase() !== loc.code.toUpperCase()) {
            return { status: 400 as const, error: `Confirmation code must match "${loc.code}".` };
          }
          if (targetParentId === loc.id) {
            return { status: 400 as const, error: 'Cannot move a location into itself.' };
          }
          if (targetParentId === loc.parent_id) {
            return { status: 400 as const, error: 'Location is already under the selected parent.' };
          }

          const targetRes = await client.query<{
            id: string;
            branch_id: string;
            path: string;
            name: string;
            is_active: boolean;
            is_descendant: boolean;
          }>(
            `SELECT id, branch_id, path::text AS path, name, is_active,
                    (path <@ $2::ltree) AS is_descendant
               FROM app.locations
              WHERE id = $1
              FOR UPDATE`,
            [targetParentId, loc.path],
          );
          const target = targetRes.rows[0];
          if (!target) {
            return { status: 404 as const, error: 'Target parent location not found or outside your branch scope.' };
          }
          if (!target.is_active) {
            return { status: 409 as const, error: 'Cannot move into an inactive location.' };
          }
          if (target.is_descendant) {
            return { status: 400 as const, error: 'Cannot move a location into one of its own sub-locations.' };
          }

          // Block if a handheld scan session is actively scanning or paused inside this subtree
          const liveScanRes = await client.query<{ session_code: string; location_name: string }>(
            `SELECT s.session_code, l.name AS location_name
               FROM app.scan_sessions s
               JOIN app.locations l ON l.id = s.location_id
              WHERE s.location_path <@ $1::ltree
                AND s.status IN ('scanning', 'paused')
              LIMIT 1`,
            [loc.path],
          );
          if (liveScanRes.rows[0]) {
            return {
              status: 409 as const,
              error: `Move blocked: handheld scan ${liveScanRes.rows[0].session_code} is in progress in ${liveScanRes.rows[0].location_name}. Submit or finish it first.`,
            };
          }

          const frozen = await findMoveFreeze(client, [loc.path, target.path], false)
            ?? await findMoveFreeze(client, [loc.path], true);
          if (frozen) return { status: 409 as const, error: frozen };

          const countsRes = await client.query<{ asset_count: number; loc_count: number }>(
            `SELECT
               (SELECT count(*)::int FROM app.assets WHERE is_active = true AND status <> 'disposed' AND location_path <@ $1::ltree) AS asset_count,
               (SELECT count(*)::int - 1 FROM app.locations WHERE path <@ $1::ltree) AS loc_count`,
            [loc.path],
          );
          const movedAssets = countsRes.rows[0]?.asset_count ?? 0;
          const movedChildren = Math.max(0, countsRes.rows[0]?.loc_count ?? 0);

          // Update parent_id -> triggers trg_locations_rewrite_paths (rewrites ltree paths, depth, assets.location_path, audit_tasks.location_path)
          await client.query(
            `UPDATE app.locations SET parent_id = $2, updated_by = $3::uuid WHERE id = $1`,
            [loc.id, target.id, auth.userId],
          );

          // Fetch new rewritten path
          const newPathRes = await client.query<{ path: string }>(
            `SELECT path::text AS path FROM app.locations WHERE id = $1`,
            [loc.id],
          );
          const newPath = newPathRes.rows[0].path;

          // Keep scan_sessions.location_path synced with moved subtree
          await client.query(
            `UPDATE app.scan_sessions s
                SET location_path = l.path
               FROM app.locations l
              WHERE s.location_id = l.id
                AND l.path <@ $1::ltree
                AND s.location_path IS DISTINCT FROM l.path`,
            [newPath],
          );

          // Audit plans store location paths, so follow the move
          await client.query(
            `UPDATE app.audit_plans p
                SET location_scope = ARRAY(
                      SELECT CASE WHEN x = $1::ltree THEN $2::ltree
                                  WHEN x <@ $1::ltree THEN $2::ltree || subpath(x, nlevel($1::ltree))
                                  ELSE x END
                        FROM unnest(p.location_scope) WITH ORDINALITY AS u(x, n) ORDER BY n)
              WHERE EXISTS (SELECT 1 FROM unnest(p.location_scope) x WHERE x <@ $1::ltree)`,
            [loc.path, newPath],
          );

          // If moving across branches, update branch_id on moved subtree locations & assets
          if (target.branch_id !== loc.branch_id) {
            await client.query(
              `UPDATE app.locations SET branch_id = $2, updated_by = $3::uuid WHERE path <@ $1::ltree`,
              [newPath, target.branch_id, auth.userId],
            );
            await client.query(
              `UPDATE app.assets SET branch_id = $2, updated_by = $3::uuid WHERE location_path <@ $1::ltree`,
              [newPath, target.branch_id, auth.userId],
            );
          }

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary, after
             ) VALUES ($1, $2, $3, $4::inet, 'data', 'locations', 'location.move', 'location', $5, $6, $7::jsonb)`,
            [
              auth.companyId,
              auth.userId,
              target.branch_id,
              ip,
              loc.id,
              `Moved ${loc.name} (${loc.code}) with ${movedChildren} sub-location(s) and ${movedAssets} asset(s) into ${target.name}`,
              JSON.stringify({
                fromParentId: loc.parent_id,
                toParentId: target.id,
                toParentName: target.name,
                movedAssets,
                movedChildren,
              }),
            ],
          );

          return {
            status: 200 as const,
            ok: true,
            movedAssets,
            movedChildren,
            targetParentName: target.name,
          };
        },
      );

      if (result.status !== 200) {
        return reply.status(result.status).send({ error: result.error });
      }
      return reply.send({
        ok: true,
        movedAssets: result.movedAssets,
        movedChildren: result.movedChildren,
        targetParentName: result.targetParentName,
      });
      } catch (err: unknown) {
        const pgErr = err as { code?: string };
        if (pgErr.code === '23514') {
          return reply.status(409).send({ error: 'Move rejected: invalid hierarchy or circular parent reference.' });
        }
        if (pgErr.code === '42501') {
          return reply.status(403).send({ error: 'Target location is outside your permitted branch scope.' });
        }
        throw err;
      }
    },
  );

  // ---- POST /api/locations/:id/deactivate & /reactivate ----
  app.post(
    '/api/locations/:id/deactivate',
    { preHandler: [requireAuth, requirePermission('location.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { id } = request.params as { id: string };
      if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid location ID.' });
      const ip = request.ip || null;

      const result = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const locRes = await client.query<{
            id: string;
            branch_id: string;
            parent_id: string | null;
            path: string;
            code: string;
            name: string;
            is_active: boolean;
          }>(
            `SELECT id, branch_id, parent_id, path::text AS path, code, name, is_active
               FROM app.locations
              WHERE id = $1
              FOR UPDATE`,
            [id],
          );
          const loc = locRes.rows[0];
          if (!loc) return { status: 404 as const, error: 'Location not found.' };
          if (loc.parent_id === null && !auth.scopeAll) {
            return { status: 403 as const, error: 'Only company-wide administrators can deactivate a top-level branch.' };
          }
          if (!loc.is_active) return { status: 409 as const, error: 'Location is already inactive.' };

          const checkRes = await client.query<{ asset_cnt: number; child_cnt: number; active_scan_cnt: number }>(
            `SELECT
               (SELECT count(*)::int FROM app.assets WHERE is_active = true AND status <> 'disposed' AND location_path <@ $1::ltree) AS asset_cnt,
               (SELECT count(*)::int FROM app.locations WHERE id <> $2 AND is_active = true AND path <@ $1::ltree) AS child_cnt,
               (SELECT count(*)::int FROM app.scan_sessions WHERE location_path <@ $1::ltree AND status IN ('scanning', 'paused')) AS active_scan_cnt`,
            [loc.path, loc.id],
          );
          const { asset_cnt, child_cnt, active_scan_cnt } = checkRes.rows[0];
          if (asset_cnt > 0) {
            return {
              status: 409 as const,
              error: `Cannot deactivate ${loc.name}: ${asset_cnt.toLocaleString('en-US')} active asset(s) are still inside.`,
            };
          }
          if (child_cnt > 0) {
            return {
              status: 409 as const,
              error: `Cannot deactivate ${loc.name}: ${child_cnt} active child location(s) are still inside.`,
            };
          }
          if (active_scan_cnt > 0) {
            return {
              status: 409 as const,
              error: `Cannot deactivate ${loc.name}: an audit scan session is currently in progress inside this location.`,
            };
          }

          await client.query(
            `UPDATE app.locations SET is_active = false, updated_by = $2::uuid WHERE id = $1`,
            [loc.id, auth.userId],
          );
          if (loc.parent_id === null) {
            await client.query(
              `UPDATE app.branches SET is_active = false, updated_by = $2::uuid WHERE location_root_id = $1`,
              [loc.id, auth.userId],
            );
          }

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3, $4::inet, 'data', 'locations', 'location.deactivate', 'location', $5, $6)`,
            [auth.companyId, auth.userId, loc.branch_id, ip, loc.id, `Deactivated location ${loc.name} (${loc.code})`],
          );

          return { status: 200 as const, ok: true };
        },
      );

      if (result.status !== 200) {
        return reply.status(result.status).send({ error: result.error });
      }
      return reply.send({ ok: true });
    },
  );

  app.post(
    '/api/locations/:id/reactivate',
    { preHandler: [requireAuth, requirePermission('location.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { id } = request.params as { id: string };
      if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid location ID.' });
      const ip = request.ip || null;

      const result = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const locRes = await client.query<{
            id: string;
            branch_id: string;
            parent_id: string | null;
            code: string;
            name: string;
            is_active: boolean;
            parent_active: boolean | null;
          }>(
            `SELECT l.id, l.branch_id, l.parent_id, l.code, l.name, l.is_active,
                    p.is_active AS parent_active
               FROM app.locations l
               LEFT JOIN app.locations p ON p.id = l.parent_id
              WHERE l.id = $1
              FOR UPDATE OF l`,
            [id],
          );
          const loc = locRes.rows[0];
          if (!loc) return { status: 404 as const, error: 'Location not found.' };
          if (loc.parent_id === null && !auth.scopeAll) {
            return { status: 403 as const, error: 'Only company-wide administrators can reactivate a top-level branch.' };
          }
          if (loc.is_active) return { status: 409 as const, error: 'Location is already active.' };
          if (loc.parent_id && loc.parent_active === false) {
            return { status: 409 as const, error: 'Reactivate the parent location first.' };
          }

          await client.query(
            `UPDATE app.locations SET is_active = true, updated_by = $2::uuid WHERE id = $1`,
            [loc.id, auth.userId],
          );
          if (loc.parent_id === null) {
            await client.query(
              `UPDATE app.branches SET is_active = true, updated_by = $2::uuid WHERE location_root_id = $1`,
              [loc.id, auth.userId],
            );
          }

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3, $4::inet, 'data', 'locations', 'location.reactivate', 'location', $5, $6)`,
            [auth.companyId, auth.userId, loc.branch_id, ip, loc.id, `Reactivated location ${loc.name} (${loc.code})`],
          );

          return { status: 200 as const, ok: true };
        },
      );

      if (result.status !== 200) {
        return reply.status(result.status).send({ error: result.error });
      }
      return reply.send({ ok: true });
    },
  );

  // ---- POST /api/locations/:id/tag/replace (Generate/replace RFID EPC + QR tag) ----
  app.post(
    '/api/locations/:id/tag/replace',
    { preHandler: [requireAuth, requirePermission('location.manage')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { id } = request.params as { id: string };
      if (!isUuid(id)) return reply.status(400).send({ error: 'Invalid location ID.' });
      const parsed = replaceTagSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Reason is required.' });
      }
      const { reason, mode } = parsed.data;
      const ip = request.ip || null;

      const result = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const curRes = await client.query<{
            id: string;
            branch_id: string;
            code: string;
            name: string;
            location_tag_epc: string | null;
            location_tag_qr: string | null;
          }>(
            `SELECT id, branch_id, code, name, location_tag_epc, location_tag_qr
               FROM app.locations
              WHERE id = $1
              FOR UPDATE`,
            [id],
          );
          const cur = curRes.rows[0];
          if (!cur) return null;

          const newEpc = mode === 'rfid_qr' ? generateLocationEpc() : null;
          const newQr = defaultLocationQr(cur.code);

          await client.query(
            `UPDATE app.locations
                SET location_tag_epc = $2,
                    location_tag_qr = $3,
                    updated_by = $4::uuid
              WHERE id = $1`,
            [cur.id, newEpc, newQr, auth.userId],
          );

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary, before, after
             ) VALUES ($1, $2, $3, $4::inet, 'data', 'locations', 'location.tag_replace', 'location', $5, $6, $7::jsonb, $8::jsonb)`,
            [
              auth.companyId,
              auth.userId,
              cur.branch_id,
              ip,
              cur.id,
              `${cur.location_tag_epc || cur.location_tag_qr ? 'Replaced' : 'Created'} location tag for ${cur.name} (${cur.code}) — ${reason}`,
              JSON.stringify({ epc: cur.location_tag_epc, qr: cur.location_tag_qr }),
              JSON.stringify({ epc: newEpc, qr: newQr, reason }),
            ],
          );

          return {
            oldEpc: cur.location_tag_epc,
            oldQr: cur.location_tag_qr,
            newEpc,
            newQr,
            summary: tagSummaryLabel(newEpc, newQr),
          };
        },
      );

      if (!result) return reply.status(404).send({ error: 'Location not found.' });
      return reply.send({ ok: true, tag: result });
    },
  );

  // ---- GET /api/locations/:id/tag/zpl (Real Zebra ZPL II download for location tag) ----
  app.get(
    '/api/locations/:id/tag/zpl',
    { preHandler: [requireAuth, requirePermission('location.read')] },
    async (request, reply) => {
      const auth = request.auth!;
      const { id } = request.params as { id: string };
      const ip = request.ip || null;

      const payload = await withTenantContext(
        {
          companyId: auth.companyId,
          userId: auth.userId,
          scopeAll: auth.scopeAll,
          scopePaths: auth.scopePaths,
        },
        async (client) => {
          const loc = await resolveLocationByIdOrCode(client, id);
          if (!loc) return null;

          const ancestorsRes = await client.query<{ name: string }>(
            `SELECT name FROM app.locations WHERE path @> $1::ltree ORDER BY depth ASC`,
            [loc.path],
          );
          const breadcrumb = ancestorsRes.rows.map((a) => a.name).join(' > ');
          const qr = qrPayload(await loadPublicLinks(client), 'LOC', loc.code, loc.location_tag_qr ?? defaultLocationQr(loc.code));
          const zpl = buildLocationZpl({
            name: loc.name,
            code: loc.code,
            branchName: loc.branch_name,
            breadcrumb,
            epc: loc.location_tag_epc,
            qr,
          });

          await client.query(
            `INSERT INTO app.activity_log (
               company_id, actor_user_id, branch_id, ip, category, module, action, entity_type, entity_id, summary
             ) VALUES ($1, $2, $3, $4::inet, 'export', 'locations', 'location.tag_zpl', 'location', $5, $6)`,
            [
              auth.companyId,
              auth.userId,
              loc.branch_id,
              ip,
              loc.id,
              `Downloaded location tag ZPL for ${loc.name} (${loc.code})`,
            ],
          );

          return {
            fileName: `LOC-${loc.code.replace(/[^A-Za-z0-9_-]/g, '_')}.zpl`,
            zpl,
          };
        },
      );

      if (!payload) return reply.status(404).send({ error: 'Location not found.' });
      reply.header('Content-Type', 'application/octet-stream');
      reply.header('Content-Disposition', `attachment; filename="${payload.fileName}"`);
      return reply.send(payload.zpl);
    },
  );
}
