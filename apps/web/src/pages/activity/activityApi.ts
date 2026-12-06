export { api } from '../missing/missingApi';
export { download } from '../operations/operationsApi';

export interface Actor { kind: 'user' | 'device' | 'api_key' | 'system'; id: string | null; name: string; role: string | null }
export interface ActivityRow {
  id: string; at: string; who: Actor; category: string; categoryLabel: string; module: string; moduleLabel: string; action: string; label: string; summary: string;
  branch: { id: string; name: string | null } | null; from: string | null; ip: string | null;
  record: { type: string; typeLabel: string; id: string | null; link: string | null } | null; hasChanges: boolean;
}
export interface ActivityList { items: ActivityRow[]; nextCursor: string | null; counts?: { all: number; sec: number; data: number }; retentionMonths?: number }
export interface ActivityDetail extends ActivityRow {
  changes: Array<{ field: string; before: string; after: string }>; requestId: string | null; hash: string; prevHash: string; occurredAtIso: string;
  integrity: { position: number; hashStart: string; lastCheck: { at: string; ok: boolean; covered: boolean } | null };
}
export interface ActivityFilterOptions { users: Array<{ id: string; name: string }>; branches: Array<{ id: string; name: string }>; modules: Array<{ key: string; label: string }> }
export interface Integrity {
  state: 'green' | 'amber' | 'red' | 'never'; lastCheckedAt: string | null; problem: { kind: string; event: string | null } | null; scope: 'company' | 'branches'; canCheck: boolean;
  checks: Array<{ id: string; at: string; fromSeq: string; toSeq: string; ok: boolean; problem: string | null; kind: string; durationMs: number | null }>;
}
export interface ExportItem { id: string; format: string; status: string; rows: number | null; at: string; expiresAt: string; error: string | null; includeChanges: boolean; includeIps: boolean }

export const PERIODS: Array<[string, string]> = [['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['12m', 'Last 12 months'], ['all', 'All time']];

const pad = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "06 Dec 2026, 14:05:37" in the person's own time zone. */
export function fullTime(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
export const eventId = (id: string) => `EV-${id}`;
