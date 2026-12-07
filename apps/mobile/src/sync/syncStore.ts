import { create } from 'zustand';

/** What the company settings say, as sent by the server (never typed in the app). */
export type SyncSettings = {
  company: { name: string; currency: string; timeZone: string; dateFormat: string; fiscalYearStartMonth: number; language: string };
  rules: { defaultCheckoutDays?: number; pinLength: number; offlineLimitHours: number; badgeSignIn: boolean; auditDefaultFrequencyDays: number; auditAutoCompleteIdleSeconds: number; misplacedAction: string; missingAgeBandsDays: number[]; syncIntervalMinutes: number };
  branch: { id: string; code: string; name: string } | null;
  today: string;
  canSeeMoney: boolean;
  permissions: string[];
  issueTypes: Array<{ code: string; label: string }>;
  maxIssuePhotos: number;
  maxIssueNote: number;
};

export type SyncState = {
  /** idle: nothing running. running: a download is in progress. failed: the last try did not finish. */
  status: 'idle' | 'running' | 'failed';
  /** The step names are the server streams in order; `done` of `total` steps are finished. */
  step: string | null;
  done: number;
  total: number;
  error: string | null;
  /** True once the small streams (everything but assets) have finished for this branch. */
  ready: boolean;
  assetsRows: number;
  assetsRunning: boolean;
  lastSyncedAt: number | null;
  settings: SyncSettings | null;
  /** Server clock minus phone clock, in ms. */
  clockOffsetMs: number;
  patch: (p: Partial<Omit<SyncState, 'patch' | 'reset'>>) => void;
  reset: () => void;
};

const initial = { status: 'idle' as const, step: null, done: 0, total: 0, error: null, ready: false, assetsRows: 0, assetsRunning: false, lastSyncedAt: null, settings: null, clockOffsetMs: 0 };

export const useSync = create<SyncState>((set) => ({
  ...initial,
  patch: (p) => set(p),
  reset: () => set(initial),
}));

/** The time on the server right now, from the last clock offset. */
export const serverNow = () => Date.now() + useSync.getState().clockOffsetMs;
