import React, { createContext, useContext, useMemo, useState } from 'react';

export interface BranchOption {
  id: string;
  name: string;
  code: string;
}

export const BRANCH_OPTIONS: BranchOption[] = [
  { id: 'all', name: 'All branches', code: 'ALL' },
  { id: 'dxb-hq', name: 'Dubai HQ', code: 'DXB' },
  { id: 'auh', name: 'Abu Dhabi', code: 'AUH' },
  { id: 'aan', name: 'Al Ain', code: 'AAN' },
  { id: 'shj-dc', name: 'Sharjah DC', code: 'SHJ' },
  { id: 'jafza', name: 'Jebel Ali Yard', code: 'JBL' },
  { id: 'fjr', name: 'Fujairah Site', code: 'FJR' },
];

interface BranchContextValue {
  selectedBranch: BranchOption;
  branches: BranchOption[];
  setBranchId: (id: string) => void;
}

const BranchContext = createContext<BranchContextValue | null>(null);

export function BranchProvider({ children }: { children: React.ReactNode }) {
  const [branchId, setBranchId] = useState('all');

  const value = useMemo<BranchContextValue>(() => {
    const selectedBranch =
      BRANCH_OPTIONS.find((b) => b.id === branchId) ?? BRANCH_OPTIONS[0];
    return {
      selectedBranch,
      branches: BRANCH_OPTIONS,
      setBranchId,
    };
  }, [branchId]);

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
