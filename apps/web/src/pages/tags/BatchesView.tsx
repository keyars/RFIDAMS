import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useBranch } from '../../context/BranchContext';
import { SessionExpiredError } from '../../lib/apiClient';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { EmptyState } from '../../components/feedback/EmptyState';
import { formatWhen, tagsJson, type BatchListResponse, type TaggingJobItem } from './tagsApi';
import { cardStyle, h2Style, inputStyle, Pager, ProgressBar, StatusBadge, tdStyle, thStyle } from './tagsUi';

const STATUS_CHIPS = [
  { key: 'all', label: 'All' },
  { key: 'generating', label: 'Generating' },
  { key: 'ready', label: 'Ready' },
  { key: 'applied', label: 'Applied' },
  { key: 'voided', label: 'Voided' },
];

const JOB_STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  in_progress: 'In progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export function BatchesView({ refreshKey }: { refreshKey: number }) {
  const navigate = useNavigate();
  const { selectedBranch } = useBranch();
  const [status, setStatus] = useState('all');
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<BatchListResponse | null>(null);
  const [jobs, setJobs] = useState<TaggingJobItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setPage(1);
  }, [selectedBranch.id]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQ(q.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: '25', status });
      const jobQs = new URLSearchParams({ limit: '10' });
      if (selectedBranch.id !== 'all') {
        qs.set('branch', selectedBranch.id);
        jobQs.set('branch', selectedBranch.id);
      }
      if (debouncedQ) qs.set('q', debouncedQ);
      const [b, j] = await Promise.all([
        tagsJson<BatchListResponse>(`/api/tags/batches?${qs.toString()}`, { signal: controller.signal }),
        tagsJson<{ items: TaggingJobItem[] }>(`/api/tags/tagging-jobs?${jobQs.toString()}`, { signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      setData(b);
      setJobs(j.items);
    } catch (err) {
      if (err instanceof SessionExpiredError || (err as DOMException)?.name === 'AbortError') return;
      setError((err as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [page, status, selectedBranch.id, debouncedQ]);

  useEffect(() => {
    void load();
    return () => abortRef.current?.abort();
  }, [load, refreshKey]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <section style={cardStyle} aria-label="Print batches list">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
          <div role="group" aria-label="Filter by status" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {STATUS_CHIPS.map((c) => {
              const on = status === c.key;
              const n = data?.statusCounts[c.key] ?? 0;
              return (
                <button
                  key={c.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setStatus(c.key);
                    setPage(1);
                  }}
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
                  {c.label} ({n.toLocaleString('en-US')})
                </button>
              );
            })}
          </div>
          <input
            type="search"
            aria-label="Search print batches"
            placeholder="Search batch or scope…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ ...inputStyle, flex: '0 1 260px' }}
          />
        </div>

        {error ? (
          <ErrorBanner message={error} onRetry={() => void load()} />
        ) : loading && !data ? (
          <TableSkeleton rows={5} columns={7} />
        ) : !data || data.items.length === 0 ? (
          <EmptyState module="tags" message="No print batches match. Generate labels from Print tags." />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 820 }}>
              <thead>
                <tr>
                  <th style={thStyle}>Batch</th>
                  <th style={thStyle}>Assets</th>
                  <th style={thStyle}>Tag type</th>
                  <th style={{ ...thStyle, textAlign: 'right' }}>Labels</th>
                  <th style={thStyle}>Confirmed on handheld</th>
                  <th style={thStyle}>Created</th>
                  <th style={thStyle}>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((b) => {
                  const live = b.labels - b.voided;
                  const pct = live > 0 ? (100 * b.applied) / live : 0;
                  return (
                    <tr key={b.id}>
                      <td style={tdStyle}>
                        <button
                          type="button"
                          onClick={() => navigate(`/tags/batches/${b.code}`)}
                          style={{ border: 0, background: 'transparent', padding: 0, font: '700 13px Inter, sans-serif', color: '#1F5EFF', cursor: 'pointer' }}
                        >
                          {b.code}
                        </button>
                        {b.reprintOf && <div style={{ fontSize: 11, color: '#6B7A95' }}>Reprint of {b.reprintOf}</div>}
                      </td>
                      <td style={{ ...tdStyle, maxWidth: 260 }}>
                        <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.scopeLabel}</span>
                      </td>
                      <td style={tdStyle}>
                        {b.tagTypeName} · v{b.templateVersion}
                      </td>
                      <td style={{ ...tdStyle, textAlign: 'right' }} className="tabular-nums">
                        {b.labels.toLocaleString('en-US')}
                      </td>
                      <td style={{ ...tdStyle, minWidth: 160 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span className="tabular-nums" style={{ minWidth: 70 }}>
                            {b.applied.toLocaleString('en-US')} · {Math.round(pct)}%
                          </span>
                          <div style={{ flex: 1 }}>
                            <ProgressBar pct={pct} label={`${b.code} confirmed`} />
                          </div>
                        </div>
                      </td>
                      <td style={tdStyle}>
                        <div>{formatWhen(b.createdAt)}</div>
                        <div style={{ fontSize: 12, color: '#6B7A95' }}>{b.createdBy}</div>
                      </td>
                      <td style={tdStyle}>
                        <StatusBadge status={b.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} label="Print batches pages" />}
      </section>

      <section style={cardStyle} aria-label="Tagging jobs">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <h2 style={h2Style}>Tagging jobs</h2>
          <Link to="/tags/jobs" style={{ fontSize: 13, fontWeight: 600, color: '#5B21B6' }}>Manage all tagging jobs →</Link>
        </div>
        {error && !jobs ? (
          <ErrorBanner message={error} onRetry={() => void load()} />
        ) : !jobs ? (
          <TableSkeleton rows={3} columns={6} />
        ) : jobs.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>No tagging jobs yet.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 720 }}>
              <thead>
                <tr>
                  <th style={thStyle}>Job</th>
                  <th style={thStyle}>Scope</th>
                  <th style={thStyle}>From batch</th>
                  <th style={thStyle}>Progress</th>
                  <th style={thStyle}>Problems</th>
                  <th style={thStyle}>Created</th>
                  <th style={thStyle}>Status</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => {
                  const pct = j.targetCount > 0 ? (100 * j.doneCount) / j.targetCount : 0;
                  return (
                    <tr key={j.id}>
                      <td style={{ ...tdStyle, fontWeight: 700 }}>
                        <Link to={`/tags/jobs/${j.id}`} style={{ color: '#5B21B6', textDecoration: 'none' }}>{j.code}</Link>
                      </td>
                      <td style={{ ...tdStyle, maxWidth: 240 }}>
                        <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{j.scopeLabel}</span>
                      </td>
                      <td style={tdStyle}>{j.batchCode ? <Link to={`/tags/batches/${j.batchCode}`}>{j.batchCode}</Link> : 'No labels (guided)'}</td>
                      <td style={{ ...tdStyle, minWidth: 150 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span className="tabular-nums">
                            {j.doneCount.toLocaleString('en-US')} / {j.targetCount.toLocaleString('en-US')}
                          </span>
                          <div style={{ flex: 1 }}>
                            <ProgressBar pct={pct} label={`${j.code} progress`} color="#16A34A" />
                          </div>
                        </div>
                      </td>
                      <td style={tdStyle} className="tabular-nums">
                        {j.problemCount} problem · {j.skippedCount} skipped
                      </td>
                      <td style={tdStyle}>
                        <div>{formatWhen(j.createdAt)}</div>
                        <div style={{ fontSize: 12, color: '#6B7A95' }}>{j.createdBy ?? 'System'}</div>
                      </td>
                      <td style={tdStyle}>{JOB_STATUS_LABEL[j.status] ?? j.status}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
