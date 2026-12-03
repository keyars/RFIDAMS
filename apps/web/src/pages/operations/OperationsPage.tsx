import { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { useAuth } from '../../context/AuthContext';
import { useActivity } from '../../context/ActivityContext';
import { toSafeCsvRow } from '../../services/security';

type OpsView = 'transfers' | 'check-outs' | 'maintenance' | 'disposals' | 'transfer-detail';
type OpsModal = null | 'transfer' | 'schedule' | 'clear';

const CHIP_STYLE: Record<string, [string, string]> = {
  Requested: ['#EEF1F6', '#3B4A63'],
  'Waiting approval': ['#FFF4E0', '#8A4B00'],
  'In transit': ['#FFF0E6', '#9A3A06'],
  Received: ['#E7F6EC', '#126B34'],
  'Partly received': ['#FDECEC', '#A61B1B'],
  'Checked out': ['#E6F3FB', '#035C8F'],
  Overdue: ['#FDECEC', '#A61B1B'],
  'Due soon': ['#FFF4E0', '#8A4B00'],
  Done: ['#E7F6EC', '#126B34'],
  Approved: ['#E7F6EC', '#126B34'],
  'Waiting for Finance': ['#FFF4E0', '#8A4B00'],
  Disposed: ['#EEF1F6', '#3B4A63'],
  Rejected: ['#FDECEC', '#A61B1B'],
  Leaving: ['#FDECEC', '#A61B1B'],
  Planned: ['#EEF1F6', '#3B4A63'],
};

interface OpsCell {
  kind: 'text' | 'right' | 'chip' | 'btn';
  v: string;
  s?: string;
  w?: string;
  financial?: boolean;
}

interface OpsTabConfig {
  title: string;
  primary: string;
  modal: OpsModal;
  tiles: Array<{ label: string; value: string; sub: string; color: string; financial?: boolean }>;
  cols: Array<{ name: string; right?: boolean; financial?: boolean }>;
  rows: OpsCell[][];
  sideTitle: string;
  side: Array<{ t: string; s: string; bg: string }>;
  sideBtn?: string;
}

const TAB_CONFIGS: Record<'transfers' | 'check-outs' | 'maintenance' | 'disposals', OpsTabConfig> = {
  transfers: {
    title: 'Transfers',
    primary: '+ New transfer',
    modal: 'transfer',
    tiles: [
      { label: 'Waiting approval', value: '6', sub: 'oldest 2 days', color: '#8A4B00' },
      { label: 'In transit', value: '9', sub: '412 assets on the road', color: '#9A3A06' },
      { label: 'Discrepancies', value: '2', sub: 'not all received', color: '#A61B1B' },
      { label: 'Received this month', value: '38', sub: '2,904 assets', color: '#126B34' },
    ],
    cols: [
      { name: 'Transfer' },
      { name: 'Route' },
      { name: 'Assets', right: true },
      { name: 'Requested' },
      { name: 'Status' },
    ],
    rows: [
      [{ kind: 'btn', v: 'TR-121' }, { kind: 'text', v: 'Dubai HQ → Abu Dhabi', s: 'Relocation' }, { kind: 'right', v: '48' }, { kind: 'text', v: '28 Nov', s: 'Branch Manager' }, { kind: 'chip', v: 'Partly received' }],
      [{ kind: 'btn', v: 'TR-124' }, { kind: 'text', v: 'Sharjah DC → Jebel Ali Yard', s: 'Project use' }, { kind: 'right', v: '120' }, { kind: 'text', v: '1 Dec', s: 'Store keeper' }, { kind: 'chip', v: 'In transit' }],
      [{ kind: 'btn', v: 'TR-126' }, { kind: 'text', v: 'Dubai HQ → Fujairah Site', s: 'Repair' }, { kind: 'right', v: '6' }, { kind: 'text', v: '2 Dec', s: 'IT team' }, { kind: 'chip', v: 'Waiting approval' }],
      [{ kind: 'btn', v: 'TR-118' }, { kind: 'text', v: 'Dubai HQ → Abu Dhabi', s: 'Relocation' }, { kind: 'right', v: '48' }, { kind: 'text', v: '20 Nov', s: 'Branch Manager' }, { kind: 'chip', v: 'Received' }],
      [{ kind: 'btn', v: 'TR-127' }, { kind: 'text', v: 'Al Ain → Dubai HQ', s: 'Repair' }, { kind: 'right', v: '3' }, { kind: 'text', v: 'Today', s: 'Clinic' }, { kind: 'chip', v: 'Requested' }],
    ],
    sideTitle: 'How a transfer works',
    side: [
      { t: '1 · Request', s: 'From the web or the handheld', bg: '#F7F9FC' },
      { t: '2 · Approve', s: 'Sending branch manager', bg: '#F7F9FC' },
      { t: '3 · Scan out', s: 'Handheld at the sending branch; assets go In transit', bg: '#FFF8F3' },
      { t: '4 · Scan in', s: 'Handheld at the receiving branch; anything not scanned is a discrepancy', bg: '#FFF8F3' },
    ],
  },
  'check-outs': {
    title: 'Check-outs',
    primary: 'Employee clearance',
    modal: 'clear',
    tiles: [
      { label: 'Checked out now', value: '6,402', sub: 'to 3,118 employees', color: '#035C8F' },
      { label: 'Overdue', value: '17', sub: 'oldest 12 days', color: '#A61B1B' },
      { label: 'Due this week', value: '64', sub: 'reminders sent', color: '#8A4B00' },
      { label: 'Leaving this month', value: '5', sub: 'need clearance', color: '#0B1B3F' },
    ],
    cols: [
      { name: 'Asset' },
      { name: 'Employee' },
      { name: 'Checked out' },
      { name: 'Due' },
      { name: 'Status' },
    ],
    rows: [
      [{ kind: 'text', v: 'AST-000418', s: 'Lenovo ThinkPad T14', w: '600' }, { kind: 'text', v: 'EMP-2207', s: 'Finance' }, { kind: 'text', v: '3 Nov', s: 'Store keeper · signed' }, { kind: 'text', v: '21 Nov' }, { kind: 'chip', v: 'Overdue' }],
      [{ kind: 'text', v: 'AST-030112', s: 'Projector Epson EB-L', w: '600' }, { kind: 'text', v: 'EMP-1311', s: 'Training' }, { kind: 'text', v: '25 Nov', s: 'Store keeper · signed' }, { kind: 'text', v: '5 Dec' }, { kind: 'chip', v: 'Due soon' }],
      [{ kind: 'text', v: 'AST-090204', s: 'Laser distance meter', w: '600' }, { kind: 'text', v: 'EMP-0988', s: 'Operations · Fujairah' }, { kind: 'text', v: '2 Oct', s: 'Site lead · signed' }, { kind: 'text', v: '10 Dec' }, { kind: 'chip', v: 'Leaving' }],
      [{ kind: 'text', v: 'AST-001044', s: 'iPad 10th gen', w: '600' }, { kind: 'text', v: 'EMP-4410', s: 'Sales' }, { kind: 'text', v: '1 Dec', s: 'Store keeper · signed' }, { kind: 'text', v: '31 Dec' }, { kind: 'chip', v: 'Checked out' }],
    ],
    sideTitle: 'Clearance needed',
    side: [
      { t: 'EMP-0988 · Site engineer', s: 'Last day 10 Dec · 6 assets still held', bg: '#FDF6F6' },
      { t: 'EMP-3302 · Sales', s: 'Last day 15 Dec · 2 assets still held', bg: '#F7F9FC' },
    ],
    sideBtn: 'Open clearance for EMP-0988',
  },
  maintenance: {
    title: 'Maintenance',
    primary: '+ New schedule',
    modal: 'schedule',
    tiles: [
      { label: 'Due this week', value: '38', sub: '12 under contract', color: '#8A4B00' },
      { label: 'Overdue', value: '11', sub: 'oldest 19 days', color: '#A61B1B' },
      { label: 'Under maintenance now', value: '86', sub: 'away from location', color: '#9A3A06' },
      { label: 'Service cost · this year', value: 'AED 1.42M', sub: 'finance view', color: '#0B1B3F', financial: true },
    ],
    cols: [
      { name: 'Asset' },
      { name: 'Schedule' },
      { name: 'Due' },
      { name: 'Done by' },
      { name: 'Status' },
    ],
    rows: [
      [{ kind: 'text', v: 'AST-012340', s: 'Forklift 2.5T', w: '600' }, { kind: 'text', v: 'Inspection · every 3 months' }, { kind: 'text', v: '14 Nov' }, { kind: 'text', v: 'Toyota Material Handling' }, { kind: 'chip', v: 'Overdue' }],
      [{ kind: 'text', v: 'AST-044180', s: 'Infusion pump', w: '600' }, { kind: 'text', v: 'Calibration · every 6 months' }, { kind: 'text', v: '5 Dec' }, { kind: 'text', v: 'Al Noor Medical Trading' }, { kind: 'chip', v: 'Due soon' }],
      [{ kind: 'text', v: 'AST-000412', s: 'Dell Latitude 7450', w: '600' }, { kind: 'text', v: 'Preventive · every 6 months' }, { kind: 'text', v: '15 Mar 2027' }, { kind: 'text', v: 'IT team (internal)' }, { kind: 'chip', v: 'Planned' }],
      [{ kind: 'text', v: 'AST-022871', s: 'Fire extinguisher 6kg', w: '600' }, { kind: 'text', v: 'Inspection · every 12 months' }, { kind: 'text', v: '2 Dec' }, { kind: 'text', v: 'Facilities' }, { kind: 'chip', v: 'Done' }],
    ],
    sideTitle: 'Contracts expiring',
    side: [
      { t: 'Toyota Material Handling', s: 'Forklift service contract · ends 31 Jan 2027', bg: '#FFF4E0' },
      { t: 'Al Noor Medical Trading', s: 'Calibration contract · ends 30 Jun 2027', bg: '#F7F9FC' },
    ],
  },
  disposals: {
    title: 'Disposals',
    primary: '+ New disposal request',
    modal: null,
    tiles: [
      { label: 'Waiting approval', value: '4', sub: 'AED 61,200 book value', color: '#8A4B00' },
      { label: 'Approved · to collect', value: '12', sub: 'e-waste pickup 9 Dec', color: '#035C8F' },
      { label: 'Disposed this year', value: '2,310', sub: 'AED 0.9M recovered', color: '#126B34' },
      { label: 'Rejected', value: '3', sub: 'this year', color: '#A61B1B' },
    ],
    cols: [
      { name: 'Request' },
      { name: 'Assets' },
      { name: 'Method' },
      { name: 'Book value', right: true, financial: true },
      { name: 'Status' },
    ],
    rows: [
      [{ kind: 'text', v: 'DS-0412', s: 'Store keeper · 2 Dec', w: '600' }, { kind: 'text', v: '30 office chairs' }, { kind: 'text', v: 'Donate' }, { kind: 'right', v: 'AED 1,920', financial: true }, { kind: 'chip', v: 'Waiting for Finance' }],
      [{ kind: 'text', v: 'DS-0409', s: 'IT team · 28 Nov', w: '600' }, { kind: 'text', v: '140 old monitors' }, { kind: 'text', v: 'Scrap / e-waste' }, { kind: 'right', v: 'AED 0', financial: true }, { kind: 'chip', v: 'Approved' }],
      [{ kind: 'text', v: 'DS-0401', s: 'Branch Manager · 15 Nov', w: '600' }, { kind: 'text', v: 'Generator 30kVA' }, { kind: 'text', v: 'Sale' }, { kind: 'right', v: 'AED 22,400', financial: true }, { kind: 'chip', v: 'Disposed' }],
      [{ kind: 'text', v: 'DS-0398', s: 'Store keeper · 10 Nov', w: '600' }, { kind: 'text', v: 'Infusion pump' }, { kind: 'text', v: 'Return to vendor' }, { kind: 'right', v: 'AED 31,350', financial: true }, { kind: 'chip', v: 'Rejected' }],
    ],
    sideTitle: 'Rules',
    side: [
      { t: 'Approval', s: 'Branch Manager, then Finance', bg: '#F7F9FC' },
      { t: 'After disposal', s: 'Tag voided; asset kept in the register as Disposed', bg: '#F7F9FC' },
    ],
  },
};

const TR_STEPS = [
  { mark: '✓', name: 'Requested', sub: '28 Nov · Branch Manager', warn: false },
  { mark: '✓', name: 'Approved', sub: '28 Nov · Dubai HQ manager', warn: false },
  { mark: '✓', name: 'Scanned out', sub: '29 Nov · 48 assets · HH-03', warn: false },
  { mark: '✓', name: 'Arrived', sub: '30 Nov · Abu Dhabi', warn: false },
  { mark: '!', name: 'Scanned in', sub: '30 Nov · 46 of 48 · HH-21', warn: true },
];

const TR_ITEMS = [
  { code: 'AST-000501', name: 'Dell Latitude 5440', out: '29 Nov · HH-03', inn: '30 Nov · HH-21', res: 'Received' },
  { code: 'AST-000502', name: 'Dell Latitude 5440', out: '29 Nov · HH-03', inn: '30 Nov · HH-21', res: 'Received' },
  { code: 'AST-000517', name: 'Dell P2423 monitor', out: '29 Nov · HH-03', inn: '—', res: 'Not received' },
  { code: 'AST-000533', name: 'Dell P2423 monitor', out: '29 Nov · HH-03', inn: '—', res: 'Not received' },
  { code: 'AST-000540', name: 'Docking station WD19', out: '29 Nov · HH-03', inn: '30 Nov · HH-21', res: 'Received' },
];

const TR_INFO = [
  { k: 'Reason', v: 'Relocation of Finance team' },
  { k: 'Requested by', v: 'Branch Manager · Dubai HQ' },
  { k: 'Approved by', v: 'Dubai HQ manager · 28 Nov' },
  { k: 'Carrier note', v: 'Company van · DN-5532' },
  { k: 'Discrepancy', v: '2 monitors not scanned in; added to Missing watchlist' },
];

const CLEAR_ITEMS = [
  { code: 'AST-090204', name: 'Laser distance meter', how: 'Checked out 2 Oct', st: 'Still held' },
  { code: 'AST-001877', name: 'Dell Latitude 5440', how: 'Custodian since Mar', st: 'Still held' },
  { code: 'AST-090377', name: 'Safety harness', how: 'Checked out 14 Nov', st: 'Returned' },
  { code: 'AST-003318', name: 'iPad 10th gen', how: 'Missing since 2 Jul', st: 'Still held' },
];

export function OperationsPage() {
  const { tab, id } = useParams<{ tab?: string; id?: string }>();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const { recordActivity } = useActivity();

  const viewState = searchParams.get('state');
  const view: OpsView = useMemo(() => {
    if (location.pathname.startsWith('/operations/transfers/') && id) return 'transfer-detail';
    if (tab === 'check-outs' || tab === 'maintenance' || tab === 'disposals') return tab;
    return 'transfers';
  }, [location.pathname, tab, id]);

  const [modal, setModal] = useState<OpsModal>(null);
  const [transferAssetMode, setTransferAssetMode] = useState<'register' | 'handheld'>('register');
  const [feedback, setFeedback] = useState<string | null>(null);

  const canViewFinancial = hasPermission('view_financial');
  const curTabKey = view === 'transfer-detail' ? 'transfers' : view;
  const curConfig = TAB_CONFIGS[curTabKey];
  const pageTitle = view === 'transfer-detail' ? `Transfer ${id ?? 'TR-121'}` : curConfig.title;

  const handleExport = () => {
    const csvRows = [
      toSafeCsvRow(curConfig.cols.map((c) => c.name)),
      ...curConfig.rows.map((row) => toSafeCsvRow(row.map((cell) => cell.v))),
    ];
    recordActivity({
      who: 'Company Admin',
      module: 'operations',
      summary: `Exported ${curConfig.title} (${csvRows.length - 1} rows, formula-safe CSV)`,
      from: 'Web admin',
      relatedPath: location.pathname,
      relatedLabel: curConfig.title,
    });
    setFeedback(`Exported ${curConfig.title} CSV (formula-injection protected).`);
  };

  const handleModalSubmit = () => {
    if (modal === 'transfer') {
      recordActivity({
        who: 'Company Admin',
        module: 'operations',
        summary: 'Created transfer request Dubai HQ → Abu Dhabi (sent to Dubai HQ manager for approval)',
        from: 'Web admin',
        relatedPath: '/operations/transfers',
        relatedLabel: 'Transfers',
      });
      setFeedback('Transfer request sent to Dubai HQ manager for approval.');
    } else if (modal === 'schedule') {
      recordActivity({
        who: 'Company Admin',
        module: 'operations',
        summary: 'Created maintenance schedule for Forklifts (every 3 months)',
        from: 'Web admin',
        relatedPath: '/operations/maintenance',
        relatedLabel: 'Maintenance',
      });
      setFeedback('Maintenance schedule created; due dates spread across the next 3 months.');
    } else if (modal === 'clear') {
      recordActivity({
        who: 'Company Admin',
        module: 'operations',
        summary: 'Sent employee clearance reminder for EMP-0988 (3 items still held)',
        from: 'Web admin',
        relatedPath: '/operations/check-outs',
        relatedLabel: 'EMP-0988 clearance',
      });
      setFeedback('Reminder sent to EMP-0988 and their manager. Items are cleared once scanned in on a handheld.');
    }
    setModal(null);
  };

  const modalTitle =
    modal === 'transfer'
      ? 'New transfer request'
      : modal === 'schedule'
      ? 'New maintenance schedule'
      : 'Employee clearance';
  const modalSub =
    modal === 'transfer'
      ? 'Moves assets between branches'
      : modal === 'schedule'
      ? 'Creates due dates for every matching asset'
      : 'Assets held by EMP-0988';
  const modalBtn =
    modal === 'transfer'
      ? 'Send for approval'
      : modal === 'schedule'
      ? 'Create schedule'
      : 'Remind employee and manager';

  return (
    <AppShell activeModule="operations">
      <PageHeader
        module="operations"
        breadcrumbs={[{ label: 'Operations' }]}
        title={pageTitle}
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              onClick={handleExport}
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
              Export
            </button>
            <button
              type="button"
              onClick={() => {
                if (curConfig.modal) {
                  setModal(curConfig.modal);
                } else {
                  setFeedback('Disposal requests start from an asset record (Asset › More › Request disposal).');
                }
              }}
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
              {curConfig.primary}
            </button>
          </div>
        }
      />

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Operations"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 4,
          borderBottom: '1px solid #E3E8F0',
        }}
      >
        {(
          [
            { key: 'transfers', name: 'Transfers', n: '15' },
            { key: 'check-outs', name: 'Check-outs', n: '6,402' },
            { key: 'maintenance', name: 'Maintenance', n: '49' },
            { key: 'disposals', name: 'Disposals', n: '4' },
          ] as const
        ).map((t) => {
          const on = curTabKey === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => navigate(`/operations/${t.key}`)}
              style={{
                height: 40,
                padding: '0 14px',
                border: 0,
                borderBottom: `2px solid ${on ? '#EA580C' : 'transparent'}`,
                background: 'transparent',
                font: '600 14px Inter, sans-serif',
                color: on ? '#9A3A06' : '#4A5A78',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                cursor: 'pointer',
              }}
            >
              {t.name}
              <span
                style={{
                  padding: '2px 7px',
                  borderRadius: 999,
                  background: on ? '#FEF1E9' : '#EEF1F6',
                  color: on ? '#9A3A06' : '#4A5A78',
                  fontSize: 11,
                }}
              >
                {t.n}
              </span>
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
            background: '#FEF1E9',
            color: '#9A3A06',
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
            style={{ border: 0, background: 'transparent', color: '#9A3A06', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {viewState === 'error' ? (
        <ErrorBanner
          message="Could not load operations data. Retry to reconnect."
          onRetry={() => navigate(location.pathname)}
        />
      ) : viewState === 'loading' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={3} />
          <TableSkeleton rows={5} columns={5} />
        </div>
      ) : view !== 'transfer-detail' ? (
        <>
          {/* 4 KPI tiles */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
            {curConfig.tiles.map((t) => (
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
                  {t.financial && !canViewFinancial ? 'Restricted' : t.value}
                </span>
                <span style={{ fontSize: 12, color: '#6B7A95' }}>{t.sub}</span>
              </div>
            ))}
          </div>

          {/* Table + Side panel */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
            <section
              aria-label={curConfig.title}
              style={{
                flex: '999 1 642px',
                minWidth: 0,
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
                      {curConfig.cols
                        .filter((c) => !c.financial || canViewFinancial)
                        .map((c) => (
                          <th
                            key={c.name}
                            style={{
                              padding: '10px 14px',
                              fontSize: 12,
                              fontWeight: 600,
                              textAlign: c.right ? 'right' : 'left',
                            }}
                          >
                            {c.name}
                          </th>
                        ))}
                    </tr>
                  </thead>
                  <tbody>
                    {curConfig.rows.map((row, ri) => (
                      <tr key={ri} style={{ borderTop: '1px solid #EEF1F6' }}>
                        {row
                          .filter((cell) => !cell.financial || canViewFinancial)
                          .map((c, ci) => {
                            const chip = c.kind === 'chip' ? CHIP_STYLE[c.v] : undefined;
                            return (
                              <td
                                key={ci}
                                style={{
                                  padding: '11px 14px',
                                  textAlign: c.kind === 'right' ? 'right' : 'left',
                                  color: '#33415C',
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                {c.kind === 'btn' ? (
                                  <button
                                    type="button"
                                    onClick={() => navigate(`/operations/transfers/${c.v}`)}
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
                                    {c.v}
                                  </button>
                                ) : chip ? (
                                  <span
                                    style={{
                                      padding: '3px 8px',
                                      borderRadius: 999,
                                      background: chip[0],
                                      color: chip[1],
                                      fontSize: 12,
                                      fontWeight: 600,
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {c.v}
                                  </span>
                                ) : (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                    <span style={{ fontWeight: c.w === '600' ? 600 : 400 }}>{c.v}</span>
                                    {c.s && <span style={{ fontSize: 12, color: '#6B7A95' }}>{c.s}</span>}
                                  </div>
                                )}
                              </td>
                            );
                          })}
                      </tr>
                    ))}
                  </tbody>
                </table>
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
                {curConfig.sideTitle}
              </h2>
              {curConfig.side.map((x) => (
                <div
                  key={x.t}
                  style={{
                    padding: 10,
                    borderRadius: 10,
                    background: x.bg,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                  }}
                >
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{x.t}</span>
                  <span style={{ fontSize: 12, color: '#4A5A78' }}>{x.s}</span>
                </div>
              ))}
              {curConfig.sideBtn && (
                <button
                  type="button"
                  onClick={() => setModal('clear')}
                  style={{
                    height: 40,
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    background: '#FFFFFF',
                    font: '600 13px Inter, sans-serif',
                    color: '#0B1B3F',
                    cursor: 'pointer',
                  }}
                >
                  {curConfig.sideBtn}
                </button>
              )}
            </aside>
          </div>
        </>
      ) : (
        /* TRANSFER DETAIL VIEW (TR-121) */
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <button
                type="button"
                onClick={() => navigate('/operations/transfers')}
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
                ← All transfers
              </button>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 22, fontWeight: 800 }}>
                  {id ?? 'TR-121'} · Dubai HQ → Abu Dhabi
                </h2>
                <span
                  style={{
                    padding: '3px 8px',
                    borderRadius: 999,
                    background: '#FFF0E6',
                    color: '#9A3A06',
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  Partly received
                </span>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={() => setFeedback('Opened printable delivery note DN-5532.')}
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
                Print delivery note
              </button>
              <button
                type="button"
                onClick={() => navigate('/missing/workbench')}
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
                Resolve discrepancy
              </button>
            </div>
          </div>

          <ol
            aria-label="Transfer progress"
            style={{
              margin: 0,
              padding: 0,
              listStyle: 'none',
              display: 'grid',
              gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
              gap: 8,
            }}
          >
            {TR_STEPS.map((s) => (
              <li
                key={s.name}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: 12,
                  borderRadius: 12,
                  background: s.warn ? '#FDF6F6' : '#F7FCF9',
                  border: `1px solid ${s.warn ? '#F3C1C1' : '#CDEBD8'}`,
                }}
              >
                <span style={{ fontSize: 13, fontWeight: 700, color: s.warn ? '#A61B1B' : '#126B34' }}>
                  {s.mark} {s.name}
                </span>
                <span style={{ fontSize: 12, color: '#4A5A78' }}>{s.sub}</span>
              </li>
            ))}
          </ol>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
            <section
              style={{
                flex: '999 1 602px',
                minWidth: 0,
                background: '#FFFFFF',
                border: '1px solid #E3E8F0',
                borderRadius: 14,
                overflow: 'hidden',
              }}
            >
              <div style={{ padding: '14px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                  48 assets
                </h3>
                <span style={{ fontSize: 12, color: '#6B7A95' }}>Scanned out by HH-03 · scanned in by HH-21</span>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', minWidth: 560, borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                      <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Asset</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Dispatched</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Received</th>
                      <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {TR_ITEMS.map((i) => {
                      const rec = i.res === 'Received';
                      return (
                        <tr key={i.code} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '10px 16px' }}>
                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                              <Link
                                to={`/assets/${i.code}`}
                                style={{ fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}
                              >
                                {i.code}
                              </Link>
                              <span style={{ fontSize: 12, color: '#6B7A95' }}>{i.name}</span>
                            </div>
                          </td>
                          <td style={{ padding: '10px 12px', color: '#33415C' }}>{i.out}</td>
                          <td style={{ padding: '10px 12px', color: '#33415C' }}>{i.inn}</td>
                          <td style={{ padding: '10px 16px' }}>
                            <span
                              style={{
                                padding: '3px 8px',
                                borderRadius: 999,
                                background: rec ? '#E7F6EC' : '#FDECEC',
                                color: rec ? '#126B34' : '#A61B1B',
                                fontSize: 12,
                                fontWeight: 600,
                              }}
                            >
                              {i.res}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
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
              <h3 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                Details
              </h3>
              <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                {TR_INFO.map((f) => (
                  <div key={f.k} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <dt
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        textTransform: 'uppercase',
                        letterSpacing: '0.04em',
                        color: '#6B7A95',
                      }}
                    >
                      {f.k}
                    </dt>
                    <dd style={{ margin: 0, fontSize: 13 }}>{f.v}</dd>
                  </div>
                ))}
              </dl>
            </aside>
          </div>
        </div>
      )}

      {/* Modals */}
      <ModalWindow
        open={modal !== null}
        onClose={() => setModal(null)}
        module="operations"
        title={modalTitle}
        subtitle={modalSub}
        width={600}
        topOffset={110}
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
        {modal === 'transfer' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                From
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
                  <option>Dubai HQ › Tower A › Floor 3</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                To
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
                  <option>Abu Dhabi › Admin Floor 1</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Reason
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
                  <option>Relocation</option>
                  <option>Repair</option>
                  <option>Project use</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Needed by
                <input
                  type="date"
                  defaultValue="2026-12-10"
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
            </div>

            <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Assets</legend>
              <label
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'center',
                  padding: '10px 12px',
                  border: transferAssetMode === 'register' ? '2px solid #EA580C' : '1px solid #D5DCE8',
                  borderRadius: 10,
                  background: transferAssetMode === 'register' ? '#FFF8F3' : '#FFFFFF',
                  fontSize: 14,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="radio"
                  name="ta"
                  checked={transferAssetMode === 'register'}
                  onChange={() => setTransferAssetMode('register')}
                />
                Pick from the register (24 selected)
              </label>
              <label
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'center',
                  padding: '10px 12px',
                  border: transferAssetMode === 'handheld' ? '2px solid #EA580C' : '1px solid #D5DCE8',
                  borderRadius: 10,
                  background: transferAssetMode === 'handheld' ? '#FFF8F3' : '#FFFFFF',
                  fontSize: 14,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="radio"
                  name="ta"
                  checked={transferAssetMode === 'handheld'}
                  onChange={() => setTransferAssetMode('handheld')}
                />
                Decide when scanning out on the handheld
              </label>
            </fieldset>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13 }}>
              <span style={{ padding: '6px 10px', borderRadius: 999, background: '#EEF3FF', color: '#1747C7', fontWeight: 600 }}>
                Request
              </span>
              <span style={{ color: '#8E9BB8' }}>→</span>
              <span style={{ padding: '6px 10px', borderRadius: 999, background: '#EEF1F6', color: '#3B4A63', fontWeight: 600 }}>
                Approve (Dubai HQ manager)
              </span>
              <span style={{ color: '#8E9BB8' }}>→</span>
              <span style={{ padding: '6px 10px', borderRadius: 999, background: '#EEF1F6', color: '#3B4A63', fontWeight: 600 }}>
                Scan out
              </span>
              <span style={{ color: '#8E9BB8' }}>→</span>
              <span style={{ padding: '6px 10px', borderRadius: 999, background: '#EEF1F6', color: '#3B4A63', fontWeight: 600 }}>
                Scan in
              </span>
            </div>
          </div>
        )}

        {modal === 'schedule' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Applies to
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
                  <option>Sub-category: Forklifts (1,210 assets)</option>
                  <option>One asset</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Type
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
                  <option>Inspection</option>
                  <option>Preventive</option>
                  <option>Calibration</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Every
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
                  <option>3 months</option>
                  <option>6 months</option>
                  <option>12 months</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Done by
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
                  <option>Toyota Material Handling (service contract)</option>
                </select>
              </label>
            </div>
            <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" defaultChecked />
              Certificate required (upload when the service is recorded)
            </label>
            <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" defaultChecked />
              Remind the location custodian 14 days before
            </label>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#FEF1E9', color: '#9A3A06', fontSize: 13 }}>
              First due dates are spread over the next 3 months so the 1,210 forklifts aren&apos;t all due on one day.
            </div>
          </div>
        )}

        {modal === 'clear' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 12, borderRadius: 10, background: '#F7F9FC', fontSize: 13 }}>
              <span><strong>EMP-0988</strong> · Site engineer · Fujairah Site</span>
              <span style={{ padding: '3px 8px', borderRadius: 999, background: '#FDECEC', color: '#A61B1B', fontSize: 12, fontWeight: 600 }}>
                Last day 10 Dec
              </span>
            </div>
            {CLEAR_ITEMS.map((c) => {
              const ret = c.st === 'Returned';
              return (
                <div
                  key={c.code}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: 10,
                    border: '1px solid #EEF1F6',
                    borderRadius: 10,
                  }}
                >
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>
                      {c.code} · {c.name}
                    </span>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>{c.how}</span>
                  </div>
                  <span
                    style={{
                      padding: '3px 8px',
                      borderRadius: 999,
                      background: ret ? '#E7F6EC' : '#FDECEC',
                      color: ret ? '#126B34' : '#A61B1B',
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                  >
                    {c.st}
                  </span>
                </div>
              );
            })}
            <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
              Items are returned by scanning them in on a handheld. The report can be signed off once everything is returned or written off.
            </p>
          </div>
        )}
      </ModalWindow>
    </AppShell>
  );
}
