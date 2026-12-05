import { useEffect, useState } from 'react';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { cardStyle, Notice, ProgressBar, smallBtn } from '../audits/auditsUi';
import { useLoad } from '../operations/opsUi';
import { api, downloadExport, listExports, type ExportRow } from './reportsApi';

const TILE = { xlsx: ['XLSX', '#E7F6EC', '#126B34'], pdf: ['PDF', '#FDEEEE', '#A61B1B'], csv: ['CSV', '#EEF1F6', '#3B4A63'] } as const;
const STATE: Record<ExportRow['status'], [string, string, string]> = {
  queued: ['Waiting', '#EEF1F6', '#3B4A63'],
  running: ['Running', '#FDEDF4', '#A01A56'],
  completed: ['Ready', '#E7F6EC', '#126B34'],
  failed: ['Failed', '#FDECEC', '#9B1C1C'],
  cancelled: ['Cancelled', '#EEF1F6', '#3B4A63'],
  expired: ['Expired', '#EEF1F6', '#3B4A63'],
};

const size = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const when = (v: string) => new Date(v).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function ExportsView({ search }: { search: string }) {
  const [tick, setTick] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const { data, error, reload } = useLoad(listExports, 'exports', tick);
  const busy = data?.some((e) => e.status === 'queued' || e.status === 'running');

  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setTick((n) => n + 1), 2000);
    return () => clearInterval(timer);
  }, [busy]);

  if (error && !data) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  if (!data) return <CardSkeleton lines={6} />;
  const q = search.trim().toLowerCase();
  const rows = data.filter((e) => !q || e.title.toLowerCase().includes(q));

  const act = async (fn: () => Promise<unknown>) => {
    setFailure(null);
    try {
      await fn();
    } catch (e) {
      setFailure((e as Error).message);
    }
    setTick((n) => n + 1);
  };

  return (
    <>
      {failure && (
        <Notice tone="error" onDismiss={() => setFailure(null)}>
          {failure}
        </Notice>
      )}
      {rows.length === 0 ? (
        <EmptyState module="reports" message={q ? 'No exports match your search.' : 'No exports yet. Open a report and choose Export.'} />
      ) : (
        <ul aria-label="Exports" style={{ ...cardStyle, listStyle: 'none', margin: 0, gap: 10 }}>
          {rows.map((x) => {
            const [fmt, tint, ink] = TILE[x.format];
            const [state, sBg, sFg] = STATE[x.status];
            return (
              <li key={x.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: 12, border: '1px solid #EEF1F6', borderRadius: 12 }}>
                <span style={{ width: 36, height: 42, borderRadius: 6, background: tint, color: ink, fontSize: 10, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{fmt}</span>
                <div style={{ flex: '1 1 260px', display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                  <span style={{ fontSize: 14, fontWeight: 600 }}>{x.title}</span>
                  <span style={{ fontSize: 12, color: '#6B7A95' }}>
                    {[when(x.createdAt), x.rows !== null && `${x.rows.toLocaleString('en-US')} rows`, x.size !== null && size(x.size), x.scheduled && 'scheduled', x.status === 'expired' && 'expired after 7 days']
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {x.error && <span style={{ fontSize: 12, color: '#9B1C1C' }}>{x.error}</span>}
                  {x.status === 'running' && (
                    <div style={{ maxWidth: 320 }}>
                      <ProgressBar pct={x.progress} label={`${x.title} progress`} color="#DB2777" />
                    </div>
                  )}
                </div>
                <span style={{ padding: '3px 8px', borderRadius: 999, background: sBg, color: sFg, fontSize: 12, fontWeight: 600 }}>{state}</span>
                {x.status === 'completed' && (
                  <button type="button" style={smallBtn} aria-label={`Download ${x.title}`} onClick={() => void act(() => downloadExport(x.id))}>
                    Download
                  </button>
                )}
                {x.status === 'failed' && (
                  <button type="button" style={smallBtn} onClick={() => void act(() => api(`/api/reports/exports/${x.id}/retry`, 'POST', {}))}>
                    Retry
                  </button>
                )}
                {x.status !== 'running' && (
                  <button type="button" style={{ ...smallBtn, color: '#4A5A78' }} aria-label={`Delete ${x.title}`} onClick={() => void act(() => api(`/api/reports/exports/${x.id}`, 'DELETE'))}>
                    Delete
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>Exports are kept for 7 days. Download links expire after 5 minutes and every download is logged.</p>
    </>
  );
}
