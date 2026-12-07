import type { TaskRow } from './model';

/**
 * What the main button of a task does (plan 1.4). Pure, so it is tested; the screens only navigate.
 * `scanner` means the route needs the RFID reader, so the "No scanner integrated" alert comes first on a phone.
 * `blocked` is shown instead of a button when the person cannot go on here.
 */
export type TaskAction = { label: string; route: string; params: Record<string, unknown>; scanner: boolean } | { blocked: string } | null;

export function taskAction(t: TaskRow): TaskAction {
  const r = t.raw;
  switch (t.kind) {
    case 'audit': {
      const local = r.local as { sessionId: string; status: string } | undefined;
      if (local) {
        if (local.status === 'scanning' || local.status === 'paused') return { label: 'Continue audit', route: 'SC-03', params: { sessionId: local.sessionId }, scanner: true };
        return { label: 'Open report', route: 'SC-10', params: { sessionId: local.sessionId }, scanner: false };
      }
      if (!r.location_id) return { blocked: 'This task has no place.' };
      const start = { locationId: r.location_id, taskId: r.id, chosenBy: 'task' };
      switch (r.status) {
        case 'not_started': return { label: 'Start audit', route: 'SC-03', params: start, scanner: true };
        case 're_audit': return { label: 'Start re-audit', route: 'SC-03', params: start, scanner: true };
        case 'in_progress':
        case 'on_hold':
          if (r.session_on_other_device) return { blocked: r.session_is_mine ? 'You started this audit on another handheld. Finish it there.' : 'Someone else is counting this place on another handheld.' };
          if (r.status === 'on_hold') return { blocked: 'The report is not on this handheld.' };
          return { label: 'Continue audit', route: 'SC-03', params: start, scanner: true };
        default: return null; // waiting for review, approved: read only
      }
    }
    case 'tagging':
      if (t.done) return null;
      if (r.localRunId) return { label: 'Continue tagging', route: 'SC-04', params: { runId: r.localRunId }, scanner: true };
      return {
        label: r.status === 'in_progress' ? 'Continue tagging' : 'Start tagging',
        route: 'TA-02',
        params: { jobId: r.id, jobLabel: t.title, jobDue: r.due_date ?? null, batchCode: r.batch_code ?? null },
        scanner: true,
      };
    case 'transfer':
      if (r.outgoing) return r.status === 'approved' ? { label: 'Scan out', route: 'TR-02', params: { transferId: r.id }, scanner: true } : null;
      return ['dispatched', 'in_transit', 'partially_received'].includes(r.status) ? { label: 'Scan in', route: 'TR-03', params: { transferId: r.id }, scanner: true } : null;
    case 'return':
      return r.asset_id ? { label: 'Check in', route: 'CO-02', params: { assetId: r.asset_id }, scanner: false } : null;
    case 'find':
      return { label: 'Open the finder', route: 'SC-08', params: t.locationId ? { locationId: t.locationId } : {}, scanner: true };
  }
}
