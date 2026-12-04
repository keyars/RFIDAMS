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
  /** Custom download action (e.g. mint a fresh 5-minute ZPL link) shown as a button in the tray */
  onDownload?: () => Promise<unknown>;
  /** Optional in-app link shown in the tray, e.g. the print batch page */
  linkTo?: string;
  linkLabel?: string;
}

interface JobsContextValue {
  jobs: BackgroundJob[];
  activeCount: number;
  enqueueJob: (job: Omit<BackgroundJob, 'id' | 'createdAt'>) => BackgroundJob;
  updateJob: (id: string, patch: Partial<Omit<BackgroundJob, 'id'>>) => void;
}

const INITIAL_JOBS: BackgroundJob[] = [];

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
          id: `job-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          createdAt: 'Just now',
        };
        setJobs((prev) => [created, ...prev]);
        return created;
      },
      updateJob: (id, patch) => {
        setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...patch } : j)));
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
