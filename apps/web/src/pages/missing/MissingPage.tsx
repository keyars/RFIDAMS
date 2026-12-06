import { useBranchFilter } from '../../context/BranchContext';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { ReasonModal, ReAuditModal, RecoverModal, RulesModal, WriteOffDetailModal, WriteOffModal } from './ActionModals';
import { api, downloadMissingCsv, num, type MissingCase, type MissingOptions, type MissingSummary, type Watchlist, type WriteOff } from './missingApi';
import { RecoveredView, WatchlistsView, WriteOffsView } from './MissingViews';
import { RED } from './missingUi';
import { WatchlistModal } from './WatchlistModal';
import { WorkbenchView, type BulkAction } from './WorkbenchView';

type Tab = 'workbench' | 'watchlists' | 'recovered' | 'write-offs';
type Modal = { kind: BulkAction | 'rules' } | { kind: 'watch-edit'; list: Watchlist | null } | { kind: 'writeoff-detail'; request: WriteOff } | null;

export function MissingPage() {
  const params = useParams();
  const tab: Tab = (['workbench', 'watchlists', 'recovered', 'write-offs'] as const).find((t) => t === params.tab) ?? 'workbench';
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [summary, setSummary] = useState<MissingSummary | null>(null);
  const [options, setOptions] = useState<MissingOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const { branchId, setBranch: setBranchId } = useBranchFilter();
  const summarySeq = useRef(0);
  const [filters, setFilters] = useState({ age: '', q: new URLSearchParams(window.location.search).get('q') ?? '', sort: 'days_asc' });
  const [range, setRange] = useState({ from: '', to: '' });
  const [selected, setSelected] = useState<MissingCase[]>([]);
  const [modal, setModal] = useState<Modal>(null);

  const loadSummary = useCallback(async () => {
    // A slow answer for the previous branch must not replace the current one
    const mine = ++summarySeq.current;
    try {
      const next = await api<MissingSummary>(`/api/missing/summary${branchId ? `?branchId=${branchId}` : ''}`);
      if (mine !== summarySeq.current) return;
      setSummary(next);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [branchId]);

  const loadOptions = useCallback(async () => {
    try {
      setOptions(await api<MissingOptions>('/api/missing/options'));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => void loadOptions(), [loadOptions]);
  useEffect(() => void loadSummary(), [loadSummary, reloadKey]);

  // The hits panel and counts stay current while the page is open
  useEffect(() => {
    if (!summary) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void loadSummary();
    }, summary.refreshSeconds * 1000);
    return () => clearInterval(t);
  }, [summary?.refreshSeconds, loadSummary]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dashboard quick action
  useEffect(() => {
    if (searchParams.get('modal') !== 'new-watchlist' || !options?.permissions.manage) return;
    setModal({ kind: 'watch-edit', list: null });
    const next = new URLSearchParams(searchParams);
    next.delete('modal');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, options]);

  const close = useCallback(() => setModal(null), []);
  const done = useCallback(
    (text: string) => {
      setModal(null);
      setSelected([]);
      setNotice({ tone: 'success', text });
      setReloadKey((k) => k + 1);
      void loadOptions();
    },
    [loadOptions],
  );

  const exportCsv = async () => {
    const query: Record<string, string> =
      tab === 'workbench' ? { ...(filters.age && { age: filters.age }), ...(filters.q && { q: filters.q }), ...(branchId && { branchId }), sort: filters.sort }
        : tab === 'recovered' ? { ...(range.from && { from: range.from }), ...(range.to && { to: range.to }), ...(branchId && { branchId }) } : branchId ? { branchId } : {};
    try {
      await downloadMissingCsv(tab, query);
    } catch (e) {
      setNotice({ tone: 'error', text: (e as Error).message });
    }
  };

  const stopList = async (w: Watchlist) => {
    try {
      await api(`/api/missing/watchlists/${w.id}/stop`, 'POST', {});
      done(`Stopped watching "${w.name}".`);
    } catch (e) {
      setNotice({ tone: 'error', text: (e as Error).message });
    }
  };

  const tabs: Array<{ key: Tab; name: string; n: number | undefined }> = [
    { key: 'workbench', name: 'Workbench', n: summary?.tabs.workbench },
    { key: 'watchlists', name: 'Watchlists', n: summary?.tabs.watchlists },
    { key: 'recovered', name: 'Recovered', n: summary?.tabs.recovered },
    { key: 'write-offs', name: 'Write-offs', n: summary?.tabs.writeOffs },
  ];

  return (
    <AppShell activeModule="missing">
      <PageHeader
        module="missing"
        breadcrumbs={[{ label: 'RFID' }, { label: 'Missing' }]}
        title="Missing assets"
        hideSampleLabel
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {options?.permissions.rules && <button type="button" style={secondaryBtn} onClick={() => setModal({ kind: 'rules' })}>Missing rules</button>}
            <button type="button" style={secondaryBtn} onClick={() => void exportCsv()}>Export</button>
            {options?.permissions.manage && <button type="button" style={primaryBtn} onClick={() => setModal({ kind: 'watch-edit', list: null })}>+ New watchlist</button>}
          </div>
        }
      />

      <div role="tablist" aria-label="Missing" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, borderBottom: '1px solid #E3E8F0' }}>
        {tabs.map((t) => {
          const on = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => navigate(`/missing/${t.key}`)}
              style={{ height: 40, padding: '0 14px', border: 0, borderBottom: `2px solid ${on ? RED : 'transparent'}`, background: 'transparent', font: '600 14px Inter, sans-serif', color: on ? '#A61B1B' : '#4A5A78', display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}
            >
              {t.name}
              {t.n !== undefined && <span style={{ padding: '2px 7px', borderRadius: 999, background: on ? '#FDEEEE' : '#EEF1F6', color: on ? '#A61B1B' : '#4A5A78', fontSize: 11 }}>{num(t.n)}</span>}
            </button>
          );
        })}
      </div>

      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}

      {error ? (
        <ErrorBanner message={error} onRetry={() => { void loadOptions(); void loadSummary(); }} />
      ) : !summary || !options ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={3} />
          <TableSkeleton rows={6} columns={6} />
        </div>
      ) : tab === 'workbench' ? (
        <WorkbenchView
          key={branchId}
          summary={summary}
          options={options}
          branchId={branchId}
          onBranch={setBranchId}
          reloadKey={reloadKey}
          filters={filters}
          onFilters={setFilters}
          selected={selected}
          onSelected={setSelected}
          onAction={(kind) => setModal(kind === 'watch' ? { kind: 'watch-edit', list: null } : { kind })}
        />
      ) : tab === 'watchlists' ? (
        <WatchlistsView key={branchId} branchId={branchId} reloadKey={reloadKey} canManage={options.permissions.manage} onNew={() => setModal({ kind: 'watch-edit', list: null })} onEdit={(list) => setModal({ kind: 'watch-edit', list })} onStop={(w) => void stopList(w)} />
      ) : tab === 'recovered' ? (
        <RecoveredView key={branchId} branchId={branchId} reloadKey={reloadKey} range={range} onRange={setRange} />
      ) : (
        <WriteOffsView key={branchId} branchId={branchId} reloadKey={reloadKey} onOpen={(request) => setModal({ kind: 'writeoff-detail', request })} />
      )}

      {options && modal?.kind === 'watch-edit' && <WatchlistModal options={options} editing={modal.list} selectedAssetIds={selected.map((c) => c.assetId)} onClose={close} onSaved={done} />}
      {options && modal?.kind === 'writeoff' && <WriteOffModal options={options} cases={selected} onClose={close} onDone={done} />}
      {options && modal?.kind === 'reaudit' && <ReAuditModal options={options} cases={selected} onClose={close} onDone={done} />}
      {options && modal?.kind === 'recover' && <RecoverModal options={options} cases={selected} onClose={close} onDone={done} />}
      {options && modal?.kind === 'reason' && <ReasonModal options={options} cases={selected} onClose={close} onDone={done} />}
      {options && modal?.kind === 'rules' && <RulesModal options={options} onClose={close} onDone={done} />}
      {modal?.kind === 'writeoff-detail' && <WriteOffDetailModal request={modal.request} onClose={close} onDone={done} />}
    </AppShell>
  );
}
