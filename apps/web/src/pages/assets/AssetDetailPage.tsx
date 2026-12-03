import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { MODULES, SHOW_SAMPLE_DATA_BADGE, type ModuleKey } from '../../config/modules';
import { useAuth } from '../../context/AuthContext';
import { useActivity } from '../../context/ActivityContext';
import { createShortLivedDownload } from '../../services/security';
import { AppShell } from '../../components/shell/AppShell';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { ModuleIcon } from '../../components/icons/Icons';

type DetailTab =
  | 'overview'
  | 'financial'
  | 'tags'
  | 'timeline'
  | 'documents'
  | 'maintenance'
  | 'audits';

type ModalKind = 'service' | 'upload' | 'tag' | 'location' | 'dispose' | null;

const GROUPS = [
  {
    title: 'Identification',
    items: [
      { k: 'Category', v: 'IT equipment › Laptops' },
      { k: 'Manufacturer · Model', v: 'Dell · Latitude 7450' },
      { k: 'Serial number', v: 'DL7450-8KQ2' },
      { k: 'Barcode / QR value', v: 'AST-000412' },
      { k: 'Parent asset', v: 'None' },
      { k: 'Description', v: '14" laptop, docking station issued separately' },
    ],
  },
  {
    title: 'Location and custody',
    items: [
      { k: 'Branch', v: 'Dubai HQ' },
      { k: 'Location', v: 'Tower A › Floor 3 › IT Store' },
      { k: 'Custodian', v: 'Finance Dept. · EMP-2207' },
      { k: 'Last seen', v: '1 Dec 2026, 10:14 · audit · HH-07' },
      { k: 'Last audited', v: '1 Dec 2026 · found' },
      { k: 'Status', v: 'In use' },
    ],
  },
  {
    title: 'Purchase and finance',
    items: [
      { k: 'Vendor', v: 'Gulf IT Supplies LLC' },
      { k: 'PO · Invoice', v: 'PO-88213 · INV-55102' },
      { k: 'Purchase date', v: '14 Mar 2026' },
      { k: 'Cost', v: 'AED 5,850.00' },
      { k: 'GL · Cost centre', v: '1520 IT Hardware · CC-FIN' },
      { k: 'Book value (straight-line 36 mo)', v: 'AED 4,387.50' },
    ],
  },
  {
    title: 'Warranty and custom fields',
    items: [
      { k: 'Warranty', v: '14 Mar 2026 → 13 Mar 2029' },
      { k: 'AMC', v: 'Not covered' },
      { k: 'Processor', v: 'Intel Core Ultra 7' },
      { k: 'RAM (GB)', v: '32' },
      { k: 'Operating system', v: 'Windows 11 Pro' },
      { k: 'Next maintenance', v: 'Not scheduled' },
    ],
  },
];

const OVERVIEW_TAG = [
  { k: 'EPC', v: 'E280 1160 6000 0207 A1B3 0412', mono: true },
  { k: 'TID', v: 'E280 1160 2000 7A41 09C3', mono: true },
  { k: 'Bound', v: '2 Apr 2026 · scan-to-bind · HH-12', mono: false },
  { k: 'Tag type', v: 'On-metal 50 × 20 · print batch PB-1877', mono: false },
  { k: 'First verified', v: '9 Apr 2026 · audit Floor 3', mono: false },
];

const OVERVIEW_EVENTS = [
  { hex: '#16A34A', text: 'Found in audit · IT Store', when: '1 Dec 2026, 10:14 · Auditor team A · HH-07' },
  { hex: '#0D9488', text: 'Moved Room 304 → IT Store', when: '18 Nov 2026 · HH-03 · reason: returned' },
  { hex: '#EA580C', text: 'Checked in from EMP-2207', when: '18 Nov 2026 · Store keeper' },
  { hex: '#EA580C', text: 'Checked out to EMP-2207', when: '3 Sep 2026 · due 17 Nov' },
  { hex: '#7C3AED', text: 'Tag replaced (damaged)', when: '2 Apr 2026 · HH-12' },
  { hex: '#0284C7', text: 'Created by import', when: '15 Mar 2026 · batch IMP-0042' },
];

const FIN_TILES = [
  { label: 'Purchase cost', value: 'AED 5,850.00', sub: '14 Mar 2026' },
  { label: 'Book value today', value: 'AED 4,387.50', sub: '75% of cost' },
  { label: 'Depreciated so far', value: 'AED 1,462.50', sub: '9 of 36 months posted' },
  { label: 'Monthly depreciation', value: 'AED 162.50', sub: 'until Mar 2029' },
];

const PURCHASE_FIELDS = [
  { k: 'Vendor', v: 'Gulf IT Supplies LLC' },
  { k: 'PO number', v: 'PO-88213' },
  { k: 'Invoice', v: 'INV-55102' },
  { k: 'Currency', v: 'AED' },
  { k: 'GL account', v: '1520 · IT Hardware' },
  { k: 'Cost centre', v: 'CC-FIN · Finance' },
  { k: 'Insurance', v: 'Office contents policy' },
  { k: 'Salvage value', v: 'AED 0.00' },
];

const DEP_SCHED = [
  { p: 'Sep 2026', o: '4,875.00', d: '162.50', c: '4,712.50', gl: 'Posted · JV-1109', bg: '#FFFFFF', w: 500 },
  { p: 'Oct 2026', o: '4,712.50', d: '162.50', c: '4,550.00', gl: 'Posted · JV-1188', bg: '#FFFFFF', w: 500 },
  { p: 'Nov 2026', o: '4,550.00', d: '162.50', c: '4,387.50', gl: 'Posted · JV-1240', bg: '#FFFFFF', w: 500 },
  { p: 'Dec 2026', o: '4,387.50', d: '162.50', c: '4,225.00', gl: 'Runs 31 Dec', bg: '#F1F8FD', w: 700 },
  { p: 'Jan 2027', o: '4,225.00', d: '162.50', c: '4,062.50', gl: 'Planned', bg: '#FFFFFF', w: 500 },
];

const TAG_INFO = [
  { k: 'Bound', v: '2 Apr 2026, 11:20' },
  { k: 'Method', v: 'Scan-to-bind' },
  { k: 'Handheld · user', v: 'HH-12 · Tagging operator' },
  { k: 'Tag type', v: 'On-metal 50 × 20' },
  { k: 'Print batch', v: 'PB-1877 (template v2)' },
  { k: 'First verified', v: '9 Apr 2026 · audit' },
];

const LAST_READS: Array<{
  src: string;
  mod: ModuleKey;
  where: string;
  when: string;
  dev: string;
  rssi: string;
}> = [
  { src: 'Audit', mod: 'audits', where: 'Floor 3 · IT Store', when: '1 Dec 2026, 10:14', dev: 'HH-07', rssi: '−48 dBm' },
  { src: 'Move', mod: 'locations', where: 'Floor 3 · IT Store', when: '18 Nov 2026', dev: 'HH-03', rssi: '−41 dBm' },
  { src: 'Audit', mod: 'audits', where: 'Floor 3 · Room 304', when: '10 Nov 2026', dev: 'HH-07', rssi: '−55 dBm' },
  { src: 'Find', mod: 'missing', where: 'Floor 3 · Room 304', when: '6 Nov 2026', dev: 'HH-09', rssi: '−39 dBm' },
  { src: 'Audit', mod: 'audits', where: 'Floor 3 · Room 304', when: '2 Oct 2026', dev: 'HH-07', rssi: '−52 dBm' },
];

const TAG_HISTORY = [
  { epc: 'E280 1160 6000 0207 A1B3 0412', state: 'Active', bg: '#E7F6EC', fg: '#126B34', bound: '2 Apr 2026 · HH-12', ended: '—', reason: 'Replacement' },
  { epc: 'E280 1160 6000 0207 9C2E 03F1', state: 'Replaced', bg: '#EEF1F6', fg: '#3B4A63', bound: '20 Mar 2026 · HH-12', ended: '2 Apr 2026', reason: 'Label damaged during install' },
];

const TIMELINE_EVENTS: Array<{
  month: string;
  cat: string;
  mod: ModuleKey;
  text: string;
  meta: string;
  when: string;
  diff?: { from: string; to: string };
}> = [
  { month: 'December 2026', cat: 'Audits', mod: 'audits', text: 'Found in audit', meta: 'Floor 3 · IT Store · Auditor team A · HH-07', when: '1 Dec, 10:14' },
  { month: 'November 2026', cat: 'Moves', mod: 'locations', text: 'Moved Room 304 → IT Store', meta: 'Reason: returned to store · HH-03', when: '18 Nov, 16:02' },
  { month: 'November 2026', cat: 'Custody', mod: 'operations', text: 'Checked in', meta: 'From EMP-2207 · Store keeper · signature captured', when: '18 Nov, 15:58' },
  { month: 'November 2026', cat: 'Edits', mod: 'assets', text: 'Custodian changed', diff: { from: 'Facilities', to: 'Finance Dept. · EMP-2207' }, meta: 'Company Admin · web', when: '12 Nov, 09:31' },
  { month: 'November 2026', cat: 'Audits', mod: 'audits', text: 'Found in audit', meta: 'Floor 3 · Room 304 · HH-07', when: '10 Nov, 11:05' },
  { month: 'September 2026', cat: 'Maintenance', mod: 'operations', text: 'Service recorded · battery replaced', meta: 'Gulf IT Supplies · AED 420', when: '22 Sep, 14:10' },
  { month: 'September 2026', cat: 'Custody', mod: 'operations', text: 'Checked out to EMP-2207', meta: 'Due 17 Nov 2026 · Store keeper', when: '3 Sep, 10:40' },
  { month: 'April 2026', cat: 'Tags', mod: 'tags', text: 'Tag replaced (label damaged)', meta: 'New EPC …0412 · scan-to-bind · HH-12', when: '2 Apr, 11:20' },
];

const PHOTOS = [
  { label: 'Front', meta: 'Primary · 1.2 MB' },
  { label: 'Serial plate', meta: '0.8 MB' },
  { label: 'With dock', meta: '1.4 MB' },
];

const DOCS = [
  { name: 'INV-55102.pdf', size: '214 KB', type: 'Invoice', by: '15 Mar 2026 · Company Admin', scan: 'Clean', sBg: '#E7F6EC', sFg: '#126B34' },
  { name: 'Dell-warranty-DL7450-8KQ2.pdf', size: '96 KB', type: 'Warranty card', by: '15 Mar 2026 · Company Admin', scan: 'Clean', sBg: '#E7F6EC', sFg: '#126B34' },
  { name: 'Service-report-SR2209.pdf', size: '340 KB', type: 'Service report', by: 'Today · Store keeper', scan: 'Scanning…', sBg: '#FFF4E0', sFg: '#8A4B00' },
];

const SERVICE_LOG = [
  { date: '22 Sep 2026', type: 'Repair', bg: '#FEF1E9', fg: '#9A3A06', by: 'Gulf IT Supplies', notes: 'Battery swelling, replaced under paid service', cost: 'AED 420' },
  { date: '15 Sep 2026', type: 'Preventive', bg: '#E6F3FB', fg: '#035C8F', by: 'IT team (internal)', notes: 'Cleaning, BIOS and driver updates', cost: 'AED 220' },
];

const AUDIT_TILES = [
  { label: 'Times audited', value: '14', sub: 'since Apr 2026', tint: '#EAF7EF', text: '#126B34' },
  { label: 'Found', value: '13', sub: '93% · once in the wrong room', tint: '#EAF7EF', text: '#126B34' },
  { label: 'Missed once', value: '1', sub: 'recovered 4 days later', tint: '#FDEEEE', text: '#A61B1B' },
  { label: 'Next audit', value: '8 Dec', sub: 'IT Store · cycle count', tint: '#F7F9FC', text: '#4A5A78' },
];

const AUDIT_HISTORY = [
  { date: '1 Dec 2026', loc: 'Floor 3 · IT Store', plan: 'Daily cycle count', res: 'Found', bg: '#E7F6EC', fg: '#126B34', by: 'Auditor team A · HH-07' },
  { date: '10 Nov 2026', loc: 'Floor 3 · Room 304', plan: 'Daily cycle count', res: 'Found', bg: '#E7F6EC', fg: '#126B34', by: 'Auditor team A · HH-07' },
  { date: '6 Nov 2026', loc: 'Floor 3 · Room 309', plan: 'High-value weekly', res: 'Misplaced', bg: '#FFF4E0', fg: '#8A4B00', by: 'Auditor team B · HH-09' },
  { date: '2 Nov 2026', loc: 'Floor 3 · Room 304', plan: 'High-value weekly', res: 'Missing', bg: '#FDECEC', fg: '#A61B1B', by: 'Auditor team B · HH-09' },
  { date: '2 Oct 2026', loc: 'Floor 3 · Room 304', plan: 'Daily cycle count', res: 'Found', bg: '#E7F6EC', fg: '#126B34', by: 'Auditor team A · HH-07' },
  { date: '9 Apr 2026', loc: 'Floor 3 · IT Store', plan: 'First verification', res: 'Found', bg: '#E7F6EC', fg: '#126B34', by: 'Tagging operator · HH-12' },
];

const MODAL_META: Record<
  Exclude<ModalKind, null>,
  { title: string; btn: string; btnBg: string; module: ModuleKey; destructive?: boolean }
> = {
  service: { title: 'Record service', btn: 'Save service', btnBg: '#1F5EFF', module: 'operations' },
  upload: { title: 'Upload document', btn: 'Upload 1 file', btnBg: '#1F5EFF', module: 'assets' },
  tag: { title: 'Report tag damaged', btn: 'Queue for re-tagging', btnBg: '#7C3AED', module: 'tags' },
  location: { title: 'Correct location (record fix)', btn: 'Save correction', btnBg: '#1F5EFF', module: 'locations' },
  dispose: { title: 'Request disposal', btn: 'Send for approval', btnBg: '#DC2626', module: 'missing', destructive: true },
};

export function AssetDetailPage() {
  const { id = 'AST-000412', tab = 'overview' } = useParams<{
    id: string;
    tab?: string;
  }>();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const { recordActivity } = useActivity();

  const canViewFinancial = hasPermission('view_financial');
  const activeTab: DetailTab =
    tab === 'financial' && canViewFinancial
      ? 'financial'
      : tab === 'tags' ||
          tab === 'timeline' ||
          tab === 'documents' ||
          tab === 'maintenance' ||
          tab === 'audits'
        ? tab
        : 'overview';

  const [menuOpen, setMenuOpen] = useState(false);
  const [modal, setModal] = useState<ModalKind>(null);
  const [tlFilter, setTlFilter] = useState('All');
  const [dmgReason, setDmgReason] = useState('damaged');

  const tabs: Array<{ id: DetailTab; label: string }> = [
    { id: 'overview', label: 'Overview' },
    ...(canViewFinancial ? [{ id: 'financial' as const, label: 'Financial' }] : []),
    { id: 'tags', label: 'Tags' },
    { id: 'timeline', label: 'Timeline' },
    { id: 'documents', label: 'Documents (3)' },
    { id: 'maintenance', label: 'Maintenance' },
    { id: 'audits', label: 'Audits (14)' },
  ];

  function handleDownloadZpl() {
    const zpl = `^XA\n^CI28\n^FO24,20^A0N,26,26^FH_^FD${id} Dell Latitude 7450^FS\n^RFW,H,2,12,1^FDE280116060000207A1B30412^FS\n^XZ\n`;
    const dl = createShortLivedDownload(`${id}.zpl`, zpl);
    const a = document.createElement('a');
    a.href = dl.url;
    a.download = dl.filename;
    a.click();
    recordActivity({
      who: 'Company Admin',
      module: 'tags',
      summary: `Downloaded ZPL label for ${id}`,
      from: '127.0.0.1',
    });
  }

  function handleModalConfirm() {
    if (!modal) return;
    recordActivity({
      who: 'Company Admin',
      module: MODAL_META[modal].module,
      summary: `${MODAL_META[modal].title} submitted for ${id}`,
      from: '127.0.0.1',
    });
    setModal(null);
  }

  // Book value SVG coords
  const px = (m: number) => 56 + (m / 36) * (548 - 56);
  const py = (v: number) => 170 - (v / 6000) * (170 - 20);
  const finPath = `M${px(0).toFixed(1)} ${py(5850).toFixed(1)} L${px(9).toFixed(1)} ${py(4387.5).toFixed(1)}`;
  const finFuture = `M${px(9).toFixed(1)} ${py(4387.5).toFixed(1)} L${px(36).toFixed(1)} ${py(0).toFixed(1)}`;

  const filteredTl = TIMELINE_EVENTS.filter(
    (e) => tlFilter === 'All' || e.cat === tlFilter,
  );
  const tlGrouped: Array<{ month: string; items: typeof TIMELINE_EVENTS }> = [];
  for (const e of filteredTl) {
    let g = tlGrouped.find((x) => x.month === e.month);
    if (!g) {
      g = { month: e.month, items: [] };
      tlGrouped.push(g);
    }
    g.items.push(e);
  }

  const curModal = modal ? MODAL_META[modal] : null;

  return (
    <AppShell activeModule="assets">
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 16,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div
            style={{
              width: 72,
              height: 72,
              borderRadius: 'var(--r-card)',
              background: 'var(--m-assets-tint)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--m-assets-text)',
              textAlign: 'center',
            }}
          >
            Asset photo
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <nav
              aria-label="Breadcrumb"
              style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 12, color: 'var(--c-text-muted)' }}
            >
              <Link to="/assets">Assets</Link>
              <span aria-hidden="true">/</span>
              <span>{id}</span>
              {SHOW_SAMPLE_DATA_BADGE && (
                <>
                  <span aria-hidden="true">·</span>
                  <span style={{ color: 'var(--c-warning-fg)', fontWeight: 600 }}>
                    Sample data
                  </span>
                </>
              )}
            </nav>
            <h1
              style={{
                margin: 0,
                fontFamily: 'var(--font-heading)',
                fontSize: 26,
                fontWeight: 800,
              }}
            >
              Dell Latitude 7450
            </h1>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <span
                className="tabular-nums"
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: 'var(--m-assets-text)',
                }}
              >
                {id}
              </span>
              <span
                style={{
                  padding: '3px 8px',
                  borderRadius: 'var(--r-pill)',
                  background: 'var(--c-success-bg)',
                  color: 'var(--c-success-fg)',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                In use
              </span>
              <span
                style={{
                  padding: '3px 8px',
                  borderRadius: 'var(--r-pill)',
                  background: 'var(--c-success-bg)',
                  color: 'var(--c-success-fg)',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                Tag verified
              </span>
              <span
                style={{
                  padding: '3px 8px',
                  borderRadius: 'var(--r-pill)',
                  background: 'var(--c-neutral-bg)',
                  color: 'var(--c-neutral-fg)',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                Condition: Good
              </span>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button
            type="button"
            onClick={handleDownloadZpl}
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
            Download tag ZPL
          </button>

          <div style={{ position: 'relative' }}>
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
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
              More ▾
            </button>
            {menuOpen && (
              <div
                role="menu"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 46,
                  zIndex: 20,
                  width: 240,
                  background: 'var(--c-card)',
                  border: '1px solid var(--c-border)',
                  borderRadius: 'var(--r-lg)',
                  boxShadow: 'var(--shadow-popover)',
                  padding: 6,
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                {(
                  [
                    ['location', 'Correct location (record fix)', false],
                    ['service', 'Record service', false],
                    ['upload', 'Upload document', false],
                    ['tag', 'Report tag damaged', false],
                    ['dispose', 'Request disposal', true],
                  ] as const
                ).map(([k, label, danger]) => (
                  <button
                    key={k}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      setModal(k);
                    }}
                    style={{
                      textAlign: 'left',
                      height: 40,
                      padding: '0 10px',
                      border: 0,
                      borderRadius: 'var(--r-sm)',
                      background: 'transparent',
                      font: '500 14px var(--font-body)',
                      color: danger ? 'var(--c-danger-fg)' : 'var(--c-text)',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <Link
            to={`/assets/${id}/edit`}
            style={{
              height: 40,
              padding: '0 16px',
              borderRadius: 'var(--r-md)',
              background: 'var(--c-primary)',
              font: '600 14px var(--font-body)',
              color: 'var(--c-on-dark)',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            Edit asset
          </Link>
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Asset record"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 4,
          borderBottom: '1px solid var(--c-border)',
        }}
      >
        {tabs.map((t) => {
          const sel = t.id === activeTab;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={sel}
              onClick={() => navigate(`/assets/${id}/${t.id}`)}
              style={{
                height: 40,
                padding: '0 14px',
                border: 0,
                borderBottom: `2px solid ${sel ? 'var(--m-assets)' : 'transparent'}`,
                background: 'transparent',
                font: '600 14px var(--font-body)',
                color: sel ? 'var(--m-assets-text)' : 'var(--c-text-muted)',
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'overview' && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
          <div style={{ flex: '999 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
            {GROUPS.map((g) => (
              <section
                key={g.title}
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
                <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>
                  {g.title}
                </h2>
                <dl
                  style={{
                    margin: 0,
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                    gap: '14px 20px',
                  }}
                >
                  {g.items.map((f) => (
                    <div key={f.k} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <dt
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          letterSpacing: '0.04em',
                          textTransform: 'uppercase',
                          color: 'var(--c-text-faint)',
                        }}
                      >
                        {f.k}
                      </dt>
                      <dd style={{ margin: 0, fontSize: 14, color: 'var(--c-text)', overflowWrap: 'anywhere' }}>
                        {f.v}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>

          <aside style={{ flex: '1 1 340px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <section
              aria-label="RFID tag"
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
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 'var(--r-btn-sm)',
                    background: 'var(--m-tags-tint)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <ModuleIcon module="tags" size={16} color="var(--m-tags)" />
                </span>
                <h2 style={{ margin: 0, flex: 1, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>
                  RFID tag
                </h2>
                <span
                  style={{
                    padding: '3px 8px',
                    borderRadius: 'var(--r-pill)',
                    background: 'var(--c-success-bg)',
                    color: 'var(--c-success-fg)',
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  Active · locked
                </span>
              </div>
              <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                {OVERVIEW_TAG.map((f) => (
                  <div key={f.k} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <dt
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        letterSpacing: '0.04em',
                        textTransform: 'uppercase',
                        color: 'var(--c-text-faint)',
                      }}
                    >
                      {f.k}
                    </dt>
                    <dd
                      className={f.mono ? 'mono' : undefined}
                      style={{ margin: 0, fontSize: 13, overflowWrap: 'anywhere' }}
                    >
                      {f.v}
                    </dd>
                  </div>
                ))}
              </dl>
              <div
                style={{
                  padding: 10,
                  borderRadius: 'var(--r-md)',
                  background: 'var(--c-subtle)',
                  fontSize: 12,
                  color: 'var(--c-text-muted)',
                }}
              >
                Earlier tag E280…03F1 was replaced on 2 Apr 2026 (damaged). Old
                reads still resolve to this asset.
              </div>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>
                Tags are bound and replaced on the handheld only.
              </p>
            </section>

            <section
              aria-label="Timeline"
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
                <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>
                  Timeline
                </h2>
                <button
                  type="button"
                  onClick={() => navigate(`/assets/${id}/timeline`)}
                  style={{
                    border: 0,
                    background: 'transparent',
                    padding: 0,
                    font: '600 13px var(--font-body)',
                    color: 'var(--c-primary)',
                  }}
                >
                  All events
                </button>
              </div>
              <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column' }}>
                {OVERVIEW_EVENTS.map((e) => (
                  <li key={e.text} style={{ display: 'flex', gap: 12 }}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                      <span
                        style={{
                          width: 12,
                          height: 12,
                          borderRadius: '50%',
                          background: e.hex,
                          marginTop: 3,
                        }}
                      />
                      <span style={{ flex: 1, width: 2, background: 'var(--c-row-divider)', minHeight: 18 }} />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingBottom: 14 }}>
                      <span style={{ fontSize: 13, fontWeight: 600 }}>{e.text}</span>
                      <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>{e.when}</span>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </aside>
        </div>
      )}

      {activeTab === 'financial' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
            {FIN_TILES.map((t) => (
              <div
                key={t.label}
                style={{
                  padding: 14,
                  borderRadius: 'var(--r-lg)',
                  background: 'var(--c-card)',
                  border: '1px solid var(--c-border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-text-muted)' }}>
                  {t.label}
                </span>
                <span
                  className="tabular-nums"
                  style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}
                >
                  {t.value}
                </span>
                <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>{t.sub}</span>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
            <section
              style={{
                flex: '999 1 520px',
                minWidth: 0,
                background: 'var(--c-card)',
                border: '1px solid var(--c-border)',
                borderRadius: 'var(--r-card)',
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>
                  Book value over its useful life
                </h2>
                <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>
                  Straight-line · 36 months · no salvage value
                </span>
              </div>
              <svg
                viewBox="0 0 560 200"
                style={{ width: '100%', height: 'auto' }}
                role="img"
                aria-label="Book value falls from AED 5,850 to zero over 36 months; today AED 4,387.50"
              >
                {[0, 2000, 4000, 6000].map((v) => {
                  const y = py(v);
                  return (
                    <g key={v}>
                      <line x1="56" x2="548" y1={y.toFixed(1)} y2={y.toFixed(1)} stroke="#EEF1F6" />
                      <text
                        x="48"
                        y={(y + 3).toFixed(1)}
                        textAnchor="end"
                        style={{ font: '500 10px Inter, sans-serif', fill: '#6B7A95' }}
                      >
                        {v === 0 ? '0' : `${v / 1000}k`}
                      </text>
                    </g>
                  );
                })}
                <path d={finPath} fill="none" stroke="#0284C7" strokeWidth="2.5" />
                <path d={finFuture} fill="none" stroke="#0284C7" strokeWidth="2" strokeDasharray="5 5" />
                <circle cx={px(9).toFixed(1)} cy={py(4387.5).toFixed(1)} r="5" fill="#0284C7" />
                <text
                  x={px(9).toFixed(1)}
                  y={(py(4387.5) - 12).toFixed(1)}
                  textAnchor="middle"
                  style={{ font: '700 11px Inter, sans-serif', fill: '#035C8F' }}
                >
                  Today · AED 4,387.50
                </text>
                <text x="56" y="194" style={{ font: '500 10px Inter, sans-serif', fill: '#6B7A95' }}>
                  Mar 2026
                </text>
                <text x="548" y="194" textAnchor="end" style={{ font: '500 10px Inter, sans-serif', fill: '#6B7A95' }}>
                  Mar 2029
                </text>
              </svg>
            </section>

            <section
              style={{
                flex: '1 1 300px',
                minWidth: 0,
                background: 'var(--c-card)',
                border: '1px solid var(--c-border)',
                borderRadius: 'var(--r-card)',
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>
                Purchase
              </h2>
              <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '12px 14px' }}>
                {PURCHASE_FIELDS.map((f) => (
                  <div key={f.k} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <dt style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--c-text-faint)' }}>
                      {f.k}
                    </dt>
                    <dd style={{ margin: 0, fontSize: 13 }}>{f.v}</dd>
                  </div>
                ))}
              </dl>
              <Link to={`/assets/${id}/documents`} style={{ fontSize: 13, fontWeight: 600 }}>
                Open invoice INV-55102.pdf
              </Link>
            </section>
          </div>

          <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', overflow: 'hidden' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 16px', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>
                Depreciation schedule
              </h2>
              <button
                type="button"
                style={{
                  height: 34,
                  padding: '0 12px',
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 'var(--r-btn-sm)',
                  background: 'var(--c-card)',
                  font: '600 13px var(--font-body)',
                  color: 'var(--c-text)',
                }}
              >
                Export schedule
              </button>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 560, borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--c-subtle)', textAlign: 'left', color: 'var(--c-text-muted)' }}>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Period</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Opening</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Depreciation</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Closing</th>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>GL posting</th>
                  </tr>
                </thead>
                <tbody>
                  {DEP_SCHED.map((r) => (
                    <tr key={r.p} style={{ borderTop: '1px solid var(--c-row-divider)', background: r.bg }}>
                      <td style={{ padding: '9px 16px', fontWeight: r.w }}>{r.p}</td>
                      <td className="tabular-nums" style={{ padding: '9px 12px', textAlign: 'right' }}>{r.o}</td>
                      <td className="tabular-nums" style={{ padding: '9px 12px', textAlign: 'right' }}>{r.d}</td>
                      <td className="tabular-nums" style={{ padding: '9px 12px', textAlign: 'right' }}>{r.c}</td>
                      <td style={{ padding: '9px 16px', color: 'var(--c-text-muted)' }}>{r.gl}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>
            This tab is shown only to roles with the &quot;view financial&quot; permission.
          </p>
        </div>
      )}

      {activeTab === 'tags' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
            <section
              style={{
                flex: '1 1 420px',
                minWidth: 0,
                background: 'var(--c-card)',
                border: '1px solid var(--c-border)',
                borderRadius: 'var(--r-card)',
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <h2 style={{ margin: 0, flex: 1, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>
                  Current tag
                </h2>
                <span style={{ padding: '3px 8px', borderRadius: 'var(--r-pill)', background: 'var(--c-success-bg)', color: 'var(--c-success-fg)', fontSize: 12, fontWeight: 600 }}>
                  Active · verified · locked
                </span>
              </div>
              <div style={{ padding: 14, borderRadius: 'var(--r-lg)', background: 'var(--c-navy)', color: '#FFFFFF', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', color: 'var(--c-text-disabled)' }}>EPC</span>
                <span className="mono" style={{ fontSize: 18, fontWeight: 600, letterSpacing: '0.06em', overflowWrap: 'anywhere' }}>
                  E280 1160 6000 0207 A1B3 0412
                </span>
                <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', color: 'var(--c-text-disabled)', marginTop: 6 }}>
                  TID (factory chip ID)
                </span>
                <span className="mono" style={{ fontSize: 14, fontWeight: 500, letterSpacing: '0.04em' }}>
                  E280 1160 2000 7A41 09C3
                </span>
              </div>
              <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '12px 14px' }}>
                {TAG_INFO.map((f) => (
                  <div key={f.k} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <dt style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--c-text-faint)' }}>{f.k}</dt>
                    <dd style={{ margin: 0, fontSize: 13 }}>{f.v}</dd>
                  </div>
                ))}
              </dl>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={handleDownloadZpl}
                  style={{ height: 38, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)', font: '600 13px var(--font-body)', color: 'var(--c-text)' }}
                >
                  Reprint label
                </button>
                <button
                  type="button"
                  onClick={() => setModal('tag')}
                  style={{ height: 38, padding: '0 12px', border: '1px solid var(--c-danger-border)', borderRadius: 'var(--r-md)', background: 'var(--c-card)', font: '600 13px var(--font-body)', color: 'var(--c-danger-fg)' }}
                >
                  Report tag damaged
                </button>
              </div>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>
                &quot;Report tag damaged&quot; queues the asset for re-tagging; the new tag is bound on a handheld.
              </p>
            </section>

            <section
              style={{
                flex: '1 1 380px',
                minWidth: 0,
                background: 'var(--c-card)',
                border: '1px solid var(--c-border)',
                borderRadius: 'var(--r-card)',
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>
                Last reads
              </h2>
              {LAST_READS.map((r, i) => {
                const mod = MODULES[r.mod];
                return (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 10, border: '1px solid var(--c-row-divider)', borderRadius: 'var(--r-md)' }}>
                    <span style={{ padding: '3px 8px', borderRadius: 6, background: mod.tintVar, color: mod.textVar, fontSize: 11, fontWeight: 700, flex: 'none', minWidth: 52, textAlign: 'center' }}>
                      {r.src}
                    </span>
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                      <span style={{ fontSize: 13, fontWeight: 600 }}>{r.where}</span>
                      <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>{r.when} · {r.dev}</span>
                    </div>
                    <span className="tabular-nums" style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                      {r.rssi}
                    </span>
                  </div>
                );
              })}
            </section>
          </div>

          <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', overflow: 'hidden' }}>
            <div style={{ padding: '14px 16px' }}>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Tag history</h2>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 680, borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--c-subtle)', textAlign: 'left', color: 'var(--c-text-muted)' }}>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>EPC</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>State</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Bound</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Ended</th>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {TAG_HISTORY.map((h) => (
                    <tr key={h.epc} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                      <td className="mono" style={{ padding: '10px 16px', fontSize: 12 }}>{h.epc}</td>
                      <td style={{ padding: '10px 12px' }}>
                        <span style={{ padding: '3px 8px', borderRadius: 'var(--r-pill)', background: h.bg, color: h.fg, fontSize: 12, fontWeight: 600 }}>{h.state}</span>
                      </td>
                      <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>{h.bound}</td>
                      <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>{h.ended}</td>
                      <td style={{ padding: '10px 16px', color: 'var(--c-text-2)' }}>{h.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {activeTab === 'timeline' && (
        <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {['All', 'Audits', 'Moves', 'Custody', 'Tags', 'Edits', 'Maintenance'].map((name) => {
              const on = tlFilter === name;
              return (
                <button
                  key={name}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setTlFilter(name)}
                  style={{
                    height: 34,
                    padding: '0 12px',
                    border: on ? '2px solid var(--m-assets)' : '1px solid var(--c-border-input)',
                    borderRadius: 'var(--r-pill)',
                    background: on ? 'var(--m-assets-tint)' : 'var(--c-card)',
                    font: '600 13px var(--font-body)',
                    color: on ? 'var(--m-assets-text)' : 'var(--c-text-2)',
                  }}
                >
                  {name}
                </button>
              );
            })}
            <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--c-text-faint)' }}>
              {filteredTl.length} of 42 events shown
            </span>
          </div>
          {tlGrouped.map((g) => (
            <div key={g.month} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--c-text-faint)', paddingTop: 4 }}>
                {g.month}
              </span>
              {g.items.map((e, idx) => {
                const mod = MODULES[e.mod];
                return (
                  <div key={idx} style={{ display: 'flex', gap: 12, padding: 12, border: '1px solid var(--c-row-divider)', borderRadius: 'var(--r-lg)' }}>
                    <span style={{ width: 32, height: 32, borderRadius: 'var(--r-btn-sm)', background: mod.tintVar, flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <ModuleIcon module={e.mod} size={16} color={mod.colorVar} />
                    </span>
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span style={{ fontSize: 14, fontWeight: 600 }}>{e.text}</span>
                      {e.diff && (
                        <span style={{ fontSize: 12, color: 'var(--c-text-2)' }}>
                          <span style={{ textDecoration: 'line-through', color: 'var(--c-danger-fg)' }}>{e.diff.from}</span>
                          {' → '}
                          <span style={{ color: 'var(--c-success-fg)', fontWeight: 600 }}>{e.diff.to}</span>
                        </span>
                      )}
                      <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>{e.meta}</span>
                    </div>
                    <span style={{ fontSize: 12, color: 'var(--c-text-faint)', whiteSpace: 'nowrap' }}>{e.when}</span>
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      )}

      {activeTab === 'documents' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Photos</h2>
              <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>The first photo is shown on the handheld</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 12 }}>
              {PHOTOS.map((p) => (
                <div key={p.label} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ height: 110, borderRadius: 'var(--r-lg)', background: 'var(--m-assets-tint)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 600, color: 'var(--m-assets-text)' }}>
                    {p.label}
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>{p.meta}</span>
                </div>
              ))}
              <button
                type="button"
                onClick={() => setModal('upload')}
                style={{ height: 110, border: '2px dashed #C6D3E4', borderRadius: 'var(--r-lg)', background: '#F9FBFD', font: '600 13px var(--font-body)', color: 'var(--c-primary)' }}
              >
                + Add photo
              </button>
            </div>
          </section>

          <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', overflow: 'hidden' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 16px', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Documents</h2>
              <button
                type="button"
                onClick={() => setModal('upload')}
                style={{ height: 36, padding: '0 14px', border: 0, borderRadius: 'var(--r-md)', background: 'var(--c-primary)', font: '600 13px var(--font-body)', color: '#FFFFFF' }}
              >
                Upload document
              </button>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--c-subtle)', textAlign: 'left', color: 'var(--c-text-muted)' }}>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>File</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Type</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Uploaded</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Scan</th>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {DOCS.map((d) => (
                    <tr key={d.name} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                      <td style={{ padding: '10px 16px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span style={{ width: 32, height: 38, borderRadius: 6, background: 'var(--c-danger-bg)', color: 'var(--c-danger-fg)', fontSize: 10, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>PDF</span>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                            <span style={{ fontWeight: 600 }}>{d.name}</span>
                            <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>{d.size}</span>
                          </div>
                        </div>
                      </td>
                      <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>{d.type}</td>
                      <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>{d.by}</td>
                      <td style={{ padding: '10px 12px' }}>
                        <span style={{ padding: '3px 8px', borderRadius: 'var(--r-pill)', background: d.sBg, color: d.sFg, fontSize: 12, fontWeight: 600 }}>{d.scan}</span>
                      </td>
                      <td style={{ padding: '10px 16px' }}>
                        <div style={{ display: 'flex', gap: 12, justifyContent: 'flex-end' }}>
                          <button type="button" style={{ border: 0, background: 'transparent', padding: 0, fontWeight: 600, color: 'var(--c-primary)' }}>View</button>
                          <button type="button" style={{ border: 0, background: 'transparent', padding: 0, fontWeight: 600, color: 'var(--c-primary)' }}>Download</button>
                          <button type="button" style={{ border: 0, background: 'transparent', padding: 0, fontWeight: 600, color: 'var(--c-danger-fg)' }}>Remove</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p style={{ margin: 0, padding: '10px 16px 14px', fontSize: 12, color: 'var(--c-text-faint)' }}>
              Files open through links that expire after 5 minutes. A file still being scanned can&apos;t be opened yet.
            </p>
          </section>
        </div>
      )}

      {activeTab === 'maintenance' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'stretch' }}>
            <section style={{ flex: '1 1 300px', background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Preventive schedule</h2>
              <span style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800, color: 'var(--m-operations-text)' }}>Every 6 months</span>
              <span style={{ fontSize: 13, color: 'var(--c-text-muted)' }}>Next due 15 Mar 2027 · inherited from sub-category Laptops</span>
              <div>
                <button type="button" style={{ height: 36, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-btn-sm)', background: 'var(--c-card)', font: '600 13px var(--font-body)', color: 'var(--c-text)' }}>
                  Change for this asset
                </button>
              </div>
            </section>
            <section style={{ flex: '1 1 300px', background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Warranty and contracts</h2>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                  <span>Manufacturer warranty</span>
                  <span style={{ fontWeight: 600 }}>27 months left</span>
                </div>
                <div style={{ height: 8, borderRadius: 'var(--r-pill)', background: 'var(--c-row-divider)' }}>
                  <div style={{ height: 8, borderRadius: 'var(--r-pill)', width: '25%', background: 'var(--c-warning)' }} />
                </div>
                <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>14 Mar 2026 → 13 Mar 2029 · reminder 30 days before</span>
              </div>
              <span style={{ fontSize: 13, color: 'var(--c-text-muted)' }}>AMC: not covered</span>
            </section>
            <section style={{ flex: '1 1 220px', background: 'var(--m-operations-tint)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--m-operations-text)' }}>Service cost to date</span>
              <span style={{ fontFamily: 'var(--font-heading)', fontSize: 26, fontWeight: 800 }}>AED 640</span>
              <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>2 services · 11% of purchase cost</span>
            </section>
          </div>
          <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', overflow: 'hidden' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 16px', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Service log</h2>
              <button
                type="button"
                onClick={() => setModal('service')}
                style={{ height: 36, padding: '0 14px', border: 0, borderRadius: 'var(--r-md)', background: 'var(--c-primary)', font: '600 13px var(--font-body)', color: '#FFFFFF' }}
              >
                Record service
              </button>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--c-subtle)', textAlign: 'left', color: 'var(--c-text-muted)' }}>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Date</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Type</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Done by</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Notes</th>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {SERVICE_LOG.map((s) => (
                    <tr key={s.date} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                      <td style={{ padding: '10px 16px', whiteSpace: 'nowrap' }}>{s.date}</td>
                      <td style={{ padding: '10px 12px' }}>
                        <span style={{ padding: '3px 8px', borderRadius: 'var(--r-pill)', background: s.bg, color: s.fg, fontSize: 12, fontWeight: 600 }}>{s.type}</span>
                      </td>
                      <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>{s.by}</td>
                      <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>{s.notes}</td>
                      <td className="tabular-nums" style={{ padding: '10px 16px', textAlign: 'right' }}>{s.cost}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {activeTab === 'audits' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
            {AUDIT_TILES.map((t) => (
              <div key={t.label} style={{ padding: 14, borderRadius: 'var(--r-lg)', background: t.tint, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: t.text }}>{t.label}</span>
                <span style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}>{t.value}</span>
                <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>{t.sub}</span>
              </div>
            ))}
          </div>
          <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', overflow: 'hidden' }}>
            <div style={{ padding: '14px 16px' }}>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Audit history</h2>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 680, borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--c-subtle)', textAlign: 'left', color: 'var(--c-text-muted)' }}>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Date</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Audited location</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Plan</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Result</th>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Counted by</th>
                  </tr>
                </thead>
                <tbody>
                  {AUDIT_HISTORY.map((a) => (
                    <tr key={`${a.date}-${a.loc}`} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                      <td style={{ padding: '10px 16px', whiteSpace: 'nowrap' }}>
                        <Link to="/audits/sessions/AUD-2041" style={{ fontWeight: 600 }}>{a.date}</Link>
                      </td>
                      <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>{a.loc}</td>
                      <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>{a.plan}</td>
                      <td style={{ padding: '10px 12px' }}>
                        <span style={{ padding: '3px 8px', borderRadius: 'var(--r-pill)', background: a.bg, color: a.fg, fontSize: 12, fontWeight: 600 }}>{a.res}</span>
                      </td>
                      <td style={{ padding: '10px 16px', color: 'var(--c-text-2)' }}>{a.by}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {curModal && (
        <ModalWindow
          open={Boolean(modal)}
          onClose={() => setModal(null)}
          module={curModal.module}
          destructive={curModal.destructive}
          title={curModal.title}
          subtitle={`${id} · Dell Latitude 7450`}
          footer={
            <>
              <button
                type="button"
                onClick={() => setModal(null)}
                style={{ height: 42, padding: '0 16px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)', font: '600 14px var(--font-body)', color: 'var(--c-text)' }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleModalConfirm}
                style={{ height: 42, padding: '0 18px', border: 0, borderRadius: 'var(--r-md)', background: curModal.btnBg, font: '600 14px var(--font-body)', color: '#FFFFFF' }}
              >
                {curModal.btn}
              </button>
            </>
          }
        >
          {modal === 'tag' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>What&apos;s wrong with the tag?</legend>
                {[
                  ['damaged', 'Label damaged or peeling'],
                  ['unreadable', "Can't be read by the handheld"],
                  ['removed', 'Tag removed or missing from asset'],
                ].map(([val, lbl]) => {
                  const sel = dmgReason === val;
                  return (
                    <label
                      key={val}
                      style={{
                        display: 'flex',
                        gap: 10,
                        alignItems: 'center',
                        padding: '10px 12px',
                        border: sel ? '2px solid #7C3AED' : '1px solid var(--c-border-input)',
                        borderRadius: 'var(--r-md)',
                        background: sel ? '#F7F3FF' : 'var(--c-card)',
                        fontSize: 14,
                      }}
                    >
                      <input type="radio" name="dmg" checked={sel} onChange={() => setDmgReason(val)} />
                      {lbl}
                    </label>
                  );
                })}
              </fieldset>
              <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13 }}>
                <input type="checkbox" defaultChecked />
                Add a replacement label to the next print batch
              </label>
              <div style={{ padding: '10px 12px', borderRadius: 'var(--r-md)', background: 'var(--m-tags-tint)', color: 'var(--m-tags-text)', fontSize: 13 }}>
                The asset goes into the tagging queue for Floor 3 · IT Store. The current tag stays active until a handheld binds the new one, so audits keep working.
              </div>
            </div>
          )}

          {modal === 'location' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ padding: '10px 12px', borderRadius: 'var(--r-md)', background: 'var(--c-warning-bg)', color: 'var(--c-warning-fg)', fontSize: 13 }}>
                <strong>This is a record fix only.</strong> When an asset physically moves, scan it on a handheld instead; that keeps the audit trail complete.
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
                <span style={{ fontWeight: 600 }}>Current location</span>
                <span style={{ color: 'var(--c-text-muted)' }}>Dubai HQ › Tower A › Floor 3 › IT Store</span>
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Correct location
                <button type="button" style={{ height: 40, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)', font: '400 14px var(--font-body)', color: 'var(--c-text)', textAlign: 'left' }}>
                  Dubai HQ › Tower A › Floor 3 › Room 304 ▾
                </button>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Reason <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span>
                <select style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}>
                  <option>Imported with the wrong location</option>
                  <option>Typing mistake</option>
                  <option>Other (explain below)</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Note
                <textarea rows={2} style={{ padding: 10, border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', resize: 'vertical' }} />
              </label>
            </div>
          )}

          {modal === 'service' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Service date
                  <input type="date" defaultValue="2026-12-03" style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Type
                  <select style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}>
                    <option>Preventive</option>
                    <option>Repair</option>
                    <option>Inspection</option>
                    <option>Calibration</option>
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Done by
                  <select style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}>
                    <option>IT team (internal)</option>
                    <option>Gulf IT Supplies LLC</option>
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Cost (AED)
                  <input type="text" inputMode="decimal" placeholder="0.00" style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', textAlign: 'right' }} />
                </label>
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                What was done
                <textarea rows={3} placeholder="e.g. cleaned fans, replaced battery" style={{ padding: 10, border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', resize: 'vertical' }} />
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 13 }}>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" defaultChecked />Asset stays In use</label>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" />Attach service report</label>
              </div>
              <div style={{ padding: '10px 12px', borderRadius: 'var(--r-md)', background: 'var(--m-operations-tint)', color: 'var(--m-operations-text)', fontSize: 13 }}>
                Next preventive service moves to 3 Jun 2027 (every 6 months).
              </div>
            </div>
          )}

          {modal === 'upload' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ padding: 22, border: '2px dashed #C6D3E4', borderRadius: 'var(--r-lg)', background: '#F9FBFD', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--c-text-muted)' }}>
                <span>Drop files here or <button type="button" style={{ border: 0, background: 'transparent', padding: 0, fontWeight: 600, color: 'var(--c-primary)' }}>browse</button></span>
                <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>PDF up to 20 MB · JPG, PNG, WebP up to 10 MB</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 10, border: '1px solid var(--c-row-divider)', borderRadius: 'var(--r-md)' }}>
                  <span style={{ width: 30, height: 36, borderRadius: 6, background: 'var(--c-danger-bg)', color: 'var(--c-danger-fg)', fontSize: 9, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>PDF</span>
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>Service-report-SR2215.pdf · 280 KB</span>
                    <div style={{ height: 6, borderRadius: 'var(--r-pill)', background: 'var(--c-row-divider)' }}><div style={{ height: 6, width: '100%', borderRadius: 'var(--r-pill)', background: 'var(--c-success)' }} /></div>
                  </div>
                  <select aria-label="Document type" style={{ height: 34, padding: '0 6px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-sm)', background: 'var(--c-card)' }}>
                    <option>Service report</option>
                    <option>Invoice</option>
                    <option>Warranty card</option>
                    <option>Certificate</option>
                  </select>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 10, border: '1px solid var(--c-danger-border)', borderRadius: 'var(--r-md)', background: '#FDF6F6' }}>
                  <span style={{ width: 30, height: 36, borderRadius: 6, background: 'var(--c-neutral-bg)', color: 'var(--c-neutral-fg)', fontSize: 9, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>EXE</span>
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>driver_setup.exe</span>
                    <span style={{ fontSize: 12, color: 'var(--c-danger-fg)', fontWeight: 600 }}>Not allowed: only PDF and images can be attached</span>
                  </div>
                </div>
              </div>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>Uploaded files are scanned for malware before anyone can open them.</p>
            </div>
          )}

          {modal === 'dispose' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Method
                  <select style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}>
                    <option>Sale</option>
                    <option>Scrap / e-waste</option>
                    <option>Donate</option>
                    <option>Return to vendor</option>
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Expected value (AED)
                  <input type="text" inputMode="decimal" placeholder="0.00" style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', textAlign: 'right' }} />
                </label>
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Reason <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span>
                <textarea rows={2} placeholder="e.g. beyond economical repair" style={{ padding: 10, border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', resize: 'vertical' }} />
              </label>
              <div style={{ display: 'flex', justifyContent: 'space-between', padding: 12, borderRadius: 'var(--r-md)', background: 'var(--c-subtle)', fontSize: 13 }}>
                <span>Book value to write off</span>
                <strong className="tabular-nums">AED 4,387.50</strong>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>Approval route</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13 }}>
                  <span style={{ padding: '6px 10px', borderRadius: 'var(--r-pill)', background: 'var(--c-primary-tint)', color: 'var(--c-primary-hover)', fontWeight: 600 }}>You (request)</span>
                  <span style={{ color: 'var(--c-text-disabled)' }}>→</span>
                  <span style={{ padding: '6px 10px', borderRadius: 'var(--r-pill)', background: 'var(--c-neutral-bg)', color: 'var(--c-neutral-fg)', fontWeight: 600 }}>Branch Manager</span>
                  <span style={{ color: 'var(--c-text-disabled)' }}>→</span>
                  <span style={{ padding: '6px 10px', borderRadius: 'var(--r-pill)', background: 'var(--c-neutral-bg)', color: 'var(--c-neutral-fg)', fontWeight: 600 }}>Finance</span>
                </div>
              </div>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>
                Nothing changes until it&apos;s approved. Then the tag is voided and the asset is kept in the register as Disposed.
              </p>
            </div>
          )}
        </ModalWindow>
      )}
    </AppShell>
  );
}
