/**
 * The order of a branch download (MOBILE_APP.md 7.2 and the M3 plan section 4.1).
 * `gate: true` steps are small and finish before the dashboard opens; assets continue in the background.
 */
export type Step =
  | { id: string; label: string; gate: true; kind: 'settings' }
  | { id: string; label: string; gate: true; kind: 'cursor'; stream: 'categories' | 'sub-categories' | 'lookup-values' | 'tag-types' | 'employees' | 'locations' | 'missing' }
  | { id: string; label: string; gate: true; kind: 'replace'; path: string; keys: Array<'auditTasks' | 'taggingJobs' | 'transfers' | 'checkouts' | 'watchlists' | 'hits' | 'rows'> }
  | { id: string; label: string; gate: true; kind: 'summary' }
  | { id: string; label: string; gate: false; kind: 'cursor'; stream: 'assets' | 'asset-tags' };

export const STEPS: Step[] = [
  { id: 'settings', label: 'Settings', gate: true, kind: 'settings' },
  { id: 'categories', label: 'Categories', gate: true, kind: 'cursor', stream: 'categories' },
  { id: 'sub-categories', label: 'Sub-categories', gate: true, kind: 'cursor', stream: 'sub-categories' },
  { id: 'lookup-values', label: 'Lists', gate: true, kind: 'cursor', stream: 'lookup-values' },
  { id: 'tag-types', label: 'Tag types', gate: true, kind: 'cursor', stream: 'tag-types' },
  { id: 'employees', label: 'People', gate: true, kind: 'cursor', stream: 'employees' },
  { id: 'locations', label: 'Locations', gate: true, kind: 'cursor', stream: 'locations' },
  { id: 'tasks', label: 'Your tasks', gate: true, kind: 'replace', path: 'sync/tasks', keys: ['auditTasks', 'taggingJobs', 'transfers', 'checkouts'] },
  { id: 'watchlists', label: 'Watchlist', gate: true, kind: 'replace', path: 'sync/watchlists', keys: ['watchlists', 'hits'] },
  { id: 'missing', label: 'Missing assets', gate: true, kind: 'cursor', stream: 'missing' },
  { id: 'notifications', label: 'Notifications', gate: true, kind: 'replace', path: 'sync/notifications', keys: ['rows'] },
  { id: 'summary', label: 'Dashboard numbers', gate: true, kind: 'summary' },
  { id: 'assets', label: 'Assets', gate: false, kind: 'cursor', stream: 'assets' },
  { id: 'asset-tags', label: 'Tags', gate: false, kind: 'cursor', stream: 'asset-tags' },
];
