import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useJobs } from '../../context/JobsContext';
import { useActivity } from '../../context/ActivityContext';
import { createShortLivedDownload } from '../../services/security';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';

type LocModal = 'add' | 'branch' | 'edit' | 'move' | 'levels' | 'tag' | null;

const ICON_PATHS: Record<string, string> = {
  branch: 'M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6',
  building: 'M4 21V4h10v17M14 9h6v12M7 8h4M7 12h4M7 16h4',
  floor: 'M12 3l9 4.5-9 4.5-9-4.5zM3 12l9 4.5 9-4.5',
  room: 'M4 4h16v16H4zM4 12h7M11 4v16',
  rack: 'M6 3h12v18H6zM6 9h12M6 15h12',
};

interface TreeRow {
  id: string;
  depth: number;
  type: keyof typeof ICON_PATHS;
  name: string;
  count: string;
  exp: boolean | null;
}

const TREE_ROWS: TreeRow[] = [
  { id: 'dxb', depth: 0, type: 'branch', name: 'Dubai HQ', count: '412,880', exp: true },
  { id: 'dxb-ta', depth: 1, type: 'building', name: 'Tower A', count: '228,410', exp: true },
  { id: 'dxb-ta-f01', depth: 2, type: 'floor', name: 'Floor 1', count: '61,240', exp: false },
  { id: 'dxb-ta-f02', depth: 2, type: 'floor', name: 'Floor 2', count: '58,920', exp: false },
  { id: 'dxb-ta-f03', depth: 2, type: 'floor', name: 'Floor 3', count: '54,612', exp: true },
  { id: 'dxb-ta-f03-its', depth: 3, type: 'room', name: 'IT Store', count: '9,804', exp: false },
  { id: 'dxb-ta-f03-301', depth: 3, type: 'room', name: 'Room 301', count: '1,212', exp: false },
  { id: 'dxb-ta-f03-304', depth: 3, type: 'room', name: 'Room 304', count: '1,486', exp: false },
  { id: 'dxb-ta-f03-more', depth: 3, type: 'room', name: '+ 11 more rooms', count: '', exp: null },
  { id: 'dxb-ta-f04', depth: 2, type: 'floor', name: 'Floor 4', count: '53,638', exp: false },
  { id: 'dxb-w1', depth: 1, type: 'building', name: 'Warehouse W1', count: '184,470', exp: false },
  { id: 'auh', depth: 0, type: 'branch', name: 'Abu Dhabi', count: '296,104', exp: false },
  { id: 'aan', depth: 0, type: 'branch', name: 'Al Ain', count: '118,560', exp: false },
  { id: 'shj', depth: 0, type: 'branch', name: 'Sharjah DC', count: '241,930', exp: false },
  { id: 'jafza', depth: 0, type: 'branch', name: 'Jebel Ali Yard', count: '102,446', exp: false },
  { id: 'fjr', depth: 0, type: 'branch', name: 'Fujairah Site', count: '76,640', exp: false },
];

const STATS = [
  { label: 'Assets inside', value: '54,612', sub: 'incl. 14 rooms', tint: '#E8F6F4', text: '#0B6E66' },
  { label: 'Tagged', value: '88.6%', sub: '6,224 not tagged', tint: '#F3EEFE', text: '#5B21B6' },
  { label: 'Last full audit', value: '2 days ago', sub: '1 Dec 2026 · HH-07', tint: '#EAF7EF', text: '#126B34' },
  { label: 'Missing', value: '37', sub: 'AED 61,400', tint: '#FDEEEE', text: '#A61B1B' },
];

const LOC_SETTINGS = [
  { k: 'Custodian', v: 'Facilities · EMP-1044' },
  { k: 'Audit frequency', v: 'Every 7 days (overrides branch)' },
  { k: 'Branch', v: 'Dubai HQ' },
  { k: 'Time zone', v: 'Asia/Dubai' },
  { k: 'Created', v: '12 Jan 2026 · Company Admin' },
  { k: 'Status', v: 'Active' },
];

const CHILD_ROOMS = [
  { name: 'IT Store', code: 'DXB-TA-F03-ITS', type: 'Room', assets: '9,804', pct: '92%', audit: '2 days ago', aBg: '#E7F6EC', aFg: '#126B34', tag: 'RFID + QR', tagFg: '#33415C' },
  { name: 'Room 301', code: 'DXB-TA-F03-301', type: 'Room', assets: '1,212', pct: '97%', audit: '5 days ago', aBg: '#E7F6EC', aFg: '#126B34', tag: 'RFID + QR', tagFg: '#33415C' },
  { name: 'Room 304', code: 'DXB-TA-F03-304', type: 'Room', assets: '1,486', pct: '94%', audit: '9 days ago', aBg: '#FFF4E0', aFg: '#8A4B00', tag: 'QR only', tagFg: '#33415C' },
  { name: 'Room 309', code: 'DXB-TA-F03-309', type: 'Room', assets: '1,031', pct: '71%', audit: '23 days ago', aBg: '#FDECEC', aFg: '#A61B1B', tag: 'Not set', tagFg: '#A61B1B' },
  { name: 'Server Room', code: 'DXB-TA-F03-SRV', type: 'Room', assets: '3,640', pct: '99%', audit: 'Yesterday', aBg: '#E7F6EC', aFg: '#126B34', tag: 'RFID + QR', tagFg: '#33415C' },
  { name: 'Records Store', code: 'DXB-TA-F03-REC', type: 'Room', assets: '12,980', pct: '76%', audit: '15 days ago', aBg: '#FFF4E0', aFg: '#8A4B00', tag: 'RFID + QR', tagFg: '#33415C' },
];

const MOVE_TARGETS = [
  { id: 'dxb', name: 'Dubai HQ', pad: 10, dis: false, note: 'Branch' },
  { id: 'ta', name: 'Tower A', pad: 28, dis: true, note: 'Current parent' },
  { id: 'f03', name: 'Floor 3 (and everything inside)', pad: 46, dis: true, note: 'Can’t move into itself' },
  { id: 'w1', name: 'Warehouse W1', pad: 28, dis: false, note: 'Building' },
  { id: 'auh', name: 'Abu Dhabi', pad: 10, dis: false, note: 'Branch' },
  { id: 'shj', name: 'Sharjah DC', pad: 10, dis: false, note: 'Branch' },
];

const LEVELS = [
  { n: '1', name: 'Branch', count: '6 locations' },
  { n: '2', name: 'Building', count: '31 locations' },
  { n: '3', name: 'Floor', count: '214 locations' },
  { n: '4', name: 'Room', count: '3,980 locations' },
  { n: '5', name: 'Rack', count: '631 locations' },
];

const MODAL_META: Record<
  Exclude<LocModal, null>,
  {
    title: string;
    sub: string;
    btn: string;
    form?: boolean;
    type?: string;
    code?: string;
    name?: string;
    cust?: string;
    freq?: string;
    tag1?: string;
    isEdit?: boolean;
  }
> = {
  add: {
    title: 'Add room in Floor 3',
    sub: 'Dubai HQ › Tower A › Floor 3',
    btn: 'Add room',
    form: true,
    type: 'Room',
    code: 'DXB-TA-F03-315',
    name: '',
    cust: '',
    freq: 'Same as Floor 3 (7 days)',
    tag1: 'Create RFID + QR tag now (download ZPL after saving)',
  },
  branch: {
    title: 'Add branch',
    sub: 'A branch is the top level of the tree',
    btn: 'Add branch',
    form: true,
    type: 'Branch',
    code: 'RAK',
    name: '',
    cust: '',
    freq: 'Every 30 days',
    tag1: 'Create RFID + QR tag now (download ZPL after saving)',
  },
  edit: {
    title: 'Edit Floor 3',
    sub: 'Dubai HQ › Tower A',
    btn: 'Save changes',
    form: true,
    type: 'Floor',
    code: 'DXB-TA-F03',
    name: 'Floor 3',
    cust: 'Facilities · EMP-1044',
    freq: 'Every 7 days',
    tag1: 'Keep current tag (RFID + QR)',
    isEdit: true,
  },
  move: {
    title: 'Move Floor 3',
    sub: 'Choose the new parent',
    btn: 'Move with 54,612 assets',
  },
  levels: {
    title: 'Location level names',
    sub: 'Applies to the whole company',
    btn: 'Save names',
  },
  tag: {
    title: 'Replace location tag',
    sub: 'Floor 3 · DXB-TA-F03',
    btn: 'Replace tag',
  },
};

export function LocationsPage() {
  const { enqueueJob } = useJobs();
  const { recordActivity } = useActivity();

  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState('dxb-ta-f03');
  const [modal, setModal] = useState<LocModal>(null);
  const [moveTarget, setMoveTarget] = useState('w1');
  const [confirmCode, setConfirmCode] = useState('');

  const visibleTree = search.trim()
    ? TREE_ROWS.filter((n) =>
        n.name.toLowerCase().includes(search.trim().toLowerCase()),
      )
    : TREE_ROWS;

  const curModal = modal ? MODAL_META[modal] : null;
  const moveDisabled = modal === 'move' && confirmCode.trim() !== 'DXB-TA-F03';

  function openModal(m: LocModal) {
    setConfirmCode('');
    setModal(m);
  }

  function handleDownloadTagZpl() {
    const zpl = `^XA\n^CI28\n^FO24,20^A0N,26,26^FH_^FDFloor 3 · DXB-TA-F03^FS\n^RFW,H,2,12,1^FDE280116060000207LOC0F003^FS\n^XZ\n`;
    const dl = createShortLivedDownload('LOC-DXB-TA-F03.zpl', zpl);
    const a = document.createElement('a');
    a.href = dl.url;
    a.download = dl.filename;
    a.click();
    recordActivity({
      who: 'Company Admin',
      module: 'locations',
      summary: 'Downloaded location tag ZPL for DXB-TA-F03',
      from: '127.0.0.1',
    });
  }

  function handleConfirmModal() {
    if (!modal || !curModal) return;
    if (modal === 'move') {
      enqueueJob({
        title: 'Move Floor 3 (54,612 assets) to Warehouse W1',
        kind: 'move',
        status: 'running',
        progress: 10,
        detail: 'Waiting for in-progress audit (IT Store, HH-07) to be submitted',
      });
    }
    recordActivity({
      who: 'Company Admin',
      module: 'locations',
      summary: `${curModal.title} confirmed`,
      from: '127.0.0.1',
    });
    setModal(null);
  }

  return (
    <AppShell activeModule="locations">
      <PageHeader
        module="locations"
        breadcrumbs={[{ label: 'Register' }, { label: 'Locations' }]}
        title="Locations"
        count="6 branches · 4,862 locations"
        actions={
          <>
            <button
              type="button"
              onClick={() => openModal('levels')}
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
              Level names
            </button>
            <button
              type="button"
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
              Import locations
            </button>
            <button
              type="button"
              onClick={() => openModal('branch')}
              style={{
                height: 40,
                padding: '0 16px',
                border: 0,
                borderRadius: 'var(--r-md)',
                background: 'var(--c-primary)',
                font: '600 14px var(--font-body)',
                color: '#FFFFFF',
              }}
            >
              + Add branch
            </button>
          </>
        }
      />

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
        <section
          aria-label="Location tree"
          style={{
            flex: '1 1 340px',
            minWidth: 0,
            background: 'var(--c-card)',
            border: '1px solid var(--c-border)',
            borderRadius: 'var(--r-card)',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div style={{ padding: 14, borderBottom: '1px solid var(--c-row-divider)', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, height: 38, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', color: 'var(--c-text-muted)' }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />
              </svg>
              <span className="sr-only">Find a location</span>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Find a location, code or tag"
                style={{ flex: 1, minWidth: 0, border: 0, outline: 0, font: '400 13px var(--font-body)', color: 'var(--c-text)', background: 'transparent' }}
              />
            </label>
            <div style={{ display: 'flex', gap: 6, fontSize: 12, color: 'var(--c-text-muted)', alignItems: 'center', flexWrap: 'wrap' }}>
              Levels:
              {['Branch', 'Building', 'Floor', 'Room', 'Rack'].map((lvl, idx) => (
                <span key={lvl} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {idx > 0 && <span aria-hidden="true">›</span>}
                  <span style={{ padding: '2px 8px', borderRadius: 'var(--r-pill)', background: 'var(--m-locations-tint)', color: 'var(--m-locations-text)', fontWeight: 600 }}>
                    {lvl}
                  </span>
                </span>
              ))}
            </div>
          </div>

          <div role="tree" aria-label="Locations" style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 1 }}>
            {visibleTree.map((n) => {
              const sel = n.id === selectedId;
              return (
                <div
                  key={n.id}
                  role="treeitem"
                  tabIndex={sel ? 0 : -1}
                  aria-selected={sel}
                  aria-expanded={n.exp === null ? undefined : n.exp}
                  onClick={() => setSelectedId(n.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId(n.id);
                    }
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: `7px 8px 7px ${8 + n.depth * 18}px`,
                    borderRadius: 'var(--r-btn-sm)',
                    background: sel ? 'var(--m-locations-tint)' : 'transparent',
                    color: sel ? 'var(--m-locations-text)' : 'var(--c-text)',
                    fontSize: 13,
                    fontWeight: sel || n.depth === 0 ? 600 : 500,
                    cursor: 'pointer',
                  }}
                >
                  <span aria-hidden="true" style={{ width: 14, color: 'var(--c-text-disabled)', fontSize: 10 }}>
                    {n.exp === null ? '' : n.exp ? '▼' : '▶'}
                  </span>
                  <span
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 6,
                      background: sel ? 'var(--m-locations)' : 'var(--m-locations-tint)',
                      flex: 'none',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={sel ? '#FFFFFF' : '#0D9488'} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d={ICON_PATHS[n.type]} />
                    </svg>
                  </span>
                  <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {n.name}
                  </span>
                  <span className="tabular-nums" style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>
                    {n.count}
                  </span>
                </div>
              );
            })}
          </div>
          <p style={{ margin: 0, padding: '10px 14px 14px', fontSize: 12, color: 'var(--c-text-faint)' }}>
            Drag a location onto another to move it with everything inside. Moves run as a background job and are logged.
          </p>
        </section>

        <div style={{ flex: '999 1 600px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                  Dubai HQ › Tower A › <span style={{ color: 'var(--c-text)', fontWeight: 600 }}>Floor 3</span>
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}>Floor 3</h2>
                  <span style={{ padding: '3px 8px', borderRadius: 'var(--r-pill)', background: 'var(--m-locations-tint)', color: 'var(--m-locations-text)', fontSize: 12, fontWeight: 600 }}>Floor</span>
                  <span className="tabular-nums" style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>DXB-TA-F03</span>
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button type="button" onClick={() => openModal('edit')} style={{ height: 36, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)', font: '600 13px var(--font-body)', color: 'var(--c-text)' }}>
                  Edit
                </button>
                <button type="button" onClick={() => openModal('move')} style={{ height: 36, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)', font: '600 13px var(--font-body)', color: 'var(--c-text)' }}>
                  Move to…
                </button>
                <Link to="/assets" style={{ height: 36, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)', font: '600 13px var(--font-body)', color: 'var(--c-text)', display: 'flex', alignItems: 'center' }}>
                  View assets
                </Link>
                <button type="button" onClick={() => openModal('add')} style={{ height: 36, padding: '0 12px', border: 0, borderRadius: 'var(--r-md)', background: 'var(--c-primary)', font: '600 13px var(--font-body)', color: '#FFFFFF' }}>
                  + Add room
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
              {STATS.map((s) => (
                <div key={s.label} style={{ padding: 14, borderRadius: 'var(--r-lg)', background: s.tint, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: s.text }}>{s.label}</span>
                  <span className="tabular-nums" style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}>{s.value}</span>
                  <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>{s.sub}</span>
                </div>
              ))}
            </div>
          </section>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
            <section style={{ flex: '1 1 300px', background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Location tag</h3>
                <span style={{ padding: '3px 8px', borderRadius: 'var(--r-pill)', background: 'var(--c-success-bg)', color: 'var(--c-success-fg)', fontSize: 12, fontWeight: 600 }}>Active</span>
              </div>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
                Fixed at the floor entrance. Scanning it on a handheld opens this location&apos;s audit straight away.
              </p>
              <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                <div style={{ width: 84, height: 84, border: '1px solid var(--c-border)', borderRadius: 'var(--r-lg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
                  <svg width="64" height="64" viewBox="0 0 21 21" role="img" aria-label="QR code for location DXB-TA-F03" shapeRendering="crispEdges">
                    <path d="M0 0h7v7H0zM1 1v5h5V1zM2 2h3v3H2zM14 0h7v7h-7zM15 1v5h5V1zM16 2h3v3h-3zM0 14h7v7H0zM1 15v5h5v-5zM2 16h3v3H2zM9 0h2v2H9zM8 3h1v3H8zM10 4h2v1h-2zM8 8h2v2H8zM11 9h2v1h-2zM14 8h3v1h-3zM18 9h2v2h-2zM0 8h3v1H0zM4 9h2v2H4zM9 11h1v2H9zM12 12h3v1h-3zM16 13h2v2h-2zM19 12h2v1h-2zM8 14h3v1H8zM12 15h2v2h-2zM9 17h2v2H9zM14 18h3v1h-3zM18 17h3v2h-3zM12 19h1v2h-1z" fill="#0B1B3F" />
                  </svg>
                </div>
                <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
                  <div>
                    <dt style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--c-text-faint)' }}>RFID EPC</dt>
                    <dd className="mono" style={{ margin: 0, fontSize: 13, overflowWrap: 'anywhere' }}>E280 1160 6000 0207 LOC0 F003</dd>
                  </div>
                  <div>
                    <dt style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--c-text-faint)' }}>QR value</dt>
                    <dd className="mono" style={{ margin: 0, fontSize: 13 }}>LOC:DXB-TA-F03</dd>
                  </div>
                </dl>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" onClick={() => openModal('tag')} style={{ flex: 1, height: 38, border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)', font: '600 13px var(--font-body)', color: 'var(--c-text)' }}>
                  Replace tag
                </button>
                <button type="button" onClick={handleDownloadTagZpl} style={{ flex: 1, height: 38, border: 0, borderRadius: 'var(--r-md)', background: 'var(--c-primary-tint-2)', font: '600 13px var(--font-body)', color: 'var(--c-primary-hover)' }}>
                  Download tag ZPL
                </button>
              </div>
            </section>

            <section style={{ flex: '1 1 300px', background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <h3 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Settings for this location</h3>
              <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '12px 16px' }}>
                {LOC_SETTINGS.map((st) => (
                  <div key={st.k} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <dt style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--c-text-faint)' }}>{st.k}</dt>
                    <dd style={{ margin: 0, fontSize: 13 }}>{st.v}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>

          <section aria-label="Rooms on this floor" style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', overflow: 'hidden' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '14px 16px' }}>
              <h3 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>
                Inside Floor 3 <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--c-text-faint)' }}>· 14 rooms</span>
              </h3>
              <Link to="/audits/plans" style={{ fontSize: 13, fontWeight: 600 }}>Plan audits for these</Link>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--c-subtle)', textAlign: 'left', color: 'var(--c-text-muted)' }}>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Location</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Type</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Assets</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Tagged</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Last audit</th>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Location tag</th>
                  </tr>
                </thead>
                <tbody>
                  {CHILD_ROOMS.map((c) => (
                    <tr key={c.code} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                      <td style={{ padding: '10px 16px' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <Link to={`/locations/${c.code}`} style={{ fontWeight: 600 }}>{c.name}</Link>
                          <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>{c.code}</span>
                        </div>
                      </td>
                      <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>{c.type}</td>
                      <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right' }}>{c.assets}</td>
                      <td style={{ padding: '10px 12px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <div style={{ width: 80, height: 8, borderRadius: 'var(--r-pill)', background: 'var(--c-row-divider)' }}>
                            <div style={{ height: 8, borderRadius: 'var(--r-pill)', width: c.pct, background: 'var(--m-locations)' }} />
                          </div>
                          <span className="tabular-nums" style={{ fontSize: 12 }}>{c.pct}</span>
                        </div>
                      </td>
                      <td style={{ padding: '10px 12px' }}>
                        <span style={{ padding: '3px 8px', borderRadius: 'var(--r-pill)', background: c.aBg, color: c.aFg, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>{c.audit}</span>
                      </td>
                      <td style={{ padding: '10px 16px', color: c.tagFg, fontSize: 12, fontWeight: 600 }}>{c.tag}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>

      {curModal && (
        <ModalWindow
          open={Boolean(modal)}
          onClose={() => setModal(null)}
          module="locations"
          width={580}
          title={curModal.title}
          subtitle={curModal.sub}
          footer={
            <>
              <button type="button" onClick={() => setModal(null)} style={{ height: 42, padding: '0 16px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)', font: '600 14px var(--font-body)', color: 'var(--c-text)' }}>
                Cancel
              </button>
              <button
                type="button"
                disabled={moveDisabled}
                onClick={handleConfirmModal}
                style={{ height: 42, padding: '0 18px', border: 0, borderRadius: 'var(--r-md)', background: 'var(--c-primary)', font: '600 14px var(--font-body)', color: '#FFFFFF' }}
              >
                {curModal.btn}
              </button>
            </>
          }
        >
          {curModal.form && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Type
                  <select defaultValue={curModal.type} style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}>
                    <option>{curModal.type}</option>
                    <option>Room</option>
                    <option>Store</option>
                    <option>Rack</option>
                    <option>Department</option>
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  <span>Code <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span></span>
                  <input type="text" defaultValue={curModal.code} className="mono" style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600, gridColumn: '1 / -1' }}>
                  <span>Name <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span></span>
                  <input type="text" defaultValue={curModal.name} placeholder="e.g. Room 315" style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Custodian
                  <input type="text" defaultValue={curModal.cust} placeholder="Employee or department" style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Audit frequency
                  <select defaultValue={curModal.freq} style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}>
                    <option>{curModal.freq}</option>
                    <option>Every 7 days</option>
                    <option>Every 14 days</option>
                  </select>
                </label>
              </div>
              <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Location tag</legend>
                <label style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '10px 12px', border: '2px solid #0D9488', borderRadius: 'var(--r-md)', background: '#F0FAF8', fontSize: 14 }}>
                  <input type="radio" name="ltag" defaultChecked />
                  {curModal.tag1}
                </label>
                <label style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '10px 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', fontSize: 14 }}>
                  <input type="radio" name="ltag" />
                  No location tag for now
                </label>
              </fieldset>
              {curModal.isEdit && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: 12, borderRadius: 'var(--r-md)', background: 'var(--c-subtle)', fontSize: 13 }}>
                  <span>Deactivate this location</span>
                  <span style={{ color: 'var(--c-text-faint)' }}>Not possible while 54,612 assets are inside</span>
                </div>
              )}
            </div>
          )}

          {modal === 'move' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div role="radiogroup" aria-label="New parent" style={{ border: '1px solid var(--c-border)', borderRadius: 'var(--r-lg)', padding: 6, display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 220, overflowY: 'auto' }}>
                {MOVE_TARGETS.map((t) => {
                  const sel = moveTarget === t.id;
                  return (
                    <label
                      key={t.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: `8px 10px 8px ${t.pad}px`,
                        borderRadius: 'var(--r-sm)',
                        background: sel ? 'var(--m-locations-tint)' : 'transparent',
                        fontSize: 14,
                        color: t.dis ? 'var(--c-text-disabled)' : sel ? 'var(--m-locations-text)' : 'var(--c-text)',
                      }}
                    >
                      <input type="radio" name="parent" checked={sel} disabled={t.dis} onChange={() => setMoveTarget(t.id)} />
                      {t.name}
                      <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--c-text-faint)' }}>{t.note}</span>
                    </label>
                  );
                })}
              </div>
              <div style={{ padding: 12, borderRadius: 'var(--r-md)', background: 'var(--c-subtle)', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
                <strong>What will change</strong>
                <span>Floor 3 and its 14 rooms move to Warehouse W1, with all 54,612 assets.</span>
                <span>New path: Dubai HQ › Warehouse W1 › Floor 3</span>
                <span>Codes, tags and history stay the same.</span>
              </div>
              <div style={{ padding: '10px 12px', borderRadius: 'var(--r-md)', background: 'var(--c-warning-bg)', color: 'var(--c-warning-fg)', fontSize: 13 }}>
                1 audit is in progress on this floor (IT Store, HH-07). The move waits until it&apos;s submitted.
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                <span>Type the location code <span className="mono">DXB-TA-F03</span> to confirm</span>
                <input
                  type="text"
                  autoComplete="off"
                  value={confirmCode}
                  onChange={(e) => setConfirmCode(e.target.value)}
                  className="mono"
                  style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }}
                />
              </label>
            </div>
          )}

          {modal === 'levels' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
                Names used across the web admin and the handheld. Changing a name doesn&apos;t move anything.
              </p>
              {LEVELS.map((l) => (
                <div key={l.n} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span style={{ width: 28, height: 28, borderRadius: 'var(--r-sm)', background: 'var(--m-locations-tint)', color: 'var(--m-locations-text)', fontSize: 13, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
                    {l.n}
                  </span>
                  <label htmlFor={`lvl-${l.n}`} className="sr-only">Level {l.n} name</label>
                  <input id={`lvl-${l.n}`} type="text" defaultValue={l.name} style={{ flex: 1, height: 38, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }} />
                  <span style={{ width: 120, fontSize: 12, color: 'var(--c-text-faint)', textAlign: 'right' }}>{l.count}</span>
                </div>
              ))}
              <button type="button" style={{ alignSelf: 'flex-start', height: 34, padding: '0 12px', border: '1px dashed #9FD8CF', borderRadius: 'var(--r-btn-sm)', background: 'var(--c-card)', font: '600 13px var(--font-body)', color: 'var(--m-locations-text)' }}>
                + Add level 6
              </button>
            </div>
          )}

          {modal === 'tag' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Reason
                <select style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}>
                  <option>Tag damaged or unreadable</option>
                  <option>Tag removed</option>
                  <option>Move to RFID + QR</option>
                </select>
              </label>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 13 }}>
                <div style={{ flex: '1 1 200px', padding: 12, borderRadius: 'var(--r-md)', background: '#FDF6F6' }}>
                  <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--c-danger-fg)' }}>Old tag (voided)</span>
                  <span className="mono">…LOC0 F003</span>
                </div>
                <div style={{ flex: '1 1 200px', padding: 12, borderRadius: 'var(--r-md)', background: '#F0FAF8' }}>
                  <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--m-locations-text)' }}>New tag</span>
                  <span className="mono">…LOC1 F003 · QR LOC:DXB-TA-F03</span>
                </div>
              </div>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
                After saving, download the new tag ZPL and fix it at the floor entrance. Until then, handhelds can start this audit from the list.
              </p>
            </div>
          )}
        </ModalWindow>
      )}
    </AppShell>
  );
}
