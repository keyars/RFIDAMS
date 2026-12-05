import type { BackgroundJob, useJobs } from '../../context/JobsContext';
import { downloadExport, FORMAT_LABEL, listExports } from './reportsApi';

type Jobs = Pick<ReturnType<typeof useJobs>, 'enqueueJob' | 'updateJob'>;

/** Puts a background export in the jobs tray and follows it, even if the user leaves Reports. */
export function trackExport(jobs: Jobs, id: string, title: string, format: 'csv' | 'xlsx' | 'pdf') {
  const job = jobs.enqueueJob({
    title,
    kind: 'export',
    status: 'running',
    progress: 5,
    detail: 'Waiting to start',
    format: FORMAT_LABEL[format] as BackgroundJob['format'],
    linkTo: '/reports/exports',
    linkLabel: 'Open Exports',
  });
  let failures = 0;
  const poll = async () => {
    try {
      const row = (await listExports()).find((e) => e.id === id);
      failures = 0;
      if (!row) return jobs.updateJob(job.id, { status: 'failed', detail: 'The export was removed.' });
      if (row.status === 'completed') {
        return jobs.updateJob(job.id, { status: 'ready', progress: 100, detail: 'Ready for 7 days', onDownload: () => downloadExport(id) });
      }
      if (row.status !== 'queued' && row.status !== 'running') return jobs.updateJob(job.id, { status: 'failed', detail: row.error ?? 'The export did not finish.' });
      jobs.updateJob(job.id, { progress: Math.max(5, row.progress), detail: row.status === 'queued' ? 'Waiting to start' : 'Building the file' });
    } catch {
      // Signed out or offline: give up quietly after a few tries
      if (++failures > 5) return;
    }
    setTimeout(() => void poll(), 2000);
  };
  setTimeout(() => void poll(), 1000);
}
