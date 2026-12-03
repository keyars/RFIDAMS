import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { MODULES, type ModuleKey } from '../../config/modules';
import { useAuth } from '../../context/AuthContext';
import { useBranch } from '../../context/BranchContext';
import { useJobs } from '../../context/JobsContext';
import { useActivity } from '../../context/ActivityContext';
import { AppShell } from '../../components/shell/AppShell';
import type { LiveShellStats } from '../../components/shell/Sidebar';
import { DashboardKpiCard } from '../../components/data-display/KpiCard';
import { DonutChart } from '../../components/charts/DonutChart';
import { BarChart } from '../../components/charts/BarChart';
import { RingProgress } from '../../components/charts/RingProgress';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { ModuleIcon, UiIcon } from '../../components/icons/Icons';

interface DashboardApiResponse {
  branch: { id: string; name: string };
  generatedAt: string;
  kpis: Array<{
    module: ModuleKey;
    label: string;
    value: string;
    delta: string;
    good: boolean;
    spark: number[];
  }>;
  taggedPct: number;
  tagSegments: Array<{ name: string; pct: number; display: string; color: string }>;
  auditDays: Array<{ label: string; found: number; missing: number; foundRaw: number; missingRaw: number }>;
  auditMaxY: number;
  missingTotal: number;
  missingValueDisplay: string | null;
  aging: Array<{ name: string; value: string; count: number; pct: string; color: string }>;
  categories: Array<{ name: string; count: number; pct: number; color: string }>;
  liveSessions: Array<{
    id: string;
    code: string;
    percent: number;
    module: ModuleKey;
    place: string;
    meta: string;
    kind: string;
  }>;
  heatmap: Array<{
    branchId: string;
    name: string;
    avg: string;
    cells: Array<{ color: string; title: string; pct: number }>;
  }>;
  dueSoon: Array<{
    n: string;
    name: string;
    module: ModuleKey;
    to: string;
  }>;
  recentActivity: Array<{
    id: string;
    module: ModuleKey;
    text: string;
    when: string;
  }>;
  glValues: Array<{
    code: string;
    name: string;
    valueAed: number;
    display: string;
    pct: string;
  }> | null;
  shell: LiveShellStats & {
    auditsToReview: number;
    auditsOnHold: number;
  };
}

interface WidgetConfig {
  id: string;
  name: string;
  kind: string;
  module: ModuleKey;
  defaultOn: boolean;
  requiresFinancial?: boolean;
}

const WIDGET_LIST: WidgetConfig[] = [
  { id: 'kpis', name: 'KPI cards', kind: 'Six summary cards', module: 'dashboard', defaultOn: true },
  { id: 'tagging', name: 'Tagging progress', kind: 'Donut chart', module: 'tags', defaultOn: true },
  { id: 'activity14', name: 'Audit activity', kind: 'Bar chart · 14 days', module: 'audits', defaultOn: true },
  { id: 'quick', name: 'Quick actions', kind: 'Shortcut buttons', module: 'assets', defaultOn: true },
  { id: 'aging', name: 'Missing assets by age', kind: 'Bar list', module: 'missing', defaultOn: true },
  { id: 'categories', name: 'Assets by category', kind: 'Pie chart', module: 'reports', defaultOn: true },
  { id: 'live', name: 'Live scan sessions', kind: 'Live list', module: 'devices', defaultOn: true },
  { id: 'heatmap', name: 'Audit coverage by branch', kind: 'Heat map · 12 weeks', module: 'locations', defaultOn: true },
  { id: 'due', name: 'Due soon', kind: 'Counters', module: 'operations', defaultOn: true },
  { id: 'recent', name: 'Recent activity', kind: 'Feed', module: 'settings', defaultOn: true },
  { id: 'gl', name: 'Value by GL account', kind: 'Bar chart (Finance)', module: 'masters', defaultOn: false, requiresFinancial: true },
];

const PRESETS = ['Company Admin', 'Branch Manager', 'Auditor', 'Finance'] as const;
type PresetName = (typeof PRESETS)[number];

const PRESET_VISIBILITY: Record<PresetName, Record<string, boolean>> = {
  'Company Admin': {
    kpis: true, tagging: true, activity14: true, quick: true, aging: true,
    categories: true, live: true, heatmap: true, due: true, recent: true, gl: false,
  },
  'Branch Manager': {
    kpis: true, tagging: true, activity14: true, quick: true, aging: true,
    categories: true, live: true, heatmap: true, due: true, recent: true, gl: false,
  },
  Auditor: {
    kpis: true, tagging: true, activity14: true, quick: false, aging: true,
    categories: false, live: true, heatmap: true, due: true, recent: false, gl: false,
  },
  Finance: {
    kpis: true, tagging: false, activity14: false, quick: false, aging: true,
    categories: true, live: false, heatmap: false, due: true, recent: true, gl: true,
  },
};

const QUICK_ACTIONS: Array<{
  name: string;
  to: string;
  module: ModuleKey;
  icon: 'plus' | 'download' | 'module';
}> = [
  { name: 'Add asset', to: '/assets/new', module: 'assets', icon: 'plus' },
  { name: 'Import assets', to: '/assets/import', module: 'assets', icon: 'download' },
  { name: 'Download ZPL tags', to: '/tags/print', module: 'tags', icon: 'module' },
  { name: 'Plan an audit', to: '/audits/plans?modal=new-plan', module: 'audits', icon: 'module' },
  { name: 'New watchlist', to: '/missing/watchlists?modal=new-watchlist', module: 'missing', icon: 'module' },
  { name: 'Enrol handheld', to: '/devices/enrolment?modal=enrol', module: 'devices', icon: 'module' },
];

function defaultVisibility(): Record<string, boolean> {
  return { ...PRESET_VISIBILITY['Company Admin'] };
}

function formatTodayDate(): string {
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date());
}

export function DashboardPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, hasPermission } = useAuth();
  const { selectedBranch } = useBranch();
  const { enqueueJob } = useJobs();
  const { recordActivity } = useActivity();

  const canViewFinancial = hasPermission('view_financial');
  const drawerOpen = searchParams.get('customize') === '1';
  const [preset, setPreset] = useState<PresetName>('Company Admin');
  const [visible, setVisible] = useState<Record<string, boolean>>(defaultVisibility);
  const [savingLayout, setSavingLayout] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [data, setData] = useState<DashboardApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async (branchId: string) => {
    setLoading(true);
    setError(null);
    try {
      const qs = branchId && branchId !== 'all' ? `?branch=${encodeURIComponent(branchId)}` : '';
      const res = await fetch(`/api/dashboard${qs}`, { credentials: 'include' });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Failed to load dashboard (${res.status})`);
      }
      const json = (await res.json()) as DashboardApiResponse;
      setData(json);
    } catch (err) {
      setError((err as Error).message || 'Unable to load dashboard data from PostgreSQL.');
    } finally {
      setLoading(false);
    }
  }, []);

  // Load live PostgreSQL metrics whenever the selected branch changes
  useEffect(() => {
    void loadDashboard(selectedBranch.id);
  }, [selectedBranch.id, loadDashboard]);

  // Load user's saved widget layout from app.dashboard_layouts
  useEffect(() => {
    let active = true;
    fetch('/api/dashboard/layout', { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as {
          widgets: Array<{ key: string; visible: boolean; order: number }> | null;
        };
        if (!active || !json.widgets || json.widgets.length === 0) return;
        const map = defaultVisibility();
        for (const item of json.widgets) {
          map[item.key] = item.visible;
        }
        setVisible(map);
      })
      .catch(() => {
        // Keep default layout on error
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setSearchParams({});
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen, setSearchParams]);

  function openCustomize() {
    setSearchParams({ customize: '1' });
  }

  function closeCustomize() {
    setSearchParams({});
  }

  function applyPreset(name: PresetName) {
    setPreset(name);
    setVisible({ ...PRESET_VISIBILITY[name] });
  }

  async function saveLayout(nextVisible: Record<string, boolean>, nextPreset: PresetName) {
    setSavingLayout(true);
    try {
      const widgets = WIDGET_LIST.map((w, idx) => ({
        key: w.id,
        visible: Boolean(nextVisible[w.id]),
        order: idx,
      }));
      const res = await fetch('/api/dashboard/layout', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ preset: nextPreset, widgets }),
      });
      if (!res.ok) {
        throw new Error('Failed to save dashboard layout.');
      }
      setToast('Dashboard layout saved to your account.');
      window.setTimeout(() => setToast(null), 3500);
      closeCustomize();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingLayout(false);
    }
  }

  async function handleResetDefault() {
    const def = defaultVisibility();
    setPreset('Company Admin');
    setVisible(def);
    await saveLayout(def, 'Company Admin');
  }

  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await fetch('/api/dashboard/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ branchId: selectedBranch.id, format: 'pdf' }),
      });
      if (!res.ok) throw new Error('Failed to create export.');
      enqueueJob({
        title: `Dashboard summary · ${selectedBranch.name}`,
        kind: 'export',
        status: 'ready',
        progress: 100,
        detail: 'PDF · saved in exports · signed link expires in 5 min',
        format: 'PDF',
      });
      recordActivity({
        who: user?.name ?? 'User',
        module: 'dashboard',
        summary: `Exported dashboard summary (${selectedBranch.name})`,
        from: '127.0.0.1',
      });
      setToast(`Dashboard PDF export queued for ${selectedBranch.name}.`);
      window.setTimeout(() => setToast(null), 3500);
      void loadDashboard(selectedBranch.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setExporting(false);
    }
  }

  const maxY = data?.auditMaxY ?? 20;
  const stepY = Math.max(1, Math.round(maxY / 4));
  const yTicks = [0, stepY, stepY * 2, stepY * 3, maxY].map((v) => ({
    value: v,
    label: `${v}k`,
  }));

  return (
    <div style={{ position: 'relative' }}>
      <AppShell
        activeModule="dashboard"
        variant="dashboard"
        shellStats={data?.shell ?? null}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            gap: 16,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <h1
                style={{
                  margin: 0,
                  fontFamily: 'var(--font-heading)',
                  fontSize: 26,
                  fontWeight: 800,
                  letterSpacing: '-0.01em',
                }}
              >
                Dashboard
              </h1>
              <span
                style={{
                  padding: '3px 8px',
                  borderRadius: 6,
                  background: 'var(--c-success-bg)',
                  color: 'var(--c-success-fg)',
                  fontSize: 11,
                  fontWeight: 700,
                }}
              >
                LIVE DB
              </span>
            </div>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--c-text-muted)' }}>
              {data?.branch.name ?? selectedBranch.name} · {formatTodayDate()}
            </p>
          </div>

          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExport()}
              style={{
                height: 40,
                padding: '0 16px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-card)',
                font: '600 14px var(--font-body)',
                color: 'var(--c-text)',
              }}
            >
              {exporting ? 'Exporting…' : 'Export'}
            </button>
            <button
              type="button"
              onClick={openCustomize}
              style={{
                height: 40,
                padding: '0 16px',
                border: 0,
                borderRadius: 'var(--r-md)',
                background: 'var(--c-primary)',
                font: '600 14px var(--font-body)',
                color: 'var(--c-on-dark)',
              }}
            >
              Customize widgets
            </button>
          </div>
        </div>

        {toast && (
          <div
            role="status"
            style={{
              padding: '10px 14px',
              borderRadius: 'var(--r-md)',
              background: 'var(--c-success-bg)',
              color: 'var(--c-success-fg)',
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            {toast}
          </div>
        )}

        {error && (
          <ErrorBanner
            message={error}
            onRetry={() => void loadDashboard(selectedBranch.id)}
          />
        )}

        {loading && !data ? (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 16,
            }}
          >
            <CardSkeleton lines={3} />
            <CardSkeleton lines={3} />
            <CardSkeleton lines={3} />
            <CardSkeleton lines={3} />
          </div>
        ) : data ? (
          <>
            {visible.kpis && (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                  gap: 16,
                }}
              >
                {data.kpis.map((k) => (
                  <DashboardKpiCard
                    key={k.label}
                    module={k.module}
                    label={k.label}
                    value={k.value}
                    delta={k.delta}
                    deltaGood={k.good}
                    sparkData={k.spark}
                  />
                ))}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
              {visible.tagging && (
                <section
                  style={{
                    flex: '1 1 338px',
                    background: 'var(--c-card)',
                    border: '1px solid var(--c-border)',
                    borderRadius: 'var(--r-card)',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <h2
                      style={{
                        margin: 0,
                        fontFamily: 'var(--font-heading)',
                        fontSize: 16,
                        fontWeight: 700,
                      }}
                    >
                      Tagging progress
                    </h2>
                    <Link to="/tags/print" style={{ fontSize: 13, fontWeight: 600 }}>
                      Print tags
                    </Link>
                  </div>
                  <DonutChart
                    size={150}
                    radius={54}
                    strokeWidth={16}
                    centerValue={`${data.taggedPct}%`}
                    centerCaption="tagged"
                    ariaLabel={`Tagging progress donut: ${data.taggedPct} percent tagged or verified`}
                    segments={data.tagSegments.map((s) => ({
                      name: s.name,
                      value: s.pct,
                      displayValue: s.display,
                      color: s.color,
                    }))}
                  />
                </section>
              )}

              {visible.activity14 && (
                <section
                  style={{
                    flex: '2 1 498px',
                    background: 'var(--c-card)',
                    border: '1px solid var(--c-border)',
                    borderRadius: 'var(--r-card)',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <h2
                      style={{
                        margin: 0,
                        fontFamily: 'var(--font-heading)',
                        fontSize: 16,
                        fontWeight: 700,
                      }}
                    >
                      Audit activity · last 14 days
                    </h2>
                    <div
                      style={{
                        display: 'flex',
                        gap: 14,
                        fontSize: 12,
                        color: 'var(--c-text-muted)',
                      }}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: 3,
                            background: 'var(--c-success)',
                          }}
                        />
                        Found
                      </span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: 3,
                            background: 'var(--c-danger)',
                          }}
                        />
                        Missing
                      </span>
                    </div>
                  </div>
                  <BarChart
                    ariaLabel="Bar chart of assets audited per day over the last 14 days"
                    primaryColor="#16A34A"
                    secondaryColor="#DC2626"
                    maxY={maxY}
                    yTicks={yTicks}
                    data={data.auditDays.map((d) => ({
                      label: d.label,
                      primary: d.found,
                      secondary: d.missing,
                    }))}
                  />
                </section>
              )}

              {visible.quick && (
                <section
                  style={{
                    flex: '1 1 100%',
                    background: 'var(--c-card)',
                    border: '1px solid var(--c-border)',
                    borderRadius: 'var(--r-card)',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <h2
                    style={{
                      margin: 0,
                      fontFamily: 'var(--font-heading)',
                      fontSize: 16,
                      fontWeight: 700,
                    }}
                  >
                    Quick actions
                  </h2>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                      gap: 10,
                    }}
                  >
                    {QUICK_ACTIONS.map((a) => {
                      const mod = MODULES[a.module];
                      return (
                        <Link
                          key={a.name}
                          to={a.to}
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 10,
                            padding: 12,
                            border: '1px solid var(--c-border)',
                            borderRadius: 'var(--r-lg)',
                            background: mod.tintVar,
                            color: 'var(--c-text)',
                            minHeight: 70,
                          }}
                        >
                          <span
                            style={{
                              width: 30,
                              height: 30,
                              borderRadius: 'var(--r-sm)',
                              background: mod.colorVar,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {a.icon === 'module' ? (
                              <ModuleIcon module={a.module} size={16} color="#FFFFFF" />
                            ) : (
                              <UiIcon name={a.icon} size={16} color="#FFFFFF" />
                            )}
                          </span>
                          <span style={{ fontSize: 13, fontWeight: 600 }}>{a.name}</span>
                        </Link>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
              {visible.aging && (
                <section
                  style={{
                    flex: '1 1 338px',
                    background: 'var(--c-card)',
                    border: '1px solid var(--c-border)',
                    borderRadius: 'var(--r-card)',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <h2
                      style={{
                        margin: 0,
                        fontFamily: 'var(--font-heading)',
                        fontSize: 16,
                        fontWeight: 700,
                      }}
                    >
                      Missing assets by age
                    </h2>
                    <span className="tabular-nums" style={{ fontSize: 13, color: 'var(--c-text-muted)' }}>
                      {data.missingTotal.toLocaleString('en-US')}
                      {data.missingValueDisplay ? ` · ${data.missingValueDisplay}` : ''}
                    </span>
                  </div>
                  {data.aging.map((ag) => (
                    <div
                      key={ag.name}
                      style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 13,
                        }}
                      >
                        <span style={{ color: 'var(--c-text-muted)' }}>{ag.name}</span>
                        <span className="tabular-nums" style={{ fontWeight: 600 }}>
                          {ag.value}
                        </span>
                      </div>
                      <div
                        style={{
                          height: 10,
                          borderRadius: 'var(--r-pill)',
                          background: 'var(--c-subtle-2)',
                        }}
                      >
                        <div
                          style={{
                            height: 10,
                            borderRadius: 'var(--r-pill)',
                            width: ag.pct,
                            background: ag.color,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                  <Link
                    to="/missing/workbench"
                    style={{ fontSize: 13, fontWeight: 600 }}
                  >
                    Open missing workbench →
                  </Link>
                </section>
              )}

              {visible.categories && (
                <section
                  style={{
                    flex: '1 1 338px',
                    background: 'var(--c-card)',
                    border: '1px solid var(--c-border)',
                    borderRadius: 'var(--r-card)',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                  }}
                >
                  <h2
                    style={{
                      margin: 0,
                      fontFamily: 'var(--font-heading)',
                      fontSize: 16,
                      fontWeight: 700,
                    }}
                  >
                    Assets by category
                  </h2>
                  <DonutChart
                    size={140}
                    radius={46}
                    strokeWidth={36}
                    gap={16}
                    legendGap={8}
                    ariaLabel="Pie chart of assets by category"
                    segments={data.categories.map((c) => ({
                      name: c.name,
                      value: c.pct,
                      displayValue: `${c.pct}%`,
                      color: c.color,
                    }))}
                  />
                </section>
              )}

              {visible.live && (
                <section
                  style={{
                    flex: '1.3 1 378px',
                    background: 'var(--c-card)',
                    border: '1px solid var(--c-border)',
                    borderRadius: 'var(--r-card)',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <h2
                      style={{
                        margin: 0,
                        fontFamily: 'var(--font-heading)',
                        fontSize: 16,
                        fontWeight: 700,
                      }}
                    >
                      Live scan sessions
                    </h2>
                    <span
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12,
                        fontWeight: 600,
                        color: 'var(--c-success-fg)',
                      }}
                    >
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          background: 'var(--c-success)',
                        }}
                      />
                      Live
                    </span>
                  </div>
                  {data.liveSessions.length === 0 ? (
                    <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
                      No handhelds are currently scanning in {data.branch.name}.
                    </p>
                  ) : (
                    data.liveSessions.map((lv) => {
                      const mod = MODULES[lv.module];
                      return (
                        <div
                          key={lv.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 12,
                            padding: 10,
                            border: '1px solid var(--c-row-divider)',
                            borderRadius: 'var(--r-lg)',
                          }}
                        >
                          <RingProgress
                            percent={lv.percent}
                            color={mod.colorVar}
                            ariaLabel={`${lv.place}: ${lv.percent}% complete`}
                          />
                          <div
                            style={{
                              flex: 1,
                              minWidth: 0,
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 3,
                            }}
                          >
                            <div style={{ fontSize: 14, fontWeight: 600 }}>
                              {lv.place}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                              {lv.meta}
                            </div>
                          </div>
                          <span
                            style={{
                              padding: '3px 8px',
                              borderRadius: 'var(--r-pill)',
                              background: mod.tintVar,
                              color: mod.textVar,
                              fontSize: 11,
                              fontWeight: 600,
                            }}
                          >
                            {lv.kind}
                          </span>
                        </div>
                      );
                    })
                  )}
                </section>
              )}
            </div>

            {visible.gl && canViewFinancial && data.glValues && data.glValues.length > 0 && (
              <section
                style={{
                  background: 'var(--c-card)',
                  border: '1px solid var(--c-border)',
                  borderRadius: 'var(--r-card)',
                  padding: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h2
                    style={{
                      margin: 0,
                      fontFamily: 'var(--font-heading)',
                      fontSize: 16,
                      fontWeight: 700,
                    }}
                  >
                    Value by GL account
                  </h2>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-text-muted)' }}>
                    Net book value (AED)
                  </span>
                </div>
                {data.glValues.map((g) => (
                  <div key={g.code} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                      <span style={{ color: 'var(--c-text-muted)' }}>{g.name}</span>
                      <span className="tabular-nums" style={{ fontWeight: 600 }}>{g.display}</span>
                    </div>
                    <div style={{ height: 10, borderRadius: 'var(--r-pill)', background: 'var(--c-subtle-2)' }}>
                      <div style={{ height: 10, borderRadius: 'var(--r-pill)', width: g.pct, background: '#1F5EFF' }} />
                    </div>
                  </div>
                ))}
              </section>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
              {visible.heatmap && (
                <section
                  style={{
                    flex: '2 1 520px',
                    background: 'var(--c-card)',
                    border: '1px solid var(--c-border)',
                    borderRadius: 'var(--r-card)',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <h2
                      style={{
                        margin: 0,
                        fontFamily: 'var(--font-heading)',
                        fontSize: 16,
                        fontWeight: 700,
                      }}
                    >
                      Audit coverage by branch · last 12 weeks
                    </h2>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        fontSize: 11,
                        color: 'var(--c-text-muted)',
                      }}
                    >
                      Low
                      {['#EEF1F6', '#B9E5C8', '#6CC48D', '#2E9E58', '#146C37'].map(
                        (c) => (
                          <span
                            key={c}
                            style={{
                              width: 14,
                              height: 14,
                              borderRadius: 3,
                              background: c,
                            }}
                          />
                        ),
                      )}
                      High
                    </div>
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        minWidth: 480,
                      }}
                    >
                      {data.heatmap.map((h) => (
                        <div
                          key={h.branchId}
                          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                        >
                          <span
                            style={{
                              width: 130,
                              flex: 'none',
                              fontSize: 13,
                              color: 'var(--c-text-muted)',
                            }}
                          >
                            {h.name}
                          </span>
                          {h.cells.map((c, idx) => (
                            <span
                              key={idx}
                              title={c.title}
                              style={{
                                flex: 1,
                                height: 26,
                                borderRadius: 5,
                                background: c.color,
                              }}
                            />
                          ))}
                          <span
                            className="tabular-nums"
                            style={{
                              width: 44,
                              flex: 'none',
                              textAlign: 'right',
                              fontSize: 13,
                              fontWeight: 600,
                            }}
                          >
                            {h.avg}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>
              )}

              {visible.due && (
                <section
                  style={{
                    flex: '1 1 260px',
                    background: 'var(--c-card)',
                    border: '1px solid var(--c-border)',
                    borderRadius: 'var(--r-card)',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <h2
                    style={{
                      margin: 0,
                      fontFamily: 'var(--font-heading)',
                      fontSize: 16,
                      fontWeight: 700,
                    }}
                  >
                    Due soon
                  </h2>
                  {data.dueSoon.map((d) => {
                    const mod = MODULES[d.module];
                    return (
                      <Link
                        key={d.name}
                        to={d.to}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          padding: 10,
                          borderRadius: 'var(--r-md)',
                          background: mod.tintVar,
                          color: 'var(--c-text)',
                        }}
                      >
                        <span
                          className="tabular-nums"
                          style={{
                            fontFamily: 'var(--font-heading)',
                            fontSize: 20,
                            fontWeight: 800,
                            color: mod.textVar,
                            minWidth: 44,
                          }}
                        >
                          {d.n}
                        </span>
                        <span style={{ flex: 1, fontSize: 13, fontWeight: 500 }}>
                          {d.name}
                        </span>
                        <span style={{ color: mod.textVar }}>→</span>
                      </Link>
                    );
                  })}
                </section>
              )}

              {visible.recent && (
                <section
                  style={{
                    flex: '1 1 260px',
                    background: 'var(--c-card)',
                    border: '1px solid var(--c-border)',
                    borderRadius: 'var(--r-card)',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <h2
                      style={{
                        margin: 0,
                        fontFamily: 'var(--font-heading)',
                        fontSize: 16,
                        fontWeight: 700,
                      }}
                    >
                      Recent activity
                    </h2>
                    <Link to="/activity" style={{ fontSize: 13, fontWeight: 600 }}>
                      View log
                    </Link>
                  </div>
                  {data.recentActivity.length === 0 ? (
                    <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
                      No recent activity recorded for this branch.
                    </p>
                  ) : (
                    data.recentActivity.map((r) => (
                      <div key={r.id} style={{ display: 'flex', gap: 10 }}>
                        <span
                          style={{
                            width: 8,
                            height: 8,
                            marginTop: 6,
                            borderRadius: '50%',
                            background: MODULES[r.module]?.colorVar ?? '#475569',
                            flex: 'none',
                          }}
                        />
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <span style={{ fontSize: 13, fontWeight: 500 }}>{r.text}</span>
                          <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>
                            {r.when}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </section>
              )}
            </div>
          </>
        ) : null}
      </AppShell>

      {drawerOpen && (
        <>
          <div
            aria-hidden="true"
            onClick={closeCustomize}
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(11,27,63,0.45)',
              zIndex: 80,
            }}
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Customize widgets"
            style={{
              position: 'absolute',
              top: 0,
              right: 0,
              bottom: 0,
              width: 'min(420px, 100%)',
              background: 'var(--c-card)',
              boxShadow: '-12px 0 40px rgba(11,27,63,0.18)',
              display: 'flex',
              flexDirection: 'column',
              zIndex: 90,
            }}
          >
            <div
              style={{
                padding: '20px 20px 14px',
                borderBottom: '1px solid var(--c-row-divider)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <h2
                  style={{
                    margin: 0,
                    fontFamily: 'var(--font-heading)',
                    fontSize: 20,
                    fontWeight: 800,
                  }}
                >
                  Customize dashboard
                </h2>
                <span style={{ fontSize: 13, color: 'var(--c-text-muted)' }}>
                  Show, hide and reorder widgets. Saved for your account only.
                </span>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={closeCustomize}
                style={{
                  width: 34,
                  height: 34,
                  border: 0,
                  borderRadius: 'var(--r-btn-sm)',
                  background: 'var(--c-subtle-2)',
                  fontSize: 17,
                  color: 'var(--c-text-muted)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                ×
              </button>
            </div>

            <div
              style={{
                padding: '14px 20px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                borderBottom: '1px solid var(--c-row-divider)',
              }}
            >
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  letterSpacing: '0.04em',
                  textTransform: 'uppercase',
                  color: 'var(--c-text-faint)',
                }}
              >
                Start from a layout
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {PRESETS.map((name) => {
                  const on = preset === name;
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={on}
                      onClick={() => applyPreset(name)}
                      style={{
                        height: 34,
                        padding: '0 12px',
                        border: on
                          ? '2px solid var(--c-primary)'
                          : '1px solid var(--c-border-input)',
                        borderRadius: 'var(--r-pill)',
                        background: on ? 'var(--c-primary-tint)' : 'var(--c-card)',
                        font: '600 13px var(--font-body)',
                        color: on ? 'var(--c-primary-hover)' : 'var(--c-text-2)',
                      }}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
            </div>

            <div
              style={{
                flex: 1,
                overflowY: 'auto',
                padding: '12px 20px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              {WIDGET_LIST.filter((w) => !w.requiresFinancial || canViewFinancial).map((w) => {
                const on = visible[w.id] ?? w.defaultOn;
                const mod = MODULES[w.module];
                return (
                  <div
                    key={w.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 12,
                      padding: '10px 12px',
                      border: '1px solid var(--c-row-divider)',
                      borderRadius: 'var(--r-lg)',
                      background: on ? 'var(--c-card)' : 'var(--c-subtle)',
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{ color: '#B4BED0', fontSize: 14, cursor: 'grab' }}
                    >
                      ⋮⋮
                    </span>
                    <span
                      style={{
                        width: 30,
                        height: 30,
                        borderRadius: 'var(--r-sm)',
                        background: mod.tintVar,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flex: 'none',
                      }}
                    >
                      <ModuleIcon
                        module={w.module}
                        size={16}
                        color={mod.colorVar}
                      />
                    </span>
                    <div
                      style={{
                        flex: 1,
                        minWidth: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 1,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 14,
                          fontWeight: 600,
                          color: on ? 'var(--c-text)' : 'var(--c-text-faint)',
                        }}
                      >
                        {w.name}
                      </span>
                      <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>
                        {w.kind}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={`Show ${w.name}`}
                      onClick={() =>
                        setVisible((prev) => ({ ...prev, [w.id]: !on }))
                      }
                      style={{
                        width: 44,
                        height: 26,
                        border: 0,
                        borderRadius: 'var(--r-pill)',
                        background: on
                          ? 'var(--c-primary)'
                          : 'var(--c-border-input)',
                        padding: 3,
                        display: 'flex',
                        justifyContent: on ? 'flex-end' : 'flex-start',
                      }}
                    >
                      <span
                        style={{
                          width: 20,
                          height: 20,
                          borderRadius: '50%',
                          background: '#FFFFFF',
                          boxShadow: '0 1px 2px rgba(0,0,0,0.2)',
                        }}
                      />
                    </button>
                  </div>
                );
              })}
            </div>

            <div
              style={{
                padding: '14px 20px',
                borderTop: '1px solid var(--c-row-divider)',
                display: 'flex',
                gap: 8,
                alignItems: 'center',
              }}
            >
              <button
                type="button"
                disabled={savingLayout}
                onClick={() => void handleResetDefault()}
                style={{
                  height: 40,
                  padding: '0 12px',
                  border: 0,
                  background: 'transparent',
                  font: '600 13px var(--font-body)',
                  color: 'var(--c-text-muted)',
                }}
              >
                Reset to default
              </button>
              <span style={{ flex: 1 }} />
              <button
                type="button"
                onClick={closeCustomize}
                style={{
                  height: 40,
                  padding: '0 14px',
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 'var(--r-md)',
                  background: 'var(--c-card)',
                  font: '600 14px var(--font-body)',
                  color: 'var(--c-text)',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingLayout}
                onClick={() => void saveLayout(visible, preset)}
                style={{
                  height: 40,
                  padding: '0 16px',
                  border: 0,
                  borderRadius: 'var(--r-md)',
                  background: 'var(--c-primary)',
                  font: '600 14px var(--font-body)',
                  color: 'var(--c-on-dark)',
                }}
              >
                {savingLayout ? 'Saving…' : 'Save layout'}
              </button>
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
