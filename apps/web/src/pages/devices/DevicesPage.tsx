import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { useActivity } from '../../context/ActivityContext';

type DevicesView = 'list' | 'detail' | 'enrol' | 'rel';
type DevicesModal = null | 'enrol' | 'disable' | 'release';

const DKPI = [
  { dot: '#16A34A', label: 'Online', value: '31', sub: 'of 48 handhelds' },
  { dot: '#4338CA', label: 'Syncing now', value: '5', sub: '2,940 scans uploading' },
  { dot: '#94A3B8', label: 'Offline', value: '9', sub: '3 not seen for over 24 h' },
  { dot: '#DC2626', label: 'Disabled', value: '3', sub: '1 reported lost' },
];

const DEV_STATUS_STYLE: Record<string, [string, string]> = {
  Online: ['#E7F6EC', '#126B34'],
  Syncing: ['#EEEDFB', '#3730A3'],
  Offline: ['#EEF1F6', '#3B4A63'],
  Disabled: ['#FDEEEE', '#A61B1B'],
};

const DEVICES = [
  { id: 'CW-C72-014', model: 'Chainway C72', status: 'Online', user: 'Ravi Menon', branch: 'Dubai HQ', bat: 76, app: '2.4.1', queue: '312', seen: 'Now' },
  { id: 'CW-C72-003', model: 'Chainway C72', status: 'Syncing', user: 'Aisha Khan', branch: 'Abu Dhabi', bat: 58, app: '2.4.1', queue: '1,206', seen: 'Now' },
  { id: 'CW-C66-021', model: 'Chainway C66', status: 'Online', user: "Joseph D'Souza", branch: 'Sharjah DC', bat: 91, app: '2.4.1', queue: '0', seen: '1 min ago' },
  { id: 'CW-C72-009', model: 'Chainway C72', status: 'Online', user: 'Fatima Al Zaabi', branch: 'Al Ain', bat: 34, app: '2.4.0', queue: '48', seen: '3 min ago' },
  { id: 'CW-C66-017', model: 'Chainway C66', status: 'Offline', user: '—', branch: 'Jebel Ali Yard', bat: 12, app: '2.3.2', queue: '640', seen: 'Yesterday 18:20' },
  { id: 'CW-C72-011', model: 'Chainway C72', status: 'Online', user: 'Pradeep Nair', branch: 'Dubai HQ', bat: 67, app: '2.5.0 pilot', queue: '0', seen: '6 min ago' },
  { id: 'CW-C5-002', model: 'Chainway C5', status: 'Offline', user: '—', branch: 'Fujairah Site', bat: 0, app: '2.3.2', queue: '0', seen: '26 Nov' },
  { id: 'CW-C72-006', model: 'Chainway C72', status: 'Disabled', user: '—', branch: 'Jebel Ali Yard', bat: 0, app: '2.4.0', queue: '0', seen: '19 Nov · reported lost' },
];

const DSTATS = [
  { label: 'Battery', value: '76%', sub: 'About 5 h of scanning left' },
  { label: 'Waiting to sync', value: '312 scans', sub: 'Uploads every 30 s while online' },
  { label: 'Storage', value: '2.1 / 16 GB', sub: 'Encrypted app database 184 MB' },
  { label: 'App version', value: '2.4.1', sub: 'Up to date on Stable' },
];

const REMOTE_SETTINGS = [
  { name: 'RFID read power', help: 'Lower power reads fewer tags from the next room', val: '26 dBm' },
  { name: 'Gen2 session', help: 'S1 suits audits of crowded shelves', val: 'Session S1' },
  { name: 'Default scan mode', help: 'Users can switch in the app', val: 'RFID' },
  { name: 'Auto-lock', help: 'Asks for the PIN again', val: 'After 5 minutes' },
  { name: 'Allowed branches', help: 'Audits outside these are blocked', val: 'Dubai HQ' },
  { name: 'Offline limit', help: 'Must sync before more work after this', val: '72 hours' },
];

const DEVICE_ACTIVITY = [
  { c: '#16A34A', t: 'Audit started · Dubai HQ › Floor 3 › Finance', when: 'Today 10:14 · Ravi Menon' },
  { c: '#4338CA', t: 'Synced 1,048 scans', when: 'Today 09:58' },
  { c: '#0284C7', t: 'Ravi Menon signed in with PIN', when: 'Today 08:41' },
  { c: '#7C3AED', t: 'Assigned 120 tags · IT Hardware', when: 'Yesterday 16:22' },
  { c: '#475569', t: 'Settings updated by Company Admin (read power 26 dBm)', when: 'Yesterday 11:05' },
  { c: '#4338CA', t: 'App updated 2.4.0 → 2.4.1', when: '28 Nov 07:10' },
];

const ENROL_STEPS = [
  { n: '1', t: 'Create a one-time code', d: 'Pick the branch and settings profile. The code works once and expires in 15 minutes.' },
  { n: '2', t: 'Open the app on the handheld', d: 'Scan the QR or type the code. The handheld makes its own key pair.' },
  { n: '3', t: 'Approve the handheld', d: 'It appears here as Waiting for approval with its serial number.' },
  { n: '4', t: 'Users sign in with their PIN', d: 'Only on approved handhelds, and only for branches the user can access.' },
];

const CODE_STYLE: Record<string, [string, string]> = {
  Active: ['#EEEDFB', '#3730A3'],
  'Waiting for approval': ['#FEF6E0', '#8A4B00'],
  Used: ['#E7F6EC', '#126B34'],
  Expired: ['#EEF1F6', '#3B4A63'],
};

const ENROL_CODES = [
  { branch: 'Dubai HQ · CW-C72-019', when: 'Created 2 min ago', by: 'Company Admin', status: 'Active' },
  { branch: 'Sharjah DC · CW-C66-022', when: 'Serial C66B2311042 · today 09:30', by: 'Branch Manager', status: 'Waiting for approval' },
  { branch: 'Abu Dhabi · CW-C72-018', when: 'Yesterday 15:12', by: 'Company Admin', status: 'Used' },
  { branch: 'Al Ain · CW-C72-017', when: '29 Nov 11:00', by: 'Branch Manager', status: 'Expired' },
];

const REL_STYLE: Record<string, [string, string]> = {
  Pilot: ['#EEEDFB', '#3730A3'],
  Stable: ['#E7F6EC', '#126B34'],
  Replaced: ['#EEF1F6', '#3B4A63'],
  Blocked: ['#FDEEEE', '#A61B1B'],
};

const RELEASES = [
  { v: '2.5.0', status: 'Pilot', notes: 'Faster bulk tag assignment. Offline audit resume after battery swap.', meta: 'Uploaded 1 Dec by Company Admin · 38.4 MB', rollLabel: 'Pilot group · 4 handhelds', installed: '1 of 4 installed', pct: '25%', active: true },
  { v: '2.4.1', status: 'Stable', notes: 'Fix for barcode scan focus on C66. Sync retry improvements.', meta: 'Released 26 Nov · 37.9 MB', rollLabel: 'All handhelds', installed: '37 of 48 installed', pct: '77%', active: false },
  { v: '2.4.0', status: 'Replaced', notes: 'Missing-asset finder with signal meter.', meta: 'Released 12 Nov', rollLabel: 'Replaced by 2.4.1', installed: '6 still on it', pct: '13%', active: false },
  { v: '2.3.2', status: 'Blocked', notes: 'Below the minimum allowed version.', meta: 'Released 20 Oct', rollLabel: 'Must update', installed: '3 still on it', pct: '6%', active: false },
];

function buildEnrolQr(): Array<{ x: number; y: number }> {
  const qr: Array<{ x: number; y: number }> = [];
  const n = 21;
  const finder = (ox: number, oy: number) => {
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const edge = x === 0 || y === 0 || x === 6 || y === 6;
        const core = x >= 2 && x <= 4 && y >= 2 && y <= 4;
        if (edge || core) qr.push({ x: ox + x, y: oy + y });
      }
    }
  };
  finder(0, 0);
  finder(14, 0);
  finder(0, 14);
  for (let yy = 0; yy < n; yy++) {
    for (let xx = 0; xx < n; xx++) {
      const inF = (xx < 8 && yy < 8) || (xx > 12 && yy < 8) || (xx < 8 && yy > 12);
      if (!inF && (xx * 7 + yy * 13 + xx * yy) % 5 < 2) {
        qr.push({ x: xx, y: yy });
      }
    }
  }
  return qr;
}

const QR_MODULES = buildEnrolQr();

export function DevicesPage() {
  const { tab, id } = useParams<{ tab?: string; id?: string }>();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { recordActivity } = useActivity();

  const viewState = searchParams.get('state');
  const modalParam = searchParams.get('modal');
  const view: DevicesView = useMemo(() => {
    if (id) return 'detail';
    if (tab === 'enrolment') return 'enrol';
    if (tab === 'releases') return 'rel';
    if (tab && tab !== 'handhelds') return 'detail';
    return 'list';
  }, [tab, id]);

  const [modal, setModal] = useState<DevicesModal>(() =>
    modalParam === 'enrol' ? 'enrol' : modalParam === 'release' ? 'release' : null,
  );

  useEffect(() => {
    if (modalParam === 'enrol') {
      setModal('enrol');
    } else if (modalParam === 'release') {
      setModal('release');
    }
  }, [modalParam]);
  const [disableMode, setDisableMode] = useState<'disable' | 'wipe'>('disable');
  const [disableReason, setDisableReason] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const pageTitle =
    view === 'list'
      ? 'Handhelds'
      : view === 'detail'
      ? 'Handheld detail'
      : view === 'enrol'
      ? 'Enrolment'
      : 'App releases';

  const handleModalSubmit = () => {
    if (modal === 'enrol') {
      recordActivity({
        who: 'Company Admin',
        module: 'devices',
        summary: 'Generated one-time enrolment code K7Q-49M for CW-C72-019 (Dubai HQ)',
        from: 'Web admin',
        isSecurity: true,
        relatedPath: '/devices/enrolment',
        relatedLabel: 'Enrolment',
      });
      setFeedback('Enrolment code K7Q-49M active for 15 minutes (single use).');
    } else if (modal === 'disable') {
      recordActivity({
        who: 'Company Admin',
        module: 'devices',
        summary:
          disableMode === 'wipe'
            ? 'Requested wipe & removal of CW-C72-014 (requires second admin approval)'
            : 'Disabled handheld CW-C72-014',
        from: 'Web admin',
        isSecurity: true,
        reason: disableReason.trim() || 'Admin action',
        relatedPath: '/devices/CW-C72-014',
        relatedLabel: 'CW-C72-014',
      });
      setFeedback(
        disableMode === 'wipe'
          ? 'Wipe request logged and sent for second-admin approval.'
          : 'Handheld CW-C72-014 disabled; unsynced scans preserved.'
      );
    } else if (modal === 'release') {
      recordActivity({
        who: 'Company Admin',
        module: 'devices',
        summary: 'Started Pilot rollout of signed Android APK 2.5.0 (4 handhelds)',
        from: 'Web admin',
        isSecurity: true,
        relatedPath: '/devices/releases',
        relatedLabel: 'App releases',
      });
      setFeedback('Rollout started for signed APK 2.5.0 to Pilot group (4 handhelds).');
    }
    closeModal();
  };

  const closeModal = () => {
    setModal(null);
    if (searchParams.has('modal')) {
      const next = new URLSearchParams(searchParams);
      next.delete('modal');
      setSearchParams(next, { replace: true });
    }
  };

  const modalTitle =
    modal === 'enrol'
      ? 'Enrol a handheld'
      : modal === 'disable'
      ? 'Disable or wipe handheld'
      : 'Upload app release';
  const modalSub =
    modal === 'enrol'
      ? 'One-time code · single use'
      : modal === 'disable'
      ? 'CW-C72-014 · Chainway C72 · Dubai HQ'
      : 'Signed Android APK';
  const modalBtn = modal === 'enrol' ? 'Done' : modal === 'disable' ? 'Confirm' : 'Start rollout';
  const modalCancel = modal === 'enrol' ? 'Cancel code' : 'Cancel';

  return (
    <AppShell activeModule="devices">
      <PageHeader
        module="devices"
        breadcrumbs={[{ label: 'Devices' }]}
        title={pageTitle}
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setModal('release')}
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
              Upload APK
            </button>
            <button
              type="button"
              onClick={() => setModal('enrol')}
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
              + Enrol handheld
            </button>
          </div>
        }
      />

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Devices"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 4,
          borderBottom: '1px solid #E3E8F0',
        }}
      >
        {(
          [
            { key: 'list', name: 'Handhelds', to: '/devices/handhelds' },
            { key: 'enrol', name: 'Enrolment', to: '/devices/enrolment' },
            { key: 'rel', name: 'App releases', to: '/devices/releases' },
          ] as const
        ).map((t) => {
          const on = view === t.key || (t.key === 'list' && view === 'detail');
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
                borderBottom: `2px solid ${on ? '#4338CA' : 'transparent'}`,
                background: 'transparent',
                font: '600 14px Inter, sans-serif',
                color: on ? '#3730A3' : '#4A5A78',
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
            background: '#EEEDFB',
            color: '#3730A3',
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
            style={{ border: 0, background: 'transparent', color: '#3730A3', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {viewState === 'error' ? (
        <ErrorBanner
          message="Could not load handheld fleet status. Retry to reconnect."
          onRetry={() => navigate(location.pathname)}
        />
      ) : viewState === 'loading' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={3} />
          <TableSkeleton rows={6} columns={7} />
        </div>
      ) : (
        <>
          {/* HANDHELDS LIST TAB */}
          {view === 'list' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                {DKPI.map((k) => (
                  <div
                    key={k.label}
                    style={{
                      background: '#FFFFFF',
                      border: '1px solid #E3E8F0',
                      borderRadius: 14,
                      padding: '14px 16px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#4A5A78' }}>
                      <span style={{ width: 8, height: 8, borderRadius: 999, background: k.dot }} />
                      {k.label}
                    </span>
                    <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 26, fontWeight: 800 }}>
                      {k.value}
                    </span>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>{k.sub}</span>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                {['Branch: All', 'Status: All', 'Model: All', 'App version: All'].map((f) => (
                  <button
                    key={f}
                    type="button"
                    style={{
                      height: 34,
                      padding: '0 12px',
                      border: '1px solid #C9C6F2',
                      borderRadius: 9,
                      background: '#EEEDFB',
                      font: '600 13px Inter, sans-serif',
                      color: '#3730A3',
                      cursor: 'pointer',
                    }}
                  >
                    {f} ▾
                  </button>
                ))}
              </div>

              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  overflow: 'hidden',
                }}
              >
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', minWidth: 980, borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Handheld</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Status</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Signed in</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Branch</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Battery</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>App</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Waiting to sync</th>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Last seen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {DEVICES.map((d) => {
                        const [bg, fg] = DEV_STATUS_STYLE[d.status] ?? ['#EEF1F6', '#3B4A63'];
                        const batC = d.bat < 20 ? '#DC2626' : d.bat < 40 ? '#CA8A04' : '#16A34A';
                        const old = d.app === '2.3.2';
                        return (
                          <tr key={d.id} style={{ borderTop: '1px solid #EEF1F6' }}>
                            <td style={{ padding: '11px 16px' }}>
                              <button
                                type="button"
                                onClick={() => navigate(`/devices/handhelds/${d.id}`)}
                                style={{
                                  border: 0,
                                  background: 'transparent',
                                  padding: 0,
                                  textAlign: 'left',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 2,
                                  cursor: 'pointer',
                                }}
                              >
                                <span style={{ font: '700 13px Inter, sans-serif', color: '#1F5EFF' }}>{d.id}</span>
                                <span style={{ font: '400 12px Inter, sans-serif', color: '#6B7A95' }}>{d.model}</span>
                              </button>
                            </td>
                            <td style={{ padding: '11px 12px' }}>
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  padding: '3px 8px',
                                  borderRadius: 999,
                                  background: bg,
                                  color: fg,
                                  fontSize: 12,
                                  fontWeight: 600,
                                }}
                              >
                                <span style={{ width: 6, height: 6, borderRadius: 999, background: fg }} />
                                {d.status}
                              </span>
                            </td>
                            <td style={{ padding: '11px 12px', color: '#33415C' }}>{d.user}</td>
                            <td style={{ padding: '11px 12px', color: '#33415C' }}>{d.branch}</td>
                            <td style={{ padding: '11px 12px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <div style={{ width: 54, height: 6, borderRadius: 999, background: '#EEF1F6' }}>
                                  <div style={{ height: 6, borderRadius: 999, width: `${d.bat}%`, background: batC }} />
                                </div>
                                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{d.bat}%</span>
                              </div>
                            </td>
                            <td style={{ padding: '11px 12px' }}>
                              <span style={{ color: old ? '#A61B1B' : '#33415C', fontWeight: old ? 600 : 400 }}>
                                {d.app}
                              </span>
                            </td>
                            <td style={{ padding: '11px 12px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                              {d.queue}
                            </td>
                            <td style={{ padding: '11px 16px', color: '#33415C' }}>{d.seen}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* HANDHELD DETAIL VIEW */}
          {view === 'detail' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <button
                type="button"
                onClick={() => navigate('/devices/handhelds')}
                style={{
                  alignSelf: 'flex-start',
                  border: 0,
                  background: 'transparent',
                  padding: 0,
                  font: '600 13px Inter, sans-serif',
                  color: '#1F5EFF',
                  cursor: 'pointer',
                }}
              >
                ← All handhelds
              </button>

              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  padding: 18,
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 18,
                  alignItems: 'center',
                }}
              >
                <span
                  style={{
                    width: 56,
                    height: 56,
                    borderRadius: 14,
                    background: '#EEEDFB',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#4338CA" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M8 2h8a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18h2M10 6h4" />
                  </svg>
                </span>
                <div style={{ flex: '1 1 280px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 20, fontWeight: 800 }}>
                      CW-C72-014
                    </h2>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '3px 8px',
                        borderRadius: 999,
                        background: '#E7F6EC',
                        color: '#126B34',
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      <span style={{ width: 6, height: 6, borderRadius: 999, background: '#126B34' }} />
                      Online · audit running
                    </span>
                  </div>
                  <span style={{ fontSize: 13, color: '#4A5A78' }}>
                    Chainway C72 · UHF RFID + 2D barcode · Android 11 · Serial C72A2304118 · Enrolled 14 Aug 2026 by Company Admin
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setFeedback('Signed Ravi Menon out of CW-C72-014.')}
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
                    Sign user out
                  </button>
                  <button
                    type="button"
                    onClick={() => setModal('disable')}
                    style={{
                      height: 38,
                      padding: '0 12px',
                      border: '1px solid #F3C1C1',
                      borderRadius: 10,
                      background: '#FFFFFF',
                      font: '600 13px Inter, sans-serif',
                      color: '#B42318',
                      cursor: 'pointer',
                    }}
                  >
                    Disable or wipe
                  </button>
                </div>
              </section>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                {DSTATS.map((k) => (
                  <div
                    key={k.label}
                    style={{
                      background: '#FFFFFF',
                      border: '1px solid #E3E8F0',
                      borderRadius: 14,
                      padding: '14px 16px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <span style={{ fontSize: 13, color: '#4A5A78' }}>{k.label}</span>
                    <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 22, fontWeight: 800 }}>
                      {k.value}
                    </span>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>{k.sub}</span>
                  </div>
                ))}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: 16 }}>
                <section
                  style={{
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                      Remote settings
                    </h2>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>Applied at next sync</span>
                  </div>
                  {REMOTE_SETTINGS.map((r) => (
                    <label
                      key={r.name}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                        padding: '8px 0',
                        borderTop: '1px solid #EEF1F6',
                        fontSize: 13,
                      }}
                    >
                      <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontWeight: 600 }}>{r.name}</span>
                        <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.help}</span>
                      </span>
                      <select
                        defaultValue={r.val}
                        style={{
                          height: 36,
                          padding: '0 8px',
                          border: '1px solid #D5DCE8',
                          borderRadius: 9,
                          font: '400 13px Inter, sans-serif',
                          background: '#FFFFFF',
                          minWidth: 170,
                          color: '#0B1B3F',
                        }}
                      >
                        <option>{r.val}</option>
                      </select>
                    </label>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      recordActivity({
                        who: 'Company Admin',
                        module: 'devices',
                        summary: 'Updated remote settings for CW-C72-014 (applied at next sync)',
                        from: 'Web admin',
                        relatedPath: '/devices/handhelds/CW-C72-014',
                        relatedLabel: 'CW-C72-014',
                      });
                      setFeedback('Remote settings queued for CW-C72-014 (will apply at next sync).');
                    }}
                    style={{
                      alignSelf: 'flex-end',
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
                    Save settings
                  </button>
                </section>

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
                  <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                    Recent activity on this handheld
                  </h2>
                  {DEVICE_ACTIVITY.map((a) => (
                    <div key={a.t} style={{ display: 'flex', gap: 10, padding: '8px 0', borderTop: '1px solid #EEF1F6' }}>
                      <span style={{ width: 8, height: 8, marginTop: 6, borderRadius: 999, background: a.c, flex: 'none' }} />
                      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontSize: 13 }}>{a.t}</span>
                        <span style={{ fontSize: 12, color: '#6B7A95' }}>{a.when}</span>
                      </div>
                    </div>
                  ))}
                </section>
              </div>
            </div>
          )}

          {/* ENROLMENT TAB */}
          {view === 'enrol' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: 16 }}>
              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  padding: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                  How enrolment works
                </h2>
                {ENROL_STEPS.map((s) => (
                  <div key={s.n} style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                    <span
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: 999,
                        background: '#EEEDFB',
                        color: '#3730A3',
                        fontSize: 13,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flex: 'none',
                      }}
                    >
                      {s.n}
                    </span>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontSize: 14, fontWeight: 600 }}>{s.t}</span>
                      <span style={{ fontSize: 13, color: '#4A5A78' }}>{s.d}</span>
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setModal('enrol')}
                  style={{
                    alignSelf: 'flex-start',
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
                  Create enrolment code
                </button>
              </section>

              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  overflow: 'hidden',
                }}
              >
                <div style={{ padding: '16px 18px 8px' }}>
                  <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                    Enrolment codes
                  </h2>
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                      <th style={{ padding: '9px 18px', fontSize: 12, fontWeight: 600 }}>Code for</th>
                      <th style={{ padding: '9px 12px', fontSize: 12, fontWeight: 600 }}>Created by</th>
                      <th style={{ padding: '9px 12px', fontSize: 12, fontWeight: 600 }}>Status</th>
                      <th style={{ padding: '9px 18px' }} />
                    </tr>
                  </thead>
                  <tbody>
                    {ENROL_CODES.map((c) => {
                      const [bg, fg] = CODE_STYLE[c.status] ?? ['#EEF1F6', '#3B4A63'];
                      const live = c.status === 'Active' || c.status === 'Waiting for approval';
                      return (
                        <tr key={c.branch} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '11px 18px' }}>
                            <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <span style={{ fontWeight: 600 }}>{c.branch}</span>
                              <span style={{ fontSize: 12, color: '#6B7A95' }}>{c.when}</span>
                            </span>
                          </td>
                          <td style={{ padding: '11px 12px', color: '#33415C' }}>{c.by}</td>
                          <td style={{ padding: '11px 12px' }}>
                            <span
                              style={{
                                padding: '3px 8px',
                                borderRadius: 999,
                                background: bg,
                                color: fg,
                                fontSize: 12,
                                fontWeight: 600,
                              }}
                            >
                              {c.status}
                            </span>
                          </td>
                          <td style={{ padding: '11px 18px', textAlign: 'right' }}>
                            {live && (
                              <button
                                type="button"
                                onClick={() => setFeedback(`Cancelled enrolment code for ${c.branch}.`)}
                                style={{
                                  border: 0,
                                  background: 'transparent',
                                  padding: 0,
                                  font: '600 13px Inter, sans-serif',
                                  color: '#B42318',
                                  cursor: 'pointer',
                                }}
                              >
                                Cancel
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            </div>
          )}

          {/* APP RELEASES TAB */}
          {view === 'rel' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: '#EEEDFB',
                  color: '#3730A3',
                  fontSize: 13,
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '6px 18px',
                }}
              >
                <span>
                  <strong>Minimum allowed version:</strong> 2.3.0 — older apps must update before they can sign in
                </span>
                <span>
                  <strong>Signing key:</strong> release key · SHA-256 9F:3A…C2:71
                </span>
              </div>

              {RELEASES.map((r) => {
                const [bg, fg] = REL_STYLE[r.status] ?? ['#EEF1F6', '#3B4A63'];
                return (
                  <section
                    key={r.v}
                    style={{
                      background: '#FFFFFF',
                      border: '1px solid #E3E8F0',
                      borderRadius: 14,
                      padding: '16px 18px',
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 16,
                      alignItems: 'center',
                    }}
                  >
                    <div style={{ flex: '1 1 300px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 17, fontWeight: 800 }}>
                          Version {r.v}
                        </span>
                        <span
                          style={{
                            padding: '3px 8px',
                            borderRadius: 999,
                            background: bg,
                            color: fg,
                            fontSize: 12,
                            fontWeight: 600,
                          }}
                        >
                          {r.status}
                        </span>
                      </div>
                      <span style={{ fontSize: 13, color: '#4A5A78' }}>{r.notes}</span>
                      <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.meta}</span>
                    </div>

                    <div style={{ flex: '0 1 280px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#4A5A78' }}>
                        <span>{r.rollLabel}</span>
                        <span style={{ fontWeight: 600 }}>{r.installed}</span>
                      </div>
                      <div style={{ height: 8, borderRadius: 999, background: '#EEF1F6' }}>
                        <div style={{ height: 8, borderRadius: 999, width: r.pct, background: '#4338CA' }} />
                      </div>
                    </div>

                    {r.active && (
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => setFeedback(`Paused rollout of version ${r.v}.`)}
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
                          Pause
                        </button>
                        <button
                          type="button"
                          onClick={() => setFeedback(`Expanded rollout of version ${r.v} to all 48 handhelds.`)}
                          style={{
                            height: 36,
                            padding: '0 12px',
                            border: 0,
                            borderRadius: 9,
                            background: '#4338CA',
                            font: '600 13px Inter, sans-serif',
                            color: '#FFFFFF',
                            cursor: 'pointer',
                          }}
                        >
                          Roll out to all
                        </button>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Modals: Enrol handheld, Disable or wipe, Upload APK */}
      <ModalWindow
        open={modal !== null}
        onClose={closeModal}
        module="devices"
        destructive={modal === 'disable'}
        title={modalTitle}
        subtitle={modalSub}
        width={580}
        topOffset={120}
        footer={
          <>
            <button
              type="button"
              onClick={closeModal}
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
              {modalCancel}
            </button>
            <button
              type="button"
              onClick={handleModalSubmit}
              style={{
                height: 42,
                padding: '0 18px',
                border: 0,
                borderRadius: 10,
                background: modal === 'disable' ? '#B42318' : '#1F5EFF',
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
        {modal === 'enrol' && (
          <>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' }}>
              <div style={{ flex: '1 1 240px', display: 'flex', flexDirection: 'column', gap: 12 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Branch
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
                    <option>Dubai HQ</option>
                    <option>Abu Dhabi</option>
                    <option>Sharjah DC</option>
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Device name
                  <input
                    type="text"
                    defaultValue="CW-C72-019"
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
                  Settings profile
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
                    <option>Standard audit handheld</option>
                    <option>Store keeper (check-out only)</option>
                  </select>
                </label>
              </div>
              <div
                style={{
                  flex: '0 0 auto',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 8,
                  padding: 14,
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  background: '#F7F9FC',
                }}
              >
                <svg
                  width="132"
                  height="132"
                  viewBox="0 0 21 21"
                  role="img"
                  aria-label="Sample enrolment QR code"
                  style={{ background: '#FFFFFF', borderRadius: 6 }}
                >
                  {QR_MODULES.map((q, i) => (
                    <rect key={i} x={q.x} y={q.y} width="1" height="1" fill="#0B1B3F" />
                  ))}
                </svg>
                <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 20, fontWeight: 800, letterSpacing: 3 }}>
                  K7Q-49M
                </span>
                <span style={{ fontSize: 12, color: '#B42318', fontWeight: 600 }}>Expires in 14:52 · single use</span>
              </div>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', color: '#4A5A78', fontSize: 13 }}>
              Scan this QR or type the code in the app&apos;s first screen. The handheld creates its own key pair; the private key never leaves it. An admin approves the device before anyone can sign in.
            </div>
          </>
        )}

        {modal === 'disable' && (
          <>
            <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                What should happen to CW-C72-014?
              </legend>
              <label
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'flex-start',
                  padding: 12,
                  border: disableMode === 'disable' ? '2px solid #4338CA' : '1px solid #D5DCE8',
                  borderRadius: 10,
                  background: disableMode === 'disable' ? '#F6F5FE' : '#FFFFFF',
                  fontSize: 14,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="radio"
                  name="dact"
                  checked={disableMode === 'disable'}
                  onChange={() => setDisableMode('disable')}
                  style={{ marginTop: 3 }}
                />
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <strong>Disable</strong>
                  <span style={{ fontSize: 13, color: '#4A5A78' }}>
                    Blocks sign-in at once. Data waiting to sync (312 scans) is kept and can upload when you enable it again.
                  </span>
                </span>
              </label>
              <label
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'flex-start',
                  padding: 12,
                  border: disableMode === 'wipe' ? '2px solid #B42318' : '1px solid #D5DCE8',
                  borderRadius: 10,
                  background: disableMode === 'wipe' ? '#FDF6F6' : '#FFFFFF',
                  fontSize: 14,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="radio"
                  name="dact"
                  checked={disableMode === 'wipe'}
                  onChange={() => setDisableMode('wipe')}
                  style={{ marginTop: 3 }}
                />
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <strong>Wipe app data and remove</strong>
                  <span style={{ fontSize: 13, color: '#4A5A78' }}>
                    Use for a lost or stolen handheld. Its key is revoked and the app&apos;s encrypted database is erased the next time it goes online. Unsynced scans are lost.
                  </span>
                </span>
              </label>
            </fieldset>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Reason (kept in the activity log)
              <input
                type="text"
                value={disableReason}
                onChange={(e) => setDisableReason(e.target.value)}
                placeholder="For example: reported lost at Jebel Ali Yard"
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
          </>
        )}

        {modal === 'release' && (
          <>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                padding: 14,
                border: '1px dashed #C9C6F2',
                borderRadius: 12,
                background: '#F6F5FE',
              }}
            >
              <span
                style={{
                  width: 36,
                  height: 42,
                  borderRadius: 6,
                  background: '#EEEDFB',
                  color: '#3730A3',
                  fontSize: 10,
                  fontWeight: 800,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                APK
              </span>
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 14, fontWeight: 600 }}>rfid-assets-2.5.0-release.apk · 38.4 MB</span>
                <span style={{ fontSize: 12, color: '#126B34', fontWeight: 600 }}>
                  Signature matches the release key · version 2.5.0 (code 250)
                </span>
              </div>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              What&apos;s new
              <textarea
                rows={3}
                defaultValue="Faster bulk tag assignment. Offline audit resume after battery swap."
                style={{
                  padding: 10,
                  border: '1px solid #D5DCE8',
                  borderRadius: 10,
                  font: '400 14px Inter, sans-serif',
                  color: '#0B1B3F',
                  resize: 'vertical',
                }}
              />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                First roll out to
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
                  <option>Pilot group (4 handhelds)</option>
                  <option>10% of handhelds</option>
                  <option>All handhelds</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Install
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
                  <option>When no audit is running</option>
                  <option>Required at next sign-in</option>
                </select>
              </label>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', color: '#4A5A78', fontSize: 13 }}>
              Only APKs signed with the company&apos;s release key are accepted. Handhelds check the file&apos;s SHA-256 before installing.
            </div>
          </>
        )}
      </ModalWindow>
    </AppShell>
  );
}
