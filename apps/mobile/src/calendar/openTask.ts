import type { TaskRow } from '../tasks/model';

/** Opens the right screen for any calendar task row. */
export function openCalendarTask(nav: any, row: TaskRow) {
  if (row.kind === 'audit') {
    nav.navigate('T-02', { id: row.id });
    return;
  }
  if (row.kind === 'tagging') {
    if (row.raw?.localRunId) {
      nav.navigate('SC-04', { runId: row.raw.localRunId });
    } else {
      nav.navigate('T-02', { id: row.id });
    }
    return;
  }
  if (row.kind === 'transfer') {
    nav.navigate('TR-01', { id: row.id });
    return;
  }
  if (row.kind === 'return') {
    nav.navigate('CO-02', row.raw?.asset_id ? { assetId: row.raw.asset_id } : undefined);
    return;
  }
  if (row.kind === 'find') {
    nav.navigate('F-01');
  }
}
