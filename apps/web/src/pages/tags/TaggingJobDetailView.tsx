import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { SessionExpiredError } from '../../lib/apiClient';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { formatWhen, tagsJson, type TaggingJobDetailResponse } from './tagsApi';
import { cardStyle, disabledStyle, h2Style, inputStyle, Pager, primaryBtn, ProgressBar, secondaryBtn, tdStyle, thStyle } from './tagsUi';

const STATE_CHIPS = [
  { key: 'all', label: 'All' },
  { key: 'pending', label: 'Pending' },
  { key: 'done', label: 'Tagged' },
  { key: 'skipped', label: 'Skipped' },
  { key: 'problem', label: 'Problems' },
];

const STATE_BADGE: Record<string, { label: string; bg: string; color: string }> = {
  pending: { label: 'Pending', bg: '#F1F5F9', color: '#475569' },
  done: { label: 'Tagged', bg: '#DCFCE7', color: '#166534' },
  skipped: { label: 'Skipped', bg: '#FEF3C7', color: '#92400E' },
  problem: { label: 'Problem', bg: '#FEE2E2', color: '#B91C1C' },
};

const PROBLEM_KIND_LABEL: Record<string, string> = {
  already_used: 'Already used',
  wrong_type: 'Wrong tag type',
  weak_read: 'Weak read',
  other_label: 'Label for another asset',
  other: 'Other',
};

export function TaggingJobDetailView({ id, canPrint, onChanged }: { id: string; canPrint: boolean; onChanged: () => void }) {
  const [data, setData] = useState<TaggingJobDetailResponse | null>(null);
  const [stateFilter, setStateFilter] = useState('all');
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [assignedUserId, setAssignedUserId] = useState('');
  const [assignedDeviceId, setAssignedDeviceId] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const hydratedJobId = useRef<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQ(q.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(t);
  }, [q]);

  const load = useCallback(async (hydrateForm = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: '50' });
      if (stateFilter !== 'all') qs.set('state', stateFilter);
      if (debouncedQ) qs.set('q', debouncedQ);
      const res = await tagsJson<TaggingJobDetailResponse>(`/api/tags/tagging-jobs/${id}?${qs.toString()}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setData(res);
      if (hydrateForm || hydratedJobId.current !== res.job.id) {
        hydratedJobId.current = res.job.id;
        setAssignedUserId(res.job.assignedUserId ?? '');
        setAssignedDeviceId(res.job.assignedDeviceId ?? '');
        setDueDate(res.job.dueDate ?? '');
      }
    } catch (err) {
      if (err instanceof SessionExpiredError || (err as DOMException)?.name === 'AbortError') return;
      setError((err as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [id, page, stateFilter, debouncedQ]);

  useEffect(() => {
    void load();
    return () => abortRef.current?.abort();
  }, [load]);

  const saveAssignment = async () => {
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      await tagsJson(`/api/tags/tagging-jobs/${id}`, {
        method: 'PATCH',
        body: {
          assignedUserId: assignedUserId || null,
          assignedDeviceId: assignedDeviceId || null,
          dueDate: dueDate || null,
        },
      });
      setNotice('Tagging job updated.');
      onChanged();
      await load(true);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const cancelJob = async () => {
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      await tagsJson(`/api/tags/tagging-jobs/${id}/cancel`, { method: 'POST', body: {} });
      setCancelOpen(false);
      setNotice('Tagging job cancelled.');
      onChanged();
      await load();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setCancelOpen(false);
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (error && !data) return <ErrorBanner message={error} onRetry={() => void load()} />;
  if (loading && !data) return <TableSkeleton rows={6} columns={6} />;
  if (!data) return null;

  const { job, assignable } = data;
  const pct = job.targetCount > 0 ? Math.round((100 * job.doneCount) / job.targetCount) : 0;
  const editable = canPrint && (job.status === 'open' || job.status === 'in_progress');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <Link to="/tags/jobs" style={{ fontSize: 13, fontWeight: 600, color: '#5B21B6', textDecoration: 'none' }}>
          ← Back to tagging jobs
        </Link>
        {job.batchCode && (
          <Link to={`/tags/batches/${job.batchCode}`} style={{ fontSize: 13, fontWeight: 600, color: '#5B21B6' }}>
            View print batch {job.batchCode} →
          </Link>
        )}
      </div>

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      {notice && (
        <div role="status" style={{ padding: '10px 14px', borderRadius: 8, background: '#DCFCE7', color: '#166534', fontSize: 13, fontWeight: 600 }}>
          {notice}
        </div>
      )}

      <section style={cardStyle} aria-label="Tagging job summary">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h2 style={h2Style}>{job.code} · {job.scopeLabel}</h2>
            <p style={{ margin: '4px 0 0', fontSize: 13, color: '#6B7A95' }}>
              {job.branchName ?? 'Branch'} · Created {formatWhen(job.createdAt)} by {job.createdBy ?? 'System'} · Status: <strong>{job.status.replace(/_/g, ' ')}</strong>
            </p>
          </div>
          <div style={{ minWidth: 220 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#4A5A78', marginBottom: 4 }}>
              <span>Progress</span>
              <span className="tabular-nums" style={{ fontWeight: 700 }}>{pct}% ({job.doneCount.toLocaleString('en-US')} / {job.targetCount.toLocaleString('en-US')})</span>
            </div>
            <ProgressBar pct={pct} label={`${job.code} progress`} color="#16A34A" />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginTop: 12 }}>
          {[
            { label: 'Total assets', value: job.targetCount, color: '#0F172A' },
            { label: 'Tagged', value: job.doneCount, color: '#166534' },
            { label: 'Pending', value: job.pendingCount, color: '#33415C' },
            { label: 'Skipped', value: job.skippedCount, color: '#92400E' },
            { label: 'Problems', value: job.problemCount, color: job.problemCount > 0 ? '#B91C1C' : '#33415C' },
          ].map((t) => (
            <div key={t.label} style={{ padding: '12px 14px', borderRadius: 10, border: '1px solid #E3E8F0', background: '#FAFBFD' }}>
              <div style={{ fontSize: 12, color: '#6B7A95' }}>{t.label}</div>
              <div className="tabular-nums" style={{ fontSize: 22, fontWeight: 700, color: t.color, marginTop: 2 }}>
                {t.value.toLocaleString('en-US')}
              </div>
            </div>
          ))}
        </div>

        {editable && (
          <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid #E3E8F0', display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600, color: '#33415C', minWidth: 200 }}>
              Assigned person
              <select aria-label="Assigned person" value={assignedUserId} onChange={(e) => setAssignedUserId(e.target.value)} style={inputStyle}>
                <option value="">Anyone in branch</option>
                {assignable.users.map((u) => (
                  <option key={u.id} value={u.id}>{u.name} ({u.email})</option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600, color: '#33415C', minWidth: 200 }}>
              Assigned handheld
              <select aria-label="Assigned handheld" value={assignedDeviceId} onChange={(e) => setAssignedDeviceId(e.target.value)} style={inputStyle}>
                <option value="">Any handheld in branch</option>
                {assignable.devices.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600, color: '#33415C', minWidth: 160 }}>
              Due date
              <input aria-label="Due date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} style={inputStyle} />
            </label>
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveAssignment()}
              style={{
                height: 36,
                padding: '0 16px',
                borderRadius: 8,
                border: 0,
                background: '#7C3AED',
                color: '#FFFFFF',
                font: '600 13px Inter, sans-serif',
                cursor: saving ? 'wait' : 'pointer',
              }}
            >
              {saving ? 'Saving…' : 'Save assignment'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => setCancelOpen(true)}
              style={{
                height: 36,
                padding: '0 14px',
                borderRadius: 8,
                border: '1px solid #FCA5A5',
                background: '#FFFFFF',
                color: '#B91C1C',
                font: '600 13px Inter, sans-serif',
                cursor: saving ? 'wait' : 'pointer',
                marginLeft: 'auto',
              }}
            >
              Cancel job
            </button>
          </div>
        )}
      </section>

      <section style={cardStyle} aria-label="Assets in tagging job">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
          <div role="group" aria-label="Filter assets by state" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {STATE_CHIPS.map((c) => {
              const on = stateFilter === c.key;
              return (
                <button
                  key={c.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setStateFilter(c.key);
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
                  {c.label}
                </button>
              );
            })}
          </div>
          <input
            type="search"
            aria-label="Search assets in job"
            placeholder="Search asset code, name or EPC…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ ...inputStyle, flex: '0 1 260px' }}
          />
        </div>

        {data.items.length === 0 ? (
          <EmptyState module="tags" message="No assets match this filter." />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 820 }}>
              <thead>
                <tr>
                  <th style={thStyle}>#</th>
                  <th style={thStyle}>Asset</th>
                  <th style={thStyle}>Location</th>
                  <th style={thStyle}>State</th>
                  <th style={thStyle}>EPC / Planned</th>
                  <th style={thStyle}>Reason / Note</th>
                  <th style={thStyle}>Tagged by</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => {
                  const st = STATE_BADGE[item.state] ?? STATE_BADGE.pending;
                  return (
                    <tr key={item.assetId}>
                      <td style={tdStyle} className="tabular-nums">{item.sequence}</td>
                      <td style={tdStyle}>
                        <Link to={`/assets/${item.assetCode}`} style={{ fontWeight: 600, color: '#1E293B', textDecoration: 'underline' }}>
                          {item.assetCode}
                        </Link>
                        <div style={{ fontSize: 12, color: '#6B7A95' }}>{item.assetName}</div>
                      </td>
                      <td style={tdStyle}>{item.locationPath ?? '—'}</td>
                      <td style={tdStyle}>
                        <span style={{ display: 'inline-block', padding: '2px 9px', borderRadius: 999, fontSize: 12, fontWeight: 600, background: st.bg, color: st.color }}>
                          {st.label}
                        </span>
                      </td>
                      <td style={{ ...tdStyle, fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }}>
                        {item.epc ? (
                          <div>{item.epc}</div>
                        ) : item.plannedEpc ? (
                          <div style={{ color: '#6B7A95' }}>Planned: {item.plannedEpc}</div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td style={tdStyle}>
                        {item.problemKind && <div style={{ fontSize: 12, fontWeight: 600, color: '#B91C1C' }}>{PROBLEM_KIND_LABEL[item.problemKind] ?? item.problemKind}</div>}
                        {item.reason && <div>{item.reason}</div>}
                        {item.note && <div style={{ fontSize: 12, color: '#6B7A95' }}>{item.note}</div>}
                        {!item.problemKind && !item.reason && !item.note && <span style={{ color: '#94A3B8' }}>—</span>}
                      </td>
                      <td style={tdStyle}>
                        {item.doneByName ? (
                          <>
                            <div>{item.doneByName}</div>
                            <div style={{ fontSize: 12, color: '#6B7A95' }}>
                              {[item.deviceName, item.doneAt ? formatWhen(item.doneAt) : null].filter(Boolean).join(' · ')}
                            </div>
                          </>
                        ) : (
                          <span style={{ color: '#94A3B8' }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} label="assets" />
      </section>

      <ModalWindow
        open={cancelOpen}
        onClose={() => {
          if (!saving) setCancelOpen(false);
        }}
        module="tags"
        destructive
        title={`Cancel tagging job ${job.code}?`}
        subtitle="Assets already tagged stay tagged. Handhelds will no longer show this job."
        footer={
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" style={secondaryBtn} disabled={saving} onClick={() => setCancelOpen(false)}>
              Keep job
            </button>
            <button
              type="button"
              style={disabledStyle({ ...primaryBtn, background: '#DC2626' }, saving)}
              disabled={saving}
              onClick={() => void cancelJob()}
            >
              {saving ? 'Cancelling…' : 'Cancel job'}
            </button>
          </div>
        }
      >
        <p style={{ margin: 0, fontSize: 13, color: '#4A5A78' }}>
          This marks <strong>{job.code}</strong> ({job.scopeLabel}) as cancelled. Any asset already tagged keeps its tag.
        </p>
      </ModalWindow>
    </div>
  );
}
