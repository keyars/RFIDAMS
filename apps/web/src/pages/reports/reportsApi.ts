import { apiFetch } from '../../lib/apiClient';
import { api } from '../missing/missingApi';

export { api };

export type ColumnType = 'text' | 'int' | 'num' | 'pct' | 'money' | 'date' | 'datetime' | 'status';
export interface Column {
  key: string;
  label: string;
  type?: ColumnType;
  sortable?: boolean;
  link?: { to: string; id: string };
}
export type Row = Record<string, unknown>;
export interface Option {
  value: string;
  label: string;
}
export interface CatalogueReport {
  key: string;
  title: string;
  viewType: 'graph' | 'list' | 'detail';
  description: string | null;
}
export interface Catalogue {
  canExport: boolean;
  canSchedule: boolean;
  groups: Array<{ key: string; name: string; reports: CatalogueReport[] }>;
}
export interface FilterDef {
  key: string;
  label: string;
  type: 'select' | 'subject';
  options: Option[];
  optional: boolean;
  default: string;
}
export interface Definition {
  key: string;
  title: string;
  description: string | null;
  viewType: 'graph' | 'list' | 'detail';
  currency: string;
  canExport: boolean;
  canSchedule: boolean;
  canExportRows: boolean;
  hasRows: boolean;
  branches: Option[];
  filters: FilterDef[];
  period: { default: string; options: Option[] } | null;
  compare: { default: string; options: Option[] } | null;
  subject: { label: string } | null;
  columns: Column[] | null;
  listTitle: string | null;
}
export interface Kpi {
  label: string;
  value: number | string | null;
  type?: ColumnType;
  sub?: string;
  tone?: 'danger' | 'warning' | 'success';
}
export interface ChartData {
  type: 'bar' | 'stacked' | 'hbar' | 'line' | 'donut';
  title: string;
  unit: 'pct' | 'int' | 'money';
  x: string;
  series: Array<{ key: string; label: string }>;
  data: Row[];
}
export interface TableData {
  title: string;
  columns: Column[];
  rows: Row[];
  total?: Row;
  truncated?: number;
}
export interface Summary {
  kpis?: Kpi[];
  charts?: ChartData[];
  tables?: TableData[];
  notes?: string[];
  total: number | null;
  asOf: string;
  periodLabel: string | null;
}
export interface RowsPage {
  rows: Row[];
  next: string | null;
  sort: string;
  dir: 'asc' | 'desc';
}
export interface Detail {
  title: string;
  subtitle?: string;
  facts: Array<{ label: string; value: unknown; type?: ColumnType }>;
  sections: TableData[];
}
export interface PrintDoc {
  title: string;
  company: string;
  currency: string;
  about: string[];
  generatedBy: string;
  generatedAt: string;
  kpis: Kpi[];
  notes: string[];
  charts: ChartData[];
  tables: TableData[];
  list?: { title: string; columns: Column[]; rows: Row[]; more: boolean };
}
export interface ExportRow {
  id: string;
  title: string;
  reportKey: string;
  format: 'csv' | 'xlsx' | 'pdf';
  rows: number | null;
  progress: number;
  error: string | null;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'expired';
  createdAt: string;
  expiresAt: string;
  size: number | null;
  scheduled: boolean;
}
export interface SavedReport {
  id: string;
  reportKey: string;
  reportTitle: string;
  name: string;
  filters: Record<string, string>;
  mine: boolean;
  owner: string;
  sharedRoleIds: string[];
  frequency: 'daily' | 'weekly' | 'monthly' | 'quarterly' | null;
  time: string | null;
  dayOfWeek: number | null;
  format: 'csv' | 'xlsx' | 'pdf' | null;
  period: string | null;
  paused: boolean | null;
  userIds: string[] | null;
  roleIds: string[] | null;
  sentTo: string | null;
  lastSentAt: string | null;
  nextRunAt: string | null;
  lastError: string | null;
}

export const FORMAT_LABEL = { xlsx: 'Excel', pdf: 'PDF', csv: 'CSV' } as const;

export function formatCell(value: unknown, type: ColumnType | undefined, currency: string): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value !== 'number') return String(value);
  if (type === 'money') return `${currency} ${value.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 })}`;
  if (type === 'pct') return `${value.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** Asks for a single-use link and returns the downloaded Blob + filename. */
export async function fetchExportBlob(id: string): Promise<{ blob: Blob; filename: string }> {
  const { url } = await api<{ url: string }>(`/api/reports/exports/${id}/link`, 'POST', {});
  const res = await apiFetch(url);
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Download failed.');
  const filename = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'report.pdf';
  return { blob: await res.blob(), filename };
}

/** Asks for a single-use link and hands it to the browser's downloader. */
export async function downloadExport(id: string) {
  const { blob, filename } = await fetchExportBlob(id);
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export const listExports = () => api<{ exports: ExportRow[] }>('/api/reports/exports').then((r) => r.exports);
