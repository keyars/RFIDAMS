import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { SessionExpiredError } from '../../lib/apiClient';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { EmptyState } from '../../components/feedback/EmptyState';
import {
  auditsJson,
  DOW_LABELS,
  fmtAed,
  fmtDay,
  fmtWhen,
  PLAN_TYPE_COLORS,
  type AuditsLookups,
  type AuditSessionsResponse,
  type AuditSummary,
  type BoardResponse,
  type CalendarResponse,
  type PlanListItem,
  type ReviewItem,
  type TasksResponse,
} from './auditsApi';
import {
  cardStyle,
  disabledStyle,
  GREEN,
  h2Style,
  HEADING_FONT,
  inputStyle,
  KpiTile,
  linkBtn,
  Notice,
  Pager,
  ProgressBar,
  smallBtn,
  StatusBadge,
  tdStyle,
  thStyle,
} from './auditsUi';
import { TasksTable } from './TasksTable';

interface ViewProps {
  branchId: string | null;
  lookups: AuditsLookups | null;
  refreshKey: number;
  onOpenTask: (id: string) => void;
  onAssign: (taskIds: string[]) => void;
  onEditPlan: (planId: string | null) => void;
  onChanged: (msg?: string) => void;
}

function useLoader<T>(url: string | null, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!url) return;
    try {
      setData(await auditsJson<T>(url));
      setError(null);
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setError((err as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, ...deps]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, error, reload: load };
}

function TypeBadge({ type, label }: { type: string; label: string }) {
  const [bg, fg] = PLAN_TYPE_COLORS[type] ?? ['#EEF1F6', '#3B4A63'];
  return <span style={{ padding: '2px 8px', borderRadius: 999, background: bg, color: fg, fontSize: 12, fontWeight: 600 }}>{label}</span>;
}

// ===========================================================================
// All Audits (Direct ad-hoc audits + Scheduled task audits, newest first)
// ===========================================================================
export function SessionsView(props: ViewProps) {
  const { branchId, refreshKey } = props;
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [type, setType] = useState<'all' | 'direct' | 'task'>('all');
  const [q, setQ] = useState('');

  useEffect(() => setPage(1), [branchId, type, q]);

  const summaryUrl = `/api/audits/summary${branchId ? `?branch=${branchId}` : ''}`;
  const summary = useLoader<AuditSummary>(summaryUrl, [refreshKey]);

  const url = useMemo(() => {
    const qs = new URLSearchParams({ page: String(page), pageSize: '25' });
    if (branchId) qs.set('branch', branchId);
    if (type !== 'all') qs.set('type', type);
    if (q.trim()) qs.set('q', q.trim());
    return `/api/audits/sessions?${qs.toString()}`;
  }, [branchId, page, type, q]);

  const sessions = useLoader<AuditSessionsResponse>(url, [refreshKey]);
  const k = summary.data?.kpis;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {k && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
          <KpiTile
            label="Completed today"
            value={(k.completedToday ?? 0).toLocaleString('en-US')}
            sub="direct & scheduled · auto-approved"
            color="#126B34"
          />
          <KpiTile
            label="Total audits"
            value={(sessions.data?.total ?? 0).toLocaleString('en-US')}
            sub={type === 'direct' ? 'direct handheld audits' : type === 'task' ? 'scheduled task audits' : 'all direct & scheduled'}
          />
          <KpiTile
            label="In progress"
            value={k.liveSessions.toLocaleString('en-US')}
            sub="live on handhelds"
            color="#035C8F"
          />
          <KpiTile
            label="Coverage · 30 days"
            value={`${k.coveragePct}%`}
            sub={`${k.coverageAudited} of ${k.coverageTotal} locations`}
            onClick={() => navigate('/locations')}
          />
        </div>
      )}

      <section style={cardStyle} aria-label="All audits">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
          <h2 style={h2Style}>All audits · {sessions.data ? sessions.data.total.toLocaleString('en-US') : '…'}</h2>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search location, code, auditor…"
              style={{ ...inputStyle, minWidth: 220 }}
            />
            <select
              aria-label="Filter by audit type"
              value={type}
              onChange={(e) => setType(e.target.value as 'all' | 'direct' | 'task')}
              style={inputStyle}
            >
              <option value="all">All audits</option>
              <option value="direct">Direct audits (no task)</option>
              <option value="task">Scheduled tasks</option>
            </select>
          </div>
        </div>

        {sessions.error ? (
          <ErrorBanner message={sessions.error} onRetry={() => void sessions.reload()} />
        ) : !sessions.data ? (
          <TableSkeleton rows={6} columns={7} />
        ) : sessions.data.items.length === 0 ? (
          <EmptyState module="audits" message="No audits recorded yet for this filter." />
        ) : (
          <>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 780 }}>
                <thead>
                  <tr>
                    <th style={thStyle}>Audit</th>
                    <th style={thStyle}>Location</th>
                    <th style={thStyle}>Source</th>
                    <th style={thStyle}>Counts</th>
                    <th style={thStyle}>Status</th>
                    <th style={thStyle}>Counted by</th>
                    <th style={thStyle}>Audited at</th>
                    <th style={thStyle} />
                  </tr>
                </thead>
                <tbody>
                  {sessions.data.items.map((r) => (
                    <tr
                      key={r.id}
                      onClick={() => navigate(`/audits/sessions/${r.id}`)}
                      style={{ cursor: 'pointer' }}
                    >
                      <td style={{ ...tdStyle, fontWeight: 700, whiteSpace: 'nowrap' }}>{r.code}</td>
                      <td style={tdStyle}>
                        <div style={{ fontWeight: 600, color: '#111827' }}>{r.locationName}</div>
                        <div style={{ fontSize: 12, color: '#64748B' }}>{r.branchName}</div>
                      </td>
                      <td style={tdStyle}>
                        <span
                          style={{
                            padding: '2px 8px',
                            borderRadius: 999,
                            fontSize: 12,
                            fontWeight: 600,
                            background: r.isDirect ? '#EEF4FF' : '#F1F5F9',
                            color: r.isDirect ? '#1D4ED8' : '#334155',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {r.planName}
                        </span>
                      </td>
                      <td style={{ ...tdStyle, whiteSpace: 'nowrap', fontSize: 13 }}>
                        <strong style={{ color: '#15803D' }}>{r.found + (r.foundFromLost ?? 0)}</strong> / {r.expected} found
                        {(r.foundFromLost ?? 0) > 0 && <span style={{ color: '#0369A1', marginLeft: 8 }}>{r.foundFromLost} from lost</span>}
                        {r.missing > 0 && <span style={{ color: '#B91C1C', marginLeft: 8 }}>{r.missing} missing</span>}
                        {r.misplaced > 0 && <span style={{ color: '#B45309', marginLeft: 8 }}>{r.misplaced} misplaced</span>}
                        {r.unknown > 0 && <span style={{ color: '#6D28D9', marginLeft: 8 }}>{r.unknown} unknown</span>}
                      </td>
                      <td style={tdStyle}>
                        <StatusBadge status={r.status} />
                      </td>
                      <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>{r.countedBy}</td>
                      <td style={{ ...tdStyle, whiteSpace: 'nowrap', color: '#475569' }}>{fmtWhen(r.completedAt)}</td>
                      <td style={{ ...tdStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <Link
                          to={`/audits/sessions/${r.id}`}
                          onClick={(e) => e.stopPropagation()}
                          style={linkBtn}
                        >
                          View report
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={page} pageSize={sessions.data.pageSize} total={sessions.data.total} onPage={setPage} label="Audit pages" />
          </>
        )}
      </section>
    </div>
  );
}

// ===========================================================================
// Today
// ===========================================================================
export function TodayView(props: ViewProps & { status: string; planId: string; onFilter: (status: string, planId: string) => void }) {
  const { branchId, refreshKey, onOpenTask, onAssign, status, planId, onFilter, lookups } = props;
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const summaryUrl = `/api/audits/summary${branchId ? `?branch=${branchId}` : ''}`;
  const summary = useLoader<AuditSummary>(summaryUrl, [refreshKey]);
  const today = summary.data?.today;
  const taskUrl = useMemo(() => {
    if (!today) return null;
    const qs = new URLSearchParams({ page: String(page), pageSize: '25' });
    if (status === 'overdue') qs.set('status', 'overdue');
    else {
      qs.set('date', today);
      if (status !== 'all') qs.set('status', status);
    }
    if (planId) qs.set('planId', planId);
    if (branchId) qs.set('branch', branchId);
    return `/api/audits/tasks?${qs.toString()}`;
  }, [today, page, status, planId, branchId]);
  const tasks = useLoader<TasksResponse>(taskUrl, [refreshKey]);

  // Live refresh while anything is being counted
  useEffect(() => {
    if (!summary.data || summary.data.kpis.inProgress === 0) return;
    const t = window.setInterval(() => {
      void summary.reload();
      void tasks.reload();
    }, 15_000);
    return () => window.clearInterval(t);
  }, [summary, tasks]);

  useEffect(() => setPage(1), [status, planId, branchId]);

  if (summary.error) return <ErrorBanner message={summary.error} onRetry={() => void summary.reload()} />;
  const k = summary.data?.kpis;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {!k ? (
        <CardSkeleton lines={2} />
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }} data-testid="audit-kpis">
          <KpiTile label="Due today" value={k.dueToday.toLocaleString('en-US')} sub={`${k.dueBranches} branch${k.dueBranches === 1 ? '' : 'es'}`} onClick={() => onFilter('all', '')} />
          <KpiTile label="In progress" value={k.inProgress.toLocaleString('en-US')} sub={`${k.liveSessions} live on handhelds`} color="#126B34" onClick={() => onFilter('in_progress', '')} />
          <KpiTile label="Completed today" value={(k.completedToday ?? 0).toLocaleString('en-US')} sub="direct & scheduled · auto-approved" color="#126B34" onClick={() => navigate('/audits/sessions')} />
          <KpiTile
            label="Overdue"
            value={k.overdue.toLocaleString('en-US')}
            sub={k.overdue > 0 ? `oldest ${k.oldestOverdueDays} day${k.oldestOverdueDays === 1 ? '' : 's'}` : 'none'}
            color="#A61B1B"
            onClick={() => onFilter('overdue', '')}
          />
          <KpiTile
            label="Coverage · 30 days"
            value={`${k.coveragePct}%`}
            sub={`${k.coverageAudited} of ${k.coverageTotal} locations · target 100%`}
            onClick={() => navigate('/locations')}
          />
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
        <section style={{ ...cardStyle, flex: '999 1 640px' }} aria-label="Today's tasks">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
            <h2 style={h2Style}>
              {status === 'overdue' ? 'Overdue tasks' : `Today's tasks · ${today ? fmtDay(today) : '…'}`}
            </h2>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select aria-label="Filter by status" value={status} onChange={(e) => onFilter(e.target.value, planId)} style={inputStyle}>
                <option value="all">All statuses</option>
                <option value="not_started">Not started</option>
                <option value="in_progress">In progress</option>
                <option value="on_hold">On hold</option>
                <option value="to_review">To review</option>
                <option value="approved">Approved</option>
                <option value="overdue">Overdue (any day)</option>
              </select>
              <select aria-label="Filter by plan" value={planId} onChange={(e) => onFilter(status, e.target.value)} style={inputStyle}>
                <option value="">All plans</option>
                {(lookups?.plans ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {lookups?.permissions.plan && (
                <button type="button" style={disabledStyle(smallBtn, selected.size === 0)} disabled={selected.size === 0} onClick={() => onAssign(Array.from(selected))}>
                  Assign selected ({selected.size})
                </button>
              )}
            </div>
          </div>
          {tasks.error ? (
            <ErrorBanner message={tasks.error} onRetry={() => void tasks.reload()} />
          ) : !tasks.data ? (
            <TableSkeleton rows={6} columns={6} />
          ) : (
            <>
              <TasksTable
                items={tasks.data.items}
                selected={selected}
                selectable={!!lookups?.permissions.plan}
                showDue={status === 'overdue'}
                onToggle={(id) =>
                  setSelected((prev) => {
                    const n = new Set(prev);
                    if (n.has(id)) n.delete(id);
                    else n.add(id);
                    return n;
                  })
                }
                onToggleAll={(c) => setSelected(c ? new Set(tasks.data!.items.map((i) => i.id)) : new Set())}
                onOpen={onOpenTask}
                emptyText={status === 'overdue' ? 'Nothing overdue.' : 'No audit tasks due today for this filter.'}
              />
              <Pager page={page} pageSize={tasks.data.pageSize} total={tasks.data.total} onPage={setPage} label="Task pages" />
            </>
          )}
        </section>

        <div style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section style={cardStyle} aria-label="Active plans">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={h2Style}>Active plans</h2>
              <Link to="/audits/plans" style={{ fontSize: 13, fontWeight: 600 }}>
                All plans
              </Link>
            </div>
            {!summary.data ? (
              <CardSkeleton lines={3} />
            ) : summary.data.activePlans.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>No active plans. Create one with + New audit plan.</p>
            ) : (
              summary.data.activePlans.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onFilter('all', p.id)}
                  style={{ textAlign: 'left', border: '1px solid #EEF1F6', borderRadius: 12, padding: 12, background: '#FFFFFF', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 6, font: 'inherit', color: 'inherit' }}
                >
                  <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8, width: '100%' }}>
                    <strong style={{ fontSize: 14 }}>{p.name}</strong>
                    <TypeBadge type={p.type} label={p.typeLabel} />
                  </span>
                  <span style={{ fontSize: 12, color: '#4A5A78' }}>{p.rule}</span>
                  <span style={{ fontSize: 12, color: '#6B7A95', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.scope}</span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', fontSize: 12 }}>
                    <span className="tabular-nums">
                      {p.progressPct}% · {p.done}/{p.total}
                    </span>
                    <span style={{ flex: 1 }}>
                      <ProgressBar pct={p.progressPct} label={`${p.name} progress`} />
                    </span>
                  </span>
                </button>
              ))
            )}
          </section>
          <section style={cardStyle} aria-label="Next 7 days">
            <h2 style={h2Style}>Next 7 days</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 6 }}>
              {(summary.data?.next7 ?? []).map((d) => (
                <button
                  key={d.day}
                  type="button"
                  onClick={() => navigate(`/audits/calendar?day=${d.day}`)}
                  title={`${fmtDay(d.day)}: ${d.n} tasks`}
                  style={{ border: '1px solid #EEF1F6', borderRadius: 10, background: d.n > 0 ? '#F0FDF4' : '#FFFFFF', padding: '8px 2px', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}
                >
                  <span style={{ fontSize: 11, color: '#6B7A95' }}>{fmtDay(d.day, { weekday: 'short' })}</span>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>{fmtDay(d.day, { day: 'numeric' })}</span>
                  <span className="tabular-nums" style={{ fontFamily: HEADING_FONT, fontSize: 16, fontWeight: 800, color: d.n > 0 ? '#126B34' : '#9AA6BC' }}>
                    {d.n}
                  </span>
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

// ===========================================================================
// Plans
// ===========================================================================
export function PlansView({ branchId, refreshKey, lookups, onEditPlan, onChanged }: ViewProps) {
  const plans = useLoader<{ items: PlanListItem[] }>(`/api/audits/plans${branchId ? `?branch=${branchId}` : ''}`, [refreshKey]);
  const [endFor, setEndFor] = useState<PlanListItem | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const canPlan = lookups?.permissions.plan ?? false;

  async function act(p: PlanListItem, action: string, body?: unknown) {
    setError(null);
    try {
      const r = await auditsJson<{ tasksCreated?: number; cancelledTasks?: number; code?: string }>(`/api/audits/plans/${p.id}/${action}`, { body: body ?? {} });
      const msg =
        action === 'generate'
          ? `Generated ${r.tasksCreated ?? 0} new task(s) for ${p.name}.`
          : action === 'end'
            ? `Ended ${p.name}; ${r.cancelledTasks ?? 0} future task(s) cancelled.`
            : action === 'duplicate'
              ? `Duplicated as ${r.code} (paused, edit then resume).`
              : `${action === 'pause' ? 'Paused' : 'Resumed'} ${p.name}.`;
      onChanged(msg);
      setEndFor(null);
      setReason('');
      void plans.reload();
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setError((err as Error).message);
    }
  }

  if (plans.error) return <ErrorBanner message={plans.error} onRetry={() => void plans.reload()} />;
  return (
    <section style={cardStyle} aria-label="Audit plans">
      {error && <Notice tone="error" onDismiss={() => setError(null)}>{error}</Notice>}
      {!plans.data ? (
        <TableSkeleton rows={4} columns={7} />
      ) : plans.data.items.length === 0 ? (
        <EmptyState module="audits" message="No audit plans yet. Create one with + New audit plan." />
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 980 }}>
            <thead>
              <tr>
                <th style={thStyle}>Plan</th>
                <th style={thStyle}>Type</th>
                <th style={thStyle}>Scope</th>
                <th style={thStyle}>Rule</th>
                <th style={thStyle}>Assigned</th>
                <th style={thStyle}>Progress</th>
                <th style={thStyle}>Next due</th>
                <th style={thStyle}>Status</th>
                {canPlan && <th style={thStyle}>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {plans.data.items.map((p) => (
                <tr key={p.id} style={{ background: p.status === 'ended' ? '#F7F9FC' : undefined }}>
                  <td style={tdStyle}>
                    <strong>{p.name}</strong>
                    <div style={{ fontSize: 12, color: '#6B7A95' }}>
                      {p.code} · {p.openTasks} open task{p.openTasks === 1 ? '' : 's'}
                    </div>
                  </td>
                  <td style={tdStyle}>
                    <TypeBadge type={p.type} label={p.typeLabel} />
                  </td>
                  <td style={{ ...tdStyle, maxWidth: 220 }}>
                    <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.scope}</div>
                    <div style={{ fontSize: 12, color: '#6B7A95' }}>{p.categories}</div>
                  </td>
                  <td style={{ ...tdStyle, maxWidth: 220, fontSize: 12 }}>
                    {p.rule}
                    {p.tolerancePct !== null && <div style={{ color: '#6B7A95' }}>Tolerance {p.tolerancePct}%{p.requiresApproval ? '' : ' · auto-approve'}</div>}
                  </td>
                  <td style={tdStyle}>{p.assignedTo}</td>
                  <td style={{ ...tdStyle, minWidth: 140 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="tabular-nums">{p.progressPct}%</span>
                      <span style={{ flex: 1 }}>
                        <ProgressBar pct={p.progressPct} label={`${p.name} progress`} />
                      </span>
                    </div>
                  </td>
                  <td style={tdStyle}>{p.nextDue ? fmtDay(p.nextDue) : '—'}</td>
                  <td style={tdStyle}>
                    <span style={{ fontWeight: 600, color: p.status === 'active' ? '#126B34' : p.status === 'paused' ? '#8A4B00' : '#4A5A78' }}>
                      {p.status === 'active' ? 'Active' : p.status === 'paused' ? 'Paused' : 'Ended'}
                    </span>
                  </td>
                  {canPlan && (
                    <td style={tdStyle}>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {p.status !== 'ended' && (
                          <button type="button" style={smallBtn} onClick={() => onEditPlan(p.id)} aria-label={`Edit ${p.name}`}>
                            Edit
                          </button>
                        )}
                        {p.status === 'active' && (
                          <>
                            <button type="button" style={smallBtn} onClick={() => void act(p, 'generate')} aria-label={`Generate now for ${p.name}`}>
                              Generate now
                            </button>
                            <button type="button" style={smallBtn} onClick={() => void act(p, 'pause')} aria-label={`Pause ${p.name}`}>
                              Pause
                            </button>
                          </>
                        )}
                        {p.status === 'paused' && (
                          <button type="button" style={smallBtn} onClick={() => void act(p, 'resume')} aria-label={`Resume ${p.name}`}>
                            Resume
                          </button>
                        )}
                        <button type="button" style={smallBtn} onClick={() => void act(p, 'duplicate')} aria-label={`Duplicate ${p.name}`}>
                          Duplicate
                        </button>
                        {p.status !== 'ended' && (
                          <button type="button" style={{ ...smallBtn, color: '#B91C1C' }} onClick={() => setEndFor(p)} aria-label={`End ${p.name}`}>
                            End
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {endFor && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', padding: 12, borderRadius: 10, background: '#FDECEC' }} role="group" aria-label={`End ${endFor.name}`}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600, flex: '1 1 260px' }}>
            Reason for ending {endFor.name}
            <input value={reason} onChange={(e) => setReason(e.target.value)} style={inputStyle} placeholder="e.g. Replaced by a new plan" />
          </label>
          <button type="button" style={smallBtn} onClick={() => setEndFor(null)}>
            Keep plan
          </button>
          <button
            type="button"
            style={disabledStyle({ ...smallBtn, background: '#DC2626', color: '#FFFFFF', border: 0 }, !reason.trim())}
            disabled={!reason.trim()}
            onClick={() => void act(endFor, 'end', { reason })}
          >
            End plan
          </button>
        </div>
      )}
    </section>
  );
}

// ===========================================================================
// Calendar
// ===========================================================================
export function CalendarView({ branchId, refreshKey, lookups, onOpenTask, onAssign, initialDay }: ViewProps & { initialDay: string | null }) {
  const [month, setMonth] = useState<string>(() => (initialDay ? initialDay.slice(0, 7) : new Date().toISOString().slice(0, 7)));
  const [day, setDay] = useState<string | null>(initialDay);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const cal = useLoader<CalendarResponse>(`/api/audits/calendar?month=${month}${branchId ? `&branch=${branchId}` : ''}`, [refreshKey]);
  const dayTasks = useLoader<TasksResponse>(
    day ? `/api/audits/tasks?date=${day}&pageSize=200${branchId ? `&branch=${branchId}` : ''}` : null,
    [refreshKey],
  );
  useEffect(() => {
    if (!day && cal.data) setDay(cal.data.today.startsWith(month) ? cal.data.today : `${month}-01`);
  }, [cal.data, day, month]);

  const shift = (delta: number) => {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    setMonth(d.toISOString().slice(0, 7));
    setDay(null);
  };
  if (cal.error) return <ErrorBanner message={cal.error} onRetry={() => void cal.reload()} />;
  const days = cal.data?.days ?? [];
  const lead = days.length > 0 ? (new Date(`${days[0].day}T00:00:00Z`).getUTCDay() + 6) % 7 : 0;
  const monthLabel = new Date(`${month}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
      <section style={{ ...cardStyle, flex: '1 1 460px' }} aria-label="Audit calendar">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2 style={h2Style}>{monthLabel}</h2>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" style={smallBtn} aria-label="Previous month" onClick={() => shift(-1)}>
              ‹
            </button>
            <button type="button" style={smallBtn} aria-label="Next month" onClick={() => shift(1)}>
              ›
            </button>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 6 }}>
          {DOW_LABELS.map((d) => (
            <span key={d} style={{ fontSize: 11, fontWeight: 600, color: '#6B7A95', textAlign: 'center' }}>
              {d}
            </span>
          ))}
          {Array.from({ length: lead }, (_, i) => (
            <span key={`b${i}`} />
          ))}
          {days.map((d) => {
            const isSel = d.day === day;
            const isToday = d.day === cal.data?.today;
            const tone = d.overdue > 0 ? '#FDECEC' : d.total === 0 ? '#FFFFFF' : d.done === d.total ? '#DCFCE7' : '#F0FDF4';
            return (
              <button
                key={d.day}
                type="button"
                onClick={() => setDay(d.day)}
                aria-pressed={isSel}
                title={`${fmtDay(d.day)}: ${d.total} tasks${d.overdue ? `, ${d.overdue} overdue` : ''}`}
                style={{
                  minHeight: 58,
                  border: isSel ? `2px solid ${GREEN}` : isToday ? '1.5px solid #1F5EFF' : '1px solid #EEF1F6',
                  borderRadius: 10,
                  background: tone,
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  padding: 6,
                  gap: 2,
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 600 }}>{Number(d.day.slice(8))}</span>
                {d.total > 0 && (
                  <span className="tabular-nums" style={{ fontSize: 12, color: d.overdue ? '#A61B1B' : '#126B34', fontWeight: 700 }}>
                    {d.total}
                  </span>
                )}
                {d.review > 0 && <span style={{ fontSize: 10, color: '#035C8F' }}>{d.review} review</span>}
              </button>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 11, color: '#6B7A95' }}>
          <span>■ Green: planned / done</span>
          <span style={{ color: '#A61B1B' }}>■ Red: overdue</span>
          <span style={{ color: '#1F5EFF' }}>□ Today</span>
        </div>
      </section>
      <section style={{ ...cardStyle, flex: '999 1 560px' }} aria-label="Tasks on selected day">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <h2 style={h2Style}>
            {day ? `${fmtDay(day)} · ${dayTasks.data?.total ?? '…'} task${dayTasks.data?.total === 1 ? '' : 's'}` : 'Choose a day'}
          </h2>
          {lookups?.permissions.plan && (
            <button type="button" style={disabledStyle(smallBtn, selected.size === 0)} disabled={selected.size === 0} onClick={() => onAssign(Array.from(selected))}>
              Assign selected ({selected.size})
            </button>
          )}
        </div>
        {day && !dayTasks.data ? (
          <TableSkeleton rows={4} columns={6} />
        ) : (
          <TasksTable
            items={dayTasks.data?.items ?? []}
            selected={selected}
            selectable={!!lookups?.permissions.plan}
            onToggle={(id) =>
              setSelected((prev) => {
                const n = new Set(prev);
                if (n.has(id)) n.delete(id);
                else n.add(id);
                return n;
              })
            }
            onToggleAll={(c) => setSelected(c ? new Set((dayTasks.data?.items ?? []).map((i) => i.id)) : new Set())}
            onOpen={onOpenTask}
            emptyText="No audit tasks on this day."
          />
        )}
      </section>
    </div>
  );
}

// ===========================================================================
// To review
// ===========================================================================
export function ReviewView({ branchId, refreshKey, lookups }: ViewProps) {
  const navigate = useNavigate();
  const [overOnly, setOverOnly] = useState(false);
  const [planId, setPlanId] = useState('');
  const rv = useLoader<{ items: ReviewItem[]; onHold: ReviewItem[]; canApprove: boolean }>(
    `/api/audits/review?${new URLSearchParams({ ...(branchId ? { branch: branchId } : {}), ...(overOnly ? { overTolerance: 'true' } : {}), ...(planId ? { planId } : {}) }).toString()}`,
    [refreshKey],
  );
  if (rv.error) return <ErrorBanner message={rv.error} onRetry={() => void rv.reload()} />;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <section style={cardStyle} aria-label="Audits waiting for approval">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <h2 style={h2Style}>Waiting for approval · {rv.data?.items.length ?? '…'}</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <select aria-label="Filter by plan" value={planId} onChange={(e) => setPlanId(e.target.value)} style={inputStyle}>
              <option value="">All plans</option>
              {(lookups?.plans ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input type="checkbox" checked={overOnly} onChange={(e) => setOverOnly(e.target.checked)} />
              Over tolerance only
            </label>
          </div>
        </div>
        {!rv.data ? (
          <TableSkeleton rows={4} columns={6} />
        ) : rv.data.items.length === 0 ? (
          <EmptyState module="audits" message="Nothing waiting for approval." />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 860 }}>
              <thead>
                <tr>
                  <th style={thStyle}>Audit</th>
                  <th style={thStyle}>Location</th>
                  <th style={thStyle}>Found</th>
                  <th style={thStyle}>Missing</th>
                  <th style={thStyle}>Value missing</th>
                  <th style={thStyle}>Submitted</th>
                </tr>
              </thead>
              <tbody>
                {rv.data.items.map((r) => (
                  <tr key={r.id}>
                    <td style={tdStyle}>
                      <button type="button" style={linkBtn} onClick={() => navigate(`/audits/sessions/${r.id}`)}>
                        {r.code}
                      </button>
                      {r.countedByMe && <div style={{ fontSize: 11, color: '#8A4B00' }}>You counted this</div>}
                    </td>
                    <td style={{ ...tdStyle, maxWidth: 300 }}>
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.locationLabel}</div>
                      <div style={{ fontSize: 12, color: '#6B7A95' }}>{r.planName ?? 'Spot / re-audit'}</div>
                    </td>
                    <td style={tdStyle} className="tabular-nums">
                      {r.found.toLocaleString('en-US')} of {r.expected.toLocaleString('en-US')}
                    </td>
                    <td style={{ ...tdStyle, color: r.missing > 0 ? (r.overTolerance ? '#A61B1B' : '#8A4B00') : '#126B34', fontWeight: 600 }} className="tabular-nums">
                      {r.missing.toLocaleString('en-US')} ({r.missingPct}%)
                      {r.overTolerance && <div style={{ fontSize: 11, fontWeight: 500 }}>over {r.tolerancePct}% tolerance</div>}
                    </td>
                    <td style={tdStyle}>{r.missingValue === null ? '—' : fmtAed(r.missingValue)}</td>
                    <td style={tdStyle}>
                      {fmtWhen(r.submittedAt)}
                      <div style={{ fontSize: 12, color: '#6B7A95' }}>{r.countedBy}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {rv.data && rv.data.onHold.length > 0 && (
        <section style={cardStyle} aria-label="On hold on handhelds">
          <h2 style={h2Style}>On hold on handhelds · {rv.data.onHold.length}</h2>
          <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>
            These audits are finished but the counter still has decisions to make or the final report to confirm on the handheld. They move here automatically when submitted.
          </p>
          {rv.data.onHold.map((r) => (
            <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13, padding: '6px 0', borderTop: '1px solid #EEF1F6', flexWrap: 'wrap' }}>
              <Link to={`/audits/sessions/${r.id}`} style={{ fontWeight: 600 }}>
                {r.code}
              </Link>
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.locationLabel}</span>
              <StatusBadge status="on_hold" />
              <span style={{ color: '#8A4B00' }}>{r.pendingDecisions} pending</span>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

// ===========================================================================
// Full audit board
// ===========================================================================
function BoardBranchTasks({ planId, branchId, branchName, refreshKey, onOpenTask }: { planId: string; branchId: string; branchName: string; refreshKey: number; onOpenTask: (id: string) => void }) {
  const tasks = useLoader<TasksResponse>(`/api/audits/tasks?planId=${planId}&branch=${branchId}&pageSize=200`, [refreshKey]);
  return (
    <section style={cardStyle} aria-label={`${branchName} locations`}>
      <h2 style={h2Style}>
        {branchName} · {tasks.data?.total ?? '…'} location{tasks.data?.total === 1 ? '' : 's'}
      </h2>
      {tasks.error ? (
        <ErrorBanner message={tasks.error} onRetry={() => void tasks.reload()} />
      ) : !tasks.data ? (
        <TableSkeleton rows={4} columns={6} />
      ) : (
        <TasksTable items={tasks.data.items} selected={new Set()} selectable={false} showDue onToggle={() => {}} onToggleAll={() => {}} onOpen={onOpenTask} />
      )}
    </section>
  );
}

export function BoardView({ branchId, refreshKey, onEditPlan, onOpenTask, lookups }: ViewProps) {
  const [planId, setPlanId] = useState('');
  const [openBranch, setOpenBranch] = useState<string | null>(null);
  const board = useLoader<BoardResponse>(`/api/audits/board?${new URLSearchParams({ ...(planId ? { planId } : {}), ...(branchId ? { branch: branchId } : {}) }).toString()}`, [refreshKey]);
  useEffect(() => {
    const t = window.setInterval(() => void board.reload(), 30_000);
    return () => window.clearInterval(t);
  }, [board]);
  if (board.error) return <ErrorBanner message={board.error} onRetry={() => void board.reload()} />;
  if (!board.data) return <CardSkeleton lines={4} />;
  if (!board.data.plan) {
    return (
      <section style={cardStyle}>
        <EmptyState module="audits" message="No full audit plan yet. A full audit counts every location in all branches at once." />
        {lookups?.permissions.plan && (
          <button type="button" style={{ ...smallBtn, alignSelf: 'center' }} onClick={() => onEditPlan(null)}>
            + New audit plan
          </button>
        )}
      </section>
    );
  }
  const t = board.data.totals!;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <section style={cardStyle} aria-label="Full audit totals">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <h2 style={h2Style}>
            {board.data.plan.name} · started {fmtDay(board.data.plan.startsOn)}
          </h2>
          {board.data.plans.length > 1 && (
            <select aria-label="Choose full audit" value={board.data.plan.id} onChange={(e) => setPlanId(e.target.value)} style={inputStyle}>
              {board.data.plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.status})
                </option>
              ))}
            </select>
          )}
        </div>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', fontSize: 13, color: '#4A5A78' }}>
          <span>
            <strong style={{ fontFamily: HEADING_FONT, fontSize: 22, color: '#0B1B3F' }}>
              {t.locationsDone}/{t.locationsTotal}
            </strong>{' '}
            locations approved
          </span>
          <span>
            {t.found.toLocaleString('en-US')} of {t.expected.toLocaleString('en-US')} assets found
          </span>
          <span style={{ color: '#A61B1B' }}>
            {t.missing.toLocaleString('en-US')} missing{t.missingValue !== null ? ` · ${fmtAed(t.missingValue)}` : ''}
          </span>
          <span>
            {t.inProgress} counting · {t.onHold} on hold · {t.toReview} to review
          </span>
        </div>
      </section>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12 }}>
        {board.data.branches.map((b) => (
          <article key={b.branchId} style={cardStyle} aria-label={`Branch ${b.branchName}`}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ ...h2Style, fontSize: 15 }}>{b.branchName}</h3>
              <span className="tabular-nums" style={{ fontWeight: 700, color: b.progressPct === 100 ? '#126B34' : '#0B1B3F' }}>
                {b.progressPct}%
              </span>
            </div>
            <ProgressBar pct={b.progressPct} label={`${b.branchName} full audit progress`} />
            <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 10px', fontSize: 13 }}>
              <dt style={{ color: '#6B7A95' }}>Locations</dt>
              <dd style={{ margin: 0 }}>
                {b.locationsDone} of {b.locationsTotal} approved
              </dd>
              <dt style={{ color: '#6B7A95' }}>Assets</dt>
              <dd style={{ margin: 0 }}>
                {b.found.toLocaleString('en-US')} / {b.expected.toLocaleString('en-US')} found
              </dd>
              <dt style={{ color: '#6B7A95' }}>Missing</dt>
              <dd style={{ margin: 0, color: b.missing ? '#A61B1B' : undefined }}>
                {b.missing.toLocaleString('en-US')}
                {b.missingValue !== null ? ` · ${fmtAed(b.missingValue)}` : ''}
              </dd>
              <dt style={{ color: '#6B7A95' }}>Now</dt>
              <dd style={{ margin: 0 }}>
                {b.inProgress} counting · {b.onHold} on hold · {b.toReview} to review · {b.notStarted} not started
              </dd>
            </dl>
            <button type="button" style={{ ...linkBtn, alignSelf: 'flex-start' }} aria-expanded={openBranch === b.branchId} onClick={() => setOpenBranch(openBranch === b.branchId ? null : b.branchId)}>
              {openBranch === b.branchId ? 'Hide locations' : 'See locations'}
            </button>
          </article>
        ))}
      </div>
      {board.data.branches
        .filter((b) => b.branchId === openBranch)
        .map((b) => (
          <BoardBranchTasks key={`${board.data!.plan!.id}:${b.branchId}`} planId={board.data!.plan!.id} branchId={b.branchId} branchName={b.branchName} refreshKey={refreshKey} onOpenTask={onOpenTask} />
        ))}
    </div>
  );
}
