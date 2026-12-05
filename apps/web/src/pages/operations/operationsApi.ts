import { apiFetch } from '../../lib/apiClient';

export { api } from '../missing/missingApi';

export interface OpsSummary {
  counts: { transfers: number; checkouts: number; maintenance: number; disposals: number };
  liveRefreshSeconds: number;
}

export interface OpsOptions {
  companyWide: boolean;
  branches: Array<{ id: string; name: string; inScope: boolean }>;
  locations: Array<{ id: string; branchId: string; label: string }>;
  transferReasons: Array<{ code: string; label: string }>;
  disposalReasons: Array<{ code: string; label: string }>;
  maintenanceTypes: Array<{ code: string; label: string }>;
  transferChain: string[];
}

export interface PickAsset {
  id: string;
  code: string;
  name: string;
  location: string;
  unavailable: string | null;
}

export interface TransferListRow {
  id: string;
  code: string;
  from: string;
  to: string;
  reason: string | null;
  assets: number;
  discrepancies: number;
  status: string;
  statusLabel: string;
  requestedAt: string;
  requestedBy: string;
  requestedRole: string;
}

export interface TransferList {
  rows: TransferListRow[];
  total: number;
  page: number;
  pageSize: number;
  kpis: { waiting: number; oldestDays: number | null; inTransit: number; assetsOnRoad: number; late: number; discrepancies: number; received: number; receivedAssets: number };
}

export interface TransferItem {
  id: string;
  assetId: string;
  code: string;
  name: string;
  dispatched: boolean;
  dispatchedAt: string | null;
  received: boolean;
  receivedAt: string | null;
  result: string | null;
  resultLabel: string;
  resolution: string | null;
  resolutionNote: string | null;
  resolvedBy: string | null;
  needsResolution: boolean;
}

export interface TransferDetail {
  id: string;
  code: string;
  from: string;
  to: string;
  toLocation: string | null;
  status: string;
  statusLabel: string;
  selectionMode: 'register' | 'on_handheld';
  assetCount: number;
  reason: string | null;
  notes: string | null;
  neededBy: string | null;
  carrierNote: string | null;
  closedReason: string | null;
  requestedAt: string;
  requestedBy: string;
  requestedRole: string;
  approvedAt: string | null;
  approvedBy: string | null;
  dispatchedAt: string | null;
  dispatchDevice: string | null;
  receivedAt: string | null;
  receiveDevice: string | null;
  overdue: boolean;
  dispatchedCount: number;
  receivedCount: number;
  notReceivedCount: number;
  unresolvedCount: number;
  items: TransferItem[];
  can: { decide: boolean; decideBlocked: string | null; cancel: boolean; resolve: boolean };
}

/** Downloads a file from an authenticated route, using the server's file name. */
export async function download(url: string, fallbackName: string) {
  const res = await apiFetch(url);
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Download failed.');
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  URL.revokeObjectURL(href);
}

export const num = (n: number) => n.toLocaleString('en-US');
export const shortDate = (iso: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
};
export const plural = (n: number, word: string) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;

export interface CheckoutRow {
  id: string;
  code: string;
  assetId: string;
  assetCode: string;
  assetName: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string | null;
  checkedOutAt: string;
  checkedOutBy: string;
  signed: boolean;
  dueAt: string | null;
  statusLabel: string;
  remindedAt: string | null;
}

export interface CheckoutList {
  rows: CheckoutRow[];
  total: number;
  page: number;
  pageSize: number;
  kpis: { checkedOut: number; employees: number; overdue: number; oldestDays: number | null; dueSoon: number; remindersSent: number; leavingThisMonth: number };
  clearanceTotal: number;
  clearance: Array<{ employeeId: string; code: string; name: string; jobTitle: string | null; leftOn: string; held: number }>;
}

export interface ClearanceItem {
  assetId: string;
  assetCode: string;
  name: string;
  checkoutId: string | null;
  how: 'checked_out' | 'custodian' | 'missing' | 'returned';
  since: string | null;
}

export interface Clearance {
  employee: { id: string; code: string; name: string; jobTitle: string | null; branch: string | null; leftOn: string | null };
  items: ClearanceItem[];
  held: number;
  remindedAt: string | null;
  clearedAt: string | null;
  clearedBy: string | null;
  can: { manage: boolean; signOff: boolean };
}

export async function uploadFile(file: File): Promise<{ id: string; name: string }> {
  if (file.size > 10 * 1024 * 1024) throw new Error('Files can be at most 10 MB.');
  const form = new FormData();
  form.append('file', file);
  const res = await apiFetch('/api/files', { method: 'POST', body: form });
  const data = (await res.json().catch(() => ({}))) as { id: string; name: string; error?: string };
  if (!res.ok) throw new Error(data.error ?? 'Upload failed.');
  return data;
}

export interface MaintenanceRow {
  assetId: string;
  assetCode: string;
  assetName: string;
  scheduleId: string | null;
  visitId: string | null;
  schedule: string;
  due: string | null;
  doneBy: string;
  statusLabel: string;
}

export interface Contract {
  id: string;
  vendorId: string;
  vendor: string;
  name: string;
  startsOn: string | null;
  endsOn: string;
  note: string | null;
  value: number | null;
  currency: string | null;
  expiringSoon: boolean;
}

export interface MaintenanceList {
  rows: MaintenanceRow[];
  total: number;
  page: number;
  pageSize: number;
  kpis: { dueSoon: number; underContract: number; overdue: number; oldestDays: number | null; away: number; cost: number | null; currency: string | null };
  contracts: Contract[];
}

export interface MaintenanceOptions {
  vendors: Array<{ id: string; name: string; contract: boolean }>;
  targets: Array<{ type: 'category' | 'sub_category'; id: string; name: string; assets: number }>;
  conditions: Array<{ code: string; label: string }>;
  kinds: Array<{ code: string; label: string }>;
}

export interface AssetMaintenance {
  asset: { id: string; code: string; name: string; status: string; unavailable: string | null };
  schedules: Array<{ id: string; kind: string; label: string; everyMonths: number; vendorId: string | null; vendor: string | null; certificateRequired: boolean; remindDaysBefore: number | null; nextDue: string; editable: boolean; targetType: 'category' | 'sub_category' | 'asset' }>;
  visit: { id: string; kind: string; sentOn: string | null; vendorId: string | null; vendor: string | null; scheduleId: string | null } | null;
  history: Array<{ id: string; kind: string; performedOn: string; vendor: string | null; what: string | null; report: string | null; certificate: string | null; cost: number | null; currency: string | null }>;
  canManage: boolean;
}

export const isoToday = () => new Date().toISOString().slice(0, 10);
export const money = (currency: string | null, v: number | null) =>
  v === null ? '—' : `${currency ?? ''} ${v >= 1_000_000 ? `${(v / 1_000_000).toFixed(2)}M` : v.toLocaleString('en-US', { maximumFractionDigits: 0 })}`.trim();

export interface DisposalRow {
  id: string;
  code: string;
  branch: string;
  requestedAt: string;
  requestedBy: string;
  requestedRole: string;
  assetCount: number;
  assets: string;
  methodLabel: string;
  bookValue: number | null;
  currency: string | null;
  status: string;
  statusLabel: string;
}

export interface DisposalList {
  rows: DisposalRow[];
  total: number;
  page: number;
  pageSize: number;
  kpis: {
    waiting: number; waitingValue: number | null; toCollect: number; nextPickup: string | null; nextPickupMethod: string | null;
    disposedThisYear: number; recovered: number | null; rejectedThisYear: number; currency: string;
  };
  chain: string[];
  can: { request: boolean };
}

export interface DisposalDetail {
  id: string;
  code: string;
  branch: string;
  method: string;
  methodLabel: string;
  status: string;
  statusLabel: string;
  reason: string | null;
  note: string | null;
  requestedAt: string;
  requestedBy: string;
  requestedRole: string;
  completedAt: string | null;
  collectionDate: string | null;
  collectedBy: string | null;
  closedReason: string | null;
  bookValue: number | null;
  saleValue: number | null;
  currency: string | null;
  assets: Array<{ id: string; code: string; name: string; location: string; bookValue: number | null }>;
  steps: Array<{ step: number; role: string; decision: string; by: string | null; comment: string | null; decidedAt: string | null }>;
  files: Array<{ id: string; name: string }>;
  can: { decide: boolean; decideBlocked: string | null; cancel: boolean; complete: boolean };
}
