import { useBranchFilter } from '../../context/BranchContext';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import { h2Style, inputStyle, KpiTile, Pager, smallBtn, tdStyle, thStyle } from '../audits/auditsUi';
import { api, dateLabel, money, moneyCompact, num, whenLabel, type MissingCase, type MissingOptions, type MissingSummary } from './missingApi';
import { bulkBtn, panel, Pill, RED } from './missingUi';

export type BulkAction = 'watch' | 'reaudit' | 'writeoff' | 'recover' | 'reason';

const STATUS_TONE: Record<MissingCase['status'], string> = { write_off_requested: 'red', reaudit_planned: 'green', on_watchlist: 'blue', investigating: 'amber' };
const SOURCE_TEXT: Record<string, string> = { audit: 'during an audit', tagging: 'during tagging', move: 'during a move', find: 'during a search', lookup: 'during a look-up' };
const PAGE_SIZE = 25;

interface Props {
  summary: MissingSummary;
  options: MissingOptions;
  branchId: string;
  onBranch: (id: string) => void;
  reloadKey: number;
  filters: { age: string; q: string; sort: string };
  onFilters: (f: { age: string; q: string; sort: string }) => void;
  selected: MissingCase[];
  onSelected: (rows: MissingCase[]) => void;
  onAction: (a: BulkAction) => void;
}

export function WorkbenchView({ summary, options, branchId, onBranch, reloadKey, filters, onFilters, selected, onSelected, onAction }: Props) {
  const { canViewAll } = useBranchFilter();
  const [data, setData] = useState<{ items: MissingCase[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState(filters.q);
  const { currency } = summary;
  const canValue = options.permissions.viewValue;
  const reasonLabel = new Map(options.missingReasons.map((r) => [r.code, r.label]));

  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), sort: filters.sort });
    if (filters.age) qs.set('age', filters.age);
    if (filters.q) qs.set('q', filters.q);
    if (branchId) qs.set('branchId', branchId);
    try {
      const result = await api<{ items: MissingCase[]; total: number }>(`/api/missing/cases?${qs}`);
      if (request !== latest.current) return;
      setData(result);
      setError(null);
    } catch (e) {
      if (request === latest.current) setError((e as Error).message);
    }
  }, [page, filters, branchId]);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  // A new filter starts at page 1 with nothing selected, so hidden rows are never acted on
  useEffect(() => {
    setPage(1);
    setData(null);
    onSelected([]);
  }, [filters, branchId, onSelected]);

  useEffect(() => {
    const t = setTimeout(() => {
      if (search.trim() !== filters.q) onFilters({ ...filters, q: search.trim() });
    }, 300);
    return () => clearTimeout(t);
  }, [search, filters, onFilters]);

  const ids = new Set(selected.map((r) => r.id));
  const rows = data?.items ?? [];
  const allChecked = rows.length > 0 && rows.every((r) => ids.has(r.id));
  const toggle = (row: MissingCase) => onSelected(ids.has(row.id) ? selected.filter((r) => r.id !== row.id) : [...selected, row]);
  const toggleAll = () => {
    const pageIds = new Set(rows.map((r) => r.id));
    onSelected(allChecked ? selected.filter((r) => !pageIds.has(r.id)) : [...selected.filter((r) => !pageIds.has(r.id)), ...rows]);
  };
  const longest = Math.max(1, ...summary.byBranch.map((b) => b.count));
  const dayColour = (d: number) => {
    const b = options.settings.ageBucketDays;
    return d > b[b.length - 1] ? '#A61B1B' : d > (b[b.length - 2] ?? b[0]) ? '#8A4B00' : '#0B1B3F';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        <KpiTile label="Missing now" value={num(summary.kpis.missingNow)} sub={`across ${summary.kpis.branches} branch${summary.kpis.branches === 1 ? '' : 'es'}`} color="#A61B1B" />
        <KpiTile label="Book value" value={moneyCompact(currency, summary.kpis.bookValue)} sub="finance view" />
        <KpiTile label={`Missing ${summary.kpis.oldest.label.toLowerCase()}`} value={num(summary.kpis.oldest.count)} sub="ready for write-off review" color="#8A4B00" />
        <KpiTile label="Recovered this month" value={num(summary.kpis.recoveredThisMonth)} sub={`${num(summary.kpis.recoveredThroughWatchlists)} through watchlists`} color="#126B34" />
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
        <section aria-label="Missing assets" style={{ ...panel, flex: '999 1 642px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '12px 14px' }}>
            {[{ key: '', label: 'All', count: summary.kpis.missingNow }, ...summary.ages].map((a) => {
              const on = filters.age === a.key;
              return (
                <button
                  key={a.key || 'all'}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onFilters({ ...filters, age: a.key })}
                  style={{ height: 32, padding: '0 12px', border: on ? `2px solid ${RED}` : '1px solid #D5DCE8', borderRadius: 999, background: on ? '#FDEEEE' : '#FFFFFF', font: '600 12px Inter, sans-serif', color: on ? '#A61B1B' : '#33415C', cursor: 'pointer' }}
                >
                  {a.label} · {num(a.count)}
                </button>
              );
            })}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '0 14px 12px' }}>
            <input aria-label="Search missing assets" placeholder="Code, name, serial or EPC" value={search} onChange={(e) => setSearch(e.target.value)} style={{ ...inputStyle, flex: '1 1 200px' }} />
            <select aria-label="Sort" value={filters.sort} onChange={(e) => onFilters({ ...filters, sort: e.target.value })} style={inputStyle}>
              <option value="days_asc">Newest first</option>
              <option value="days_desc">Longest missing first</option>
              {canValue && <option value="value_desc">Highest value first</option>}
              <option value="code">Asset code</option>
            </select>
            <select aria-label="Filter by branch" value={branchId} onChange={(e) => onBranch(e.target.value)} style={inputStyle}>
              {canViewAll && <option value="">All branches</option>}
              {options.branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </div>

          {selected.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '10px 14px', background: '#0B1B3F', color: '#FFFFFF' }}>
              <span style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>{selected.length} selected</span>
              {options.permissions.manage && (
                <>
                  <button type="button" style={{ ...bulkBtn, background: '#1F5EFF' }} onClick={() => onAction('watch')}>Add to watchlist</button>
                  <button type="button" style={bulkBtn} onClick={() => onAction('reaudit')}>Re-audit location</button>
                  <button type="button" style={bulkBtn} onClick={() => onAction('reason')}>Set reason</button>
                  <button type="button" style={bulkBtn} onClick={() => onAction('recover')}>Mark recovered</button>
                </>
              )}
              {options.permissions.requestWriteOff && (
                <button type="button" style={{ ...bulkBtn, color: '#FCA5A5' }} onClick={() => onAction('writeoff')}>Request write-off</button>
              )}
            </div>
          )}

          {error ? (
            <div style={{ padding: 14 }}><ErrorBanner message={error} onRetry={() => void load()} /></div>
          ) : !data ? (
            <TableSkeleton rows={6} columns={6} />
          ) : rows.length === 0 ? (
            <div style={{ padding: 24 }}>
              <EmptyState
                module="missing"
                message={filters.age || filters.q || branchId ? 'No missing assets match these filters.' : 'Nothing is missing.'}
                action={filters.age || filters.q ? <button type="button" style={smallBtn} onClick={() => { setSearch(''); onFilters({ ...filters, age: '', q: '' }); }}>Show all</button> : undefined}
              />
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 720, borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={{ ...thStyle, width: 30 }}><input type="checkbox" aria-label="Select all" checked={allChecked} onChange={toggleAll} /></th>
                    <th style={thStyle}>Asset</th>
                    <th style={thStyle}>Last seen</th>
                    <th style={{ ...thStyle, textAlign: 'right' }}>Days</th>
                    {canValue && <th style={{ ...thStyle, textAlign: 'right' }}>Value</th>}
                    <th style={thStyle}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} style={{ background: ids.has(r.id) ? '#F8FBFE' : '#FFFFFF' }}>
                      <td style={tdStyle}><input type="checkbox" checked={ids.has(r.id)} onChange={() => toggle(r)} aria-label={`Select ${r.assetCode}`} /></td>
                      <td style={tdStyle}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                          <Link to={`/assets/${r.assetCode}`} style={{ fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}>{r.assetCode}</Link>
                          <span>{r.name}</span>
                          <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.category}</span>
                        </div>
                      </td>
                      <td style={{ ...tdStyle, color: '#33415C' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                          <span>{dateLabel(r.lastSeenAt)}</span>
                          <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.lastSeenPath}</span>
                        </div>
                      </td>
                      <td className="tabular-nums" style={{ ...tdStyle, textAlign: 'right', fontWeight: 700, color: dayColour(r.days) }}>{r.days}</td>
                      {canValue && <td className="tabular-nums" style={{ ...tdStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>{money(currency, r.bookValue)}</td>}
                      <td style={tdStyle}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                          <Pill tone={STATUS_TONE[r.status]}>{r.statusLabel}</Pill>
                          {r.reasonCode && <span style={{ fontSize: 12, color: '#6B7A95' }}>{reasonLabel.get(r.reasonCode) ?? r.reasonCode}</span>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', borderTop: '1px solid #EEF1F6', fontSize: 13, color: '#4A5A78' }}>
            <span>Showing {rows.length} of {num(data?.total ?? 0)} · assets are marked Recovered automatically when any handheld reads them</span>
            <Pager page={page} pageSize={PAGE_SIZE} total={data?.total ?? 0} onPage={setPage} label="Missing assets pages" />
          </div>
        </section>

        <aside style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section aria-label="Watchlist hits" style={{ ...panel, padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={h2Style}>Watchlist hits</h2>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#126B34' }}>
                <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: '#16A34A' }} />
                Live
              </span>
            </div>
            {summary.hits.length === 0 && <span style={{ fontSize: 13, color: '#4A5A78' }}>No handheld has read a watched asset yet.</span>}
            {summary.hits.map((h) => (
              <div key={h.id} style={{ padding: 10, borderRadius: 10, background: '#EAF7EF', display: 'flex', flexDirection: 'column', gap: 3 }}>
                <Link to={`/assets/${h.assetCode}`} style={{ fontSize: 13, fontWeight: 600, color: '#0B1B3F', textDecoration: 'none' }}>
                  {h.assetCode} {h.name}
                </Link>
                <span style={{ fontSize: 12, color: '#33415C' }}>
                  Seen {h.location ? `in ${h.location} ` : ''}{SOURCE_TEXT[h.source] ?? ''}{h.device ? ` · ${h.device}` : ''}
                </span>
                <span style={{ fontSize: 12, color: '#4A5A78' }}>{whenLabel(h.seenAt)}{h.recovered ? ' · marked recovered' : ''}</span>
              </div>
            ))}
          </section>

          <section aria-label="Missing by branch" style={{ ...panel, padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h2 style={h2Style}>Missing by branch</h2>
            {summary.byBranch.length === 0 && <span style={{ fontSize: 13, color: '#4A5A78' }}>Nothing is missing.</span>}
            {summary.byBranch.map((b) => (
              <button
                key={b.id}
                type="button"
                aria-pressed={branchId === b.id}
                onClick={() => onBranch(branchId === b.id ? '' : b.id)}
                style={{ display: 'flex', flexDirection: 'column', gap: 5, border: 0, background: 'transparent', padding: 0, font: 'inherit', color: 'inherit', cursor: 'pointer', textAlign: 'left' }}
              >
                <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13 }}>
                  <span style={{ color: '#4A5A78', fontWeight: branchId === b.id ? 700 : 400 }}>{b.name}</span>
                  <span className="tabular-nums" style={{ fontWeight: 600 }}>{num(b.count)}{b.value !== null ? ` · ${moneyCompact(currency, b.value)}` : ''}</span>
                </span>
                <span aria-hidden="true" style={{ display: 'block', height: 8, borderRadius: 999, background: '#F3F5F9' }}>
                  <span style={{ display: 'block', height: 8, borderRadius: 999, width: `${Math.round((100 * b.count) / longest)}%`, background: RED }} />
                </span>
              </button>
            ))}
          </section>
        </aside>
      </div>
    </div>
  );
}
