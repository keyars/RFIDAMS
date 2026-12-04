import React, { createContext, useContext, useMemo, useState } from 'react';

export interface BackgroundJob {
  id: string;
  title: string;
  kind: 'export' | 'import' | 'zpl' | 'move' | 'rollout' | 'bulk';
  status: 'running' | 'ready' | 'expired' | 'failed';
  progress: number;
  createdAt: string;
  detail: string;
  format?: 'Excel' | 'PDF' | 'CSV' | 'ZPL' | 'JSON';
  downloadUrl?: string;
  fileName?: string;
}

interface JobsContextValue {
  jobs: BackgroundJob[];
  activeCount: number;
  enqueueJob: (job: Omit<BackgroundJob, 'id' | 'createdAt'>) => BackgroundJob;
}

const INITIAL_JOBS: BackgroundJob[] = [
  {
    id: 'job-2041',
    title: 'Print batch PB-2041 · 412 labels (.zpl)',
    kind: 'zpl',
    status: 'ready',
    progress: 100,
    createdAt: '8 min ago',
    detail: 'Sharjah DC · On-metal 50 × 20 mm · link expires in 5 min',
    format: 'ZPL',
  },
  {
    id: 'job-2040',
    title: 'Audit coverage by branch · November 2026',
    kind: 'export',
    status: 'running',
    progress: 64,
    createdAt: '2 min ago',
    detail: 'Excel · 1,248,560 asset rows',
    format: 'Excel',
  },
];

const JobsContext = createContext<JobsContextValue | null>(null);

export function JobsProvider({ children }: { children: React.ReactNode }) {
  const [jobs, setJobs] = useState<BackgroundJob[]>(INITIAL_JOBS);

  const value = useMemo<JobsContextValue>(() => {
    const activeCount = jobs.filter((j) => j.status === 'running').length;
    return {
      jobs,
      activeCount,
      enqueueJob: (input) => {
        const created: BackgroundJob = {
          ...input,
          id: `job-${Date.now()}`,
          createdAt: 'Just now',
        };
        setJobs((prev) => [created, ...prev]);
        return created;
      },
    };
  }, [jobs]);

  return <JobsContext.Provider value={value}>{children}</JobsContext.Provider>;
}

export function useJobs(): JobsContextValue {
  const ctx = useContext(JobsContext);
  if (!ctx) {
    throw new Error('useJobs must be used inside JobsProvider');
  }
  return ctx;
}
