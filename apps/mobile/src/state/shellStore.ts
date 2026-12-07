import { create } from 'zustand';

/**
 * Facts the shell shows. Every field is filled by the real source (network listener now, sync engine in P3,
 * release check in P10). Nothing here is a default value from the designs.
 */
export type ShellState = {
  online: boolean;
  syncFailed: { lastTry: string } | null;
  waitingCount: number;
  offlineLimit: { hoursLeft: number; syncBefore: string } | null;
  update: { versionName: string } | null;
  unreadCount: number;
  newTaskCount: number;
  branchName: string | null;
  userInitials: string | null;
  patch: (p: Partial<Omit<ShellState, 'patch'>>) => void;
};

export const useShell = create<ShellState>((set) => ({
  online: true,
  syncFailed: null,
  waitingCount: 0,
  offlineLimit: null,
  update: null,
  unreadCount: 0,
  newTaskCount: 0,
  branchName: null,
  userInitials: null,
  patch: (p) => set(p),
}));
