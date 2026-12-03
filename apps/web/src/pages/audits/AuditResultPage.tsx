import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { useAuth } from '../../context/AuthContext';
import { useActivity } from '../../context/ActivityContext';
import { toSafeCsvRow } from '../../services/security';

type ResultTab = 'missing' | 'misplaced' | 'unknown' | 'found';

const SUMMARY_COUNTS = [
  { label: 'Expected', value: '1,191', sub: 'on the device', tint: '#F7F9FC', text: '#4A5A78' },
  { label: 'Found', value: '1,188', sub: '6 by barcode/QR', tint: '#EAF7EF', text: '#126B34' },
  { label: 'Missing', value: '3', sub: 'AED 14,850', tint: '#FDEEEE', text: '#A61B1B' },
  { label: 'Misplaced', value: '9', sub: '7 moved here on site', tint: '#FFF4E0', text: '#8A4B00' },
  { label: 'Unknown tags', value: '4', sub: 'not in the register', tint: '#F5E8FB', text: '#7E1690' },
];

interface MissingItem {
  code: string;
  name: string;
  seen: string;
  where: string;
  who: string;
  value: string;
  decision: string;
}

const INITIAL_MISSING: MissingItem[] = [
  { code: 'AST-001902', name: 'Lenovo ThinkPad T14', seen: '24 Nov 2026', where: 'Floor 2 · Finance (last audit)', who: 'Finance · EMP-2311', value: 'AED 5,200', decision: 'Re-audit' },
  { code: 'AST-001915', name: 'Lenovo ThinkPad T14', seen: '24 Nov 2026', where: 'Floor 2 · Finance (last audit)', who: 'Finance · EMP-2318', value: 'AED 5,200', decision: 'Re-audit' },
  { code: 'AST-007731', name: 'Canon imageRUNNER C3226', seen: '2 Oct 2026', where: 'Floor 2 · Print room', who: 'Facilities', value: 'AED 4,450', decision: 'Mark missing' },
];

const MISPLACED_ITEMS = [
  { code: 'AST-000418', name: 'Dell Latitude 7450', home: 'Floor 3 · Room 309', seenAt: 'Floor 2 · Finance', action: 'Moved here on site' },
  { code: 'AST-003211', name: 'Dell P2423 monitor', home: 'Floor 2 · Meeting Room B', seenAt: 'Floor 2 · Finance', action: 'Moved here on site' },
  { code: 'AST-006120', name: 'Poly Studio P15', home: 'Floor 1 · Reception', seenAt: 'Floor 2 · Finance', action: 'Needs transfer review' },
];

const UNKNOWN_TAGS = [
  { epc: 'E28011606000020799100041', rssi: '−52 dBm', reads: '14', note: 'Likely supplier shipping pallet tag' },
  { epc: 'E28011606000020799100088', rssi: '−61 dBm', reads: '6', note: 'Not bound to any asset in register' },
  { epc: 'E28068940000400012440102', rssi: '−64 dBm', reads: '4', note: 'Old voided tag from PB-1988' },
  { epc: 'E28068940000400012440119', rssi: '−71 dBm', reads: '2', note: 'Unregistered third-party UHF tag' },
];

const FOUND_SAMPLE = [
  { code: 'AST-000427', name: 'Dell Latitude 5440', method: 'UHF RFID', time: 'Today 08:44', rssi: '−44 dBm' },
  { code: 'AST-000436', name: 'Dell Latitude 7450', method: 'UHF RFID', time: 'Today 08:45', rssi: '−47 dBm' },
  { code: 'AST-000442', name: 'Dell Latitude 5440', method: 'Barcode / QR', time: 'Today 08:52', rssi: '—' },
  { code: 'AST-000447', name: 'HP ProBook 450', method: 'UHF RFID', time: 'Today 08:53', rssi: '−49 dBm' },
];

const SESSION_FACTS = [
  { k: 'Counted by', v: 'Auditor team A' },
  { k: 'Handheld', v: 'HH-09 · Chainway' },
  { k: 'Started', v: 'Today 08:42' },
  { k: 'Submitted', v: 'Today 09:21 · 39 min' },
  { k: 'Tag reads', v: '48,312 (1,201 unique)' },
  { k: 'Signature', v: 'Captured on device' },
];

export function AuditResultPage() {
  const { id } = useParams<{ id?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, hasPermission } = useAuth();
  const { recordActivity } = useActivity();

  const viewState = searchParams.get('state');
  const [activeTab, setActiveTab] = useState<ResultTab>('missing');
  const [missingRows, setMissingRows] = useState<MissingItem[]>(INITIAL_MISSING);
  const [comment, setComment] = useState('');
  const [statusLabel, setStatusLabel] = useState<'Waiting for approval' | 'Approved' | 'Rejected'>('Waiting for approval');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const canViewFinancial = hasPermission('view_financial');
  const isCounterSelf = user?.name === 'Auditor team A';

  const ringCirc = 2 * Math.PI * 56;
  const ringDash = `${(ringCirc * 0.997).toFixed(1)} ${ringCirc.toFixed(1)}`;

  const setAllDecision = (decision: string) => {
    setMissingRows((prev) => prev.map((r) => ({ ...r, decision })));
    setFeedback(`Set decision "${decision}" for all ${missingRows.length} missing assets.`);
  };

  const handleExport = () => {
    const rows = [
      toSafeCsvRow(['Asset', 'Name', 'Last seen', 'Location', 'Custodian', 'Value', 'Decision']),
      ...missingRows.map((m) => toSafeCsvRow([m.code, m.name, m.seen, m.where, m.who, m.value, m.decision])),
    ];
    recordActivity({
      who: user?.name ?? 'User',
      module: 'audits',
      summary: `Exported audit result ${id ?? 'AUD-2041'} (${rows.length - 1} missing rows, formula-safe CSV)`,
      from: 'Web admin',
      relatedPath: `/audits/sessions/${id ?? 'AUD-2041'}`,
      relatedLabel: 'Floor 2 · Finance',
    });
    setFeedback('Exported audit result CSV (formula-injection protected).');
  };

  const handleApprove = () => {
    if (isCounterSelf) {
      setErrorMsg("You can't approve an audit you counted yourself.");
      return;
    }
    setErrorMsg(null);
    setStatusLabel('Approved');
    recordActivity({
      who: user?.name ?? 'User',
      module: 'audits',
      summary: `Approved audit result Floor 2 · Finance (${id ?? 'AUD-2041'})`,
      from: 'Web admin',
      reason: comment || undefined,
      relatedPath: `/audits/sessions/${id ?? 'AUD-2041'}`,
      relatedLabel: 'Floor 2 · Finance',
    });
    setFeedback('Audit result approved and decisions applied.');
  };

  const handleReject = () => {
    if (!comment.trim()) {
      setErrorMsg('A comment is required when rejecting an audit result.');
      return;
    }
    setErrorMsg(null);
    setStatusLabel('Rejected');
    recordActivity({
      who: user?.name ?? 'User',
      module: 'audits',
      summary: `Rejected audit result Floor 2 · Finance (${id ?? 'AUD-2041'})`,
      from: 'Web admin',
      reason: comment.trim(),
      relatedPath: `/audits/sessions/${id ?? 'AUD-2041'}`,
      relatedLabel: 'Floor 2 · Finance',
    });
    setFeedback('Audit result rejected and returned to Auditor team A for re-check.');
  };

  const statusPillStyle =
    statusLabel === 'Approved'
      ? { background: '#E7F6EC', color: '#126B34' }
      : statusLabel === 'Rejected'
      ? { background: '#FDECEC', color: '#A61B1B' }
      : { background: '#FFF4E0', color: '#8A4B00' };

  return (
    <AppShell activeModule="audits">
      <PageHeader
        module="audits"
        breadcrumbs={[{ label: 'Audits', to: '/audits/review' }, { label: 'To review' }]}
        title="Floor 2 · Finance"
        badge={
          <span
            style={{
              fontSize: 14,
              fontWeight: 600,
              padding: '3px 8px',
              borderRadius: 999,
              verticalAlign: 'middle',
              ...statusPillStyle,
            }}
          >
            {statusLabel}
          </span>
        }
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
              Export result
            </button>
            <button
              type="button"
              onClick={() => {
                recordActivity({
                  who: user?.name ?? 'User',
                  module: 'audits',
                  summary: 'Scheduled follow-up re-audit for Floor 2 · Finance (tomorrow)',
                  from: 'Web admin',
                  relatedPath: '/audits/today',
                  relatedLabel: 'Floor 2 · Finance',
                });
                setFeedback('Scheduled a follow-up re-audit for Floor 2 · Finance on handhelds.');
              }}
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
              Schedule re-audit
            </button>
          </div>
        }
      />

      {errorMsg && <ErrorBanner message={errorMsg} />}
      {feedback && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: '#EAF7EF',
            color: '#126B34',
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
            style={{ border: 0, background: 'transparent', color: '#126B34', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {viewState === 'error' ? (
        <ErrorBanner
          message="Could not load this audit session. Retry to reload counts and exceptions."
          onRetry={() => navigate(`/audits/sessions/${id ?? 'AUD-2041'}`)}
        />
      ) : viewState === 'loading' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={3} />
          <TableSkeleton rows={5} columns={5} />
        </div>
      ) : (
        <>
          {/* Summary ring + 5 tiles */}
          <section
            style={{
              background: '#FFFFFF',
              border: '1px solid #E3E8F0',
              borderRadius: 14,
              padding: 18,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 24,
            }}
          >
            <svg width="128" height="128" viewBox="0 0 140 140" role="img" aria-label="99.7 percent of expected assets found">
              <g transform="rotate(-90 70 70)">
                <circle cx="70" cy="70" r="56" fill="none" stroke="#EEF1F6" strokeWidth="14" />
                <circle
                  cx="70"
                  cy="70"
                  r="56"
                  fill="none"
                  stroke="#16A34A"
                  strokeWidth="14"
                  strokeLinecap="round"
                  strokeDasharray={ringDash}
                />
              </g>
              <text
                x="70"
                y="68"
                textAnchor="middle"
                style={{ font: "800 24px 'Plus Jakarta Sans', sans-serif", fill: '#0B1B3F' }}
              >
                99.7%
              </text>
              <text
                x="70"
                y="88"
                textAnchor="middle"
                style={{ font: '500 11px Inter, sans-serif', fill: '#4A5A78' }}
              >
                found
              </text>
            </svg>

            <div style={{ flex: '1 1 520px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 12 }}>
              {SUMMARY_COUNTS.map((c) => (
                <div
                  key={c.label}
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    background: c.tint,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  <span style={{ fontSize: 12, fontWeight: 600, color: c.text }}>{c.label}</span>
                  <span
                    style={{
                      fontFamily: "'Plus Jakarta Sans', sans-serif",
                      fontSize: 24,
                      fontWeight: 800,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {c.value}
                  </span>
                  <span style={{ fontSize: 12, color: '#4A5A78' }}>
                    {c.label === 'Missing' && !canViewFinancial ? '3 assets' : c.sub}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {/* Main 2-column area */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
            <section
              aria-label="Exceptions"
              style={{
                flex: '999 1 622px',
                minWidth: 0,
                background: '#FFFFFF',
                border: '1px solid #E3E8F0',
                borderRadius: 14,
                overflow: 'hidden',
              }}
            >
              <div
                role="tablist"
                aria-label="Result lists"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 4,
                  padding: '0 12px',
                  borderBottom: '1px solid #EEF1F6',
                }}
              >
                {(
                  [
                    { key: 'missing', label: 'Missing 3', color: '#A61B1B', line: '#DC2626' },
                    { key: 'misplaced', label: 'Misplaced 9', color: '#8A4B00', line: '#CA8A04' },
                    { key: 'unknown', label: 'Unknown tags 4', color: '#7E1690', line: '#A21CAF' },
                    { key: 'found', label: 'Found 1,188', color: '#126B34', line: '#16A34A' },
                  ] as const
                ).map((t) => {
                  const on = activeTab === t.key;
                  return (
                    <button
                      key={t.key}
                      type="button"
                      role="tab"
                      aria-selected={on}
                      onClick={() => setActiveTab(t.key)}
                      style={{
                        height: 44,
                        padding: '0 12px',
                        border: 0,
                        borderBottom: `2px solid ${on ? t.line : 'transparent'}`,
                        background: 'transparent',
                        font: '600 14px Inter, sans-serif',
                        color: on ? t.color : '#4A5A78',
                        cursor: 'pointer',
                      }}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {activeTab === 'missing' && (
                <>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '10px 14px', background: '#FDF6F6' }}>
                    <span style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>Action for all 3</span>
                    <button
                      type="button"
                      onClick={() => setAllDecision('Mark missing')}
                      style={{
                        height: 32,
                        padding: '0 10px',
                        border: '1px solid #F3C1C1',
                        borderRadius: 8,
                        background: '#FFFFFF',
                        font: '600 12px Inter, sans-serif',
                        color: '#A61B1B',
                        cursor: 'pointer',
                      }}
                    >
                      Mark missing
                    </button>
                    <button
                      type="button"
                      onClick={() => setAllDecision('Re-audit')}
                      style={{
                        height: 32,
                        padding: '0 10px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 8,
                        background: '#FFFFFF',
                        font: '600 12px Inter, sans-serif',
                        color: '#0B1B3F',
                        cursor: 'pointer',
                      }}
                    >
                      Re-audit
                    </button>
                    <button
                      type="button"
                      onClick={() => setFeedback('Added all 3 missing assets to an active handheld watchlist.')}
                      style={{
                        height: 32,
                        padding: '0 10px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 8,
                        background: '#FFFFFF',
                        font: '600 12px Inter, sans-serif',
                        color: '#0B1B3F',
                        cursor: 'pointer',
                      }}
                    >
                      Add to watchlist
                    </button>
                  </div>

                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', minWidth: 680, borderCollapse: 'collapse', fontSize: 13 }}>
                      <thead>
                        <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                          <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Asset</th>
                          <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Last seen</th>
                          <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Custodian</th>
                          {canViewFinancial && (
                            <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Value</th>
                          )}
                          <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Decision</th>
                        </tr>
                      </thead>
                      <tbody>
                        {missingRows.map((m) => (
                          <tr key={m.code} style={{ borderTop: '1px solid #EEF1F6' }}>
                            <td style={{ padding: '12px 16px' }}>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                <Link
                                  to={`/assets/${m.code}`}
                                  style={{ fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}
                                >
                                  {m.code}
                                </Link>
                                <span>{m.name}</span>
                              </div>
                            </td>
                            <td style={{ padding: '12px 12px', color: '#33415C' }}>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                <span>{m.seen}</span>
                                <span style={{ fontSize: 12, color: '#6B7A95' }}>{m.where}</span>
                              </div>
                            </td>
                            <td style={{ padding: '12px 12px', color: '#33415C' }}>{m.who}</td>
                            {canViewFinancial && (
                              <td style={{ padding: '12px 12px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                {m.value}
                              </td>
                            )}
                            <td style={{ padding: '12px 16px' }}>
                              <label
                                htmlFor={`dec-${m.code}`}
                                style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden' }}
                              >
                                Decision for {m.code}
                              </label>
                              <select
                                id={`dec-${m.code}`}
                                value={m.decision}
                                onChange={(e) =>
                                  setMissingRows((prev) =>
                                    prev.map((row) =>
                                      row.code === m.code ? { ...row, decision: e.target.value } : row
                                    )
                                  )
                                }
                                style={{
                                  height: 34,
                                  padding: '0 8px',
                                  border: '1px solid #D5DCE8',
                                  borderRadius: 8,
                                  font: '500 13px Inter, sans-serif',
                                  color: '#0B1B3F',
                                  background: '#FFFFFF',
                                }}
                              >
                                <option>Re-audit</option>
                                <option>Mark missing</option>
                                <option>Request write-off</option>
                              </select>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {activeTab === 'misplaced' && (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Asset</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Expected location</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Found at</th>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {MISPLACED_ITEMS.map((item) => (
                        <tr key={item.code} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '12px 16px' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <Link to={`/assets/${item.code}`} style={{ fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}>
                                {item.code}
                              </Link>
                              <span>{item.name}</span>
                            </div>
                          </td>
                          <td style={{ padding: 12, color: '#33415C' }}>{item.home}</td>
                          <td style={{ padding: 12, color: '#33415C' }}>{item.seenAt}</td>
                          <td style={{ padding: '12px 16px' }}>
                            <span style={{ padding: '3px 8px', borderRadius: 999, background: '#FFF4E0', color: '#8A4B00', fontSize: 12, fontWeight: 600 }}>
                              {item.action}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {activeTab === 'unknown' && (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>EPC</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Signal</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Reads</th>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {UNKNOWN_TAGS.map((u) => (
                        <tr key={u.epc} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '12px 16px', fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>{u.epc}</td>
                          <td style={{ padding: 12, color: '#33415C' }}>{u.rssi}</td>
                          <td style={{ padding: 12, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{u.reads}</td>
                          <td style={{ padding: '12px 16px', color: '#33415C' }}>{u.note}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {activeTab === 'found' && (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Asset</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Method</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Read at</th>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Signal</th>
                      </tr>
                    </thead>
                    <tbody>
                      {FOUND_SAMPLE.map((f) => (
                        <tr key={f.code} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '12px 16px' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <Link to={`/assets/${f.code}`} style={{ fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}>
                                {f.code}
                              </Link>
                              <span>{f.name}</span>
                            </div>
                          </td>
                          <td style={{ padding: 12 }}>
                            <span style={{ padding: '3px 8px', borderRadius: 999, background: '#EAF7EF', color: '#126B34', fontSize: 12, fontWeight: 600 }}>
                              {f.method}
                            </span>
                          </td>
                          <td style={{ padding: 12, color: '#33415C' }}>{f.time}</td>
                          <td style={{ padding: '12px 16px', color: '#33415C' }}>{f.rssi}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div
                style={{
                  padding: '12px 16px',
                  borderTop: '1px solid #EEF1F6',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 16,
                  fontSize: 12,
                  color: '#4A5A78',
                }}
              >
                <span>
                  Compared with last audit (24 Nov):{' '}
                  <strong style={{ color: '#A61B1B' }}>2 newly missing</strong> ·{' '}
                  <strong style={{ color: '#126B34' }}>1 recovered</strong>
                </span>
              </div>
            </section>

            {/* Right aside: Review and approve + Session */}
            <aside style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <section
                aria-label="Approval"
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
                  Review and approve
                </h2>
                <div style={{ padding: 12, borderRadius: 10, background: '#F7F9FC', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: '#6B7A95' }}>Note from the counter</span>
                  <span style={{ fontSize: 13 }}>
                    Cabinet 4 was locked; two laptops may be inside. Requested a re-check tomorrow.
                  </span>
                </div>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600 }}>
                  Your comment
                  <textarea
                    rows={3}
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    placeholder="Required if you reject"
                    style={{
                      padding: 10,
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      font: '400 13px Inter, sans-serif',
                      color: '#0B1B3F',
                      resize: 'vertical',
                    }}
                  />
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    onClick={handleReject}
                    style={{
                      flex: 1,
                      height: 42,
                      border: '1px solid #F3C1C1',
                      borderRadius: 10,
                      background: '#FFFFFF',
                      font: '600 14px Inter, sans-serif',
                      color: '#A61B1B',
                      cursor: 'pointer',
                    }}
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    onClick={handleApprove}
                    disabled={isCounterSelf}
                    style={{
                      flex: 1.4,
                      height: 42,
                      border: 0,
                      borderRadius: 10,
                      background: '#16A34A',
                      font: '600 14px Inter, sans-serif',
                      color: '#FFFFFF',
                      cursor: isCounterSelf ? 'not-allowed' : 'pointer',
                      opacity: isCounterSelf ? 0.5 : 1,
                    }}
                  >
                    Approve result
                  </button>
                </div>
                <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
                  Missing items over the 1% tolerance need approval. You can&apos;t approve an audit you counted yourself.
                </p>
              </section>

              <section
                aria-label="Session details"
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
                <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                  Session
                </h2>
                <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px 14px' }}>
                  {SESSION_FACTS.map((s) => (
                    <div key={s.k} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <dt
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          letterSpacing: '0.04em',
                          textTransform: 'uppercase',
                          color: '#6B7A95',
                        }}
                      >
                        {s.k}
                      </dt>
                      <dd style={{ margin: 0, fontSize: 13 }}>{s.v}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            </aside>
          </div>
        </>
      )}
    </AppShell>
  );
}
