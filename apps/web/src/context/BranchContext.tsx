import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useAuth } from './AuthContext';
import { apiFetch } from '../lib/apiClient';

export interface BranchOption {
  id: string;
  name: string;
  code: string;
}

const ALL_BRANCHES_OPTION: BranchOption = {
  id: 'all',
  name: 'All branches',
  code: 'ALL',
};

export const BRANCH_OPTIONS: BranchOption[] = [ALL_BRANCHES_OPTION];

interface BranchContextValue {
  selectedBranch: BranchOption;
  branches: BranchOption[];
  setBranchId: (id: string) => void;
  refreshBranches: () => Promise<void>;
}

const BranchContext = createContext<BranchContextValue | null>(null);

// Kept for the tab, so a page reload stays on the branch that was picked
const STORAGE_KEY = 'rfid_branch';

export function BranchProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, user } = useAuth();
  const [branches, setBranches] = useState<BranchOption[]>([ALL_BRANCHES_OPTION]);
  const [branchId, setSelectedId] = useState(() => sessionStorage.getItem(STORAGE_KEY) ?? 'all');
  const setBranchId = useCallback((id: string) => {
    sessionStorage.setItem(STORAGE_KEY, id);
    setSelectedId(id);
  }, []);

  const refreshBranches = useCallback(async () => {
    if (!isAuthenticated || !user) {
      setBranches([ALL_BRANCHES_OPTION]);
      return;
    }
    try {
      const res = await apiFetch('/api/branches');
      if (!res.ok) return;
      const data = (await res.json()) as {
        scopeAll: boolean;
        branches: BranchOption[];
      };
      const nextList = data.scopeAll
        ? [ALL_BRANCHES_OPTION, ...data.branches]
        : data.branches.length > 0
          ? data.branches
          : [ALL_BRANCHES_OPTION];
      setBranches(nextList);
      setSelectedId((prev) =>
        nextList.some((b) => b.id === prev) ? prev : nextList[0].id,
      );
    } catch {
      // Keep current branch list on transient network error
    }
  }, [isAuthenticated, user]);

  useEffect(() => {
    void refreshBranches();
  }, [refreshBranches]);

  const value = useMemo<BranchContextValue>(() => {
    const selectedBranch =
      branches.find((b) => b.id === branchId) ?? branches[0] ?? ALL_BRANCHES_OPTION;
    return {
      selectedBranch,
      branches,
      setBranchId,
      refreshBranches,
    };
  }, [branchId, setBranchId, branches, refreshBranches]);

  return (
    <BranchContext.Provider value={value}>{children}</BranchContext.Provider>
  );
}

export function useBranch(): BranchContextValue {
  const ctx = useContext(BranchContext);
  if (!ctx) {
    throw new Error('useBranch must be used inside BranchProvider');
  }
  return ctx;
}

/**
 * The top-bar branch as a list filter: '' means every branch. Screens with their own branch
 * dropdown use this, so the dropdown and the top bar are always the same choice.
 */
export function useBranchFilter() {
  const { selectedBranch, branches, setBranchId } = useBranch();
  return {
    branchId: selectedBranch.id === 'all' ? '' : selectedBranch.id,
    setBranch: (id: string) => setBranchId(id || 'all'),
    /** False for people limited to certain branches */
    canViewAll: branches.some((b) => b.id === 'all'),
  };
}
