import { apiFetch } from './apiClient';

export interface SearchItem { id: string; type: string; title: string; subtitle: string; badge: string | null; url: string; rank: number }
export interface SearchGroup { key: string; label: string; total: number; capped: boolean; items: SearchItem[] }
export interface SearchResult {
  query: string;
  normalised: string;
  interpreted: { kind: 'asset' | 'location'; code: string; from: 'link' | 'scan' } | null;
  wrongCompany: boolean;
  exact: SearchItem | null;
  groups: SearchGroup[];
  otherBranches: Record<string, number> | null;
}
export interface SearchPage { type: string; label: string; page: number; pageSize: number; total: number; capped: boolean; items: SearchItem[] }
export interface RecentItem { type: string; id: string; title: string; url: string }
export interface Recent { searches: Array<{ query: string }>; items: RecentItem[] }

async function read<T>(res: Response): Promise<T> {
  if (res.status === 429) throw new Error('Too many searches. Wait a second.');
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
    throw new Error(body?.message ?? body?.error ?? 'Search is not available right now.');
  }
  return (await res.json()) as T;
}

export async function runSearch(q: string, branch: string, opts: { limit?: number; groups?: string; signal?: AbortSignal } = {}): Promise<SearchResult> {
  const p = new URLSearchParams({ q });
  if (branch) p.set('branch', branch);
  if (opts.limit) p.set('limit', String(opts.limit));
  if (opts.groups) p.set('groups', opts.groups);
  return read<SearchResult>(await apiFetch(`/api/search?${p}`, { signal: opts.signal }));
}

export async function runSearchPage(q: string, type: string, branch: string, page: number, signal?: AbortSignal): Promise<SearchPage> {
  const p = new URLSearchParams({ q, type, page: String(page) });
  if (branch) p.set('branch', branch);
  return read<SearchPage>(await apiFetch(`/api/search/page?${p}`, { signal }));
}

export async function getRecent(): Promise<Recent> {
  return read<Recent>(await apiFetch('/api/search/recent'));
}

/** Remembering is a courtesy: it never blocks or fails the thing the person was doing */
export function rememberSearch(query: string): void {
  void apiFetch('/api/search/recent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) }).catch(() => {});
}
export function rememberItem(item: { type: string; id: string; title: string; url: string }): void {
  void apiFetch('/api/search/recent', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: item.type, id: item.id, label: item.title, url: item.url }),
  }).catch(() => {});
}
export async function clearRecent(): Promise<void> {
  await apiFetch('/api/search/recent', { method: 'DELETE' });
}

/** Splits text so the words that were typed can be marked (odd pieces are the matches) */
export function highlightParts(text: string, query: string): Array<{ t: string; hit: boolean }> {
  const words = query.trim().split(/\s+/).filter((w) => w.length > 0).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return [{ t: text, hit: false }];
  return text.split(new RegExp(`(${words.join('|')})`, 'i')).map((t, i) => ({ t, hit: i % 2 === 1 })).filter((x) => x.t !== '');
}
