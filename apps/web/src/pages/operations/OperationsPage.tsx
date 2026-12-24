import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { useAuth } from '../../context/AuthContext';
import { getIndustryTerminology } from '../../config/industryPresets';
import { useBranchFilter } from '../../context/BranchContext';
import { Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { checkoutParams, CheckoutsView, type CheckoutFilters } from './CheckoutsView';
import { ClearanceModal } from './ClearanceModal';
import { DisposalModal } from './DisposalModal';
import { disposalParams, DisposalsView, type DisposalFilters } from './DisposalsView';
import { maintenanceParams, MaintenanceView, type MaintenanceFilters } from './MaintenanceView';
import { ComplianceView } from './ComplianceView';
import { UtilizationView } from './UtilizationView';
import { RecallsView } from './RecallsView';
import { NewDisposalModal } from './NewDisposalModal';
import { NewTransferModal } from './NewTransferModal';
import { api, download, num, type OpsOptions, type OpsSummary } from './operationsApi';
import { ORANGE, ORANGE_TEXT, ORANGE_TINT, useLoad } from './opsUi';
import { RulesModal } from './RulesModal';
import { ScheduleModal } from './ScheduleModal';
import { TransferDetailView } from './TransferDetailView';
import { transferParams, TransfersView, type TransferFilters } from './TransfersView';

type Tab = 'transfers' | 'check-outs' | 'maintenance' | 'compliance' | 'utilization' | 'recalls' | 'disposals';
const TITLES: Record<Tab, string> = { transfers: 'Transfers', 'check-outs': 'Check-outs', maintenance: 'Maintenance', compliance: 'Coverage & Calibration', utilization: 'Utilization & SLA', recalls: 'Recalls', disposals: 'Disposals' };

export function OperationsPage() {
  const params = useParams<{ tab?: string; id?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { hasPermission, user } = useAuth();
  const term = getIndustryTerminology(user?.industryType, user?.industryConfig);
  const tabTitle = (t: Tab) => (t === 'compliance' ? term.complianceTabLabel : TITLES[t]);
  const transferId = location.pathname.startsWith('/operations/transfers/') ? params.id : undefined;
  const tab: Tab = (['check-outs', 'maintenance', 'compliance', 'utilization', 'recalls', 'disposals'] as const).find((t) => t === params.tab) ?? 'transfers';

  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [modal, setModal] = useState<{ kind: 'transfer' } | { kind: 'clearance'; employeeId: string | null } | { kind: 'schedule' } | { kind: 'disposal'; id: string | null } | { kind: 'rules' } | null>(null);
  const [optionsTick, setOptionsTick] = useState(0);
  const { branchId, setBranch } = useBranchFilter();
  // A search from the top bar arrives as ?q= and fills the box of the tab it opens
  const urlQ = new URLSearchParams(location.search).get('q') ?? '';
  const [disposalState, setDisposalState] = useState<DisposalFilters>({ status: 'all', branchId: '', q: tab === 'disposals' ? urlQ : '' });
  const [maintenanceState, setMaintenanceState] = useState<MaintenanceFilters>({ status: 'all', branchId: '', q: tab === 'maintenance' ? urlQ : '' });
  const [checkoutState, setCheckoutState] = useState<CheckoutFilters>({ status: 'all', branchId: '', q: tab === 'check-outs' ? urlQ : '' });
  const [transferState, setTransferState] = useState<TransferFilters>({ status: 'all', branchId: '', q: tab === 'transfers' ? urlQ : '' });

  useEffect(() => {
    if (!urlQ) return;
    const set = <F extends { q: string }>(f: F) => ({ ...f, q: urlQ });
    if (tab === 'transfers') setTransferState(set); else if (tab === 'check-outs') setCheckoutState(set); else if (tab === 'maintenance') setMaintenanceState(set); else setDisposalState(set);
  }, [urlQ, tab]);

  // The branch always comes from the top bar; a tab's own branch dropdown changes the top bar
  const branched = <F extends { branchId: string }>(state: F, setState: (f: F) => void): [F, (f: F) => void] => [
    { ...state, branchId },
    (next) => {
      if (next.branchId !== branchId) setBranch(next.branchId);
      setState(next);
    },
  ];
  const [filters, setFilters] = branched(transferState, setTransferState);
  const [checkoutFilters, setCheckoutFilters] = branched(checkoutState, setCheckoutState);
  const [maintenanceFilters, setMaintenanceFilters] = branched(maintenanceState, setMaintenanceState);
  const [disposalFilters, setDisposalFilters] = branched(disposalState, setDisposalState);

  const summary = useLoad(() => api<OpsSummary>(`/api/operations/summary${branchId ? `?branchId=${branchId}` : ''}`), `summary:${branchId}`, tick);
  const options = useLoad(() => api<OpsOptions>('/api/operations/options'), 'options', optionsTick);

  // Handheld scans change these screens, so they refresh while open
  const refreshSeconds = summary.data?.liveRefreshSeconds;
  useEffect(() => {
    if (!refreshSeconds) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') setTick((n) => n + 1);
    }, refreshSeconds * 1000);
    return () => clearInterval(t);
  }, [refreshSeconds]);

  const close = useCallback(() => setModal(null), []);
  const changed = useCallback((text: string) => {
    setNotice({ tone: 'success', text });
    setTick((n) => n + 1);
  }, []);

  const exportCsv = () => {
    const query = new URLSearchParams({ tab, ...(tab === 'transfers' ? transferParams(filters) : tab === 'check-outs' ? checkoutParams(checkoutFilters) : tab === 'maintenance' ? maintenanceParams(maintenanceFilters) : disposalParams(disposalFilters)) });
    download(`/api/operations/export?${query}`, `${tab}.csv`).catch((e: Error) => setNotice({ tone: 'error', text: e.message }));
  };

  const title = transferId ? 'Transfer' : tabTitle(tab);
  const counts = summary.data?.counts;
  const tabs: Array<{ key: Tab; n: number | undefined }> = [
    { key: 'transfers', n: counts?.transfers },
    { key: 'check-outs', n: counts?.checkouts },
    { key: 'maintenance', n: counts?.maintenance },
    { key: 'compliance', n: undefined },
    { key: 'utilization', n: undefined },
    { key: 'recalls', n: undefined },
    { key: 'disposals', n: counts?.disposals },
  ];
  const error = summary.error ?? options.error;
  const companyWide = options.data?.companyWide ?? false;

  return (
    <AppShell activeModule="operations">
      <PageHeader
        module="operations"
        breadcrumbs={[{ label: 'Operations' }]}
        title={title}
        hideSampleLabel
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {hasPermission('settings.manage') && <button type="button" style={secondaryBtn} onClick={() => setModal({ kind: 'rules' })}>Operations rules</button>}
            {tab !== 'compliance' && tab !== 'utilization' && tab !== 'recalls' && <button type="button" style={secondaryBtn} onClick={exportCsv}>Export</button>}
            {tab === 'transfers' && hasPermission('transfer.request') && options.data && (
              <button type="button" style={primaryBtn} onClick={() => setModal({ kind: 'transfer' })}>+ New transfer</button>
            )}
            {tab === 'check-outs' && <button type="button" style={primaryBtn} onClick={() => setModal({ kind: 'clearance', employeeId: null })}>Employee clearance</button>}
            {tab === 'maintenance' && hasPermission('maintenance.manage') && <button type="button" style={primaryBtn} onClick={() => setModal({ kind: 'schedule' })}>+ New schedule</button>}
            {tab === 'disposals' && hasPermission('disposal.request') && options.data && <button type="button" style={primaryBtn} onClick={() => setModal({ kind: 'disposal', id: null })}>+ New disposal request</button>}
          </div>
        }
      />

      <div role="tablist" aria-label="Operations" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, borderBottom: '1px solid #E3E8F0' }}>
        {tabs.map((t) => {
          const on = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => navigate(`/operations/${t.key}`)}
              style={{ height: 40, padding: '0 14px', border: 0, borderBottom: `2px solid ${on ? ORANGE : 'transparent'}`, background: 'transparent', font: '600 14px Inter, sans-serif', color: on ? ORANGE_TEXT : '#4A5A78', display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}
            >
              {tabTitle(t.key)}
              {t.n !== undefined && <span style={{ padding: '2px 7px', borderRadius: 999, background: on ? ORANGE_TINT : '#EEF1F6', color: on ? ORANGE_TEXT : '#4A5A78', fontSize: 11 }}>{num(t.n)}</span>}
            </button>
          );
        })}
      </div>

      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}

      {error ? (
        <ErrorBanner message={error} onRetry={() => { void summary.reload(); void options.reload(); }} />
      ) : !options.data ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={3} />
          <TableSkeleton rows={6} columns={5} />
        </div>
      ) : transferId ? (
        <TransferDetailView key={transferId} id={transferId} tick={tick} onChanged={changed} />
      ) : tab === 'transfers' ? (
        <TransfersView key={branchId} options={options.data} filters={filters} onFilters={setFilters} tick={tick} />
      ) : tab === 'check-outs' ? (
        <CheckoutsView
          key={branchId}
          options={options.data}
          filters={checkoutFilters}
          onFilters={setCheckoutFilters}
          tick={tick}
          canManage={hasPermission('checkout.manage')}
          onClearance={(employeeId) => setModal({ kind: 'clearance', employeeId })}
          onChanged={changed}
        />
      ) : tab === 'maintenance' ? (
        <MaintenanceView
          key={branchId}
          options={options.data}
          filters={maintenanceFilters}
          onFilters={setMaintenanceFilters}
          tick={tick}
          canEditContracts={hasPermission('maintenance.manage') && companyWide}
          onChanged={changed}
        />
      ) : tab === 'compliance' ? (
        <ComplianceView key={branchId} branchId={branchId} tick={tick} />
      ) : tab === 'utilization' ? (
        <UtilizationView key={branchId} branchId={branchId} tick={tick} />
      ) : tab === 'recalls' ? (
        <RecallsView tick={tick} />
      ) : (
        <DisposalsView key={branchId} options={options.data} filters={disposalFilters} onFilters={setDisposalFilters} tick={tick} onOpen={(id) => setModal({ kind: 'disposal', id })} />
      )}

      {modal?.kind === 'disposal' && modal.id && <DisposalModal id={modal.id} onClose={close} onChanged={changed} />}
      {options.data && modal?.kind === 'disposal' && !modal.id && (
        <NewDisposalModal options={options.data} onClose={close} onDone={(m) => { setModal(null); changed(m); }} />
      )}
      {modal?.kind === 'rules' && <RulesModal onClose={close} onDone={(m) => { setModal(null); setOptionsTick((n) => n + 1); changed(m); }} />}
      {modal?.kind === 'schedule' && <ScheduleModal companyWide={companyWide} onClose={close} onDone={(m) => { setModal(null); changed(m); }} />}
      {modal?.kind === 'clearance' && <ClearanceModal employeeId={modal.employeeId} onClose={close} onChanged={changed} />}
      {options.data && modal?.kind === 'transfer' && (
        <NewTransferModal
          options={options.data}
          onClose={close}
          onDone={(message, id) => {
            setModal(null);
            changed(message);
            navigate(`/operations/transfers/${id}`);
          }}
        />
      )}
    </AppShell>
  );
}
