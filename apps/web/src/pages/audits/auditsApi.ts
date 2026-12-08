import { apiFetch } from '../../lib/apiClient';

export type TaskStatus = 'not_started' | 'in_progress' | 'on_hold' | 'to_review' | 'approved' | 're_audit' | 'cancelled';

export interface AuditsLookups {
  locations: Array<{ id: string; parentId: string | null; name: string; type: string; depth: number; branchId: string; branchName: string; assets: number }>;
  categories: Array<{ id: string; name: string }>;
  auditors: Array<{ id: string; name: string; role: string }>;
  devices: Array<{ id: string; name: string; branchId: string }>;
  teams: string[];
  watchlists: Array<{ id: string; name: string }>;
  plans: Array<{ id: string; name: string; type: string }>;
  permissions: { plan: boolean; approve: boolean; financial: boolean };
}

export interface AuditSummary {
  today: string;
  kpis: {
    dueToday: number;
    dueBranches: number;
    inProgress: number;
    completedToday?: number;
    liveSessions: number;
    toReview: number;
    onHold: number;
    overdue: number;
    oldestOverdueDays: number;
    coveragePct: number;
    coverageAudited: number;
    coverageTotal: number;
  };
  activePlans: Array<{ id: string; code: string; name: string; type: string; typeLabel: string; rule: string; scope: string; progressPct: number; done: number; total: number; nextDue: string | null }>;
  next7: Array<{ day: string; n: number }>;
}

export interface AuditTaskItem {
  id: string;
  locationId: string;
  locationName: string;
  locationLabel: string;
  branchName: string;
  planId: string | null;
  planName: string;
  dueDate: string;
  status: TaskStatus;
  overdue: boolean;
  expected: number;
  progressPct: number;
  assignedUserId: string | null;
  assignedTeam: string | null;
  assignedDeviceId: string | null;
  assignedLabel: string;
  sessionId: string | null;
  sessionCode: string | null;
  sessionStatus: string | null;
  pendingDecisions: number;
  found: number | null;
  missing: number | null;
  isReAudit: boolean;
}

export interface TasksResponse {
  today: string;
  total: number;
  page: number;
  pageSize: number;
  items: AuditTaskItem[];
}

export interface AuditSessionListItem {
  id: string;
  code: string;
  status: string;
  isDirect: boolean;
  planName: string;
  locationId: string;
  locationName: string;
  locationLabel: string;
  branchName: string;
  expected: number;
  found: number;
  foundFromLost: number;
  missing: number;
  misplaced: number;
  unknown: number;
  countedBy: string;
  completedAt: string | null;
}

export interface AuditSessionsResponse {
  total: number;
  page: number;
  pageSize: number;
  items: AuditSessionListItem[];
}

export interface TaskDetail {
  id: string;
  taskCode: string;
  note: string | null;
  files: Array<{ fileId: string; name: string; mime: string; size: number; caption: string | null }>;
  locationId: string;
  locationLabel: string;
  branchName: string;
  planId: string | null;
  planName: string | null;
  dueDate: string;
  status: TaskStatus;
  overdue: boolean;
  expected: number;
  progressPct: number;
  assignedUserId: string | null;
  assignedLabel: string | null;
  assignedTeam: string | null;
  assignedDeviceId: string | null;
  deviceName: string | null;
  cancelReason: string | null;
  reAuditOfTaskId: string | null;
  timeline: Array<{ label: string; at: string }>;
  sessions: Array<{ id: string; code: string; status: string; startedAt: string; finishedAt: string | null; found: number; missing: number; pending: number; countedBy: string }>;
}

export interface PlanListItem {
  id: string;
  code: string;
  name: string;
  type: string;
  typeLabel: string;
  status: 'active' | 'paused' | 'ended';
  scope: string;
  categories: string;
  rule: string;
  assignedTo: string;
  startsOn: string;
  endsOn: string | null;
  requiresApproval: boolean;
  tolerancePct: number | null;
  progressPct: number;
  done: number;
  total: number;
  openTasks: number;
  nextDue: string | null;
}

export interface PlanInput {
  name: string;
  type: 'cycle_count' | 'scheduled' | 'full' | 'spot';
  locationIds: string[];
  categoryIds: string[];
  coverEveryDays: number | null;
  weighting: 'none' | 'value' | 'category_risk';
  workingDays: number[];
  splitLargeLocations: boolean;
  splitThreshold: number | null;
  requiresApproval: boolean;
  tolerancePct: number | null;
  freezeMoves: boolean;
  assigneeUserId: string | null;
  assigneeTeam: string | null;
  deviceId: string | null;
  startsOn: string;
  endsOn: string | null;
}

export interface PlanPreview {
  targets: number;
  assets: number;
  tasksInHorizon: number;
  perWorkingDay: number;
  sample: Array<{ location: string; assets: number }>;
}

export interface CalendarResponse {
  month: string;
  today: string;
  days: Array<{ day: string; total: number; done: number; review: number; active: number; planned: number; overdue: number }>;
}

export interface ReviewItem {
  id: string;
  code: string;
  status: string;
  locationLabel: string;
  branchName: string;
  planName: string | null;
  expected: number;
  found: number;
  foundFromLost: number;
  missing: number;
  misplaced: number;
  unknown: number;
  pendingDecisions: number;
  missingPct: number;
  tolerancePct: number;
  overTolerance: boolean;
  missingValue: number | null;
  submittedAt: string | null;
  countedBy: string;
  countedByMe: boolean;
}

export interface BoardResponse {
  plans: Array<{ id: string; name: string; code: string; status: string; startsOn: string }>;
  plan: { id: string; name: string; code: string; status: string; startsOn: string } | null;
  branches: Array<{
    branchId: string;
    branchName: string;
    locationsDone: number;
    locationsTotal: number;
    toReview: number;
    inProgress: number;
    onHold: number;
    notStarted: number;
    expected: number;
    found: number;
    missing: number;
    missingValue: number | null;
    progressPct: number;
  }>;
  totals: { locationsDone: number; locationsTotal: number; expected: number; found: number; missing: number; missingValue: number | null; toReview: number; inProgress: number; onHold: number } | null;
}

export interface SessionDetail {
  id: string;
  code: string;
  status: string;
  locationId: string;
  locationName: string;
  locationLabel: string;
  branchName: string;
  taskId: string | null;
  planName: string | null;
  tolerancePct: number;
  missingPct: number;
  overTolerance: boolean;
  foundPct: number;
  counts: { expected: number; found: number; missing: number; misplaced: number; unknown: number; foundFromLost: number };
  missingValue: number | null;
  pendingDecisions: number;
  decisionCounts: Record<string, number>;
  previous: { code: string; missing: number; found: number; expected: number; finishedAt: string | null } | null;
  session: {
    countedBy: string;
    handheld: string;
    startedAt: string;
    finishedAt: string | null;
    submittedAt: string | null;
    durationSeconds: number | null;
    tagsRead: number;
    totalReads: number;
    powerDbm: number | null;
    readMode: string;
    locationChosenBy: string;
    reportGeneratedAt: string | null;
    reportConfirmedAt: string | null;
    reportConfirmedBy: string | null;
    counterNote: string | null;
    hasSignature: boolean;
  };
  review: { reviewer: string | null; reviewedAt: string | null; comment: string | null };
  activity?: Array<{
    id: string;
    kind: string;
    badge: string;
    summary: string;
    actor: string | null;
    at: string | null;
    assetId?: string | null;
    assetCode?: string | null;
  }>;
  canReview: boolean;
  reviewBlockedReason: string | null;
}

export interface ResultItem {
  id: string;
  assetId: string | null;
  assetCode: string | null;
  assetName: string | null;
  category: string | null;
  custodian: string | null;
  lastSeenAt: string | null;
  lastSeenLocation: string | null;
  homeLocation: string | null;
  value: number | null;
  epc: string | null;
  actionTaken: string;
  reviewDecision: string | null;
  watchlistName: string | null;
  linkedAssetCode: string | null;
  actionLocation: string | null;
  readCount: number | null;
  rssi: number | null;
  seenAt: string | null;
  assetStatus: string | null;
}

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export async function auditsJson<T>(url: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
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

export async function downloadAuditResult(sessionId: string, format: 'csv' | 'pdf' = 'csv'): Promise<string> {
  const res = await apiFetch(`/api/audits/sessions/${sessionId}/export?format=${format}`);
  if (!res.ok) throw new ApiError('Export failed.', res.status);
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? `audit-result.${format}`;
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

export const STATUS_LABEL: Record<string, string> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  on_hold: 'On hold',
  to_review: 'To review',
  approved: 'Approved',
  re_audit: 'Re-audit',
  cancelled: 'Cancelled',
  overdue: 'Overdue',
  scanning: 'Scanning',
  paused: 'Paused',
  finished: 'Finished',
  submitted: 'Waiting for approval',
  rejected: 'Rejected',
  abandoned: 'Abandoned',
};

export const STATUS_COLORS: Record<string, [string, string]> = {
  not_started: ['#EEF1F6', '#3B4A63'],
  in_progress: ['#E7F6EC', '#126B34'],
  scanning: ['#E7F6EC', '#126B34'],
  on_hold: ['#FFF4E0', '#8A4B00'],
  to_review: ['#E6F3FB', '#035C8F'],
  submitted: ['#E6F3FB', '#035C8F'],
  approved: ['#DCFCE7', '#14532D'],
  re_audit: ['#FDECEC', '#9B1C1C'],
  rejected: ['#FDECEC', '#9B1C1C'],
  cancelled: ['#EEF1F6', '#6B7A95'],
  abandoned: ['#EEF1F6', '#6B7A95'],
  overdue: ['#FDECEC', '#A61B1B'],
};

export const PLAN_TYPE_COLORS: Record<string, [string, string]> = {
  cycle_count: ['#E7F6EC', '#126B34'],
  scheduled: ['#E6F3FB', '#035C8F'],
  full: ['#F1ECFE', '#5B21B6'],
  spot: ['#FFF4E0', '#8A4B00'],
};

export const DOW_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function fmtDay(iso: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', opts);
}

export function fmtWhen(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `Today ${time}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday ${time}`;
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${time}`;
}

export function fmtAed(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  if (n >= 1_000_000) return `AED ${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `AED ${(n / 1_000).toFixed(1)}K`;
  return `AED ${Math.round(n).toLocaleString('en-US')}`;
}
