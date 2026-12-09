import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useBranch } from '../../context/BranchContext';
import { SessionExpiredError } from '../../lib/apiClient';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { EmptyState } from '../../components/feedback/EmptyState';
import { formatWhen, tagsJson, type TaggingJobItem } from './tagsApi';
import { cardStyle, h2Style, ProgressBar, tdStyle, thStyle } from './tagsUi';

const STATUS_CHIPS = [
  { key: 'all', label: 'All' },
  { key: 'open', label: 'Open' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
];

const METHOD_LABEL: Record<string, string> = {
  batch_confirm: 'Pre-printed labels',
  guided_queue: 'Guided queue',
  scan_to_bind: 'QR + tag',
};

const JOB_STATUS_STYLE: Record<string, { label: string; bg: string; color: string }> = {
  open: { label: 'Open', bg: '#EEF2FF', color: '#3730A3' },
  in_progress: { label: 'In progress', bg: '#FEF3C7', color: '#92400E' },
  completed: { label: 'Completed', bg: '#DCFCE7', color: '#166534' },
  cancelled: { label: 'Cancelled', bg: '#F1F5F9', color: '#475569' },
};

export function TaggingJobsView({ refreshKey }: { refreshKey: number }) {
  const navigate = useNavigate();
  const { selectedBranch } = useBranch();
  const [status, setStatus] = useState('all');
  const [jobs, setJobs] = useState<TaggingJobItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ limit: '100', status });
      if (selectedBranch.id !== 'all') qs.set('branch', selectedBranch.id);
      const res = await tagsJson<{ items: TaggingJobItem[] }>(`/api/tags/tagging-jobs?${qs.toString()}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setJobs(res.items);
    } catch (err) {
      if (err instanceof SessionExpiredError || (err as DOMException)?.name === 'AbortError') return;
      setError((err as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [status, selectedBranch.id]);

  useEffect(() => {
    void load();
    return () => abortRef.current?.abort();
  }, [load, refreshKey]);

  return (
    <section style={cardStyle} aria-label="Tagging jobs list">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <h2 style={h2Style}>Tagging jobs</h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#6B7A95' }}>
            Assign a job to a person or handheld, set a due date, and track per-asset tagging progress.
          </p>
        </div>
        <div role="group" aria-label="Filter tagging jobs by status" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {STATUS_CHIPS.map((c) => {
            const on = status === c.key;
            return (
              <button
                key={c.key}
                type="button"
                aria-pressed={on}
                onClick={() => setStatus(c.key)}
                style={{
                  height: 32,
                  padding: '0 12px',
                  borderRadius: 999,
                  border: on ? '1.5px solid #7C3AED' : '1px solid #D5DCE8',
                  background: on ? '#F3EEFE' : '#FFFFFF',
                  color: on ? '#5B21B6' : '#33415C',
                  font: '600 13px Inter, sans-serif',
                  cursor: 'pointer',
                }}
              >
                {c.label}
              </button>
            );
          })}
        </div>
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void load()} />
      ) : loading && !jobs ? (
        <TableSkeleton rows={5} columns={8} />
      ) : !jobs || jobs.length === 0 ? (
        <EmptyState module="tags" message="No tagging jobs match. Create one from Print tags or start a run on a handheld." />
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 860 }}>
            <thead>
              <tr>
                <th style={thStyle}>Job</th>
                <th style={thStyle}>Scope</th>
                <th style={thStyle}>Method / Batch</th>
                <th style={thStyle}>Assigned to</th>
                <th style={thStyle}>Due</th>
                <th style={thStyle}>Progress</th>
                <th style={thStyle}>Skipped / Problems</th>
                <th style={thStyle}>Status</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => {
                const pct = j.targetCount > 0 ? (100 * j.doneCount) / j.targetCount : 0;
                const st = JOB_STATUS_STYLE[j.status] ?? { label: j.status, bg: '#F1F5F9', color: '#475569' };
                return (
                  <tr
                    key={j.id}
                    onClick={() => navigate(`/tags/jobs/${j.id}`)}
                    style={{ cursor: 'pointer' }}
                  >
                    <td style={{ ...tdStyle, fontWeight: 700 }}>
                      <Link to={`/tags/jobs/${j.id}`} onClick={(e) => e.stopPropagation()} style={{ color: '#5B21B6', textDecoration: 'none' }}>
                        {j.code}
                      </Link>
                      <div style={{ fontSize: 12, fontWeight: 400, color: '#6B7A95' }}>{formatWhen(j.createdAt)}</div>
                    </td>
                    <td style={{ ...tdStyle, maxWidth: 240 }}>
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>{j.scopeLabel}</div>
                      {j.branchName && <div style={{ fontSize: 12, color: '#6B7A95' }}>{j.branchName}</div>}
                    </td>
                    <td style={tdStyle}>
                      <div>{METHOD_LABEL[j.method] ?? j.method}</div>
                      {j.batchCode && (
                        <div style={{ fontSize: 12 }}>
                          <Link to={`/tags/batches/${j.batchCode}`} onClick={(e) => e.stopPropagation()} style={{ color: '#5B21B6' }}>
                            {j.batchCode}
                          </Link>
                        </div>
                      )}
                    </td>
                    <td style={tdStyle}>
                      <div>{j.assignedTo ?? <span style={{ color: '#6B7A95' }}>Anyone in branch</span>}</div>
                      {j.assignedDeviceName && <div style={{ fontSize: 12, color: '#6B7A95' }}>{j.assignedDeviceName}</div>}
                    </td>
                    <td style={tdStyle} className="tabular-nums">
                      {j.dueDate ?? <span style={{ color: '#6B7A95' }}>—</span>}
                    </td>
                    <td style={{ ...tdStyle, minWidth: 160 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className="tabular-nums" style={{ fontWeight: 600 }}>
                          {j.doneCount.toLocaleString('en-US')} / {j.targetCount.toLocaleString('en-US')}
                        </span>
                        <div style={{ flex: 1 }}>
                          <ProgressBar pct={pct} label={`${j.code} progress`} color="#16A34A" />
                        </div>
                      </div>
                    </td>
                    <td style={tdStyle} className="tabular-nums">
                      <span>{j.skippedCount} skipped</span>
                      <span style={{ color: '#94A3B8' }}> · </span>
                      <span style={{ color: j.problemCount > 0 ? '#B91C1C' : '#33415C', fontWeight: j.problemCount > 0 ? 600 : 400 }}>
                        {j.problemCount} problem
                      </span>
                    </td>
                    <td style={tdStyle}>
                      <span style={{ display: 'inline-block', padding: '3px 10px', borderRadius: 999, fontSize: 12, fontWeight: 600, background: st.bg, color: st.color }}>
                        {st.label}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
