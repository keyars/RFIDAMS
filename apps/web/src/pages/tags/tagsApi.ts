import { apiFetch } from '../../lib/apiClient';

export interface TagTemplateSummary {
  id: string;
  name: string;
  version: number;
  encodesEpc: boolean;
  isExample: boolean;
  dpi: number;
  widthDots: number;
  heightDots: number;
}

export interface TagTypeItem {
  id: string;
  code: string;
  name: string;
  surface: string;
  widthMm: number;
  heightMm: number;
  chip: string | null;
  epcBits: number;
  supportsLock: boolean;
  epcPrefixes?: string[];
  isActive: boolean;
  notes: string | null;
  currentTemplate: TagTemplateSummary | null;
  templateVersions: number;
  assetsTagged: number;
  batchesTotal: number;
  batchesOpen: number;
  defaultForCategories: string[];
}

export interface TagsLookups {
  tagTypes: TagTypeItem[];
  canPrint: boolean;
  canManageTemplates: boolean;
}

export interface TagSelection {
  branch?: string;
  ids?: string[];
  assetCodes?: string[];
  categoryId?: string;
  categoryIds?: string;
  departmentId?: string;
  manufacturerId?: string;
  vendorId?: string;
  tagState?: string;
  q?: string;
  includeTagged?: boolean;
}

export interface SelectionCounts {
  matching: number;
  alreadyTagged: number;
  alreadyPrinted: number;
  printable: number;
  branchCount: number;
  scopeLabel: string;
}

export interface PreviewLabel {
  n: number;
  assetId: string;
  assetCode: string;
  assetName: string;
  barcodeValue: string;
  qrValue: string;
  location: string;
  epc: string | null;
  zpl: string | null;
}

export interface PreviewResponse extends SelectionCounts {
  suggestedTagTypeId: string | null;
  template: (TagTemplateSummary & { id: string }) | null;
  labels: PreviewLabel[];
}

export type BatchStatus = 'queued' | 'generating' | 'ready' | 'applied' | 'voided' | 'failed';

export interface BatchListItem {
  id: string;
  code: string;
  scopeLabel: string;
  tagTypeName: string;
  templateVersion: number;
  labels: number;
  applied: number;
  voided: number;
  status: BatchStatus;
  createdAt: string;
  createdBy: string;
  fileCount: number;
  progressPct: number;
  taggingJobCode: string | null;
  reprintOf: string | null;
}

export interface BatchListResponse {
  items: BatchListItem[];
  total: number;
  page: number;
  pageSize: number;
  statusCounts: Record<string, number>;
}

export interface BatchDetail {
  id: string;
  code: string;
  status: BatchStatus;
  rawStatus: string;
  scopeLabel: string;
  branchName: string | null;
  tagTypeName: string;
  tagTypeCode: string;
  templateName: string;
  templateVersion: number;
  sortOrder: string;
  labelsPerFile: number;
  createdAt: string;
  createdBy: string;
  voidedReason: string | null;
  reprintOf: string | null;
  tiles: {
    labels: number;
    applied: number;
    notApplied: number;
    voided: number;
    lastDevice: string | null;
    lastMethod: string | null;
    lastBoundAt: string | null;
  };
  files: Array<{ index: number; labelRange: string; labelCount: number }>;
  job: {
    code: string;
    status: string;
    targetCount: number;
    doneCount: number;
    skippedCount: number;
    problemCount: number;
    dueDate: string | null;
    assignedTo: string | null;
    device: string | null;
  } | null;
  downloads: Array<{ who: string; when: string; ip: string | null; fileIndex: number; isReprint: boolean }>;
  canPrint: boolean;
}

export interface BatchItem {
  id: string;
  sequence: number;
  assetId: string;
  assetCode: string;
  assetName: string;
  location: string;
  epcPlanned: string | null;
  boundEpc: string | null;
  state: 'printed' | 'applied' | 'voided';
  appliedAt: string | null;
  voidReason: string | null;
}

export interface TaggingJobItem {
  id: string;
  code: string;
  method: string;
  scopeKind?: string | null;
  branchId?: string | null;
  branchName?: string | null;
  targetCount: number;
  doneCount: number;
  skippedCount: number;
  problemCount: number;
  dueDate: string | null;
  status: string;
  createdAt: string;
  finishedAt?: string | null;
  batchCode: string | null;
  scopeLabel: string;
  createdBy: string | null;
  assignedUserId?: string | null;
  assignedTo: string | null;
  assignedDeviceId?: string | null;
  assignedDeviceName?: string | null;
}

export interface TaggingJobAssetRow {
  assetId: string;
  sequence: number;
  assetCode: string;
  assetName: string;
  locationPath: string | null;
  state: 'pending' | 'done' | 'skipped' | 'problem';
  problemKind: string | null;
  reason: string | null;
  note: string | null;
  epc: string | null;
  plannedEpc: string | null;
  doneAt: string | null;
  doneByName: string | null;
  deviceName: string | null;
}

export interface TaggingJobDetailResponse {
  job: TaggingJobItem & { pendingCount: number; printBatchId: string | null };
  total: number;
  page: number;
  pageSize: number;
  items: TaggingJobAssetRow[];
  assignable: {
    users: Array<{ id: string; name: string; email: string }>;
    devices: Array<{ id: string; name: string }>;
  };
}

export interface ZplCheck {
  id: string;
  label: string;
  passed: boolean;
  detail?: string;
}

export interface TemplateVersionItem {
  id: string;
  name: string;
  version: number;
  isCurrent: boolean;
  isExample: boolean;
  encodesEpc: boolean;
  dpi: number;
  widthDots: number;
  heightDots: number;
  notes: string | null;
  createdAt: string;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  batchesUsing: number;
}

export interface TemplateGroup {
  tagType: { id: string; code: string; name: string; widthMm: number; heightMm: number; isActive: boolean };
  versions: TemplateVersionItem[];
}

export interface TemplateDetail {
  id: string;
  tagTypeId: string;
  tagTypeName: string;
  name: string;
  version: number;
  body: string;
  dpi: number;
  widthDots: number;
  heightDots: number;
  encodesEpc: boolean;
  isCurrent: boolean;
  isExample: boolean;
  validation: { valid: boolean; checks: ZplCheck[]; forbiddenFound: string[] };
  notes: string | null;
  createdAt: string;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
}

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export async function tagsJson<T>(url: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const res = await apiFetch(url, {
    method: init?.method ?? (init?.body !== undefined ? 'POST' : 'GET'),
    headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: init?.signal,
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(b.error || `Request failed (${res.status}).`, res.status);
  }
  return (await res.json()) as T;
}

export async function downloadFromApi(url: string, fallbackName: string, init?: { method?: string; body?: unknown }): Promise<string> {
  const res = await apiFetch(url, {
    method: init?.method ?? 'GET',
    headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(b.error || 'Download failed.', res.status);
  }
  const disp = res.headers.get('Content-Disposition') ?? '';
  const name = /filename="([^"]+)"/.exec(disp)?.[1] ?? fallbackName;
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 5000);
  return name;
}

/** Ask for a 5-minute single-use link, then download the .zpl file. */
export async function downloadBatchFile(code: string, fileIndex: number): Promise<string> {
  const link = await tagsJson<{ downloadUrl: string; fileName: string }>(
    `/api/tags/batches/${encodeURIComponent(code)}/download-link`,
    { body: { fileIndex } },
  );
  return downloadFromApi(link.downloadUrl, link.fileName);
}

export const BATCH_STATUS_LABEL: Record<string, string> = {
  queued: 'Queued',
  generating: 'Generating',
  ready: 'Ready',
  applied: 'Applied',
  voided: 'Voided',
  failed: 'Failed',
};

export const BATCH_STATUS_COLORS: Record<string, [string, string]> = {
  queued: ['#F1ECFE', '#5B21B6'],
  generating: ['#F1ECFE', '#5B21B6'],
  ready: ['#E7F6EC', '#126B34'],
  applied: ['#E6F3FB', '#035C8F'],
  voided: ['#EEF1F6', '#3B4A63'],
  failed: ['#FDECEC', '#9B1C1C'],
};

export const ITEM_STATE_COLORS: Record<string, [string, string]> = {
  applied: ['#E7F6EC', '#126B34'],
  printed: ['#F1ECFE', '#5B21B6'],
  voided: ['#EEF1F6', '#3B4A63'],
};

export const SURFACE_LABEL: Record<string, string> = {
  on_metal: 'Metal',
  label: 'Paper / plastic',
  hard_tag: 'Screw-mount',
  cable_tie: 'Cables, tools',
  laundry: 'Textiles',
  high_temp: 'Autoclave / high-temp',
  other: 'Other',
};

export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `Today ${time}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday ${time}`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
