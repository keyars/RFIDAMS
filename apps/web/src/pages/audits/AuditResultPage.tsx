import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { SessionExpiredError } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { auditsJson, downloadAuditResult, fmtAed, fmtWhen, STATUS_LABEL, type AuditsLookups, type ResultItem, type SessionDetail } from './auditsApi';
import {
  cardStyle,
  dangerOutlineBtn,
  disabledStyle,
  greenBtn,
  h2Style,
  HEADING_FONT,
  inputStyle,
  Notice,
  Pager,
  secondaryBtn,
  smallBtn,
  StatusBadge,
  tdStyle,
  thStyle,
} from './auditsUi';

type ResultTab = 'missing' | 'misplaced' | 'unknown' | 'found_from_lost' | 'found';

const DECISION_LABEL: Record<string, string> = {
  mark_missing: 'Mark missing',
  re_audit: 'Re-audit',
  watchlist: 'Add to watchlist',
  accept: 'Accept (no action)',
};

const ACTION_LABEL: Record<string, string> = {
  none: 'Not decided',
  confirmed_missing: 'Confirmed missing',
  linked_existing_asset: 'Linked to an asset',
  created_new_asset: 'Created new asset',
  marked_found: 'Marked found',
  marked_misplaced: 'Marked misplaced',
  department_changed: 'Moved here',
  flagged_to_return: 'Flag to return',
  reported: 'Reported',
  ignored: 'Ignored',
};

function Ring({ pct }: { pct: number }) {
  const r = 46;
  const c = 2 * Math.PI * r;
  const len = (c * Math.min(100, Math.max(0, pct))) / 100;
  return (
    <svg width="120" height="120" viewBox="0 0 120 120" role="img" aria-label={`${pct}% found`}>
      <circle cx="60" cy="60" r={r} fill="none" stroke="#EEF1F6" strokeWidth="12" />
      <circle cx="60" cy="60" r={r} fill="none" stroke="#16A34A" strokeWidth="12" strokeDasharray={`${len} ${c - len}`} transform="rotate(-90 60 60)" strokeLinecap="round" />
      <text x="60" y="58" textAnchor="middle" style={{ font: `800 20px ${HEADING_FONT}`, fill: '#0B1B3F' }}>
        {pct}%
      </text>
      <text x="60" y="76" textAnchor="middle" style={{ font: '500 11px Inter, sans-serif', fill: '#6B7A95' }}>
        found
      </text>
    </svg>
  );
}

export function AuditResultPage() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<ResultTab>('missing');
  const [rows, setRows] = useState<ResultItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [watchlists, setWatchlists] = useState<AuditsLookups['watchlists']>([]);
  const [comment, setComment] = useState('');
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string; link?: { to: string; label: string } } | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDetail = useCallback(async () => {
    if (!id) return;
    try {
      const d = await auditsJson<SessionDetail>(`/api/audits/sessions/${id}`);
      setDetail(d);
      setError(null);
      setTab((cur) => (cur === 'missing' && d.counts.missing === 0 ? (d.counts.misplaced > 0 ? 'misplaced' : d.counts.unknown > 0 ? 'unknown' : 'found') : cur));
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setError((err as Error).message);
    }
  }, [id]);

  const loadRows = useCallback(async () => {
    if (!id) return;
    try {
      const qs = new URLSearchParams({ result: tab, page: String(page), pageSize: '50' });
      if (q.trim()) qs.set('q', q.trim());
      const r = await auditsJson<{ items: ResultItem[]; total: number }>(`/api/audits/sessions/${id}/results?${qs.toString()}`);
      setRows(r.items);
      setTotal(r.total);
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setError((err as Error).message);
    }
  }, [id, tab, page, q]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);
  useEffect(() => {
    const t = window.setTimeout(() => void loadRows(), q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [loadRows, q]);
  useEffect(() => {
    setPage(1);
    setSelected(new Set());
  }, [tab]);
  useEffect(() => {
    auditsJson<AuditsLookups>('/api/audits/lookups')
      .then((l) => setWatchlists(l.watchlists))
      .catch(() => {});
  }, []);

  const canDecide = !!detail?.canReview;

  async function setDecision(decision: string, ids: string[] | 'all', watchlistId?: string) {
    if (!id) return;
    try {
      await auditsJson(`/api/audits/sessions/${id}/decisions`, {
        method: 'PATCH',
        body: ids === 'all' ? { all: true, decision, watchlistId: watchlistId ?? null } : { resultIds: ids, decision, watchlistId: watchlistId ?? null },
      });
      setSelected(new Set());
      await Promise.all([loadRows(), loadDetail()]);
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setNotice({ tone: 'error', text: (err as Error).message });
    }
  }

  async function review(kind: 'approve' | 'reject') {
    if (!id || busy) return;
    if (kind === 'reject' && !comment.trim()) {
      setNotice({ tone: 'error', text: 'Give a comment for the counter when rejecting.' });
      return;
    }
    setBusy(true);
    try {
      const r = await auditsJson<{ markedMissing?: number; watchlisted?: number; reAuditTaskId?: string | null; recovered?: number; moved?: number }>(
        `/api/audits/sessions/${id}/${kind}`,
        { body: { comment } },
      );
      setNotice(
        kind === 'approve'
          ? {
              tone: 'success',
              text: `Approved. ${r.markedMissing ?? 0} marked missing, ${r.watchlisted ?? 0} added to a watchlist, ${r.recovered ?? 0} recovered, ${r.moved ?? 0} moved here${r.reAuditTaskId ? ', re-audit scheduled' : ''}.`,
              link: (r.markedMissing ?? 0) > 0 ? { to: '/assets?view=missing', label: 'See missing assets' } : undefined,
            }
          : { tone: 'success', text: 'Rejected. A re-audit task was created for tomorrow and assigned to the same team.', link: { to: '/audits/today', label: 'Open Today' } },
      );
      setComment('');
      await Promise.all([loadDetail(), loadRows()]);
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setNotice({ tone: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function scheduleReAudit() {
    if (!id) return;
    try {
      const r = await auditsJson<{ dueDate: string }>(`/api/audits/sessions/${id}/re-audit`, { body: {} });
      setNotice({ tone: 'success', text: `Re-audit scheduled for ${r.dueDate}.`, link: { to: '/audits/calendar', label: 'Open calendar' } });
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setNotice({ tone: 'error', text: (err as Error).message });
    }
  }

  if (error && !detail) {
    return (
      <AppShell activeModule="audits">
        <PageHeader module="audits" breadcrumbs={[{ label: 'Audits', to: '/audits/sessions' }, { label: 'Result' }]} title="Audit result" hideSampleLabel />
        <ErrorBanner message={error} onRetry={() => void loadDetail()} />
      </AppShell>
    );
  }

  const d = detail;
  const tabs: Array<{ key: ResultTab; label: string; n: number }> = d
    ? [
        { key: 'missing', label: 'Missing', n: d.counts.missing },
        { key: 'misplaced', label: 'Misplaced', n: d.counts.misplaced },
        { key: 'unknown', label: 'Unknown tags', n: d.counts.unknown },
        ...(d.counts.foundFromLost > 0 ? [{ key: 'found_from_lost' as ResultTab, label: 'Found from lost', n: d.counts.foundFromLost }] : []),
        { key: 'found', label: 'Found', n: d.counts.found },
      ]
    : [];

  return (
    <AppShell activeModule="audits">
      <PageHeader
        module="audits"
        breadcrumbs={[{ label: 'RFID' }, { label: 'Audits', to: '/audits/sessions' }, { label: d?.code ?? 'Result' }]}
        title={d ? d.locationName : 'Audit result'}
        badge={d ? <StatusBadge status={d.status} /> : undefined}
        hideSampleLabel
        actions={
          d && (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {(['csv', 'pdf'] as const).map((format) => (
                <button
                  key={format}
                  type="button"
                  style={secondaryBtn}
                  onClick={() =>
                    void downloadAuditResult(d.id, format)
                      .then((n) => setNotice({ tone: 'success', text: `Downloaded ${n}.` }))
                      .catch((e) => setNotice({ tone: 'error', text: (e as Error).message }))
                  }
                >
                  {format === 'csv' ? 'Export result' : 'Export PDF'}
                </button>
              ))}
              {hasPermission('audit.plan') && (
                <button type="button" style={secondaryBtn} onClick={() => void scheduleReAudit()}>
                  Schedule re-audit
                </button>
              )}
            </div>
          )
        }
      />

      {notice && (
        <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
          <span>{notice.text}</span>
          {notice.link && (
            <Link to={notice.link.to} style={{ fontWeight: 600 }}>
              {notice.link.label} →
            </Link>
          )}
        </Notice>
      )}

      {!d ? (
        <CardSkeleton lines={4} />
      ) : (
        <>
          <p style={{ margin: 0, fontSize: 13, color: '#4A5A78' }}>
            {d.code} · {d.locationLabel} · {d.planName ?? 'Spot / re-audit'}
            {d.taskId && (
              <>
                {' '}
                ·{' '}
                <button type="button" onClick={() => navigate('/audits/today')} style={{ border: 0, background: 'transparent', padding: 0, color: '#1F5EFF', cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}>
                  back to tasks
                </button>
              </>
            )}
          </p>

          <section style={{ ...cardStyle, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 20 }} aria-label="Summary">
            <Ring pct={d.foundPct} />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10, flex: 1, minWidth: 0 }} data-testid="result-tiles">
              {[
                { label: 'Expected', v: d.counts.expected, c: '#0B1B3F', bg: '#F7F9FC', sub: null },
                {
                  label: 'Found',
                  v: d.counts.found + d.counts.foundFromLost,
                  c: '#126B34',
                  bg: '#E7F6EC',
                  sub: d.counts.foundFromLost > 0 ? `incl. ${d.counts.foundFromLost} from lost` : null,
                },
                { label: 'Missing', v: d.counts.missing, c: '#A61B1B', bg: '#FDECEC', sub: null },
                { label: 'Misplaced', v: d.counts.misplaced, c: '#8A4B00', bg: '#FFF4E0', sub: null },
                { label: 'Unknown tags', v: d.counts.unknown, c: '#5B21B6', bg: '#F1ECFE', sub: null },
              ].map((t) => (
                <div key={t.label} style={{ padding: 12, borderRadius: 12, background: t.bg, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: t.c }}>{t.label}</span>
                  <span className="tabular-nums" style={{ fontFamily: HEADING_FONT, fontSize: 22, fontWeight: 800, color: '#0B1B3F' }}>
                    {t.v.toLocaleString('en-US')}
                  </span>
                  {t.sub && <span style={{ fontSize: 11, color: '#0369A1', fontWeight: 600 }}>{t.sub}</span>}
                </div>
              ))}
            </div>
            <div style={{ fontSize: 13, color: '#4A5A78', minWidth: 200 }}>
              <div>
                Missing {d.missingPct}% ·{' '}
                {d.status === 'approved' ? (
                  <strong style={{ color: '#126B34' }}>Auto-approved</strong>
                ) : (
                  <span>tolerance {d.tolerancePct}%</span>
                )}
              </div>
              {d.missingValue !== null && <div>Value missing: {fmtAed(d.missingValue)}</div>}
              <div>
                {d.previous
                  ? `vs last audit (${d.previous.code}): ${d.previous.missing} missing of ${d.previous.expected.toLocaleString('en-US')}`
                  : 'First audit of this location'}
              </div>
            </div>
          </section>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
            <section style={{ ...cardStyle, flex: '999 1 600px' }} aria-label="Results">
              <div role="tablist" aria-label="Result groups" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, borderBottom: '1px solid #E3E8F0' }}>
                {tabs.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.key}
                    onClick={() => setTab(t.key)}
                    style={{
                      height: 38,
                      padding: '0 12px',
                      border: 0,
                      borderBottom: `2px solid ${tab === t.key ? '#16A34A' : 'transparent'}`,
                      background: 'transparent',
                      font: '600 13px Inter, sans-serif',
                      color: tab === t.key ? '#126B34' : '#4A5A78',
                      cursor: 'pointer',
                    }}
                  >
                    {t.label} {t.n.toLocaleString('en-US')}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                <input type="search" aria-label="Search results" placeholder="Search code, name or EPC…" value={q} onChange={(e) => setQ(e.target.value)} style={{ ...inputStyle, flex: '0 1 260px' }} />
                {tab === 'missing' && canDecide && d.counts.missing > 0 && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }} role="group" aria-label="Action for all">
                    <span style={{ fontSize: 12, fontWeight: 600, color: '#6B7A95' }}>{selected.size > 0 ? `Action for ${selected.size} selected:` : 'Action for all:'}</span>
                    {(['mark_missing', 're_audit', 'watchlist'] as const).map((dec) => (
                      <button key={dec} type="button" style={smallBtn} onClick={() => void setDecision(dec, selected.size > 0 ? Array.from(selected) : 'all')}>
                        {DECISION_LABEL[dec]}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {!rows && <TableSkeleton rows={5} columns={5} />}
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}>
                  <thead>
                    <tr>
                      {tab === 'missing' && canDecide && (
                        <th style={{ ...thStyle, width: 32 }}>
                          <input
                            type="checkbox"
                            aria-label="Select all on this page"
                            checked={rows.length > 0 && rows.every((r) => selected.has(r.id))}
                            onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
                          />
                        </th>
                      )}
                      <th style={thStyle}>{tab === 'unknown' ? 'EPC' : 'Asset'}</th>
                      {tab === 'missing' && <th style={thStyle}>Last seen</th>}
                      {tab === 'misplaced' && <th style={thStyle}>Home → found here</th>}
                      {tab !== 'unknown' && <th style={thStyle}>Custodian</th>}
                      {tab === 'found' && <th style={thStyle}>Read at</th>}
                      {tab === 'unknown' || tab === 'found' ? <th style={thStyle}>Reads · RSSI</th> : null}
                      {tab !== 'unknown' && <th style={{ ...thStyle, textAlign: 'right' }}>Value</th>}
                      {tab !== 'found' && <th style={thStyle}>Handheld</th>}
                      {tab === 'missing' && <th style={thStyle}>Decision</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        {tab === 'missing' && canDecide && (
                          <td style={tdStyle}>
                            <input
                              type="checkbox"
                              aria-label={`Select ${r.assetCode ?? r.epc}`}
                              checked={selected.has(r.id)}
                              onChange={() =>
                                setSelected((prev) => {
                                  const n = new Set(prev);
                                  if (n.has(r.id)) n.delete(r.id);
                                  else n.add(r.id);
                                  return n;
                                })
                              }
                            />
                          </td>
                        )}
                        <td style={tdStyle}>
                          {r.assetId ? (
                            <>
                              <Link to={`/assets/${r.assetId}`} style={{ fontWeight: 600 }}>
                                {r.assetCode}
                              </Link>
                              <div style={{ fontSize: 12, color: '#4A5A78' }}>
                                {r.assetName}
                                {r.category ? ` · ${r.category}` : ''}
                              </div>
                            </>
                          ) : (
                            <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>{r.epc}</span>
                          )}
                        </td>
                        {tab === 'missing' && (
                          <td style={tdStyle}>
                            {fmtWhen(r.lastSeenAt)}
                            <div style={{ fontSize: 12, color: '#6B7A95' }}>{r.lastSeenLocation ?? '—'}</div>
                          </td>
                        )}
                        {tab === 'misplaced' && (
                          <td style={tdStyle}>
                            {r.homeLocation ?? '—'} → {d.locationName}
                          </td>
                        )}
                        {tab !== 'unknown' && <td style={tdStyle}>{r.custodian ?? '—'}</td>}
                        {tab === 'found' && <td style={tdStyle}>{fmtWhen(r.seenAt)}</td>}
                        {tab === 'unknown' || tab === 'found' ? (
                          <td style={tdStyle} className="tabular-nums">
                            {r.readCount ?? '—'} · {r.rssi !== null ? `${r.rssi} dBm` : '—'}
                          </td>
                        ) : null}
                        {tab !== 'unknown' && (
                          <td style={{ ...tdStyle, textAlign: 'right' }} className="tabular-nums">
                            {r.value === null ? '—' : fmtAed(r.value)}
                          </td>
                        )}
                        {tab !== 'found' && (
                          <td style={tdStyle}>
                            {ACTION_LABEL[r.actionTaken] ?? r.actionTaken}
                            {r.linkedAssetCode && <div style={{ fontSize: 12 }}>→ {r.linkedAssetCode}</div>}
                          </td>
                        )}
                        {tab === 'missing' && (
                          <td style={tdStyle}>
                            {canDecide ? (
                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                <select
                                  aria-label={`Decision for ${r.assetCode}`}
                                  value={r.reviewDecision ?? 'mark_missing'}
                                  onChange={(e) => void setDecision(e.target.value, [r.id], e.target.value === 'watchlist' ? watchlists[0]?.id : undefined)}
                                  style={{ ...inputStyle, height: 32 }}
                                >
                                  {Object.entries(DECISION_LABEL).map(([k, l]) => (
                                    <option key={k} value={k}>
                                      {l}
                                    </option>
                                  ))}
                                </select>
                                {r.reviewDecision === 'watchlist' && watchlists.length > 0 && (
                                  <select
                                    aria-label={`Watchlist for ${r.assetCode}`}
                                    value={watchlists.find((w) => w.name === r.watchlistName)?.id ?? ''}
                                    onChange={(e) => void setDecision('watchlist', [r.id], e.target.value || undefined)}
                                    style={{ ...inputStyle, height: 32 }}
                                  >
                                    <option value="">Audit follow-up (new)</option>
                                    {watchlists.map((w) => (
                                      <option key={w.id} value={w.id}>
                                        {w.name}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>
                            ) : (
                              <span>{DECISION_LABEL[r.reviewDecision ?? 'mark_missing']}{r.watchlistName ? ` · ${r.watchlistName}` : ''}</span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                    {rows.length === 0 && (
                      <tr>
                        <td colSpan={8} style={{ ...tdStyle, color: '#6B7A95' }}>
                          Nothing here.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <Pager page={page} pageSize={50} total={total} onPage={setPage} label="Result pages" />
            </section>

            <div style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <section style={cardStyle} aria-label="Review and approve">
                <h2 style={h2Style}>Review and approve</h2>
                {d.session.counterNote && (
                  <div style={{ padding: 10, borderRadius: 10, background: '#F7F9FC', fontSize: 13 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: '#6B7A95' }}>Counter's note</div>
                    {d.session.counterNote}
                  </div>
                )}
                {d.status === 'submitted' ? (
                  <>
                    {d.reviewBlockedReason && <Notice tone="warning">{d.reviewBlockedReason}</Notice>}
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
                      Your comment
                      <textarea
                        value={comment}
                        onChange={(e) => setComment(e.target.value)}
                        rows={3}
                        disabled={!d.canReview}
                        placeholder="Required when rejecting"
                        style={{ ...inputStyle, height: 'auto', padding: 10, resize: 'vertical' }}
                      />
                    </label>
                    {d.counts.missing > 0 && (
                      <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
                        On approve: {d.decisionCounts.mark_missing ?? 0} marked missing · {d.decisionCounts.re_audit ?? 0} re-audit · {d.decisionCounts.watchlist ?? 0} watchlist ·{' '}
                        {d.decisionCounts.accept ?? 0} accepted
                      </p>
                    )}
                    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                      <button type="button" style={disabledStyle(dangerOutlineBtn, !d.canReview || busy)} disabled={!d.canReview || busy} onClick={() => void review('reject')}>
                        Reject
                      </button>
                      <button type="button" style={disabledStyle(greenBtn, !d.canReview || busy)} disabled={!d.canReview || busy} onClick={() => void review('approve')}>
                        {busy ? 'Working…' : 'Approve result'}
                      </button>
                    </div>
                  </>
                ) : d.status === 'on_hold' ? (
                  <Notice tone="warning">{d.reviewBlockedReason}</Notice>
                ) : d.review.reviewer || d.status === 'approved' ? (
                  <div style={{ fontSize: 13 }}>
                    <strong>{STATUS_LABEL[d.status]}</strong> by {d.review.reviewer ?? 'automatic approval'} · {fmtWhen(d.review.reviewedAt)}
                    {d.review.comment && <div style={{ color: '#4A5A78', marginTop: 4 }}>“{d.review.comment}”</div>}
                  </div>
                ) : (
                  <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>Still being counted on the handheld.</p>
                )}
              </section>
              <section style={cardStyle} aria-label="Audit activity">
                <h2 style={h2Style}>Audit activity · {d.activity?.length ?? 0}</h2>
                {!d.activity || d.activity.length === 0 ? (
                  <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>No activity recorded yet.</p>
                ) : (
                  <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {d.activity.map((ev) => (
                      <li
                        key={ev.id}
                        style={{
                          borderLeft: '2px solid #CBD5E1',
                          paddingLeft: 10,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 2,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span
                            style={{
                              padding: '1px 7px',
                              borderRadius: 999,
                              fontSize: 11,
                              fontWeight: 700,
                              background:
                                ev.kind === 'approved' || ev.kind === 'marked_found'
                                  ? '#DCFCE7'
                                  : ev.kind === 'confirmed_missing'
                                    ? '#FDECEC'
                                    : ev.kind === 'department_changed' || ev.kind === 'linked_existing_asset'
                                      ? '#EEF4FF'
                                      : '#F1F5F9',
                              color:
                                ev.kind === 'approved' || ev.kind === 'marked_found'
                                  ? '#14532D'
                                  : ev.kind === 'confirmed_missing'
                                    ? '#A61B1B'
                                    : ev.kind === 'department_changed' || ev.kind === 'linked_existing_asset'
                                      ? '#1D4ED8'
                                      : '#334155',
                              textTransform: 'capitalize',
                            }}
                          >
                            {ev.badge}
                          </span>
                          <span style={{ fontSize: 11, color: '#64748B' }}>{fmtWhen(ev.at)}</span>
                        </div>
                        <div style={{ fontSize: 13, color: '#0F172A' }}>
                          {ev.assetId ? (
                            <Link to={`/assets/${ev.assetId}`} style={{ color: '#1D4ED8', fontWeight: 600, textDecoration: 'none' }}>
                              {ev.summary}
                            </Link>
                          ) : (
                            ev.summary
                          )}
                        </div>
                        {ev.actor && <div style={{ fontSize: 11, color: '#64748B' }}>by {ev.actor}</div>}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
              <section style={cardStyle} aria-label="Session">
                <h2 style={h2Style}>Session</h2>
                <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '5px 12px', fontSize: 13 }}>
                  <dt style={{ color: '#6B7A95' }}>Counted by</dt>
                  <dd style={{ margin: 0 }}>{d.session.countedBy}</dd>
                  <dt style={{ color: '#6B7A95' }}>Handheld</dt>
                  <dd style={{ margin: 0 }}>{d.session.handheld}</dd>
                  <dt style={{ color: '#6B7A95' }}>Started</dt>
                  <dd style={{ margin: 0 }}>{fmtWhen(d.session.startedAt)}</dd>
                  <dt style={{ color: '#6B7A95' }}>Finished</dt>
                  <dd style={{ margin: 0 }}>
                    {fmtWhen(d.session.finishedAt)}
                    {d.session.durationSeconds ? ` · ${Math.round(d.session.durationSeconds / 60)} min` : ''}
                  </dd>
                  <dt style={{ color: '#6B7A95' }}>Tag reads</dt>
                  <dd style={{ margin: 0 }}>
                    {d.session.tagsRead.toLocaleString('en-US')} tags · {d.session.totalReads.toLocaleString('en-US')} reads
                  </dd>
                  <dt style={{ color: '#6B7A95' }}>Reader</dt>
                  <dd style={{ margin: 0 }}>
                    {d.session.powerDbm ? `${d.session.powerDbm} dBm · ` : ''}
                    {d.session.readMode} · location by {d.session.locationChosenBy.replace(/_/g, ' ')}
                  </dd>
                  <dt style={{ color: '#6B7A95' }}>Report</dt>
                  <dd style={{ margin: 0 }}>
                    {d.session.reportConfirmedAt ? `Confirmed by ${d.session.reportConfirmedBy} · ${fmtWhen(d.session.reportConfirmedAt)}` : d.session.reportGeneratedAt ? 'Generated, not confirmed yet' : 'Not finished'}
                  </dd>
                  <dt style={{ color: '#6B7A95' }}>Signature</dt>
                  <dd style={{ margin: 0 }}>{d.session.hasSignature ? 'Captured on handheld' : 'Not captured'}</dd>
                </dl>
              </section>
            </div>
          </div>
        </>
      )}
    </AppShell>
  );
}
