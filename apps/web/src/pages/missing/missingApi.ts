import { apiFetch } from '../../lib/apiClient';

export interface MissingSummary {
  currency: string;
  tabs: { workbench: number; watchlists: number; recovered: number; writeOffs: number };
  kpis: { missingNow: number; branches: number; bookValue: number | null; oldest: { label: string; count: number }; recoveredThisMonth: number; recoveredThroughWatchlists: number };
  ages: Array<{ key: string; label: string; count: number }>;
  byBranch: Array<{ id: string; name: string; count: number; value: number | null }>;
  hits: Array<{ id: string; assetId: string; assetCode: string; name: string; seenAt: string; source: string; recovered: boolean; device: string | null; location: string | null; watchlist: string }>;
  refreshSeconds: number;
}

export interface MissingOptions {
  currency: string;
  missingReasons: Array<{ code: string; label: string }>;
  writeOffReasons: Array<{ code: string; label: string }>;
  branches: Array<{ id: string; name: string; devices: number }>;
  allDevices: number;
  scopeAll: boolean;
  categories: Array<{ id: string; name: string }>;
  subCategories: Array<{ id: string; name: string; categoryId: string }>;
  manufacturers: Array<{ id: string; name: string }>;
  customFields: Array<{ key: string; label: string; type: string }>;
  locations: Array<{ id: string; name: string; branchId: string; depth: number }>;
  users: Array<{ id: string; name: string; role: string }>;
  assignees: Array<{ id: string; name: string }>;
  roles: Array<{ id: string; name: string }>;
  chain: Array<{ step: number; roleId: string; roleName: string }>;
  settings: { ageBucketDays: number[]; writeoffSuggestAfterDays: number; defaultWatchDays: number; hitDedupeMinutes: number; liveRefreshSeconds: number };
  permissions: { manage: boolean; requestWriteOff: boolean; approveWriteOff: boolean; rules: boolean; viewValue: boolean };
}

export interface MissingCase {
  id: string;
  assetId: string;
  assetCode: string;
  name: string;
  category: string;
  branchId: string;
  branchName: string;
  lastSeenAt: string | null;
  missingSince: string;
  lastSeenPath: string | null;
  days: number;
  bookValue: number | null;
  status: 'write_off_requested' | 'reaudit_planned' | 'on_watchlist' | 'investigating';
  statusLabel: string;
  reasonCode: string | null;
}

export interface Watchlist {
  id: string;
  name: string;
  mode: 'assets' | 'filter';
  rule: string;
  assets: number;
  handhelds: number;
  found: number;
  status: 'Active' | 'Expired' | 'Stopped';
  createdAt: string;
  stopAfter: string | null;
  canEdit: boolean;
  filter: WatchFilter | null;
  assetIds: string[];
  pushBranchIds: string[];
  alertUserIds: string[];
  alertBranchManager: boolean;
}

export interface WatchFilter {
  branchIds?: string[];
  locationIds?: string[];
  categoryIds?: string[];
  subCategoryIds?: string[];
  manufacturerIds?: string[];
  minBookValue?: number | null;
  maxBookValue?: number | null;
  minDaysMissing?: number | null;
  custom?: Record<string, string | number | boolean>;
}

export interface RecoveredItem {
  id: string;
  assetId: string;
  assetCode: string;
  name: string;
  foundAt: string | null;
  method: string;
  how: string;
  daysMissing: number;
  recoveredAt: string;
  device: string | null;
  by: string | null;
  note: string | null;
}

export interface WriteOff {
  id: string;
  code: string;
  status: 'pending_approval' | 'completed' | 'rejected' | 'cancelled';
  statusLabel: string;
  requestedBy: string;
  requesterRole: string;
  branchName: string | null;
  createdAt: string;
  assetCount: number;
  assets: Array<{ assetId: string; assetCode: string; name: string }>;
  bookValue: number | null;
  currency: string | null;
  reason: string;
  note: string | null;
  steps: Array<{ step: number; roleName: string; decision: string; approver: string | null; comment: string | null; decidedAt: string | null }>;
  canDecide: boolean;
  blockedReason: string | null;
  canCancel: boolean;
}

export interface WriteOffPreview {
  items: Array<{ caseId: string; assetCode: string; name: string; days: number; value: number; requested: boolean }>;
  groups: Array<{ branchName: string; assets: number; value: number; chain: string[] }>;
  warnings: string[];
  alreadyRequested: string[];
  total: number;
}

export async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await apiFetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  return data as T;
}

export async function downloadMissingCsv(tab: string, params: Record<string, string>) {
  const qs = new URLSearchParams({ tab, ...params });
  const res = await apiFetch(`/api/missing/export?${qs}`);
  if (!res.ok) throw new Error('Export failed.');
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `missing-${tab}.csv`;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export const num = (n: number) => n.toLocaleString('en-US');
export const money = (currency: string, v: number | null, decimals = 0) =>
  v === null ? '—' : `${currency} ${v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
export const moneyCompact = (currency: string, v: number | null) =>
  v === null ? 'Restricted' : `${currency} ${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(v)}`;
export const dateLabel = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Never');

export function whenLabel(iso: string): string {
  const d = new Date(iso);
  const mins = Math.floor((Date.now() - d.getTime()) / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return 'Yesterday';
  return dateLabel(iso);
}
