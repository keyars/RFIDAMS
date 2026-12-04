export interface LookupBranch {
  id: string;
  code: string;
  name: string;
}

export interface LookupLocation {
  id: string;
  branchId: string;
  code: string;
  name: string;
  path: string;
}

export interface LookupCategory {
  id: string;
  code: string;
  name: string;
  colour: string | null;
  defaultDepreciationMethod: string;
  defaultUsefulLifeMonths: number | null;
  defaultGlAccountId: string | null;
}

export interface LookupSubCategory {
  id: string;
  categoryId: string;
  code: string;
  name: string;
}

export interface LookupManufacturer {
  id: string;
  name: string;
}

export interface LookupModel {
  id: string;
  manufacturerId: string;
  categoryId: string | null;
  name: string;
}

export interface LookupVendor {
  id: string;
  code: string;
  name: string;
}

export interface LookupEmployee {
  id: string;
  code: string;
  name: string;
  branchId: string | null;
  jobTitle: string | null;
}

export interface LookupNamedCode {
  id: string;
  code: string;
  name: string;
}

export interface AssetsLookupsResponse {
  branches: LookupBranch[];
  locations: LookupLocation[];
  categories: LookupCategory[];
  subCategories: LookupSubCategory[];
  manufacturers: LookupManufacturer[];
  models: LookupModel[];
  vendors: LookupVendor[];
  employees: LookupEmployee[];
  costCentres: LookupNamedCode[];
  glAccounts: LookupNamedCode[];
  canViewFinancial: boolean;
}

export interface SoftDeleteMeta {
  deletedAt?: string;
  deletedByName?: string;
  reason?: string;
}

export interface AssetListItem {
  id: string;
  assetCode: string;
  name: string;
  description: string | null;
  serialNumber: string | null;
  barcodeValue: string;
  status: string;
  statusLabel: string;
  condition: string | null;
  tagState: string;
  tagStateLabel: string;
  currentEpc: string | null;
  cost: number | null;
  bookValue: number | null;
  currency: string;
  purchaseDate: string | null;
  warrantyEnd: string | null;
  lastAuditedAt: string | null;
  lastSeenAt: string | null;
  isActive: boolean;
  softDelete: SoftDeleteMeta | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  branch: { id: string; name: string; code: string };
  location: { id: string; name: string; code: string };
  category: { id: string; name: string; subCategory: string | null; colour: string | null };
  manufacturerName: string | null;
  modelName: string | null;
  vendorName: string | null;
  custodian: { name: string; code: string | null } | null;
  glAccount: { code: string; name: string | null } | null;
}

export interface AssetsListResponse {
  items: AssetListItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  canViewFinancial: boolean;
  counts: {
    all: number;
    untagged: number;
    missing: number;
    checkedOut: number;
    deleted: number;
  };
}

export interface AssetDetailResponse {
  id: string;
  assetCode: string;
  name: string;
  description: string | null;
  categoryId: string;
  categoryName: string;
  subCategoryId: string | null;
  subCategoryName: string | null;
  manufacturerId: string | null;
  manufacturerName: string | null;
  modelId: string | null;
  modelName: string | null;
  serialNumber: string | null;
  branchId: string;
  branchName: string;
  branchCode: string;
  locationId: string;
  locationName: string;
  locationCode: string;
  locationPath: string;
  custodianEmployeeId: string | null;
  custodianName: string | null;
  custodianCode: string | null;
  status: string;
  statusLabel: string;
  condition: string | null;
  tagState: string;
  tagStateLabel: string;
  currentEpc: string | null;
  barcodeValue: string;
  qrValue: string | null;
  vendorId: string | null;
  vendorName: string | null;
  poNumber: string | null;
  invoiceNumber: string | null;
  purchaseDate: string | null;
  inServiceDate: string | null;
  currency: string;
  cost: number | null;
  bookValue: number | null;
  salvageValue: number | null;
  glAccountId: string | null;
  glCode: string | null;
  glName: string | null;
  costCentreId: string | null;
  costCentreCode: string | null;
  costCentreName: string | null;
  depreciationMethod: string | null;
  usefulLifeMonths: number | null;
  warrantyStart: string | null;
  warrantyEnd: string | null;
  amcEnd: string | null;
  insuranceEnd: string | null;
  custom: Record<string, unknown>;
  importBatchId: string | null;
  lastAuditedAt: string | null;
  lastSeenAt: string | null;
  isActive: boolean;
  softDelete: SoftDeleteMeta | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  canViewFinancial: boolean;
  tags: Array<{
    id: string;
    epc: string;
    tid: string | null;
    state: string;
    method: string;
    boundAt: string;
    endedAt: string | null;
    endReason: string | null;
    deviceName: string | null;
    boundBy: string | null;
    tagTypeName: string | null;
  }>;
  timeline: Array<{
    id: string;
    kind: string;
    summary: string;
    actor: string;
    occurredAt: string;
  }>;
}

export interface ImportProblem {
  row: number;
  column: string;
  value: string;
  message: string;
  severity: 'error' | 'warning';
  resolution: string;
}

export interface ImportPreviewRow {
  rowNumber: number;
  status: 'valid' | 'warning' | 'error';
  messages: string[];
  assetCode: string | null;
  name: string;
  categoryName: string;
  subCategoryName: string | null;
  branchName: string;
  locationCode: string;
  locationName: string;
  serialNumber: string | null;
  cost: number | null;
}

export interface ImportPreviewResponse {
  fileName: string;
  headers: string[];
  mapping: Record<string, string>;
  totalRows: number;
  validCount: number;
  warningCount: number;
  errorCount: number;
  duplicateCount: number;
  canCommit: boolean;
  previewRows: ImportPreviewRow[];
  problems: ImportProblem[];
}

export interface ImportCommitResponse {
  batchId: string;
  fileName: string;
  status: 'completed';
  totalRows: number;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  revertKey: string;
  revertExpiresAt: string;
  revertWindowMinutes: number;
}

export interface ImportBatchSummary {
  id: string;
  fileName: string;
  status: string;
  totalRows: number;
  importedCount: number;
  updatedCount: number;
  errorRows: number;
  createdAt: string;
  finishedAt: string | null;
  createdByName: string;
  revertExpiresAt: string | null;
  secondsRemaining: number;
  canRevert: boolean;
  revertExpired: boolean;
  revertedAt: string | null;
  revertedByName: string | null;
  revertedCount: number;
}

export function tagBadgeStyle(tagState: string): { bg: string; fg: string } {
  switch (tagState) {
    case 'verified':
      return { bg: '#E7F6EC', fg: '#126B34' };
    case 'tagged':
      return { bg: '#EAF5FC', fg: '#035C8F' };
    case 'printed':
      return { bg: '#F1ECFE', fg: '#5B21B6' };
    default:
      return { bg: '#EEF1F6', fg: '#4A5A78' };
  }
}

export function statusBadgeStyle(status: string): { bg: string; fg: string } {
  switch (status) {
    case 'in_use':
      return { bg: '#E7F6EC', fg: '#126B34' };
    case 'in_store':
      return { bg: '#EAF5FC', fg: '#035C8F' };
    case 'checked_out':
      return { bg: '#FFF4E0', fg: '#8A4B00' };
    case 'missing':
      return { bg: '#FDECEC', fg: '#A61B1B' };
    case 'under_maintenance':
      return { bg: '#F1ECFE', fg: '#5B21B6' };
    default:
      return { bg: '#EEF1F6', fg: '#4A5A78' };
  }
}

export function formatMoney(val: number | null, currency = 'AED'): string {
  if (val === null || val === undefined) return '—';
  return `${currency} ${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d);
}
