import { useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { EmptyState } from '../../components/feedback/EmptyState';
import { MODULES, type ModuleKey } from '../../config/modules';
import { useAuth } from '../../context/AuthContext';
import { useActivity } from '../../context/ActivityContext';
import { useJobs } from '../../context/JobsContext';

type ReportsView = 'cat' | 'view' | 'saved' | 'exports';
type ReportsModal = null | 'schedule' | 'export';

interface ReportGroup {
  moduleKey: ModuleKey;
  name: string;
  items: string[];
  financial?: boolean;
}

const REPORT_GROUPS: ReportGroup[] = [
  { moduleKey: 'assets', name: 'Register', items: ['Asset register', 'Assets by location', 'Assets by category', 'Assets by custodian', 'Asset history'] },
  { moduleKey: 'tags', name: 'Tagging', items: ['Tagging progress', 'Untagged assets', 'Tag replacements', 'Voided and unapplied labels'] },
  { moduleKey: 'audits', name: 'Audits', items: ['Audit coverage and accuracy by branch', 'Audit detail', 'Audit comparison', 'Counter productivity'] },
  { moduleKey: 'missing', name: 'Missing', items: ['Missing assets with aging', 'Recovered assets', 'Write-off register'] },
  { moduleKey: 'operations', name: 'Movements', items: ['Transfers and in transit', 'Location moves', 'Check-outs and overdue', 'Employee clearance'] },
  { moduleKey: 'operations', name: 'Maintenance', items: ['Due and overdue maintenance', 'Service cost', 'Warranty and certificate expiry'] },
  { moduleKey: 'masters', name: 'Finance', items: ['Depreciation schedule', 'Book value by GL', 'Additions and disposals'], financial: true },
  { moduleKey: 'devices', name: 'System', items: ['Handheld usage and sync', 'User activity'] },
];

const BRANCH_DATA = [
  { name: 'Dubai HQ', locs: '1,402', cov: 92, exp: '412,880', found: 99.6, val: 'AED 812,400' },
  { name: 'Abu Dhabi', locs: '846', cov: 88, exp: '296,104', found: 99.8, val: 'AED 311,200' },
  { name: 'Al Ain', locs: '231', cov: 81, exp: '118,560', found: 99.7, val: 'AED 498,000' },
  { name: 'Sharjah DC', locs: '402', cov: 79, exp: '241,930', found: 99.5, val: 'AED 204,300' },
  { name: 'Jebel Ali Yard', locs: '96', cov: 74, exp: '102,446', found: 99.4, val: 'AED 160,100' },
  { name: 'Fujairah Site', locs: '85', cov: 71, exp: '76,640', found: 99.9, val: 'AED 31,000' },
];

const SAVED_REPORTS = [
  { name: 'Audit coverage · all branches', when: 'Monthly', to: 'Company Admin, Finance', last: '1 Dec 2026', bg: '#FDEDF4', fg: '#A01A56' },
  { name: 'Missing over AED 5,000', when: 'Weekly', to: 'Branch Managers', last: 'Mon 1 Dec', bg: '#E6F3FB', fg: '#035C8F' },
  { name: 'Overdue check-outs', when: 'Daily', to: 'Store keepers', last: 'Today 07:00', bg: '#E7F6EC', fg: '#126B34' },
  { name: 'Depreciation · IT Hardware', when: 'Monthly', to: 'Finance', last: '1 Dec 2026', bg: '#FDEDF4', fg: '#A01A56' },
  { name: 'Untagged by location', when: 'Not scheduled', to: '—', last: '—', bg: '#EEF1F6', fg: '#3B4A63' },
];

const EXPORT_ITEMS = [
  { name: 'Asset register · all branches', fmt: 'XLSX', meta: 'Started 10:42 · 1,248,560 rows', status: 'Running', pct: '58%', ftint: '#E7F6EC', ffg: '#126B34', sBg: '#FDEDF4', sFg: '#A01A56' },
  { name: 'Audit coverage · Nov 2026', fmt: 'PDF', meta: 'Today 09:12 · 6 pages · 340 KB', status: 'Ready', pct: '', ftint: '#FDEEEE', ffg: '#A61B1B', sBg: '#E7F6EC', sFg: '#126B34' },
  { name: 'Missing with aging', fmt: 'XLSX', meta: 'Yesterday · 1,284 rows · 220 KB', status: 'Ready', pct: '', ftint: '#E7F6EC', ffg: '#126B34', sBg: '#E7F6EC', sFg: '#126B34' },
  { name: 'Depreciation · IT Hardware', fmt: 'CSV', meta: '24 Nov · expired after 7 days', status: 'Expired', pct: '', ftint: '#EEF1F6', ffg: '#3B4A63', sBg: '#EEF1F6', sFg: '#3B4A63' },
];

const REPORT_FILTERS = ['Period: November 2026', 'Branch: All', 'Category: All', 'Plan: All'];

export function ReportsPage() {
  const { key } = useParams<{ key?: string }>();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const { recordActivity } = useActivity();
  const { enqueueJob } = useJobs();

  const viewState = searchParams.get('state');
  const view: ReportsView = useMemo(() => {
    if (location.pathname === '/reports/saved') return 'saved';
    if (location.pathname === '/reports/exports') return 'exports';
    if (key) return 'view';
    return 'cat';
  }, [location.pathname, key]);

  const [search, setSearch] = useState('');
  const [modal, setModal] = useState<ReportsModal>(null);
  const [exportFmt, setExportFmt] = useState<'Excel' | 'PDF' | 'CSV'>('Excel');
  const [recipients, setRecipients] = useState<string[]>(['Company Admin', 'Finance role', 'Branch Managers']);
  const [feedback, setFeedback] = useState<string | null>(null);

  const canViewFinancial = hasPermission('view_financial');

  const pageTitle =
    view === 'cat'
      ? 'Reports'
      : view === 'view'
      ? 'Audit coverage and accuracy'
      : view === 'saved'
      ? 'Saved and scheduled'
      : 'Exports';

  const visibleGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return REPORT_GROUPS.filter((g) => !g.financial || canViewFinancial)
      .map((g) => ({
        ...g,
        items: q ? g.items.filter((i) => i.toLowerCase().includes(q) || g.name.toLowerCase().includes(q)) : g.items,
      }))
      .filter((g) => g.items.length > 0);
  }, [search, canViewFinancial]);

  // Grouped bar chart geometry matching Reports.dc.html verbatim
  const X0 = 44;
  const W = 588;
  const slot = W / 6;
  const bw = slot * 0.3;
  const base = 196;
  const top = 16;
  const H = base - top;
  const yv = (p: number) => base - (p / 100) * H;

  const rbars = BRANCH_DATA.map((b, i) => {
    const x = X0 + i * slot + slot / 2 - bw - 2;
    return {
      name: b.name,
      w: bw.toFixed(1),
      x1: x.toFixed(1),
      y1: yv(b.cov).toFixed(1),
      h1: (base - yv(b.cov)).toFixed(1),
      x2: (x + bw + 4).toFixed(1),
      y2: yv(b.found).toFixed(1),
      h2: (base - yv(b.found)).toFixed(1),
      cx: (X0 + i * slot + slot / 2).toFixed(1),
    };
  });

  const rgrid = [0, 25, 50, 75, 100].map((v) => {
    const y = yv(v);
    return { y: y.toFixed(1), ty: (y + 3).toFixed(1), label: `${v}%` };
  });

  const tableRows = [
    ...BRANCH_DATA.map((b) => ({ ...b, isTotal: false })),
    { name: 'All branches', locs: '3,062', cov: 86, exp: '1,248,560', found: 99.6, val: 'AED 2,017,000', isTotal: true },
  ];

  const handleModalSubmit = () => {
    if (modal === 'schedule') {
      recordActivity({
        who: 'Company Admin',
        module: 'reports',
        summary: 'Saved monthly email schedule for Audit coverage and accuracy (sign-in link only)',
        from: 'Web admin',
        relatedPath: '/reports/saved',
        relatedLabel: 'Saved and scheduled',
      });
      setFeedback('Email schedule saved. Recipients receive a sign-in link (files are never attached).');
    } else if (modal === 'export') {
      enqueueJob({
        title: `Audit coverage and accuracy (${exportFmt})`,
        kind: 'export',
        status: 'running',
        progress: 25,
        detail: `${exportFmt} · formula-injection guarded · expires in 5 min`,
        format: exportFmt,
      });
      recordActivity({
        who: 'Company Admin',
        module: 'reports',
        summary: `Started ${exportFmt} export for Audit coverage and accuracy`,
        from: 'Web admin',
        relatedPath: '/reports/exports',
        relatedLabel: 'Exports',
      });
      setFeedback(`Started ${exportFmt} export (formula-safe). Track progress in Reports › Exports.`);
    }
    setModal(null);
  };

  return (
    <AppShell activeModule="reports">
      <PageHeader
        module="reports"
        breadcrumbs={[{ label: 'Reports' }]}
        title={pageTitle}
        actions={
          <label
            style={{
              flex: '0 1 320px',
              width: 320,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              height: 40,
              padding: '0 12px',
              border: '1px solid #D5DCE8',
              borderRadius: 10,
              background: '#FFFFFF',
              color: '#4A5A78',
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />
            </svg>
            <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden' }}>Find a report</span>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Find a report"
              style={{
                flex: 1,
                minWidth: 0,
                border: 0,
                outline: 0,
                font: '400 14px Inter, sans-serif',
                background: 'transparent',
                color: '#0B1B3F',
              }}
            />
          </label>
        }
      />

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Reports"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 4,
          borderBottom: '1px solid #E3E8F0',
        }}
      >
        {(
          [
            { key: 'cat', name: 'All reports', to: '/reports' },
            { key: 'saved', name: 'Saved and scheduled', to: '/reports/saved' },
            { key: 'exports', name: 'Exports', to: '/reports/exports' },
          ] as const
        ).map((t) => {
          const on = view === t.key || (t.key === 'cat' && view === 'view');
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => navigate(t.to)}
              style={{
                height: 40,
                padding: '0 14px',
                border: 0,
                borderBottom: `2px solid ${on ? '#DB2777' : 'transparent'}`,
                background: 'transparent',
                font: '600 14px Inter, sans-serif',
                color: on ? '#A01A56' : '#4A5A78',
                cursor: 'pointer',
              }}
            >
              {t.name}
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
            background: '#FDEDF4',
            color: '#A01A56',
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
            style={{ border: 0, background: 'transparent', color: '#A01A56', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {viewState === 'error' ? (
        <ErrorBanner
          message="Could not load reports. Retry to reload the catalogue."
          onRetry={() => navigate(location.pathname)}
        />
      ) : viewState === 'loading' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={4} />
          <TableSkeleton rows={5} columns={6} />
        </div>
      ) : (
        <>
          {/* CATALOGUE TAB */}
          {view === 'cat' && (
            visibleGroups.length === 0 ? (
              <EmptyState
                module="reports"
                message="No reports match your search."
                action={
                  <button
                    type="button"
                    onClick={() => setSearch('')}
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
                    Clear search
                  </button>
                }
              />
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 14 }}>
                {visibleGroups.map((g) => {
                  const m = MODULES[g.moduleKey];
                  return (
                    <section
                      key={g.name}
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
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span
                          style={{
                            width: 32,
                            height: 32,
                            borderRadius: 9,
                            background: m.tintVar,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <svg
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke={m.colorVar}
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d={m.iconPath} />
                          </svg>
                        </span>
                        <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                          {g.name}
                        </h2>
                      </div>
                      {g.items.map((it) => (
                        <button
                          key={it}
                          type="button"
                          onClick={() => navigate('/reports/audit-coverage')}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '9px 10px',
                            border: 0,
                            borderRadius: 9,
                            background: '#F7F9FC',
                            textAlign: 'left',
                            font: '500 13px Inter, sans-serif',
                            color: '#0B1B3F',
                            cursor: 'pointer',
                          }}
                        >
                          <span style={{ flex: 1 }}>{it}</span>
                          <span style={{ color: '#8E9BB8' }}>›</span>
                        </button>
                      ))}
                    </section>
                  );
                })}
              </div>
            )
          )}

          {/* REPORT VIEWER */}
          {view === 'view' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => navigate('/reports')}
                  style={{
                    border: 0,
                    background: 'transparent',
                    padding: 0,
                    font: '600 13px Inter, sans-serif',
                    color: '#1F5EFF',
                    cursor: 'pointer',
                  }}
                >
                  ← All reports
                </button>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setFeedback('Saved view to Reports › Saved and scheduled.')}
                    style={{
                      height: 38,
                      padding: '0 12px',
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      background: '#FFFFFF',
                      font: '600 13px Inter, sans-serif',
                      color: '#0B1B3F',
                      cursor: 'pointer',
                    }}
                  >
                    Save view
                  </button>
                  <button
                    type="button"
                    onClick={() => setModal('schedule')}
                    style={{
                      height: 38,
                      padding: '0 12px',
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      background: '#FFFFFF',
                      font: '600 13px Inter, sans-serif',
                      color: '#0B1B3F',
                      cursor: 'pointer',
                    }}
                  >
                    Schedule email
                  </button>
                  <button
                    type="button"
                    onClick={() => setModal('export')}
                    style={{
                      height: 38,
                      padding: '0 14px',
                      border: 0,
                      borderRadius: 10,
                      background: '#1F5EFF',
                      font: '600 13px Inter, sans-serif',
                      color: '#FFFFFF',
                      cursor: 'pointer',
                    }}
                  >
                    Export
                  </button>
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 8,
                  alignItems: 'center',
                  padding: '12px 14px',
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 12,
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 600, color: '#6B7A95' }}>Filters</span>
                {REPORT_FILTERS.map((f) => (
                  <button
                    key={f}
                    type="button"
                    style={{
                      height: 34,
                      padding: '0 12px',
                      border: '1px solid #F4B6D2',
                      borderRadius: 9,
                      background: '#FDEDF4',
                      font: '600 13px Inter, sans-serif',
                      color: '#A01A56',
                      cursor: 'pointer',
                    }}
                  >
                    {f} ▾
                  </button>
                ))}
                <button
                  type="button"
                  style={{
                    height: 34,
                    padding: '0 12px',
                    border: '1px dashed #D5DCE8',
                    borderRadius: 9,
                    background: '#FFFFFF',
                    font: '600 13px Inter, sans-serif',
                    color: '#4A5A78',
                    cursor: 'pointer',
                  }}
                >
                  + Filter
                </button>
              </div>

              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  padding: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 17, fontWeight: 700 }}>
                    Audit coverage and accuracy by branch · November 2026
                  </h2>
                  <div style={{ display: 'flex', gap: 14, fontSize: 12, color: '#4A5A78' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ width: 10, height: 10, borderRadius: 3, background: '#DB2777' }} />
                      Coverage %
                    </span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ width: 10, height: 10, borderRadius: 3, background: '#0B1B3F' }} />
                      Found %
                    </span>
                  </div>
                </div>

                <svg
                  viewBox="0 0 640 220"
                  style={{ width: '100%', height: 'auto' }}
                  role="img"
                  aria-label="Grouped bar chart of audit coverage and found percentage for six branches"
                >
                  {rgrid.map((gl) => (
                    <g key={gl.label}>
                      <line x1="44" x2="632" y1={gl.y} y2={gl.y} stroke="#EEF1F6" />
                      <text
                        x="36"
                        y={gl.ty}
                        textAnchor="end"
                        style={{ font: '500 10px Inter, sans-serif', fill: '#6B7A95' }}
                      >
                        {gl.label}
                      </text>
                    </g>
                  ))}
                  {rbars.map((b) => (
                    <g key={b.name}>
                      <rect x={b.x1} y={b.y1} width={b.w} height={b.h1} rx="3" fill="#DB2777" />
                      <rect x={b.x2} y={b.y2} width={b.w} height={b.h2} rx="3" fill="#0B1B3F" />
                      <text
                        x={b.cx}
                        y="212"
                        textAnchor="middle"
                        style={{ font: '500 10px Inter, sans-serif', fill: '#6B7A95' }}
                      >
                        {b.name}
                      </text>
                    </g>
                  ))}
                </svg>
              </section>

              <section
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
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Branch</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Locations audited</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Coverage</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Assets expected</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Found</th>
                        {canViewFinancial && (
                          <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Missing value</th>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {tableRows.map((r) => (
                        <tr
                          key={r.name}
                          style={{
                            borderTop: '1px solid #EEF1F6',
                            fontWeight: r.isTotal ? 700 : 400,
                            background: r.isTotal ? '#F7F9FC' : '#FFFFFF',
                          }}
                        >
                          <td style={{ padding: '10px 16px' }}>{r.name}</td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{r.locs}</td>
                          <td style={{ padding: '10px 12px', textAlign: 'right' }}>{r.cov}%</td>
                          <td style={{ padding: '10px 12px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{r.exp}</td>
                          <td style={{ padding: '10px 12px', textAlign: 'right' }}>{r.found}%</td>
                          {canViewFinancial && (
                            <td style={{ padding: '10px 16px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{r.val}</td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* SAVED AND SCHEDULED TAB */}
          {view === 'saved' && (
            <section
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
                      <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Saved report</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Schedule</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Sent to</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Last sent</th>
                      <th style={{ padding: '10px 16px' }} />
                    </tr>
                  </thead>
                  <tbody>
                    {SAVED_REPORTS.map((s) => (
                      <tr key={s.name} style={{ borderTop: '1px solid #EEF1F6' }}>
                        <td style={{ padding: '12px 16px' }}>
                          <button
                            type="button"
                            onClick={() => navigate('/reports/audit-coverage')}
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
                            {s.name}
                          </button>
                        </td>
                        <td style={{ padding: 12 }}>
                          <span
                            style={{
                              padding: '3px 8px',
                              borderRadius: 999,
                              background: s.bg,
                              color: s.fg,
                              fontSize: 12,
                              fontWeight: 600,
                            }}
                          >
                            {s.when}
                          </span>
                        </td>
                        <td style={{ padding: 12, color: '#33415C' }}>{s.to}</td>
                        <td style={{ padding: 12, color: '#33415C' }}>{s.last}</td>
                        <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                          <button
                            type="button"
                            onClick={() => setModal('schedule')}
                            style={{
                              border: 0,
                              background: 'transparent',
                              padding: 0,
                              font: '600 13px Inter, sans-serif',
                              color: '#1F5EFF',
                              cursor: 'pointer',
                            }}
                          >
                            Edit schedule
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* EXPORTS TAB */}
          {view === 'exports' && (
            <section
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
              {EXPORT_ITEMS.map((x) => (
                <div
                  key={x.name}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 12,
                    padding: 12,
                    border: '1px solid #EEF1F6',
                    borderRadius: 12,
                  }}
                >
                  <span
                    style={{
                      width: 36,
                      height: 42,
                      borderRadius: 6,
                      background: x.ftint,
                      color: x.ffg,
                      fontSize: 10,
                      fontWeight: 800,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {x.fmt}
                  </span>
                  <div style={{ flex: '1 1 260px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 14, fontWeight: 600 }}>{x.name}</span>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>{x.meta}</span>
                    {x.status === 'Running' && (
                      <div style={{ height: 6, borderRadius: 999, background: '#EEF1F6', maxWidth: 320 }}>
                        <div style={{ height: 6, borderRadius: 999, width: x.pct, background: '#DB2777' }} />
                      </div>
                    )}
                  </div>
                  <span
                    style={{
                      padding: '3px 8px',
                      borderRadius: 999,
                      background: x.sBg,
                      color: x.sFg,
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                  >
                    {x.status}
                  </span>
                  {x.status === 'Ready' && (
                    <button
                      type="button"
                      onClick={() => {
                        recordActivity({
                          who: 'Company Admin',
                          module: 'reports',
                          summary: `Downloaded export "${x.name}" (${x.fmt}, 5-min link)`,
                          from: 'Web admin',
                          isSecurity: true,
                          relatedPath: '/reports/exports',
                          relatedLabel: 'Exports',
                        });
                        setFeedback(`Downloaded "${x.name}". Link expires in 5 minutes and download was logged.`);
                      }}
                      style={{
                        height: 36,
                        padding: '0 12px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 9,
                        background: '#FFFFFF',
                        font: '600 13px Inter, sans-serif',
                        color: '#0B1B3F',
                        cursor: 'pointer',
                      }}
                    >
                      Download
                    </button>
                  )}
                </div>
              ))}
              <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
                Exports are kept for 7 days. Download links expire after 5 minutes and every download is logged.
              </p>
            </section>
          )}
        </>
      )}

      {/* Modals: Schedule email & Export report */}
      <ModalWindow
        open={modal !== null}
        onClose={() => setModal(null)}
        module="reports"
        title={modal === 'schedule' ? 'Schedule email' : 'Export report'}
        subtitle="Audit coverage and accuracy by branch"
        width={560}
        topOffset={120}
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
              {modal === 'schedule' ? 'Save schedule' : 'Start export'}
            </button>
          </>
        }
      >
        {modal === 'schedule' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                How often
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
                  <option>Monthly · 1st working day</option>
                  <option>Weekly · Monday</option>
                  <option>Daily</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Time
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
                  <option>07:00 (Asia/Dubai)</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Format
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
                  <option>PDF</option>
                  <option>Excel</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Period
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
                  <option>Previous month</option>
                </select>
              </label>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>Recipients (users only)</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {recipients.map((p) => (
                  <span
                    key={p}
                    onClick={() => setRecipients((prev) => prev.filter((x) => x !== p))}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 999,
                      background: '#FDEDF4',
                      color: '#A01A56',
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {p} ×
                  </span>
                ))}
                <input
                  type="text"
                  placeholder="Add a user or role"
                  aria-label="Add recipient"
                  style={{
                    height: 30,
                    padding: '0 10px',
                    border: '1px dashed #F4B6D2',
                    borderRadius: 999,
                    font: '400 13px Inter, sans-serif',
                    width: 160,
                    color: '#0B1B3F',
                  }}
                />
              </div>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', color: '#4A5A78', fontSize: 13 }}>
              Each recipient only sees the branches they have access to. The email holds a link that needs sign-in; the file is never attached.
            </div>
          </div>
        )}

        {modal === 'export' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Format</legend>
              {(['Excel', 'PDF', 'CSV'] as const).map((fmt) => {
                const on = exportFmt === fmt;
                return (
                  <label
                    key={fmt}
                    style={{
                      display: 'flex',
                      gap: 8,
                      alignItems: 'center',
                      padding: '10px 12px',
                      border: on ? '2px solid #DB2777' : '1px solid #D5DCE8',
                      borderRadius: 10,
                      background: on ? '#FDF4F8' : '#FFFFFF',
                      fontSize: 14,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="radio"
                      name="fmt"
                      checked={on}
                      onChange={() => setExportFmt(fmt)}
                    />
                    {fmt}
                  </label>
                );
              })}
            </fieldset>
            <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" defaultChecked />
              Include the chart (PDF and Excel)
            </label>
            <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" />
              Include asset-level rows (1.2M rows · runs in the background)
            </label>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', color: '#4A5A78', fontSize: 13 }}>
              Cells starting with = + - @ are made safe so they can&apos;t run as formulas in Excel. The export is logged.
            </div>
          </div>
        )}
      </ModalWindow>
    </AppShell>
  );
}
