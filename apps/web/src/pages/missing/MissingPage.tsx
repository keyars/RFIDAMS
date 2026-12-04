import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { EmptyState } from '../../components/feedback/EmptyState';
import { useAuth } from '../../context/AuthContext';
import { useActivity } from '../../context/ActivityContext';
import { toSafeCsvRow } from '../../services/security';

type MissingTab = 'workbench' | 'watchlists' | 'recovered' | 'write-offs';
type AgeBucket = 'All' | '0–7 days' | '8–30 days' | '31–90 days' | 'Over 90 days';
type MissingModal = null | 'watch' | 'write';

const AGE_RANGES: Record<AgeBucket, [number, number, string]> = {
  All: [0, 99999, '1,284'],
  '0–7 days': [0, 7, '412'],
  '8–30 days': [8, 30, '386'],
  '31–90 days': [31, 90, '291'],
  'Over 90 days': [91, 99999, '195'],
};

const STATUS_STYLE: Record<string, [string, string]> = {
  Investigating: ['#FFF4E0', '#8A4B00'],
  'On watchlist': ['#E6F3FB', '#035C8F'],
  'Write-off requested': ['#FDECEC', '#A61B1B'],
  'Re-audit planned': ['#E7F6EC', '#126B34'],
};

interface MissingRow {
  code: string;
  name: string;
  cat: string;
  seen: string;
  where: string;
  days: number;
  value: string;
  status: string;
}

const MISSING_ROWS: MissingRow[] = [
  { code: 'AST-001902', name: 'Lenovo ThinkPad T14', cat: 'IT · Laptops', seen: '24 Nov 2026', where: 'Dubai HQ › Floor 2 · Finance', days: 9, value: 'AED 5,200', status: 'On watchlist' },
  { code: 'AST-001915', name: 'Lenovo ThinkPad T14', cat: 'IT · Laptops', seen: '24 Nov 2026', where: 'Dubai HQ › Floor 2 · Finance', days: 9, value: 'AED 5,200', status: 'Re-audit planned' },
  { code: 'AST-044120', name: 'Infusion pump', cat: 'Medical · Infusion pumps', seen: '18 Nov 2026', where: 'Al Ain › Clinic Room 3', days: 15, value: 'AED 38,000', status: 'Investigating' },
  { code: 'AST-090337', name: 'Torque wrench set', cat: 'Tools', seen: '30 Oct 2026', where: 'Sharjah DC › Rack Zone A', days: 34, value: 'AED 1,150', status: 'On watchlist' },
  { code: 'AST-007731', name: 'Canon imageRUNNER C3226', cat: 'IT · Printers', seen: '2 Oct 2026', where: 'Dubai HQ › Floor 2 · Print room', days: 62, value: 'AED 4,450', status: 'Write-off requested' },
  { code: 'AST-061004', name: 'Office chair', cat: 'Furniture · Office chairs', seen: '12 Sep 2026', where: 'Abu Dhabi › Admin Floor 1', days: 82, value: 'AED 640', status: 'Investigating' },
  { code: 'AST-012876', name: 'Portable generator 5kVA', cat: 'Machinery', seen: '20 Aug 2026', where: 'Jebel Ali Yard › Section 4', days: 105, value: 'AED 7,900', status: 'Write-off requested' },
  { code: 'AST-003318', name: 'iPad 10th gen', cat: 'IT · Tablets', seen: '2 Jul 2026', where: 'Fujairah Site › Workshop', days: 154, value: 'AED 1,900', status: 'Investigating' },
];

const WATCHLIST_HITS = [
  { what: 'AST-090337 Torque wrench set', where: 'Seen in Sharjah DC › Rack Zone B during tagging · HH-12', when: '6 min ago' },
  { what: 'AST-118440 Drill press', where: 'Seen in Sharjah DC › Workshop during an audit · HH-04', when: 'Today 08:12 · marked recovered' },
  { what: 'AST-002911 Projector', where: 'Seen in Dubai HQ › Floor 4 during a move · HH-03', when: 'Yesterday · marked recovered' },
];

const MISSING_BY_BRANCH = [
  { name: 'Dubai HQ', n: '412', v: 'AED 812K', pct: '100%' },
  { name: 'Sharjah DC', n: '118', v: 'AED 204K', pct: '29%' },
  { name: 'Abu Dhabi', n: '96', v: 'AED 311K', pct: '23%' },
  { name: 'Al Ain', n: '41', v: 'AED 498K', pct: '10%' },
  { name: 'Jebel Ali Yard', n: '27', v: 'AED 160K', pct: '7%' },
  { name: 'Fujairah Site', n: '9', v: 'AED 31K', pct: '2%' },
];

const WATCHLISTS = [
  { name: 'Floor 2 Finance laptops', rule: 'Fixed list · 2 assets', assets: '2', dev: '18', found: '0', status: 'Active', meta: 'Created today · watching until 2 Jan 2027' },
  { name: 'High-value missing (over AED 5,000)', rule: 'Filter · updates itself', assets: '187', dev: '18', found: '23', status: 'Active', meta: 'Created 3 Nov 2026 · until found' },
  { name: 'Sharjah DC tools', rule: 'Filter · Tools in Sharjah DC', assets: '64', dev: '4', found: '18', status: 'Active', meta: 'Created 14 Nov 2026 · 30 days' },
  { name: 'Medical equipment Q3', rule: 'Fixed list · 12 assets', assets: '12', dev: '2', found: '9', status: 'Expired', meta: 'Ended 30 Sep 2026' },
];

const HOW_STYLE: Record<string, [string, string]> = {
  Watchlist: ['#E6F3FB', '#035C8F'],
  Audit: ['#E7F6EC', '#126B34'],
  Find: ['#FDECEC', '#A61B1B'],
};

const RECOVERED_ROWS = [
  { code: 'AST-118440', name: 'Drill press', where: 'Sharjah DC › Workshop', how: 'Watchlist', days: '22 days', when: 'Today 08:12 · HH-04' },
  { code: 'AST-002911', name: 'Projector', where: 'Dubai HQ › Floor 4 · Meeting room', how: 'Watchlist', days: '41 days', when: 'Yesterday · HH-03' },
  { code: 'AST-000412', name: 'Dell Latitude 7450', where: 'Dubai HQ › Floor 3 · Room 309', how: 'Audit', days: '4 days', when: '6 Nov 2026 · HH-09' },
  { code: 'AST-077120', name: 'Pallet jack', where: 'Jebel Ali Yard › Section 2', how: 'Find', days: '11 days', when: '1 Dec 2026 · HH-15' },
];

const WO_STEP_STYLE = {
  ok: ['#E7F6EC', '#126B34'],
  wait: ['#FFF4E0', '#8A4B00'],
  no: ['#FDECEC', '#A61B1B'],
} as const;

const WO_STATUS_STYLE: Record<string, [string, string]> = {
  'Waiting for Finance': ['#FFF4E0', '#8A4B00'],
  Approved: ['#E7F6EC', '#126B34'],
  Rejected: ['#FDECEC', '#A61B1B'],
};

const WRITEOFFS = [
  {
    id: 'WO-0031',
    by: 'Branch Manager · Dubai HQ · 1 Dec',
    assets: '2 · AST-007731, AST-012876',
    value: 'AED 9,940',
    steps: [
      { t: 'Branch Manager ✓', s: 'ok' as const },
      { t: 'Finance…', s: 'wait' as const },
    ],
    status: 'Waiting for Finance',
  },
  {
    id: 'WO-0029',
    by: 'Branch Manager · Abu Dhabi · 20 Nov',
    assets: '14 office chairs',
    value: 'AED 4,410',
    steps: [
      { t: 'Branch Manager ✓', s: 'ok' as const },
      { t: 'Finance ✓', s: 'ok' as const },
    ],
    status: 'Approved',
  },
  {
    id: 'WO-0027',
    by: 'Store keeper · Al Ain · 12 Nov',
    assets: '1 · AST-044120 Infusion pump',
    value: 'AED 31,350',
    steps: [{ t: 'Branch Manager ✗', s: 'no' as const }],
    status: 'Rejected',
  },
];

export function MissingPage() {
  const { tab } = useParams<{ tab?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const { recordActivity } = useActivity();

  const viewState = searchParams.get('state');
  const modalParam = searchParams.get('modal');
  const activeTab: MissingTab = useMemo(() => {
    if (tab === 'watchlists' || tab === 'recovered' || tab === 'write-offs') return tab;
    return 'workbench';
  }, [tab]);

  const [ageFilter, setAgeFilter] = useState<AgeBucket>('All');
  const [selectedCodes, setSelectedCodes] = useState<string[]>(['AST-001902', 'AST-001915']);
  const [modal, setModal] = useState<MissingModal>(() =>
    modalParam === 'new-watchlist' ? 'watch' : modalParam === 'write-off' ? 'write' : null,
  );

  useEffect(() => {
    if (modalParam === 'new-watchlist') {
      setModal('watch');
    } else if (modalParam === 'write-off') {
      setModal('write');
    }
  }, [modalParam]);
  const [watchScope, setWatchScope] = useState<'selected' | 'filter'>('selected');
  const [writeOffReason, setWriteOffReason] = useState('Not found after repeated audits');
  const [writeOffNotes, setWriteOffNotes] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const canViewFinancial = hasPermission('view_financial');

  const filteredRows = useMemo(() => {
    const [min, max] = AGE_RANGES[ageFilter];
    return MISSING_ROWS.filter((r) => r.days >= min && r.days <= max);
  }, [ageFilter]);

  const toggleRow = (code: string) => {
    setSelectedCodes((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  };

  const allChecked = filteredRows.length > 0 && filteredRows.every((r) => selectedCodes.includes(r.code));

  const handleExport = () => {
    const rows = [
      toSafeCsvRow(['Asset', 'Name', 'Category', 'Last seen', 'Location', 'Days', 'Value', 'Status']),
      ...filteredRows.map((r) => toSafeCsvRow([r.code, r.name, r.cat, r.seen, r.where, r.days, r.value, r.status])),
    ];
    recordActivity({
      who: 'Company Admin',
      module: 'missing',
      summary: `Exported missing assets (${rows.length - 1} rows, formula-safe CSV)`,
      from: 'Web admin',
      relatedPath: '/missing/workbench',
      relatedLabel: 'Missing workbench',
    });
    setFeedback('Exported missing assets CSV (formula-injection protected).');
  };

  const handleModalSubmit = () => {
    if (modal === 'watch') {
      recordActivity({
        who: 'Company Admin',
        module: 'missing',
        summary: 'Created watchlist "Floor 2 Finance laptops" and pushed to 18 handhelds',
        from: 'Web admin',
        relatedPath: '/missing/watchlists',
        relatedLabel: 'Watchlists',
      });
      setFeedback('Watchlist created and pushed to all 18 handhelds.');
    } else if (modal === 'write') {
      recordActivity({
        who: 'Company Admin',
        module: 'missing',
        summary: `Requested write-off for ${selectedCodes.length || 2} assets (Branch Manager → Finance approval)`,
        from: 'Web admin',
        reason: `${writeOffReason}${writeOffNotes ? ` — ${writeOffNotes}` : ''}`,
        relatedPath: '/missing/write-offs',
        relatedLabel: 'Write-offs',
      });
      setFeedback('Write-off request sent to Branch Manager, then Finance (two-person approval required).');
    }
    setModal(null);
  };

  const tiles = [
    { label: 'Missing now', value: '1,284', sub: 'across 6 branches', color: '#A61B1B' },
    { label: 'Book value', value: canViewFinancial ? 'AED 2.1M' : 'Restricted', sub: 'finance view', color: '#0B1B3F' },
    { label: 'Missing over 90 days', value: '195', sub: 'ready for write-off review', color: '#8A4B00' },
    { label: 'Recovered this month', value: '64', sub: '41 through watchlists', color: '#126B34' },
  ];

  return (
    <AppShell activeModule="missing">
      <PageHeader
        module="missing"
        breadcrumbs={[{ label: 'RFID' }, { label: 'Missing' }]}
        title="Missing assets"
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
              onClick={() => setModal('watch')}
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
              + New watchlist
            </button>
          </div>
        }
      />

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Missing"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 4,
          borderBottom: '1px solid #E3E8F0',
        }}
      >
        {(
          [
            { key: 'workbench', name: 'Workbench', n: '1,284' },
            { key: 'watchlists', name: 'Watchlists', n: '4' },
            { key: 'recovered', name: 'Recovered', n: '64' },
            { key: 'write-offs', name: 'Write-offs', n: '3' },
          ] as const
        ).map((t) => {
          const on = activeTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => navigate(`/missing/${t.key}`)}
              style={{
                height: 40,
                padding: '0 14px',
                border: 0,
                borderBottom: `2px solid ${on ? '#DC2626' : 'transparent'}`,
                background: 'transparent',
                font: '600 14px Inter, sans-serif',
                color: on ? '#A61B1B' : '#4A5A78',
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
                  background: on ? '#FDEEEE' : '#EEF1F6',
                  color: on ? '#A61B1B' : '#4A5A78',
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
            background: '#FDEEEE',
            color: '#A61B1B',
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
            style={{ border: 0, background: 'transparent', color: '#A61B1B', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {viewState === 'error' ? (
        <ErrorBanner
          message="Could not load missing asset workbench. Retry to reconnect."
          onRetry={() => navigate(`/missing/${activeTab}`)}
        />
      ) : viewState === 'loading' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={3} />
          <TableSkeleton rows={6} columns={6} />
        </div>
      ) : (
        <>
          {/* WORKBENCH TAB */}
          {activeTab === 'workbench' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
                {tiles.map((t) => (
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
                      {t.value}
                    </span>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>{t.sub}</span>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
                <section
                  aria-label="Missing assets"
                  style={{
                    flex: '999 1 642px',
                    minWidth: 0,
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '12px 14px' }}>
                    {(Object.keys(AGE_RANGES) as AgeBucket[]).map((bucket) => {
                      const on = ageFilter === bucket;
                      return (
                        <button
                          key={bucket}
                          type="button"
                          aria-pressed={on}
                          onClick={() => setAgeFilter(bucket)}
                          style={{
                            height: 32,
                            padding: '0 12px',
                            border: on ? '2px solid #DC2626' : '1px solid #D5DCE8',
                            borderRadius: 999,
                            background: on ? '#FDEEEE' : '#FFFFFF',
                            font: '600 12px Inter, sans-serif',
                            color: on ? '#A61B1B' : '#33415C',
                            cursor: 'pointer',
                          }}
                        >
                          {bucket} · {AGE_RANGES[bucket][2]}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      style={{
                        height: 32,
                        padding: '0 12px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 9,
                        background: '#FFFFFF',
                        font: '500 12px Inter, sans-serif',
                        color: '#33415C',
                        marginLeft: 'auto',
                        cursor: 'pointer',
                      }}
                    >
                      All branches ▾
                    </button>
                  </div>

                  {selectedCodes.length > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 8,
                        padding: '10px 14px',
                        background: '#0B1B3F',
                        color: '#FFFFFF',
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>
                        {selectedCodes.length} selected
                      </span>
                      <button
                        type="button"
                        onClick={() => setModal('watch')}
                        style={{
                          height: 32,
                          padding: '0 12px',
                          border: '1px solid rgba(255,255,255,0.3)',
                          borderRadius: 8,
                          background: '#1F5EFF',
                          font: '600 12px Inter, sans-serif',
                          color: '#FFFFFF',
                          cursor: 'pointer',
                        }}
                      >
                        Add to watchlist
                      </button>
                      <button
                        type="button"
                        onClick={() => setFeedback('Scheduled re-audit task for selected locations on handhelds.')}
                        style={{
                          height: 32,
                          padding: '0 12px',
                          border: '1px solid rgba(255,255,255,0.3)',
                          borderRadius: 8,
                          background: 'transparent',
                          font: '600 12px Inter, sans-serif',
                          color: '#FFFFFF',
                          cursor: 'pointer',
                        }}
                      >
                        Re-audit location
                      </button>
                      <button
                        type="button"
                        onClick={() => setModal('write')}
                        style={{
                          height: 32,
                          padding: '0 12px',
                          border: '1px solid rgba(255,255,255,0.3)',
                          borderRadius: 8,
                          background: 'transparent',
                          font: '600 12px Inter, sans-serif',
                          color: '#FCA5A5',
                          cursor: 'pointer',
                        }}
                      >
                        Request write-off
                      </button>
                    </div>
                  )}

                  {filteredRows.length === 0 ? (
                    <div style={{ padding: 24 }}>
                      <EmptyState
                        module="missing"
                        message="No missing assets in this age bucket."
                        action={
                          <button
                            type="button"
                            onClick={() => setAgeFilter('All')}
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
                            Show all
                          </button>
                        }
                      />
                    </div>
                  ) : (
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', minWidth: 760, borderCollapse: 'collapse', fontSize: 13 }}>
                        <thead>
                          <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                            <th style={{ padding: '10px 14px', width: 30 }}>
                              <input
                                type="checkbox"
                                aria-label="Select all"
                                checked={allChecked}
                                onChange={() =>
                                  setSelectedCodes(allChecked ? [] : filteredRows.map((r) => r.code))
                                }
                              />
                            </th>
                            <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Asset</th>
                            <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Last seen</th>
                            <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Days</th>
                            {canViewFinancial && (
                              <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Value</th>
                            )}
                            <th style={{ padding: '10px 14px', fontSize: 12, fontWeight: 600 }}>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredRows.map((r) => {
                            const sel = selectedCodes.includes(r.code);
                            const [sBg, sFg] = STATUS_STYLE[r.status] ?? ['#EEF1F6', '#3B4A63'];
                            const dFg = r.days > 90 ? '#A61B1B' : r.days > 30 ? '#8A4B00' : '#0B1B3F';
                            return (
                              <tr
                                key={r.code}
                                style={{ borderTop: '1px solid #EEF1F6', background: sel ? '#F8FBFE' : '#FFFFFF' }}
                              >
                                <td style={{ padding: '10px 14px' }}>
                                  <input
                                    type="checkbox"
                                    checked={sel}
                                    onChange={() => toggleRow(r.code)}
                                    aria-label={`Select ${r.code}`}
                                  />
                                </td>
                                <td style={{ padding: '10px 12px' }}>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                    <Link
                                      to={`/assets/${r.code}`}
                                      style={{ fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}
                                    >
                                      {r.code}
                                    </Link>
                                    <span>{r.name}</span>
                                    <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.cat}</span>
                                  </div>
                                </td>
                                <td style={{ padding: '10px 12px', color: '#33415C' }}>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                    <span>{r.seen}</span>
                                    <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.where}</span>
                                  </div>
                                </td>
                                <td
                                  style={{
                                    padding: '10px 12px',
                                    textAlign: 'right',
                                    fontWeight: 700,
                                    color: dFg,
                                    fontVariantNumeric: 'tabular-nums',
                                  }}
                                >
                                  {r.days}
                                </td>
                                {canViewFinancial && (
                                  <td style={{ padding: '10px 12px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                    {r.value}
                                  </td>
                                )}
                                <td style={{ padding: '10px 14px' }}>
                                  <span
                                    style={{
                                      padding: '3px 8px',
                                      borderRadius: 999,
                                      background: sBg,
                                      color: sFg,
                                      fontSize: 12,
                                      fontWeight: 600,
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {r.status}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div style={{ padding: '12px 14px', borderTop: '1px solid #EEF1F6', fontSize: 13, color: '#4A5A78' }}>
                    Showing {filteredRows.length} of {AGE_RANGES[ageFilter][2]} · assets are marked Recovered automatically when any handheld reads them
                  </div>
                </section>

                <aside style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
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
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                        Watchlist hits
                      </h2>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#126B34' }}>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#16A34A' }} />
                        Live
                      </span>
                    </div>
                    {WATCHLIST_HITS.map((h) => (
                      <div
                        key={h.what}
                        style={{
                          padding: 10,
                          borderRadius: 10,
                          background: '#EAF7EF',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3,
                        }}
                      >
                        <span style={{ fontSize: 13, fontWeight: 600 }}>{h.what}</span>
                        <span style={{ fontSize: 12, color: '#33415C' }}>{h.where}</span>
                        <span style={{ fontSize: 12, color: '#6B7A95' }}>{h.when}</span>
                      </div>
                    ))}
                  </section>

                  <section
                    style={{
                      background: '#FFFFFF',
                      border: '1px solid #E3E8F0',
                      borderRadius: 14,
                      padding: 16,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 12,
                    }}
                  >
                    <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                      Missing by branch
                    </h2>
                    {MISSING_BY_BRANCH.map((b) => (
                      <div key={b.name} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                          <span style={{ color: '#4A5A78' }}>{b.name}</span>
                          <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                            {canViewFinancial ? `${b.n} · ${b.v}` : b.n}
                          </span>
                        </div>
                        <div style={{ height: 8, borderRadius: 999, background: '#F3F5F9' }}>
                          <div style={{ height: 8, borderRadius: 999, width: b.pct, background: '#DC2626' }} />
                        </div>
                      </div>
                    ))}
                  </section>
                </aside>
              </div>
            </div>
          )}

          {/* WATCHLISTS TAB */}
          {activeTab === 'watchlists' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 14 }}>
              {WATCHLISTS.map((l) => {
                const active = l.status === 'Active';
                return (
                  <section
                    key={l.name}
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
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                        {l.name}
                      </h2>
                      <span
                        style={{
                          padding: '3px 8px',
                          borderRadius: 999,
                          background: active ? '#E7F6EC' : '#EEF1F6',
                          color: active ? '#126B34' : '#3B4A63',
                          fontSize: 12,
                          fontWeight: 600,
                        }}
                      >
                        {l.status}
                      </span>
                    </div>
                    <span style={{ fontSize: 13, color: '#4A5A78' }}>{l.rule}</span>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                      <div style={{ padding: 10, borderRadius: 10, background: '#F7F9FC' }}>
                        <span style={{ display: 'block', fontSize: 11, color: '#6B7A95' }}>Assets</span>
                        <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 18, fontWeight: 800 }}>
                          {l.assets}
                        </span>
                      </div>
                      <div style={{ padding: 10, borderRadius: 10, background: '#F7F9FC' }}>
                        <span style={{ display: 'block', fontSize: 11, color: '#6B7A95' }}>Handhelds</span>
                        <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 18, fontWeight: 800 }}>
                          {l.dev}
                        </span>
                      </div>
                      <div style={{ padding: 10, borderRadius: 10, background: '#EAF7EF' }}>
                        <span style={{ display: 'block', fontSize: 11, color: '#126B34' }}>Found</span>
                        <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 18, fontWeight: 800 }}>
                          {l.found}
                        </span>
                      </div>
                    </div>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>{l.meta}</span>
                  </section>
                );
              })}
            </div>
          )}

          {/* RECOVERED TAB */}
          {activeTab === 'recovered' && (
            <section
              aria-label="Recovered assets"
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
                      <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Asset</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Found at</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>How</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Was missing</th>
                      <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {RECOVERED_ROWS.map((r) => {
                      const [hBg, hFg] = HOW_STYLE[r.how] ?? ['#EEF1F6', '#3B4A63'];
                      return (
                        <tr key={r.code} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '10px 16px' }}>
                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                              <Link
                                to={`/assets/${r.code}`}
                                style={{ fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}
                              >
                                {r.code}
                              </Link>
                              <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.name}</span>
                            </div>
                          </td>
                          <td style={{ padding: '10px 12px', color: '#33415C' }}>{r.where}</td>
                          <td style={{ padding: '10px 12px' }}>
                            <span
                              style={{
                                padding: '3px 8px',
                                borderRadius: 999,
                                background: hBg,
                                color: hFg,
                                fontSize: 12,
                                fontWeight: 600,
                              }}
                            >
                              {r.how}
                            </span>
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'right' }}>{r.days}</td>
                          <td style={{ padding: '10px 16px', color: '#33415C' }}>{r.when}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* WRITE-OFFS TAB */}
          {activeTab === 'write-offs' && (
            <section
              aria-label="Write-off requests"
              style={{
                background: '#FFFFFF',
                border: '1px solid #E3E8F0',
                borderRadius: 14,
                overflow: 'hidden',
              }}
            >
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', minWidth: 820, borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                      <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Request</th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Assets</th>
                      {canViewFinancial && (
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Book value</th>
                      )}
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Approvals</th>
                      <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {WRITEOFFS.map((w) => {
                      const [sBg, sFg] = WO_STATUS_STYLE[w.status] ?? ['#EEF1F6', '#3B4A63'];
                      return (
                        <tr key={w.id} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '12px 16px' }}>
                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                              <span style={{ fontWeight: 700 }}>{w.id}</span>
                              <span style={{ fontSize: 12, color: '#6B7A95' }}>{w.by}</span>
                            </div>
                          </td>
                          <td style={{ padding: 12, color: '#33415C' }}>{w.assets}</td>
                          {canViewFinancial && (
                            <td style={{ padding: 12, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                              {w.value}
                            </td>
                          )}
                          <td style={{ padding: 12 }}>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              {w.steps.map((s) => {
                                const [bg, fg] = WO_STEP_STYLE[s.s];
                                return (
                                  <span
                                    key={s.t}
                                    style={{
                                      padding: '3px 8px',
                                      borderRadius: 999,
                                      background: bg,
                                      color: fg,
                                      fontSize: 11,
                                      fontWeight: 600,
                                    }}
                                  >
                                    {s.t}
                                  </span>
                                );
                              })}
                            </div>
                          </td>
                          <td style={{ padding: '12px 16px' }}>
                            <span
                              style={{
                                padding: '3px 8px',
                                borderRadius: 999,
                                background: sBg,
                                color: sFg,
                                fontSize: 12,
                                fontWeight: 600,
                              }}
                            >
                              {w.status}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {/* Modals: New watchlist & Request write-off */}
      <ModalWindow
        open={modal !== null}
        onClose={() => {
          setModal(null);
          if (searchParams.has('modal')) {
            const next = new URLSearchParams(searchParams);
            next.delete('modal');
            setSearchParams(next, { replace: true });
          }
        }}
        module="missing"
        title={modal === 'watch' ? 'New watchlist' : 'Request write-off'}
        subtitle={modal === 'watch' ? 'Every handheld scan checks the list' : '2 missing assets'}
        width={580}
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
                background: modal === 'write' ? '#DC2626' : '#1F5EFF',
                font: '600 14px Inter, sans-serif',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              {modal === 'watch' ? 'Create and push to handhelds' : 'Send for approval'}
            </button>
          </>
        }
      >
        {modal === 'watch' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Name
              <input
                type="text"
                defaultValue="Floor 2 Finance laptops"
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
            <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Which assets</legend>
              <label
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'center',
                  padding: '10px 12px',
                  border: watchScope === 'selected' ? '2px solid #DC2626' : '1px solid #D5DCE8',
                  borderRadius: 10,
                  background: watchScope === 'selected' ? '#FDF6F6' : '#FFFFFF',
                  fontSize: 14,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="radio"
                  name="wa"
                  checked={watchScope === 'selected'}
                  onChange={() => setWatchScope('selected')}
                />
                The 2 selected assets
              </label>
              <label
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'center',
                  padding: '10px 12px',
                  border: watchScope === 'filter' ? '2px solid #DC2626' : '1px solid #D5DCE8',
                  borderRadius: 10,
                  background: watchScope === 'filter' ? '#FDF6F6' : '#FFFFFF',
                  fontSize: 14,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="radio"
                  name="wa"
                  checked={watchScope === 'filter'}
                  onChange={() => setWatchScope('filter')}
                />
                Every missing asset matching a filter (updates itself)
              </label>
            </fieldset>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Push to handhelds in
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
                  <option>All branches (18 handhelds)</option>
                  <option>Dubai HQ only</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Stop watching after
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
                  <option>30 days</option>
                  <option>90 days</option>
                  <option>Until found</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600, gridColumn: '1 / -1' }}>
                Alert when found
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
                  <option>Me and the location&apos;s Branch Manager (in-app + email)</option>
                </select>
              </label>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#EAF7EF', color: '#126B34', fontSize: 13 }}>
              Any scan on any handheld (audit, tagging, move, find) checks this list. The person scanning sees a quiet &quot;watchlist item found&quot; note.
            </div>
          </div>
        )}

        {modal === 'write' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 12, borderRadius: 10, background: '#F7F9FC', fontSize: 13 }}>
              <span><strong>AST-001902</strong> Lenovo ThinkPad T14 · missing 9 days</span>
              <span><strong>AST-001915</strong> Lenovo ThinkPad T14 · missing 9 days</span>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#FFF4E0', color: '#8A4B00', fontSize: 13 }}>
              Both have been missing for only 9 days and a re-audit is planned. Policy suggests waiting until 30 days, but you can still request it.
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              <span>
                Reason <span style={{ fontWeight: 400, color: '#A61B1B' }}>Required</span>
              </span>
              <select
                value={writeOffReason}
                onChange={(e) => setWriteOffReason(e.target.value)}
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
                <option>Not found after repeated audits</option>
                <option>Stolen (police report attached)</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Evidence and notes
              <textarea
                rows={2}
                value={writeOffNotes}
                onChange={(e) => setWriteOffNotes(e.target.value)}
                placeholder="Audits checked, people asked, CCTV reviewed…"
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
            <div style={{ display: 'flex', justifyContent: 'space-between', padding: 12, borderRadius: 10, background: '#FDEEEE', fontSize: 13 }}>
              <span>Book value to write off</span>
              <strong>AED 8,320.00</strong>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13 }}>
              <span style={{ padding: '6px 10px', borderRadius: 999, background: '#EEF3FF', color: '#1747C7', fontWeight: 600 }}>
                You
              </span>
              <span style={{ color: '#8E9BB8' }}>→</span>
              <span style={{ padding: '6px 10px', borderRadius: 999, background: '#EEF1F6', color: '#3B4A63', fontWeight: 600 }}>
                Branch Manager
              </span>
              <span style={{ color: '#8E9BB8' }}>→</span>
              <span style={{ padding: '6px 10px', borderRadius: 999, background: '#EEF1F6', color: '#3B4A63', fontWeight: 600 }}>
                Finance
              </span>
            </div>
          </div>
        )}
      </ModalWindow>
    </AppShell>
  );
}
