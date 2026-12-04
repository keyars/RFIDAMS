export type LocationTypeValue =
  | 'department'
  | 'building'
  | 'floor'
  | 'room'
  | 'rack'
  | 'shelf'
  | 'cabinet'
  | 'store'
  | 'yard'
  | 'other';

export type TagSummaryLabel = 'RFID + QR' | 'RFID only' | 'QR only' | 'Not set';

export interface LocationLevelItem {
  level: number;
  name: string;
  count: number;
}

export interface LocationEmployeeOption {
  id: string;
  code: string;
  name: string;
  jobTitle: string | null;
}

export interface LocationTreeItem {
  id: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  parentId: string | null;
  depth: number;
  code: string;
  name: string;
  type: LocationTypeValue;
  typeLabel: string;
  isBranchRoot: boolean;
  isActive: boolean;
  directAssetCount: number;
  assetCount: number;
  childCount: number;
  locationTagEpc: string | null;
  locationTagQr: string | null;
  tagSummary: TagSummaryLabel;
  lastAuditedAt: string | null;
  children: LocationTreeItem[];
}

export interface LocationsTreeResponse {
  summary: {
    branchCount: number;
    locationCount: number;
    inactiveCount: number;
  };
  levels: LocationLevelItem[];
  tree: LocationTreeItem[];
  matchedIds: string[];
  employees: LocationEmployeeOption[];
  locationTypes: Array<{ value: LocationTypeValue; label: string }>;
  canManage: boolean;
  canViewFinancial: boolean;
}

export interface LocationChildRow {
  id: string;
  code: string;
  name: string;
  type: LocationTypeValue;
  typeLabel: string;
  depth: number;
  assetCount: number;
  taggedPct: number;
  lastAuditedAt: string | null;
  locationTagEpc: string | null;
  locationTagQr: string | null;
  tagSummary: TagSummaryLabel;
}

export interface LocationDetailResponse {
  id: string;
  branchId: string;
  branchCode: string;
  branchName: string;
  timeZone: string;
  parentId: string | null;
  path: string;
  depth: number;
  code: string;
  name: string;
  type: LocationTypeValue;
  typeLabel: string;
  nextLevelName: string;
  isBranchRoot: boolean;
  isActive: boolean;
  version: number;
  notes: string | null;
  custodian: { id: string; name: string; code: string } | null;
  auditFrequencyDays: number | null;
  inheritedFrequencyDays: number | null;
  inheritedFromName: string | null;
  nextAuditDue: string | null;
  createdAt: string;
  updatedAt: string;
  createdByName: string;
  locationTag: {
    epc: string | null;
    qr: string | null;
    summary: TagSummaryLabel;
    isActive: boolean;
  };
  breadcrumbs: Array<{ id: string; code: string; name: string; depth: number }>;
  stats: {
    assetsInside: number;
    subLocationCount: number;
    taggedCount: number;
    taggedPct: number;
    notTaggedCount: number;
    lastAuditedAt: string | null;
    lastAuditDevice: string | null;
    missingCount: number;
    missingValue: number | null;
    currency: string;
  };
  inProgressAudits: {
    liveScanningCount: number;
    inProgressTaskCount: number;
    items: Array<{
      kind: 'scan_session' | 'audit_task';
      label: string;
      deviceCode: string | null;
      status: string;
    }>;
  };
  canDeactivate: boolean;
  deactivateBlockReason: string | null;
  children: LocationChildRow[];
  canViewFinancial: boolean;
  canManage: boolean;
}

export interface LocationImportPreviewRow {
  rowNumber: number;
  code: string;
  name: string;
  type: LocationTypeValue;
  parentCode: string;
  auditFrequencyDays: number | null;
  createTag: boolean;
  notes: string | null;
  status: 'valid' | 'warning' | 'error';
  messages: string[];
}

export interface LocationImportPreviewResponse {
  fileName: string;
  headers: string[];
  totalRows: number;
  validCount: number;
  warningCount: number;
  errorCount: number;
  canCommit: boolean;
  previewRows: LocationImportPreviewRow[];
}

export interface LocationImportCommitResponse {
  batchId: string;
  fileName: string;
  importedCount: number;
  skippedCount: number;
  revertKey: string;
  revertExpiresAt: string;
  revertWindowMinutes: number;
}

export function formatRelativeAudit(iso: string | null | undefined): {
  label: string;
  bg: string;
  fg: string;
} {
  if (!iso) {
    return { label: 'Never audited', bg: '#FDECEC', fg: '#A61B1B' };
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return { label: 'Unknown', bg: '#EEF1F6', fg: '#4A5A78' };
  }
  const diffDays = Math.max(0, Math.floor((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24)));
  const label =
    diffDays === 0 ? 'Today' : diffDays === 1 ? 'Yesterday' : `${diffDays} days ago`;
  if (diffDays <= 7) {
    return { label, bg: '#E7F6EC', fg: '#126B34' };
  }
  if (diffDays <= 21) {
    return { label, bg: '#FFF4E0', fg: '#8A4B00' };
  }
  return { label, bg: '#FDECEC', fg: '#A61B1B' };
}

export function formatEpcChunks(epc: string | null): string {
  if (!epc) return 'Not assigned';
  return epc.replace(/(.{4})/g, '$1 ').trim();
}

export function formatDateShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

/**
 * Generates a deterministic 21x21 QR-like SVG path from any QR string
 * so every location's preview visually reflects its real QR value.
 */
export function buildQrSvgPath(value: string): string {
  const parts: string[] = [
    // Three standard QR finder patterns
    'M0 0h7v7H0zM1 1v5h5V1zM2 2h3v3H2z',
    'M14 0h7v7h-7zM15 1v5h5V1zM16 2h3v3h-3z',
    'M0 14h7v7H0zM1 15v5h5v-5zM2 16h3v3H2z',
  ];
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  for (let y = 0; y < 21; y++) {
    for (let x = 0; x < 21; x++) {
      const inTopLeft = x < 8 && y < 8;
      const inTopRight = x >= 13 && y < 8;
      const inBotLeft = x < 8 && y >= 13;
      if (inTopLeft || inTopRight || inBotLeft) continue;
      hash ^= (x * 31 + y * 17 + 7) & 0xff;
      hash = Math.imul(hash, 16777619);
      if ((hash >>> 0) % 2 === 0) {
        parts.push(`M${x} ${y}h1v1H${x}z`);
      }
    }
  }
  return parts.join('');
}
