import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { Tabs } from '../../components/navigation/Tabs';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { useBranchFilter } from '../../context/BranchContext';
import { Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { useLoad } from '../operations/opsUi';
import { api, download, num, type DeviceSummary } from './devicesApi';
import { EnrolmentView } from './EnrolmentView';
import { EnrolModal } from './EnrolModal';
import { HandheldDetailView } from './HandheldDetailView';
import { deviceParams, HandheldsView, type DeviceFilters } from './HandheldsView';
import { ProfilesModal } from './ProfilesModal';
import { ReleasesView } from './ReleasesView';
import { UploadModal } from './UploadModal';

type Tab = 'handhelds' | 'enrolment' | 'releases';
const TITLES: Record<Tab, string> = { handhelds: 'Handhelds', enrolment: 'Enrolment', releases: 'App releases' };
const REFRESH_SECONDS = 30;

export function DevicesPage() {
  const params = useParams<{ tab?: string; id?: string }>();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const { branchId } = useBranchFilter();
  const deviceId = params.id;
  const tab: Tab = params.tab === 'enrolment' || params.tab === 'releases' ? params.tab : 'handhelds';

  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [modal, setModal] = useState<'enrol' | 'upload' | 'profiles' | null>(null);
  const [filters, setFilters] = useState<DeviceFilters>({ state: '', model: '', appVersion: '', q: '' });
  const summary = useLoad(() => api<DeviceSummary>(`/api/devices/summary${branchId ? `?branchId=${branchId}` : ''}`), `summary:${branchId}`, tick);
  const s = summary.data;

  // Handhelds report in all the time, so the screen refreshes while it is open
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') setTick((n) => n + 1);
    }, REFRESH_SECONDS * 1000);
    return () => clearInterval(t);
  }, []);

  // Dashboard quick action: /devices/enrolment?modal=enrol
  const wanted = search.get('modal');
  useEffect(() => {
    if (wanted !== 'enrol' || !s) return;
    if (s.can.enrol) setModal('enrol');
    setSearch({}, { replace: true });
  }, [wanted, s, setSearch]);

  const close = useCallback(() => setModal(null), []);
  const changed = useCallback((text: string) => {
    setNotice({ tone: 'success', text });
    setTick((n) => n + 1);
  }, []);

  const exportCsv = () => {
    download(`/api/devices/export?${new URLSearchParams(deviceParams(filters, branchId))}`, 'handhelds.csv').catch((e: Error) => setNotice({ tone: 'error', text: e.message }));
  };

  return (
    <AppShell activeModule="devices">
      <PageHeader
        module="devices"
        breadcrumbs={[{ label: 'Devices' }]}
        title={deviceId ? 'Handheld detail' : TITLES[tab]}
        hideSampleLabel
        actions={
          s && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              {tab === 'handhelds' && !deviceId && <button type="button" style={secondaryBtn} onClick={exportCsv}>Export</button>}
              {s.can.manage && <button type="button" style={secondaryBtn} onClick={() => setModal('profiles')}>Settings profiles</button>}
              {s.can.release && <button type="button" style={secondaryBtn} onClick={() => setModal('upload')}>Upload APK</button>}
              {s.can.enrol && <button type="button" style={primaryBtn} onClick={() => setModal('enrol')}>+ Enrol handheld</button>}
            </div>
          )
        }
      />

      <Tabs
        ariaLabel="Devices"
        module="devices"
        activeId={tab}
        onChange={(id) => navigate(`/devices/${id}`)}
        tabs={[
          { id: 'handhelds', label: 'Handhelds' },
          { id: 'enrolment', label: 'Enrolment', ...(s?.pending ? { count: num(s.pending), countTone: 'warning' as const } : {}) },
          { id: 'releases', label: 'App releases' },
        ]}
      />

      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}

      {summary.error ? (
        <ErrorBanner message={summary.error} onRetry={() => void summary.reload()} />
      ) : !s ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={3} />
          <TableSkeleton rows={6} columns={6} />
        </div>
      ) : deviceId ? (
        <HandheldDetailView key={deviceId} id={deviceId} summary={s} tick={tick} onChanged={changed} />
      ) : tab === 'handhelds' ? (
        <HandheldsView key={branchId} summary={s} filters={filters} onFilters={setFilters} tick={tick} />
      ) : tab === 'enrolment' ? (
        <EnrolmentView summary={s} branchId={branchId} tick={tick} onCreate={() => setModal('enrol')} onChanged={changed} />
      ) : (
        <ReleasesView tick={tick} onChanged={changed} />
      )}

      {s && modal === 'enrol' && <EnrolModal summary={s} defaultBranchId={branchId} onClose={close} onChanged={changed} />}
      {s && modal === 'upload' && <UploadModal summary={s} onClose={close} onDone={(m) => { setModal(null); changed(m); navigate('/devices/releases'); }} />}
      {s && modal === 'profiles' && <ProfilesModal summary={s} onClose={close} onChanged={changed} />}
    </AppShell>
  );
}
