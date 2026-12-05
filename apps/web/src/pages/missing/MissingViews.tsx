import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { h2Style, inputStyle, labelStyle, Pager, smallBtn, tdStyle, thStyle } from '../audits/auditsUi';
import { api, dateLabel, money, num, whenLabel, type RecoveredItem, type Watchlist, type WriteOff } from './missingApi';
import { panel, Pill } from './missingUi';

function useLoad<T>(url: string, reloadKey: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<T>(url));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [url]);
  useEffect(() => {
    void load();
  }, [load, reloadKey]);
  return { data, error, load };
}

// ---------------------------------------------------------------------------
export function WatchlistsView({ branchId, reloadKey, onEdit, onStop, onNew, canManage }: { branchId: string; reloadKey: number; onEdit: (w: Watchlist) => void; onStop: (w: Watchlist) => void; onNew: () => void; canManage: boolean }) {
  const { data, error, load } = useLoad<{ items: Watchlist[] }>(`/api/missing/watchlists${branchId ? `?branchId=${branchId}` : ''}`, reloadKey);
  if (error) return <ErrorBanner message={error} onRetry={() => void load()} />;
  if (!data) return <CardSkeleton lines={4} />;
  if (data.items.length === 0) {
    return <EmptyState module="missing" message={branchId ? 'No watchlists reach this branch.' : 'No watchlists yet.'} action={canManage ? <button type="button" style={smallBtn} onClick={onNew}>New watchlist</button> : undefined} />;
  }
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 14 }}>
      {data.items.map((l) => (
        <section key={l.id} aria-label={l.name} style={{ ...panel, padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <h2 style={h2Style}>{l.name}</h2>
            <Pill tone={l.status === 'Active' ? 'green' : 'grey'}>{l.status}</Pill>
          </div>
          <span style={{ fontSize: 13, color: '#4A5A78' }}>{l.rule}</span>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
            {([['Assets', l.assets, '#F7F9FC', '#4A5A78'], ['Handhelds', l.handhelds, '#F7F9FC', '#4A5A78'], ['Found', l.found, '#EAF7EF', '#126B34']] as const).map(([label, value, bg, fg]) => (
              <div key={label} style={{ padding: 10, borderRadius: 10, background: bg }}>
                <span style={{ display: 'block', fontSize: 11, color: fg }}>{label}</span>
                <span className="tabular-nums" style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 18, fontWeight: 800 }}>{num(value)}</span>
              </div>
            ))}
          </div>
          <span style={{ fontSize: 12, color: '#4A5A78' }}>
            Created {dateLabel(l.createdAt)} · {l.stopAfter ? `${l.status === 'Expired' ? 'ended' : 'watching until'} ${dateLabel(l.stopAfter)}` : 'until found'}
          </span>
          {l.canEdit && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" style={smallBtn} onClick={() => onEdit(l)} aria-label={`${l.status === 'Active' ? 'Edit' : 'Edit and restart'} ${l.name}`}>{l.status === 'Active' ? 'Edit' : 'Edit and restart'}</button>
              {l.status === 'Active' && <button type="button" style={smallBtn} onClick={() => onStop(l)} aria-label={`Stop watching ${l.name}`}>Stop watching</button>}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
const HOW_TONE: Record<string, string> = { Watchlist: 'blue', Audit: 'green', Find: 'red', Transfer: 'amber', Manual: 'grey' };

export function RecoveredView({ branchId, reloadKey, range, onRange }: { branchId: string; reloadKey: number; range: { from: string; to: string }; onRange: (r: { from: string; to: string }) => void }) {
  const [page, setPage] = useState(1);
  const qs = new URLSearchParams({ page: String(page), pageSize: '25' });
  if (branchId) qs.set('branchId', branchId);
  if (range.from) qs.set('from', range.from);
  if (range.to) qs.set('to', range.to);
  const { data, error, load } = useLoad<{ items: RecoveredItem[]; total: number }>(`/api/missing/recovered?${qs}`, reloadKey);
  const change = (patch: Partial<typeof range>) => {
    setPage(1);
    onRange({ ...range, ...patch });
  };

  return (
    <section aria-label="Recovered assets" style={panel}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, padding: '12px 16px', alignItems: 'flex-end' }}>
        <label style={labelStyle}>From<input type="date" value={range.from} onChange={(e) => change({ from: e.target.value })} style={inputStyle} /></label>
        <label style={labelStyle}>To<input type="date" value={range.to} onChange={(e) => change({ to: e.target.value })} style={inputStyle} /></label>
        <span style={{ fontSize: 12, color: '#4A5A78', paddingBottom: 10 }}>{range.from ? '' : 'Showing this month. Pick a start date to see earlier recoveries.'}</span>
      </div>
      {error ? (
        <div style={{ padding: 14 }}><ErrorBanner message={error} onRetry={() => void load()} /></div>
      ) : !data ? (
        <TableSkeleton rows={4} columns={5} />
      ) : data.items.length === 0 ? (
        <div style={{ padding: 24 }}><EmptyState module="missing" message="Nothing has been recovered in this period." /></div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', minWidth: 760, borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={thStyle}>Asset</th>
                <th style={thStyle}>Found at</th>
                <th style={thStyle}>How</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>Was missing</th>
                <th style={thStyle}>When</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((r) => (
                <tr key={r.id}>
                  <td style={tdStyle}>
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                      <Link to={`/assets/${r.assetCode}`} style={{ fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}>{r.assetCode}</Link>
                      <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.name}</span>
                    </div>
                  </td>
                  <td style={{ ...tdStyle, color: '#33415C' }}>{r.foundAt ?? 'Not recorded'}{r.note && <span style={{ display: 'block', fontSize: 12, color: '#6B7A95' }}>{r.note}</span>}</td>
                  <td style={tdStyle}><Pill tone={HOW_TONE[r.how] ?? 'grey'}>{r.how}</Pill></td>
                  <td style={{ ...tdStyle, textAlign: 'right' }}>{r.daysMissing} day{r.daysMissing === 1 ? '' : 's'}</td>
                  <td style={{ ...tdStyle, color: '#33415C' }}>{whenLabel(r.recoveredAt)} · {r.device ?? r.by ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ padding: '10px 16px' }}><Pager page={page} pageSize={25} total={data?.total ?? 0} onPage={setPage} label="Recovered pages" /></div>
    </section>
  );
}

// ---------------------------------------------------------------------------
export function StepChips({ steps }: { steps: WriteOff['steps'] }) {
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {steps
        .filter((s) => s.decision !== 'skipped')
        .map((s) => (
          <Pill key={s.step} tone={s.decision === 'approved' ? 'green' : s.decision === 'rejected' ? 'red' : 'amber'}>
            {s.roleName} {s.decision === 'approved' ? '✓' : s.decision === 'rejected' ? '×' : '…'}
          </Pill>
        ))}
    </div>
  );
}

export const WRITE_OFF_TONE: Record<WriteOff['status'], string> = { pending_approval: 'amber', completed: 'green', rejected: 'red', cancelled: 'grey' };

export function WriteOffsView({ branchId, reloadKey, onOpen }: { branchId: string; reloadKey: number; onOpen: (w: WriteOff) => void }) {
  const { data, error, load } = useLoad<{ items: WriteOff[] }>(`/api/missing/writeoffs${branchId ? `?branchId=${branchId}` : ''}`, reloadKey);
  if (error) return <ErrorBanner message={error} onRetry={() => void load()} />;
  if (!data) return <TableSkeleton rows={4} columns={5} />;
  const showValue = data.items.some((w) => w.bookValue !== null);
  return (
    <section aria-label="Write-off requests" style={panel}>
      {data.items.length === 0 ? (
        <div style={{ padding: 24 }}><EmptyState module="missing" message="No write-off requests yet. Select assets in the Workbench to make one." /></div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', minWidth: 820, borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={thStyle}>Request</th>
                <th style={thStyle}>Assets</th>
                {showValue && <th style={{ ...thStyle, textAlign: 'right' }}>Book value</th>}
                <th style={thStyle}>Approvals</th>
                <th style={thStyle}>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((w) => (
                <tr key={w.id}>
                  <td style={tdStyle}>
                    <button type="button" onClick={() => onOpen(w)} aria-label={`Open ${w.code}`} style={{ border: 0, background: 'transparent', padding: 0, font: '700 13px Inter, sans-serif', color: '#1F5EFF', cursor: 'pointer' }}>
                      {w.code}
                    </button>
                    <span style={{ display: 'block', fontSize: 12, color: '#6B7A95' }}>{w.requesterRole} · {w.branchName} · {dateLabel(w.createdAt)}</span>
                  </td>
                  <td style={{ ...tdStyle, color: '#33415C' }}>
                    {w.assetCount} · {w.assets.slice(0, 3).map((a) => a.assetCode).join(', ')}{w.assetCount > 3 ? ` +${w.assetCount - 3}` : ''}
                  </td>
                  {showValue && <td className="tabular-nums" style={{ ...tdStyle, textAlign: 'right' }}>{money(w.currency ?? '', w.bookValue)}</td>}
                  <td style={tdStyle}><StepChips steps={w.steps} /></td>
                  <td style={tdStyle}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <Pill tone={WRITE_OFF_TONE[w.status]}>{w.statusLabel}</Pill>
                      {w.canDecide && <button type="button" style={smallBtn} onClick={() => onOpen(w)} aria-label={`Review ${w.code}`}>Review</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
