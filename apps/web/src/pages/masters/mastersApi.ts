export type MasterSlug =
  | 'categories'
  | 'sub-categories'
  | 'manufacturers'
  | 'models'
  | 'vendors'
  | 'general-ledgers'
  | 'cost-centres'
  | 'employees'
  | 'custom-fields'
  | 'lookup-lists'
  | 'tag-types';

export interface MasterListSummaryItem {
  slug: MasterSlug;
  name: string;
  singular: string;
  activeCount: number;
}

export interface MastersLookups {
  categories: Array<{ id: string; code: string; name: string }>;
  subCategories: Array<{ id: string; categoryId: string; code: string; name: string }>;
  manufacturers: Array<{ id: string; name: string }>;
  glAccounts?: Array<{ id: string; code: string; name: string; type: string }>;
  tagTypes: Array<{ id: string; code: string; name: string }>;
  branches: Array<{ id: string; code: string; name: string }>;
  departments: Array<{ id: string; branchId: string; code: string; name: string; branchName: string }>;
}

export interface MastersSummaryResponse {
  lists: MasterListSummaryItem[];
  lookups: MastersLookups;
  currency?: string;
  canManage: boolean;
  canViewFinancial: boolean;
}

export interface CustomFieldDef {
  id: string;
  scopeType: 'category' | 'sub_category';
  scopeId: string;
  scopeLabel?: string;
  key: string;
  label: string;
  fieldType: 'text' | 'number' | 'date' | 'dropdown' | 'boolean' | 'file';
  fieldTypeLabel: string;
  options: string[];
  isMandatory: boolean;
  showOnMobile: boolean;
  sortOrder: number;
  isActive: boolean;
  version: number;
}

export interface CategoryMasterItem {
  id: string;
  code: string;
  name: string;
  icon: string | null;
  colour: string | null;
  subCategoryCount: number;
  assetCount: number;
  defaultDepreciationMethod: 'none' | 'straight_line' | 'declining_balance';
  defaultUsefulLifeMonths: number | null;
  defaultSalvagePct: number | null;
  depreciationLabel: string;
  defaultGlAccountId: string | null;
  defaultGlLabel: string;
  defaultTagTypeId: string | null;
  defaultTagTypeName: string;
  defaultAuditFrequencyDays: number | null;
  auditLabel: string;
  isActive: boolean;
  version: number;
  customFields: CustomFieldDef[];
}

export interface SubCategoryMasterItem {
  id: string;
  categoryId: string;
  categoryName: string;
  code: string;
  name: string;
  assetCount: number;
  depreciationMethod: 'none' | 'straight_line' | 'declining_balance' | null;
  usefulLifeMonths: number | null;
  salvagePct: number | null;
  glAccountId: string | null;
  tagTypeId: string | null;
  auditFrequencyDays: number | null;
  auditMode: 'Override' | 'Inherit';
  inheritedAuditDays: number | null;
  inheritedTagName: string | null;
  inheritedDepLabel: string;
  extraFieldCount: number;
  customFields: CustomFieldDef[];
  isActive: boolean;
  version: number;
}

export interface ManufacturerMasterItem {
  id: string;
  name: string;
  country: string | null;
  website: string | null;
  supportEmail: string | null;
  supportPhone: string | null;
  supportPortal: string | null;
  modelCount: number;
  assetCount: number;
  isActive: boolean;
  version: number;
}

export interface ModelMasterItem {
  id: string;
  manufacturerId: string;
  manufacturerName: string;
  name: string;
  categoryId: string | null;
  categoryName: string;
  specsText: string | null;
  assetCount: number;
  isActive: boolean;
  version: number;
}

export interface VendorMasterItem {
  id: string;
  code: string;
  name: string;
  contactPerson: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  taxNumber: string | null;
  paymentTerms: string | null;
  isServiceProvider: boolean;
  notes: string | null;
  assetCount: number;
  isActive: boolean;
  version: number;
}

export interface GlAccountMasterItem {
  id: string;
  code: string;
  name: string;
  type: 'asset' | 'accumulated_depreciation' | 'depreciation_expense' | 'disposal';
  typeLabel: string;
  externalRef: string | null;
  categoriesLabel: string;
  assetCount: number;
  bookValue: number | null;
  isActive: boolean;
  version: number;
}

export interface CostCentreMasterItem {
  id: string;
  code: string;
  name: string;
  assetCount: number;
  isActive: boolean;
  version: number;
}

export interface EmployeeMasterItem {
  id: string;
  employeeCode: string;
  fullName: string;
  branchId: string | null;
  branchName: string;
  departmentLocationId: string | null;
  departmentName: string;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  badgeValue: string | null;
  leftOn: string | null;
  assetsHeld: number;
  statusLabel: 'Active' | 'Left company' | 'Inactive';
  isActive: boolean;
  version: number;
}

export interface LookupValueItem {
  id: string;
  listType: string;
  code: string;
  label: string;
  colour: string | null;
  sortOrder: number;
  isSystem: boolean;
  isActive: boolean;
  version: number;
}

export interface LookupListGroup {
  id: string;
  listType: string;
  name: string;
  usedIn: string;
  valueCount: number;
  valuesPreview: string;
  values: LookupValueItem[];
}

export interface TagTypeMasterItem {
  id: string;
  code: string;
  name: string;
  surface: 'on_metal' | 'label' | 'hard_tag' | 'cable_tie' | 'laundry' | 'high_temp' | 'other';
  surfaceLabel: string;
  widthMm: number;
  heightMm: number;
  sizeLabel: string;
  chip: string | null;
  epcBits: number;
  userMemoryBits: number | null;
  supportsLock: boolean;
  notes: string | null;
  templateLabel: string;
  assetCount: number;
  isActive: boolean;
  version: number;
}

export interface MasterImportPreviewResponse {
  fileName: string;
  totalRows: number;
  newCount: number;
  updateCount: number;
  errorCount: number;
  canCommit: boolean;
  previewRows: Array<{
    rowNumber: number;
    action: 'new' | 'update' | 'error';
    keyLabel: string;
    nameLabel: string;
    message: string;
  }>;
  errorCsvText: string;
}

export interface MasterImportCommitResponse {
  batchId: string;
  fileName: string;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  revertKey: string;
  revertExpiresAt: string;
  revertWindowMinutes: number;
}

export function formatBookValueCompact(val: number | null, currency = 'AED'): string {
  if (val === null || val === undefined || val === 0) return '—';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${currency} ${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}${currency} ${Math.round(abs).toLocaleString('en-US')}`;
  return `${sign}${currency} ${abs.toFixed(2)}`;
}

export function slugifyFieldKey(label: string): string {
  const clean = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  if (!clean) return 'custom_field';
  return /^[a-z]/.test(clean) ? clean : `f_${clean}`;
}
