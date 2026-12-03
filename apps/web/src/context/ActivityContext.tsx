import React, { createContext, useContext, useMemo, useState } from 'react';
import type { ModuleKey } from '../config/modules';

export interface ActivityDiff {
  field: string;
  before: string;
  after: string;
}

export interface ActivityEntry {
  id: string;
  when: string;
  who: string;
  module: ModuleKey;
  summary: string;
  from: string;
  isSecurity?: boolean;
  reason?: string;
  diffs?: ActivityDiff[];
  relatedPath?: string;
  relatedLabel?: string;
}

interface ActivityContextValue {
  entries: ActivityEntry[];
  recordActivity: (entry: Omit<ActivityEntry, 'id' | 'when'>) => void;
}

const ActivityContext = createContext<ActivityContextValue | null>(null);

export function ActivityProvider({ children }: { children: React.ReactNode }) {
  const [entries, setEntries] = useState<ActivityEntry[]>([]);

  const value = useMemo<ActivityContextValue>(
    () => ({
      entries,
      recordActivity: (entry) => {
        const created: ActivityEntry = {
          ...entry,
          id: `EVT-${Date.now()}`,
          when: 'Just now',
        };
        setEntries((prev) => [created, ...prev]);
      },
    }),
    [entries],
  );

  return (
    <ActivityContext.Provider value={value}>
      {children}
    </ActivityContext.Provider>
  );
}

export function useActivity(): ActivityContextValue {
  const ctx = useContext(ActivityContext);
  if (!ctx) {
    throw new Error('useActivity must be used inside ActivityProvider');
  }
  return ctx;
}
