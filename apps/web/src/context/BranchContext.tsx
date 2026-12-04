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

export function BranchProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, user } = useAuth();
  const [branches, setBranches] = useState<BranchOption[]>([ALL_BRANCHES_OPTION]);
  const [branchId, setBranchId] = useState('all');

  const refreshBranches = useCallback(async () => {
    if (!isAuthenticated || !user) {
      setBranches([ALL_BRANCHES_OPTION]);
      setBranchId('all');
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
      setBranchId((prev) =>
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
  }, [branchId, branches, refreshBranches]);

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
