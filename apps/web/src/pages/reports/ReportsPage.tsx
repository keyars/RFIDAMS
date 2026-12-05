import { lazy, Suspense, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { MODULES, type ModuleKey } from '../../config/modules';
import { cardStyle, h2Style, secondaryBtn } from '../audits/auditsUi';
import { useLoad } from '../operations/opsUi';
import { api, type Catalogue } from './reportsApi';

// The report screens load only when opened
const ReportViewer = lazy(() => import('./ReportViewer').then((m) => ({ default: m.ReportViewer })));
const SavedView = lazy(() => import('./SavedView').then((m) => ({ default: m.SavedView })));
const ExportsView = lazy(() => import('./ExportsView').then((m) => ({ default: m.ExportsView })));

const GROUP_MODULE: Record<string, ModuleKey> = {
  register: 'assets',
  tagging: 'tags',
  audits: 'audits',
  missing: 'missing',
  movements: 'operations',
  maintenance: 'operations',
  finance: 'masters',
  system: 'devices',
};

const TABS = [
  { key: 'cat', name: 'All reports', to: '/reports' },
  { key: 'saved', name: 'Saved and scheduled', to: '/reports/saved' },
  { key: 'exports', name: 'Exports', to: '/reports/exports' },
] as const;

export function ReportsPage() {
  const { key } = useParams<{ key?: string }>();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const catalogue = useLoad(() => api<Catalogue>('/api/reports'), 'catalogue', 0);
  const view = pathname === '/reports/saved' ? 'saved' : pathname === '/reports/exports' ? 'exports' : key ? 'view' : 'cat';

  const reportTitle = catalogue.data?.groups.flatMap((g) => g.reports).find((r) => r.key === key)?.title;
  const title = view === 'view' ? reportTitle ?? 'Report' : view === 'saved' ? 'Saved and scheduled' : view === 'exports' ? 'Exports' : 'Reports';

  // Searching from an open report goes back to the catalogue to show the matches
  const onSearch = (value: string) => {
    setSearch(value);
    if (view === 'view' && value) navigate('/reports');
  };

  const q = search.trim().toLowerCase();
  const groups = (catalogue.data?.groups ?? [])
    .map((g) => ({ ...g, reports: q ? g.reports.filter((r) => r.title.toLowerCase().includes(q) || g.name.toLowerCase().includes(q)) : g.reports }))
    .filter((g) => g.reports.length > 0);

  return (
    <AppShell activeModule="reports">
      <PageHeader
        module="reports"
        breadcrumbs={[{ label: 'Reports' }]}
        title={title}
        hideSampleLabel
        actions={
          <input
            type="search"
            aria-label="Find a report"
            placeholder="Find a report"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            style={{ width: 'min(320px, calc(100vw - 140px))', boxSizing: 'border-box', height: 40, padding: '0 12px', border: '1px solid #D5DCE8', borderRadius: 10, background: '#FFFFFF', font: '400 14px Inter, sans-serif', color: '#0B1B3F' }}
          />
        }
      />

      <div role="tablist" aria-label="Reports" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, borderBottom: '1px solid #E3E8F0' }}>
        {TABS.map((t) => {
          const on = view === t.key || (t.key === 'cat' && view === 'view');
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => navigate(t.to)}
              style={{ height: 40, padding: '0 14px', border: 0, borderBottom: `2px solid ${on ? '#DB2777' : 'transparent'}`, background: 'transparent', font: '600 14px Inter, sans-serif', color: on ? '#A01A56' : '#4A5A78', cursor: 'pointer' }}
            >
              {t.name}
            </button>
          );
        })}
      </div>

      <Suspense fallback={<TableSkeleton rows={5} columns={5} />}>
        {view === 'saved' ? (
          <SavedView search={search} canSchedule={Boolean(catalogue.data?.canSchedule && catalogue.data.canExport)} />
        ) : view === 'exports' ? (
          <ExportsView search={search} />
        ) : view === 'view' ? (
          <ReportViewer key={key} reportKey={key!} />
        ) : catalogue.error ? (
          <ErrorBanner message={catalogue.error} onRetry={() => void catalogue.reload()} />
        ) : !catalogue.data ? (
          <CardSkeleton lines={8} />
        ) : groups.length === 0 ? (
          <EmptyState
            module="reports"
            message={q ? 'No reports match your search.' : 'You do not have access to any reports.'}
            action={
              q ? (
                <button type="button" style={secondaryBtn} onClick={() => setSearch('')}>
                  Clear search
                </button>
              ) : undefined
            }
          />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(320px, 100%), 1fr))', gap: 14 }}>
            {groups.map((g) => {
              const m = MODULES[GROUP_MODULE[g.key] ?? 'reports'];
              return (
                <section key={g.key} style={{ ...cardStyle, padding: 16, gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ width: 32, height: 32, borderRadius: 9, background: m.tintVar, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={m.colorVar} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d={m.iconPath} />
                      </svg>
                    </span>
                    <h2 style={h2Style}>{g.name}</h2>
                  </div>
                  {g.reports.map((r) => (
                    <button
                      key={r.key}
                      type="button"
                      title={r.description ?? undefined}
                      onClick={() => {
                        setSearch('');
                        navigate(`/reports/${r.key}`);
                      }}
                      style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 10px', border: 0, borderRadius: 9, background: '#F7F9FC', textAlign: 'left', font: '500 13px Inter, sans-serif', color: '#0B1B3F', cursor: 'pointer' }}
                    >
                      <span style={{ flex: 1 }}>{r.title}</span>
                      <span aria-hidden="true" style={{ color: '#8E9BB8' }}>
                        ›
                      </span>
                    </button>
                  ))}
                </section>
              );
            })}
          </div>
        )}
      </Suspense>
    </AppShell>
  );
}
