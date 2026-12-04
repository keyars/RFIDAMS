import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { EmptyState } from '../../components/feedback/EmptyState';
import { useActivity } from '../../context/ActivityContext';

type AuditsTab = 'today' | 'plans' | 'calendar' | 'review' | 'board';
type AuditModal = null | 'plan' | 'editPlan' | 'assign';

const TILES = [
  { label: 'Due today', value: '22', sub: '6 branches', color: '#0B1B3F' },
  { label: 'In progress', value: '3', sub: 'live on handhelds', color: '#126B34' },
  { label: 'To review', value: '5', sub: 'submitted, need approval', color: '#8A4B00' },
  { label: 'Overdue', value: '4', sub: 'oldest 3 days', color: '#A61B1B' },
  { label: 'Coverage · 30 days', value: '86%', sub: 'target 100%', color: '#0B1B3F' },
];

const TASK_STATUS_STYLE: Record<string, [string, string, string]> = {
  'In progress': ['#E7F6EC', '#126B34', '#16A34A'],
  'To review': ['#FFF4E0', '#8A4B00', '#F59E0B'],
  'Not started': ['#EEF1F6', '#3B4A63', '#94A3B8'],
  Overdue: ['#FDECEC', '#A61B1B', '#DC2626'],
  Approved: ['#E6F3FB', '#035C8F', '#0284C7'],
};

interface AuditTask {
  id: string;
  loc: string;
  branch: string;
  expected: string;
  plan: string;
  who: string;
  pct: string;
  status: string;
}

const TASKS: AuditTask[] = [
  { id: 'T-1', loc: 'Floor 3 · IT Store', branch: 'Dubai HQ', expected: '1,000', plan: 'Daily cycle count', who: 'Auditor team A · HH-07', pct: '74%', status: 'In progress' },
  { id: 'T-2', loc: 'Admin Floor 1', branch: 'Abu Dhabi', expected: '342', plan: 'Daily cycle count', who: 'Store keeper · HH-03', pct: '92%', status: 'In progress' },
  { id: 'T-3', loc: 'Rack Zone B', branch: 'Sharjah DC', expected: '1,860', plan: 'High-value weekly', who: 'Auditor team C · HH-12', pct: '18%', status: 'In progress' },
  { id: 'T-4', loc: 'Floor 2 · Finance', branch: 'Dubai HQ', expected: '1,191', plan: 'Daily cycle count', who: 'Auditor team A · HH-09', pct: '100%', status: 'To review' },
  { id: 'T-5', loc: 'Clinic Store', branch: 'Al Ain', expected: '688', plan: 'Blind audit · Medical', who: 'Auditor team D', pct: '0%', status: 'Not started' },
  { id: 'T-6', loc: 'Yard Section 4', branch: 'Jebel Ali Yard', expected: '214', plan: 'Daily cycle count', who: 'Unassigned', pct: '0%', status: 'Overdue' },
  { id: 'T-7', loc: 'Records Store', branch: 'Dubai HQ', expected: '12,980', plan: 'High-value weekly', who: 'Auditor team B', pct: '0%', status: 'Not started' },
  { id: 'T-8', loc: 'Workshop', branch: 'Fujairah Site', expected: '402', plan: 'Daily cycle count', who: 'Site lead · HH-15', pct: '100%', status: 'Approved' },
];

const ACTIVE_PLANS = [
  { name: 'Daily cycle count', type: 'Cycle count', tBg: '#E7F6EC', tFg: '#126B34', rule: 'Every location every 30 days · weighted by value', pct: '86%', meta: '86% of locations covered this cycle' },
  { name: 'High-value weekly', type: 'Scheduled', tBg: '#E6F3FB', tFg: '#035C8F', rule: 'IT, Medical, Vehicles · every 7 days', pct: '64%', meta: 'Week 49 · 64% done' },
  { name: 'Medical blind audit', type: 'Blind', tBg: '#F5E8FB', tFg: '#7E1690', rule: 'Counters don’t see the expected list', pct: '20%', meta: 'Al Ain · 1 of 5 rooms' },
];

const NEXT_7_DAYS = [
  { d: 'Fri', n: 18, highlight: true },
  { d: 'Sat', n: 6, highlight: false },
  { d: 'Sun', n: 5, highlight: false },
  { d: 'Mon', n: 24, highlight: false },
  { d: 'Tue', n: 23, highlight: false },
  { d: 'Wed', n: 22, highlight: false },
  { d: 'Thu', n: 21, highlight: false },
];

const PLAN_TYPE_STYLE: Record<string, [string, string]> = {
  'Cycle count': ['#E7F6EC', '#126B34'],
  Scheduled: ['#E6F3FB', '#035C8F'],
  Blind: ['#F5E8FB', '#7E1690'],
  Full: ['#FFF0E6', '#9A3A06'],
  Spot: ['#EEF1F6', '#3B4A63'],
};

const PLAN_STATUS_STYLE: Record<string, [string, string]> = {
  Active: ['#E7F6EC', '#126B34'],
  Paused: ['#FFF4E0', '#8A4B00'],
  Running: ['#E6F3FB', '#035C8F'],
  Finished: ['#EEF1F6', '#3B4A63'],
};

const PLAN_ROWS = [
  { name: 'Daily cycle count', type: 'Cycle count', scope: 'All branches', rule: 'Every location every 30 days · by value', pct: '86%', status: 'Active' },
  { name: 'High-value weekly', type: 'Scheduled', scope: 'IT, Medical, Vehicles', rule: 'Every 7 days', pct: '64%', status: 'Active' },
  { name: 'Medical blind audit', type: 'Blind', scope: 'Al Ain · Clinic', rule: 'Counters don’t see expected list', pct: '20%', status: 'Active' },
  { name: 'Year-end full audit 2026', type: 'Full', scope: 'All branches · moves frozen', rule: '1–15 Dec 2026', pct: '63%', status: 'Running' },
  { name: 'Tools spot check', type: 'Spot', scope: 'Sharjah DC · Tools', rule: 'One-off', pct: '100%', status: 'Finished' },
  { name: 'Fujairah weekend count', type: 'Cycle count', scope: 'Fujairah Site', rule: 'Every 14 days', pct: '40%', status: 'Paused' },
];

const DOWS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const CAL_COUNTS = [0, 21, 22, 22, 18, 6, 5, 24, 23, 22, 21, 18, 6, 5, 24, 23, 22, 21, 18, 6, 5, 24, 23, 22, 21, 18, 6, 5, 24, 23, 22, 21];

interface CalDay {
  key: string;
  n: string;
  has: boolean;
  tasks: string;
  done: string;
  late: string;
  op: number;
  today: boolean;
}

function buildCalendarDays(): CalDay[] {
  const days: CalDay[] = [
    { key: 'prev-30', n: '30', has: false, tasks: '', done: '0%', late: '0%', op: 0.4, today: false },
  ];
  for (let d = 1; d <= 31; d++) {
    const past = d < 3;
    const today = d === 3;
    const c = CAL_COUNTS[d];
    days.push({
      key: `dec-${d}`,
      n: String(d),
      has: c > 0,
      tasks: String(c),
      done: past ? (d === 1 ? '91%' : '86%') : today ? '18%' : '0%',
      late: past ? (d === 1 ? '9%' : '14%') : '0%',
      op: 1,
      today,
    });
  }
  for (let e = 1; e <= 3; e++) {
    days.push({ key: `next-${e}`, n: String(e), has: false, tasks: '', done: '0%', late: '0%', op: 0.4, today: false });
  }
  return days;
}

const CAL_DAYS = buildCalendarDays();

const REVIEW_ROWS = [
  { id: 'AUD-2041', loc: 'Floor 2 · Finance', branch: 'Dubai HQ', found: '1,188 of 1,191', missing: '3', mFg: '#A61B1B', value: 'AED 14,850', when: 'Today 09:21 · Auditor team A' },
  { id: 'AUD-2040', loc: 'Workshop Bay 2', branch: 'Fujairah Site', found: '402 of 402', missing: '0', mFg: '#126B34', value: '—', when: 'Today 08:55 · Site lead' },
  { id: 'AUD-2039', loc: 'Records Store B', branch: 'Dubai HQ', found: '6,488 of 6,512', missing: '24', mFg: '#A61B1B', value: 'AED 9,600', when: 'Yesterday 17:40 · Auditor team B' },
  { id: 'AUD-2038', loc: 'Clinic Room 3', branch: 'Al Ain', found: '211 of 212', missing: '1', mFg: '#A61B1B', value: 'AED 38,000', when: 'Yesterday 16:10 · Auditor team D' },
  { id: 'AUD-2037', loc: 'Rack Zone A', branch: 'Sharjah DC', found: '1,734 of 1,740', missing: '6', mFg: '#A61B1B', value: 'AED 2,310', when: 'Yesterday 15:02 · Auditor team C' },
];

const BRANCH_CARDS = [
  { name: 'Dubai HQ', pct: 71, locs: '1,402 / 1,980', dev: '5 handhelds', missing: '412' },
  { name: 'Abu Dhabi', pct: 82, locs: '846 / 1,030', dev: '3 handhelds', missing: '96' },
  { name: 'Al Ain', pct: 58, locs: '231 / 398', dev: '2 handhelds', missing: '41' },
  { name: 'Sharjah DC', pct: 44, locs: '402 / 914', dev: '2 handhelds', missing: '118' },
  { name: 'Jebel Ali Yard', pct: 39, locs: '96 / 246', dev: '1 handheld', missing: '27' },
  { name: 'Fujairah Site', pct: 29, locs: '85 / 294', dev: '1 handheld', missing: '9' },
];

const PLAN_TYPES = [
  { name: 'Cycle count', sub: 'Rotate through all locations' },
  { name: 'Scheduled', sub: 'Fixed locations on a schedule' },
  { name: 'Full', sub: 'Everything at once' },
  { name: 'Spot', sub: 'One-off check' },
  { name: 'Blind', sub: 'Counters can’t see the expected list' },
];

export function AuditsPage() {
  const { tab } = useParams<{ tab?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { recordActivity } = useActivity();

  const viewState = searchParams.get('state');
  const modalParam = searchParams.get('modal');

  const activeTab: AuditsTab = useMemo(() => {
    if (tab === 'plans' || tab === 'calendar' || tab === 'review' || tab === 'board') return tab;
    return 'today';
  }, [tab]);

  const [branchFilter, setBranchFilter] = useState<'All branches' | 'Dubai HQ' | 'Abu Dhabi'>('All branches');
  const [statusFilter, setStatusFilter] = useState<'All statuses' | 'In progress' | 'To review' | 'Overdue'>('All statuses');
  const [modal, setModal] = useState<AuditModal>(() =>
    modalParam === 'new-plan' ? 'plan' : modalParam === 'assign' ? 'assign' : null,
  );

  useEffect(() => {
    if (modalParam === 'new-plan') {
      setModal('plan');
    } else if (modalParam === 'assign') {
      setModal('assign');
    }
  }, [modalParam]);
  const [planName, setPlanName] = useState('');
  const [planType, setPlanType] = useState('Cycle count');
  const [ruleApprove, setRuleApprove] = useState(true);
  const [ruleFreeze, setRuleFreeze] = useState(false);
  const [ruleBlind, setRuleBlind] = useState(false);
  const [rulePhoto, setRulePhoto] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);

  const filteredTasks = useMemo(
    () =>
      TASKS.filter((t) => {
        if (branchFilter !== 'All branches' && t.branch !== branchFilter) return false;
        if (statusFilter !== 'All statuses' && t.status !== statusFilter) return false;
        return true;
      }),
    [branchFilter, statusFilter]
  );

  const boardCirc = 2 * Math.PI * 56;
  const boardDash = `${(boardCirc * 0.63).toFixed(1)} ${boardCirc.toFixed(1)}`;

  const openModal = (kind: AuditModal) => {
    if (kind === 'plan') {
      setPlanName('');
      setPlanType('Cycle count');
    } else if (kind === 'editPlan') {
      setPlanName('Daily cycle count');
      setPlanType('Cycle count');
    }
    setModal(kind);
  };

  const modalTitle =
    modal === 'plan'
      ? 'New audit plan'
      : modal === 'editPlan'
      ? 'Edit plan: Daily cycle count'
      : 'Assign tasks';
  const modalSub =
    modal === 'plan'
      ? 'Creates tasks automatically for handhelds'
      : modal === 'editPlan'
      ? 'Changes apply from tomorrow’s tasks'
      : 'Today · 3 unassigned or overdue tasks';
  const modalBtn =
    modal === 'plan' ? 'Create plan' : modal === 'editPlan' ? 'Save plan' : 'Assign 3 tasks';

  const handleModalSubmit = () => {
    if (modal === 'plan' || modal === 'editPlan') {
      recordActivity({
        who: 'Company Admin',
        module: 'audits',
        summary: `${modal === 'plan' ? 'Created' : 'Updated'} audit plan "${planName || 'Daily cycle count'}" (${planType})`,
        from: 'Web admin',
        relatedPath: '/audits/plans',
        relatedLabel: planName || 'Daily cycle count',
      });
      setFeedback(`Saved audit plan "${planName || 'Daily cycle count'}". Tasks for tomorrow are generated at 02:00.`);
    } else if (modal === 'assign') {
      recordActivity({
        who: 'Company Admin',
        module: 'audits',
        summary: 'Assigned 3 overdue/unassigned audit tasks to Auditor team B',
        from: 'Web admin',
        relatedPath: '/audits/today',
        relatedLabel: 'Today’s tasks',
      });
      setFeedback('Assigned 3 tasks to Auditor team B (synced to branch handhelds).');
    }
    setModal(null);
  };

  return (
    <AppShell activeModule="audits">
      <PageHeader
        module="audits"
        breadcrumbs={[{ label: 'RFID' }, { label: 'Audits' }]}
        title="Audits"
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              onClick={() => openModal('assign')}
              style={{
                height: 40,
                padding: '0 14px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                background: '#FFFFFF',
                font: '600 14px Inter, sans-serif',
                color: '#0B1B3F',
                cursor: 'pointer',
              }}
            >
              Assign tasks
            </button>
            <button
              type="button"
              onClick={() => openModal('plan')}
              style={{
                height: 40,
                padding: '0 16px',
                border: 0,
                borderRadius: 10,
                background: '#1F5EFF',
                font: '600 14px Inter, sans-serif',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              + New audit plan
            </button>
          </div>
        }
      />

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Audits"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 4,
          borderBottom: '1px solid #E3E8F0',
        }}
      >
        {(
          [
            { key: 'today', name: 'Today', badge: '' },
            { key: 'plans', name: 'Plans', badge: '' },
            { key: 'calendar', name: 'Calendar', badge: '' },
            { key: 'review', name: 'To review', badge: '5' },
            { key: 'board', name: 'Full audit board', badge: '' },
          ] as const
        ).map((t) => {
          const on = activeTab === t.key;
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
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                cursor: 'pointer',
              }}
            >
              {t.name}
              {t.badge && (
                <span
                  style={{
                    padding: '2px 7px',
                    borderRadius: 999,
                    background: '#FFF4E0',
                    color: '#8A4B00',
                    fontSize: 11,
                  }}
                >
                  {t.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {feedback && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: '#EAF7EF',
            color: '#126B34',
            fontSize: 13,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{feedback}</span>
          <button
            type="button"
            aria-label="Dismiss notice"
            onClick={() => setFeedback(null)}
            style={{ border: 0, background: 'transparent', color: '#126B34', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {viewState === 'error' ? (
        <ErrorBanner
          message="Could not load audit schedules. Retry to reload today’s tasks and audit plans."
          onRetry={() => navigate(`/audits/${activeTab}`)}
        />
      ) : viewState === 'loading' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={3} />
          <TableSkeleton rows={6} columns={5} />
        </div>
      ) : (
        <>
          {/* TODAY TAB */}
          {activeTab === 'today' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
                {TILES.map((t) => (
                  <div
                    key={t.label}
                    style={{
                      padding: 14,
                      borderRadius: 12,
                      background: '#FFFFFF',
                      border: '1px solid #E3E8F0',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 600, color: '#4A5A78' }}>{t.label}</span>
                    <span
                      style={{
                        fontFamily: "'Plus Jakarta Sans', sans-serif",
                        fontSize: 24,
                        fontWeight: 800,
                        color: t.color,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {t.value}
                    </span>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>{t.sub}</span>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
                <section
                  aria-label="Today's audit tasks"
                  style={{
                    flex: '999 1 622px',
                    minWidth: 0,
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: '14px 16px' }}>
                    <h2 style={{ margin: 0, flex: 1, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                      Today&apos;s tasks{' '}
                      <span style={{ fontSize: 13, fontWeight: 500, color: '#6B7A95' }}>· Thu 3 Dec</span>
                    </h2>
                    <button
                      type="button"
                      onClick={() =>
                        setBranchFilter((b) =>
                          b === 'All branches' ? 'Dubai HQ' : b === 'Dubai HQ' ? 'Abu Dhabi' : 'All branches'
                        )
                      }
                      style={{
                        height: 34,
                        padding: '0 12px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 9,
                        background: '#FFFFFF',
                        font: '500 13px Inter, sans-serif',
                        color: '#33415C',
                        cursor: 'pointer',
                      }}
                    >
                      {branchFilter} ▾
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setStatusFilter((s) =>
                          s === 'All statuses'
                            ? 'In progress'
                            : s === 'In progress'
                            ? 'To review'
                            : s === 'To review'
                            ? 'Overdue'
                            : 'All statuses'
                        )
                      }
                      style={{
                        height: 34,
                        padding: '0 12px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 9,
                        background: '#FFFFFF',
                        font: '500 13px Inter, sans-serif',
                        color: '#33415C',
                        cursor: 'pointer',
                      }}
                    >
                      {statusFilter} ▾
                    </button>
                  </div>

                  {filteredTasks.length === 0 ? (
                    <div style={{ padding: 24 }}>
                      <EmptyState
                        module="audits"
                        message="No audit tasks match these filters."
                        action={
                          <button
                            type="button"
                            onClick={() => {
                              setBranchFilter('All branches');
                              setStatusFilter('All statuses');
                            }}
                            style={{
                              height: 36,
                              padding: '0 14px',
                              border: '1px solid #D5DCE8',
                              borderRadius: 10,
                              background: '#FFFFFF',
                              font: '600 13px Inter, sans-serif',
                              color: '#0B1B3F',
                              cursor: 'pointer',
                            }}
                          >
                            Reset filters
                          </button>
                        }
                      />
                    </div>
                  ) : (
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', minWidth: 700, borderCollapse: 'collapse', fontSize: 13 }}>
                        <thead>
                          <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                            <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Location</th>
                            <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Plan</th>
                            <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Assigned</th>
                            <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Progress</th>
                            <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredTasks.map((k) => {
                            const [sBg, sFg, bar] = TASK_STATUS_STYLE[k.status] ?? ['#EEF1F6', '#3B4A63', '#94A3B8'];
                            const hasResult = k.status === 'To review' || k.status === 'Approved';
                            return (
                              <tr key={k.id} style={{ borderTop: '1px solid #EEF1F6' }}>
                                <td style={{ padding: '10px 16px' }}>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                    {hasResult ? (
                                      <Link
                                        to="/audits/sessions/AUD-2041"
                                        style={{ fontWeight: 600, color: '#0B1B3F', textDecoration: 'none' }}
                                      >
                                        {k.loc}
                                      </Link>
                                    ) : (
                                      <a
                                        href={`#${k.id}`}
                                        onClick={(e) => e.preventDefault()}
                                        style={{ fontWeight: 600, color: '#0B1B3F', textDecoration: 'none' }}
                                      >
                                        {k.loc}
                                      </a>
                                    )}
                                    <span style={{ fontSize: 12, color: '#6B7A95' }}>
                                      {k.branch} · {k.expected} assets
                                    </span>
                                  </div>
                                </td>
                                <td style={{ padding: '10px 12px', color: '#33415C' }}>{k.plan}</td>
                                <td style={{ padding: '10px 12px', color: '#33415C' }}>{k.who}</td>
                                <td style={{ padding: '10px 12px' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <div style={{ width: 90, height: 8, borderRadius: 999, background: '#EEF1F6' }}>
                                      <div style={{ height: 8, borderRadius: 999, width: k.pct, background: bar }} />
                                    </div>
                                    <span style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>{k.pct}</span>
                                  </div>
                                </td>
                                <td style={{ padding: '10px 16px' }}>
                                  <span
                                    style={{
                                      padding: '3px 8px',
                                      borderRadius: 999,
                                      background: sBg,
                                      color: sFg,
                                      fontSize: 12,
                                      fontWeight: 600,
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {k.status}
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

                <aside style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
                  <section
                    aria-label="Active audit plans"
                    style={{
                      background: '#FFFFFF',
                      border: '1px solid #E3E8F0',
                      borderRadius: 14,
                      padding: 16,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                        Active plans
                      </h2>
                      <button
                        type="button"
                        onClick={() => navigate('/audits/plans')}
                        style={{
                          border: 0,
                          background: 'transparent',
                          padding: 0,
                          font: '600 13px Inter, sans-serif',
                          color: '#1F5EFF',
                          cursor: 'pointer',
                        }}
                      >
                        All plans
                      </button>
                    </div>
                    {ACTIVE_PLANS.map((p) => (
                      <div
                        key={p.name}
                        style={{
                          padding: 12,
                          border: '1px solid #EEF1F6',
                          borderRadius: 12,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: 14, fontWeight: 700 }}>{p.name}</span>
                          <span
                            style={{
                              padding: '2px 8px',
                              borderRadius: 999,
                              background: p.tBg,
                              color: p.tFg,
                              fontSize: 11,
                              fontWeight: 600,
                            }}
                          >
                            {p.type}
                          </span>
                        </div>
                        <span style={{ fontSize: 12, color: '#4A5A78' }}>{p.rule}</span>
                        <div style={{ height: 6, borderRadius: 999, background: '#EEF1F6' }}>
                          <div style={{ height: 6, borderRadius: 999, width: p.pct, background: '#16A34A' }} />
                        </div>
                        <span style={{ fontSize: 12, color: '#6B7A95' }}>{p.meta}</span>
                      </div>
                    ))}
                  </section>

                  <section
                    aria-label="Next 7 days"
                    style={{
                      background: '#FFFFFF',
                      border: '1px solid #E3E8F0',
                      borderRadius: 14,
                      padding: 16,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                      Next 7 days
                    </h2>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 6 }}>
                      {NEXT_7_DAYS.map((w) => (
                        <div
                          key={w.d}
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: 6,
                            padding: '8px 2px',
                            borderRadius: 10,
                            background: w.highlight ? '#EAF7EF' : '#F7F9FC',
                          }}
                        >
                          <span style={{ fontSize: 11, fontWeight: 600, color: '#6B7A95' }}>{w.d}</span>
                          <span
                            style={{
                              fontFamily: "'Plus Jakarta Sans', sans-serif",
                              fontSize: 16,
                              fontWeight: 800,
                              color: w.highlight ? '#126B34' : '#0B1B3F',
                            }}
                          >
                            {w.n}
                          </span>
                          <span style={{ fontSize: 10, color: '#6B7A95' }}>tasks</span>
                        </div>
                      ))}
                    </div>
                    <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
                      The rotating plan spreads locations evenly; weekends are lighter because two branches are closed.
                    </p>
                  </section>
                </aside>
              </div>
            </div>
          )}

          {/* PLANS TAB */}
          {activeTab === 'plans' && (
            <section
              aria-label="Audit plans"
              style={{
                background: '#FFFFFF',
                border: '1px solid #E3E8F0',
                borderRadius: 14,
                overflow: 'hidden',
              }}
            >
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', minWidth: 860, borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                      <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Plan</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Type</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Scope</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Rule</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Progress</th>
                      <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {PLAN_ROWS.map((p) => {
                      const [tBg, tFg] = PLAN_TYPE_STYLE[p.type] ?? ['#EEF1F6', '#3B4A63'];
                      const [sBg, sFg] = PLAN_STATUS_STYLE[p.status] ?? ['#EEF1F6', '#3B4A63'];
                      return (
                        <tr key={p.name} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '12px 16px' }}>
                            <button
                              type="button"
                              onClick={() => openModal('editPlan')}
                              style={{
                                border: 0,
                                background: 'transparent',
                                padding: 0,
                                font: '700 13px Inter, sans-serif',
                                color: '#1F5EFF',
                                textAlign: 'left',
                                cursor: 'pointer',
                              }}
                            >
                              {p.name}
                            </button>
                          </td>
                          <td style={{ padding: 12 }}>
                            <span
                              style={{
                                padding: '3px 8px',
                                borderRadius: 999,
                                background: tBg,
                                color: tFg,
                                fontSize: 12,
                                fontWeight: 600,
                              }}
                            >
                              {p.type}
                            </span>
                          </td>
                          <td style={{ padding: 12, color: '#33415C' }}>{p.scope}</td>
                          <td style={{ padding: 12, color: '#33415C' }}>{p.rule}</td>
                          <td style={{ padding: 12 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <div style={{ width: 90, height: 8, borderRadius: 999, background: '#EEF1F6' }}>
                                <div style={{ height: 8, borderRadius: 999, width: p.pct, background: '#16A34A' }} />
                              </div>
                              <span style={{ fontSize: 12 }}>{p.pct}</span>
                            </div>
                          </td>
                          <td style={{ padding: '12px 16px' }}>
                            <span
                              style={{
                                padding: '3px 8px',
                                borderRadius: 999,
                                background: sBg,
                                color: sFg,
                                fontSize: 12,
                                fontWeight: 600,
                              }}
                            >
                              {p.status}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* CALENDAR TAB */}
          {activeTab === 'calendar' && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
              <section
                aria-label="December 2026"
                style={{
                  flex: '999 1 634px',
                  minWidth: 0,
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  padding: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <button
                    type="button"
                    aria-label="Previous month"
                    style={{
                      width: 34,
                      height: 34,
                      border: '1px solid #D5DCE8',
                      borderRadius: 9,
                      background: '#FFFFFF',
                      cursor: 'pointer',
                    }}
                  >
                    ‹
                  </button>
                  <h2
                    style={{
                      margin: 0,
                      flex: 1,
                      textAlign: 'center',
                      fontFamily: "'Plus Jakarta Sans', sans-serif",
                      fontSize: 17,
                      fontWeight: 700,
                    }}
                  >
                    December 2026
                  </h2>
                  <button
                    type="button"
                    aria-label="Next month"
                    style={{
                      width: 34,
                      height: 34,
                      border: '1px solid #D5DCE8',
                      borderRadius: 9,
                      background: '#FFFFFF',
                      cursor: 'pointer',
                    }}
                  >
                    ›
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 6 }}>
                  {DOWS.map((d) => (
                    <span key={d} style={{ textAlign: 'center', fontSize: 12, fontWeight: 600, color: '#6B7A95' }}>
                      {d}
                    </span>
                  ))}
                  {CAL_DAYS.map((c) => (
                    <div
                      key={c.key}
                      aria-hidden={c.op < 1 ? true : undefined}
                      style={{
                        minHeight: 74,
                        padding: 6,
                        borderRadius: 10,
                        border: c.today ? '2px solid #16A34A' : '1px solid #EEF1F6',
                        background: c.today ? '#EAF7EF' : '#FFFFFF',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        opacity: c.op,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 12,
                          fontWeight: 700,
                          color: c.today ? '#126B34' : c.op < 1 ? '#6B7A95' : '#0B1B3F',
                        }}
                      >
                        {c.n}
                      </span>
                      {c.has && (
                        <>
                          <span style={{ fontSize: 11, color: '#33415C' }}>{c.tasks} tasks</span>
                          <div style={{ display: 'flex', height: 6, borderRadius: 999, overflow: 'hidden', background: '#EEF1F6' }}>
                            <span style={{ width: c.done, background: '#16A34A' }} />
                            <span style={{ width: c.late, background: '#DC2626' }} />
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>

                <div style={{ display: 'flex', gap: 14, fontSize: 12, color: '#4A5A78' }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ width: 10, height: 10, borderRadius: 3, background: '#16A34A' }} />
                    Done
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ width: 10, height: 10, borderRadius: 3, background: '#DC2626' }} />
                    Overdue
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ width: 10, height: 10, borderRadius: 3, background: '#EEF1F6' }} />
                    Planned
                  </span>
                </div>
              </section>

              <aside
                style={{
                  flex: '1 1 334px',
                  minWidth: 0,
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  padding: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                  Thu 3 Dec · 22 tasks
                </h2>
                {TASKS.slice(0, 5).map((t) => {
                  const [sBg, sFg] = TASK_STATUS_STYLE[t.status] ?? ['#EEF1F6', '#3B4A63'];
                  return (
                    <div
                      key={t.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: 10,
                        borderRadius: 10,
                        background: '#F7F9FC',
                        fontSize: 13,
                      }}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontWeight: 600 }}>{t.loc}</span>
                        <span style={{ fontSize: 12, color: '#6B7A95' }}>{t.branch}</span>
                      </div>
                      <span
                        style={{
                          padding: '3px 8px',
                          height: 'fit-content',
                          borderRadius: 999,
                          background: sBg,
                          color: sFg,
                          fontSize: 11,
                          fontWeight: 600,
                        }}
                      >
                        {t.status}
                      </span>
                    </div>
                  );
                })}
                <span style={{ fontSize: 12, color: '#6B7A95' }}>
                  + 14 more · drag a task to another day to reschedule
                </span>
              </aside>
            </div>
          )}

          {/* TO REVIEW TAB */}
          {activeTab === 'review' && (
            <section
              aria-label="Audits to review"
              style={{
                background: '#FFFFFF',
                border: '1px solid #E3E8F0',
                borderRadius: 14,
                overflow: 'hidden',
              }}
            >
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', minWidth: 760, borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                      <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Location</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Found</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Missing</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Value missing</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Submitted</th>
                      <th style={{ padding: '10px 16px' }} />
                    </tr>
                  </thead>
                  <tbody>
                    {REVIEW_ROWS.map((v) => (
                      <tr key={v.id} style={{ borderTop: '1px solid #EEF1F6' }}>
                        <td style={{ padding: '12px 16px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column' }}>
                            <span style={{ fontWeight: 600 }}>{v.loc}</span>
                            <span style={{ fontSize: 12, color: '#6B7A95' }}>{v.branch}</span>
                          </div>
                        </td>
                        <td style={{ padding: 12, fontVariantNumeric: 'tabular-nums' }}>{v.found}</td>
                        <td style={{ padding: 12, textAlign: 'right', color: v.mFg, fontWeight: 600 }}>{v.missing}</td>
                        <td style={{ padding: 12, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{v.value}</td>
                        <td style={{ padding: 12, color: '#33415C' }}>{v.when}</td>
                        <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                          <Link
                            to={`/audits/sessions/${v.id}`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              height: 34,
                              padding: '0 14px',
                              borderRadius: 9,
                              background: '#1F5EFF',
                              color: '#FFFFFF',
                              fontSize: 13,
                              fontWeight: 600,
                              textDecoration: 'none',
                            }}
                          >
                            Review
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* FULL AUDIT BOARD TAB */}
          {activeTab === 'board' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <section
                style={{
                  background: '#0B1B3F',
                  color: '#FFFFFF',
                  borderRadius: 16,
                  padding: 20,
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 24,
                }}
              >
                <svg width="120" height="120" viewBox="0 0 140 140" role="img" aria-label="Full audit 63 percent complete">
                  <g transform="rotate(-90 70 70)">
                    <circle cx="70" cy="70" r="56" fill="none" stroke="#1E3466" strokeWidth="14" />
                    <circle
                      cx="70"
                      cy="70"
                      r="56"
                      fill="none"
                      stroke="#22C55E"
                      strokeWidth="14"
                      strokeLinecap="round"
                      strokeDasharray={boardDash}
                    />
                  </g>
                  <text
                    x="70"
                    y="76"
                    textAnchor="middle"
                    style={{ font: "800 26px 'Plus Jakarta Sans', sans-serif", fill: '#FFFFFF' }}
                  >
                    63%
                  </text>
                </svg>

                <div style={{ flex: '1 1 260px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: '#86EFAC' }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#22C55E' }} />
                    Live · updated 12 s ago
                  </span>
                  <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 22, fontWeight: 800 }}>
                    Year-end full audit 2026
                  </span>
                  <span style={{ fontSize: 13, color: '#C9D3E6' }}>
                    Started 1 Dec · all 6 branches · moves frozen in audited locations
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12, flex: '1 1 360px' }}>
                  <div style={{ padding: 12, borderRadius: 12, background: 'rgba(255,255,255,0.08)' }}>
                    <span style={{ display: 'block', fontSize: 12, color: '#C9D3E6' }}>Assets found</span>
                    <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 20, fontWeight: 800 }}>
                      786,240
                    </span>
                  </div>
                  <div style={{ padding: 12, borderRadius: 12, background: 'rgba(255,255,255,0.08)' }}>
                    <span style={{ display: 'block', fontSize: 12, color: '#C9D3E6' }}>Locations done</span>
                    <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 20, fontWeight: 800 }}>
                      3,062 / 4,862
                    </span>
                  </div>
                  <div style={{ padding: 12, borderRadius: 12, background: 'rgba(255,255,255,0.08)' }}>
                    <span style={{ display: 'block', fontSize: 12, color: '#C9D3E6' }}>Handhelds active</span>
                    <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 20, fontWeight: 800 }}>
                      14
                    </span>
                  </div>
                </div>
              </section>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 14 }}>
                {BRANCH_CARDS.map((b) => {
                  const bar = b.pct >= 75 ? '#16A34A' : b.pct >= 50 ? '#F59E0B' : '#DC2626';
                  const fg = b.pct >= 75 ? '#126B34' : b.pct >= 50 ? '#8A4B00' : '#A61B1B';
                  return (
                    <section
                      key={b.name}
                      style={{
                        background: '#FFFFFF',
                        border: '1px solid #E3E8F0',
                        borderRadius: 14,
                        padding: 16,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <h3 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                          {b.name}
                        </h3>
                        <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 18, fontWeight: 800, color: fg }}>
                          {b.pct}%
                        </span>
                      </div>
                      <div style={{ height: 10, borderRadius: 999, background: '#EEF1F6' }}>
                        <div style={{ height: 10, borderRadius: 999, width: `${b.pct}%`, background: bar }} />
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#4A5A78' }}>
                        <span>{b.locs} locations</span>
                        <span>{b.dev}</span>
                        <span style={{ color: '#A61B1B', fontWeight: 600 }}>{b.missing} missing</span>
                      </div>
                    </section>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      {/* Modals: New/Edit audit plan & Assign tasks */}
      <ModalWindow
        open={modal !== null}
        onClose={() => {
          setModal(null);
          if (searchParams.has('modal')) {
            const next = new URLSearchParams(searchParams);
            next.delete('modal');
            setSearchParams(next, { replace: true });
          }
        }}
        module="audits"
        title={modalTitle}
        subtitle={modalSub}
        width={640}
        topOffset={90}
        footer={
          <>
            <button
              type="button"
              onClick={() => setModal(null)}
              style={{
                height: 42,
                padding: '0 16px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                background: '#FFFFFF',
                font: '600 14px Inter, sans-serif',
                color: '#0B1B3F',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleModalSubmit}
              style={{
                height: 42,
                padding: '0 18px',
                border: 0,
                borderRadius: 10,
                background: '#1F5EFF',
                font: '600 14px Inter, sans-serif',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              {modalBtn}
            </button>
          </>
        }
      >
        {(modal === 'plan' || modal === 'editPlan') && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Plan name
              <input
                type="text"
                value={planName}
                onChange={(e) => setPlanName(e.target.value)}
                placeholder="e.g. Daily cycle count"
                style={{
                  height: 40,
                  padding: '0 10px',
                  border: '1px solid #D5DCE8',
                  borderRadius: 10,
                  font: '400 14px Inter, sans-serif',
                  color: '#0B1B3F',
                }}
              />
            </label>

            <fieldset style={{ margin: 0, padding: 0, border: 0 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Type</legend>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
                {PLAN_TYPES.map((t) => {
                  const on = planType === t.name;
                  return (
                    <button
                      key={t.name}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setPlanType(t.name)}
                      style={{
                        textAlign: 'left',
                        padding: '10px 12px',
                        border: on ? '2px solid #16A34A' : '1px solid #D5DCE8',
                        borderRadius: 10,
                        background: on ? '#EAF7EF' : '#FFFFFF',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                        fontFamily: 'Inter, sans-serif',
                        cursor: 'pointer',
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 700, color: on ? '#126B34' : '#0B1B3F' }}>{t.name}</span>
                      <span style={{ fontSize: 12, color: '#6B7A95' }}>{t.sub}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Locations
                <button
                  type="button"
                  style={{
                    height: 40,
                    padding: '0 10px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    background: '#FFFFFF',
                    font: '400 14px Inter, sans-serif',
                    textAlign: 'left',
                    color: '#0B1B3F',
                    cursor: 'pointer',
                  }}
                >
                  All branches (4,862) ▾
                </button>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Categories
                <button
                  type="button"
                  style={{
                    height: 40,
                    padding: '0 10px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    background: '#FFFFFF',
                    font: '400 14px Inter, sans-serif',
                    textAlign: 'left',
                    color: '#0B1B3F',
                    cursor: 'pointer',
                  }}
                >
                  All categories ▾
                </button>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Cover every location every
                <select
                  style={{
                    height: 40,
                    padding: '0 8px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    background: '#FFFFFF',
                    color: '#0B1B3F',
                  }}
                >
                  <option>30 days</option>
                  <option>14 days</option>
                  <option>7 days</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Weighting
                <select
                  style={{
                    height: 40,
                    padding: '0 8px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    background: '#FFFFFF',
                    color: '#0B1B3F',
                  }}
                >
                  <option>By asset value (high value more often)</option>
                  <option>Even</option>
                  <option>By category risk</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Assign to
                <select
                  style={{
                    height: 40,
                    padding: '0 8px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    background: '#FFFFFF',
                    color: '#0B1B3F',
                  }}
                >
                  <option>Branch auditor teams</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Working days
                <select
                  style={{
                    height: 40,
                    padding: '0 8px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    background: '#FFFFFF',
                    color: '#0B1B3F',
                  }}
                >
                  <option>Mon–Fri (lighter on weekends)</option>
                </select>
              </label>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {[
                { name: 'Approval if missing over 1%', sub: 'A supervisor reviews before the result is final', on: ruleApprove, flip: () => setRuleApprove((v) => !v) },
                { name: 'Freeze moves during the audit', sub: 'Transfers in and out of the location wait', on: ruleFreeze, flip: () => setRuleFreeze((v) => !v) },
                { name: 'Blind count', sub: 'Hide the expected list on handhelds', on: ruleBlind, flip: () => setRuleBlind((v) => !v) },
                { name: 'Photo for every missing asset decision', sub: 'Required when marking assets missing', on: rulePhoto, flip: () => setRulePhoto((v) => !v) },
              ].map((t) => (
                <div
                  key={t.name}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '10px 12px',
                    border: '1px solid #EEF1F6',
                    borderRadius: 10,
                  }}
                >
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <span style={{ fontSize: 14, fontWeight: 600 }}>{t.name}</span>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>{t.sub}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={t.on}
                    aria-label={t.name}
                    onClick={t.flip}
                    style={{
                      width: 44,
                      height: 26,
                      border: 0,
                      borderRadius: 999,
                      background: t.on ? '#1F5EFF' : '#D5DCE8',
                      padding: 3,
                      display: 'flex',
                      justifyContent: t.on ? 'flex-end' : 'flex-start',
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ width: 20, height: 20, borderRadius: '50%', background: '#FFFFFF' }} />
                  </button>
                </div>
              ))}
            </div>

            <div style={{ padding: 12, borderRadius: 10, background: '#EAF7EF', color: '#126B34', fontSize: 13 }}>
              About <strong>162 locations a day</strong> (≈ 41,600 assets) across 6 branches. Tasks for tomorrow are created at 02:00.
            </div>
          </div>
        )}

        {modal === 'assign' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', fontSize: 13 }}>
              3 tasks selected: Clinic Store (Al Ain), Yard Section 4 (Jebel Ali Yard), Records Store (Dubai HQ)
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Team or person
                <select
                  style={{
                    height: 40,
                    padding: '0 8px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    background: '#FFFFFF',
                    color: '#0B1B3F',
                  }}
                >
                  <option>Auditor team B</option>
                  <option>Auditor team D</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Handheld (optional)
                <select
                  style={{
                    height: 40,
                    padding: '0 8px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    background: '#FFFFFF',
                    color: '#0B1B3F',
                  }}
                >
                  <option>Any in the branch</option>
                  <option>HH-09</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Due
                <input
                  type="date"
                  defaultValue="2026-12-04"
                  style={{
                    height: 40,
                    padding: '0 10px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    color: '#0B1B3F',
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Split large locations
                <select
                  style={{
                    height: 40,
                    padding: '0 8px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    background: '#FFFFFF',
                    color: '#0B1B3F',
                  }}
                >
                  <option>Allow several handhelds (merged live)</option>
                  <option>One handheld only</option>
                </select>
              </label>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: '#A61B1B' }}>
              Note: Auditor team B can&apos;t approve these audits later, because approvers can&apos;t review their own counts.
            </p>
          </div>
        )}
      </ModalWindow>
    </AppShell>
  );
}
