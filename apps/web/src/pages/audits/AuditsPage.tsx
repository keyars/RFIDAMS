import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { useBranch } from '../../context/BranchContext';
import { SessionExpiredError } from '../../lib/apiClient';
import { auditsJson, type AuditsLookups } from './auditsApi';
import { Notice, primaryBtn, secondaryBtn } from './auditsUi';
import { BoardView, CalendarView, PlansView, ReviewView, TodayView } from './AuditsViews';
import { PlanModal } from './PlanModal';
import { AssignTasksModal } from './AssignTasksModal';
import { TaskDetailModal } from './TaskDetailModal';

type AuditTab = 'today' | 'plans' | 'calendar' | 'review' | 'board';

export function AuditsPage() {
  const { tab } = useParams<{ tab?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { selectedBranch } = useBranch();
  const branchId = selectedBranch.id !== 'all' ? selectedBranch.id : null;

  const active: AuditTab = useMemo(
    () => (tab === 'plans' || tab === 'calendar' || tab === 'review' || tab === 'board' ? tab : 'today'),
    [tab],
  );

  const [lookups, setLookups] = useState<AuditsLookups | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [reviewCount, setReviewCount] = useState<number | null>(null);

  const [planModal, setPlanModal] = useState<{ open: boolean; planId: string | null }>({ open: searchParams.get('modal') === 'new-plan', planId: null });
  const [assign, setAssign] = useState<{ open: boolean; ids: string[] }>({ open: false, ids: [] });
  const [taskId, setTaskId] = useState<string | null>(null);
  const [status, setStatus] = useState(searchParams.get('status') ?? 'all');
  const [planId, setPlanId] = useState(searchParams.get('plan') ?? '');

  const loadLookups = useCallback(async () => {
    try {
      setLookups(await auditsJson<AuditsLookups>('/api/audits/lookups'));
      setLookupError(null);
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setLookupError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void loadLookups();
  }, [loadLookups, refreshKey]);

  useEffect(() => {
    auditsJson<{ items: unknown[] }>(`/api/audits/review${branchId ? `?branch=${branchId}` : ''}`)
      .then((r) => setReviewCount(r.items.length))
      .catch(() => {});
  }, [branchId, refreshKey]);

  const onChanged = useCallback((msg?: string) => {
    if (msg) setNotice(msg);
    setRefreshKey((k) => k + 1);
  }, []);

  const closePlanModal = () => {
    setPlanModal({ open: false, planId: null });
    if (searchParams.get('modal')) {
      const next = new URLSearchParams(searchParams);
      next.delete('modal');
      setSearchParams(next, { replace: true });
    }
  };

  const tabs: Array<{ key: AuditTab; label: string }> = [
    { key: 'today', label: 'Today' },
    { key: 'plans', label: 'Plans' },
    { key: 'calendar', label: 'Calendar' },
    { key: 'review', label: reviewCount === null ? 'To review' : `To review (${reviewCount})` },
    { key: 'board', label: 'Full audit board' },
  ];

  const viewProps = {
    branchId,
    lookups,
    refreshKey,
    onOpenTask: setTaskId,
    onAssign: (ids: string[]) => setAssign({ open: true, ids }),
    onEditPlan: (id: string | null) => setPlanModal({ open: true, planId: id }),
    onChanged,
  };

  return (
    <AppShell activeModule="audits">
      <PageHeader
        module="audits"
        breadcrumbs={[{ label: 'RFID' }, { label: 'Audits' }]}
        title="Audits"
        hideSampleLabel
        actions={
          lookups?.permissions.plan ? (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" style={secondaryBtn} onClick={() => setAssign({ open: true, ids: [] })}>
                Assign tasks
              </button>
              <button type="button" style={primaryBtn} onClick={() => setPlanModal({ open: true, planId: null })}>
                + New audit plan
              </button>
            </div>
          ) : undefined
        }
      />

      <div role="tablist" aria-label="Audit views" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, borderBottom: '1px solid #E3E8F0' }}>
        {tabs.map((t) => {
          const on = active === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => navigate(`/audits/${t.key}`)}
              style={{
                height: 40,
                padding: '0 14px',
                border: 0,
                borderBottom: `2px solid ${on ? '#16A34A' : 'transparent'}`,
                background: 'transparent',
                font: '600 14px Inter, sans-serif',
                color: on ? '#126B34' : '#4A5A78',
                cursor: 'pointer',
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      <p style={{ margin: 0, fontSize: 13, color: '#4A5A78' }}>
        Counting happens only on the Chainway handheld. Here you plan, assign, follow progress and approve results.{' '}
        <Link to="/locations" style={{ textDecoration: 'underline' }}>
          Locations
        </Link>{' '}
        show each room's last audit.
      </p>

      {lookupError && <ErrorBanner message={lookupError} onRetry={() => void loadLookups()} />}
      {notice && <Notice onDismiss={() => setNotice(null)}>{notice}</Notice>}

      {active === 'today' && (
        <TodayView
          {...viewProps}
          status={status}
          planId={planId}
          onFilter={(s, p) => {
            setStatus(s);
            setPlanId(p);
          }}
        />
      )}
      {active === 'plans' && <PlansView {...viewProps} />}
      {active === 'calendar' && <CalendarView {...viewProps} initialDay={searchParams.get('day')} />}
      {active === 'review' && <ReviewView {...viewProps} />}
      {active === 'board' && <BoardView {...viewProps} />}

      <PlanModal
        open={planModal.open}
        planId={planModal.planId}
        lookups={lookups}
        onClose={closePlanModal}
        onSaved={(msg) => {
          closePlanModal();
          onChanged(msg);
        }}
      />
      <AssignTasksModal
        open={assign.open}
        lookups={lookups}
        preselected={assign.ids}
        branchId={branchId}
        onClose={() => setAssign({ open: false, ids: [] })}
        onDone={(msg) => {
          setAssign({ open: false, ids: [] });
          onChanged(msg);
        }}
      />
      <TaskDetailModal taskId={taskId} lookups={lookups} onClose={() => setTaskId(null)} onChanged={() => setRefreshKey((k) => k + 1)} />
    </AppShell>
  );
}
