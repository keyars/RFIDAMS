import { useBranchFilter } from '../../context/BranchContext';
import { useState } from 'react';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { inputStyle, KpiTile, linkBtn, Pager, tdStyle, thStyle } from '../audits/auditsUi';
import { api, money, num, plural, shortDate, type DisposalList, type OpsOptions } from './operationsApi';
import { Chip, kpiGrid, SideNote, SideTitle, Split, subStyle, TableCard, useLoad } from './opsUi';

export interface DisposalFilters {
  status: string;
  branchId: string;
  q: string;
}

const STATUSES = [
  ['all', 'All statuses'], ['pending_approval', 'Waiting approval'], ['approved', 'Approved'], ['completed', 'Disposed'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled'],
] as const;

export const disposalParams = (f: DisposalFilters) => ({ ...(f.status !== 'all' && { status: f.status }), ...(f.branchId && { branchId: f.branchId }), ...(f.q.trim() && { q: f.q.trim() }) });

export function DisposalsView({ options, filters, onFilters, tick, onOpen }: { options: OpsOptions; filters: DisposalFilters; onFilters: (f: DisposalFilters) => void; tick: number; onOpen: (id: string) => void }) {
  const { canViewAll } = useBranchFilter();
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ ...disposalParams(filters), page: String(page) }).toString();
  const { data, error, reload } = useLoad(() => api<DisposalList>(`/api/operations/disposals?${query}`), query, tick);
  const set = (patch: Partial<DisposalFilters>) => {
    setPage(1);
    onFilters({ ...filters, ...patch });
  };

  if (error) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  const k = data?.kpis;

  return (
    <>
      {k && (
        <div style={kpiGrid}>
          <KpiTile label="Waiting approval" value={num(k.waiting)} sub={k.waitingValue === null ? 'requests' : `${money(k.currency, k.waitingValue)} book value`} color="#8A4B00" onClick={() => set({ status: 'pending_approval' })} />
          <KpiTile
            label="Approved · to collect"
            value={num(k.toCollect)}
            sub={k.nextPickup ? `${k.nextPickupMethod} pickup ${shortDate(k.nextPickup)}` : k.toCollect ? 'no pickup date yet' : 'nothing to collect'}
            color="#035C8F"
            onClick={() => set({ status: 'approved' })}
          />
          <KpiTile label="Disposed this year" value={num(k.disposedThisYear)} sub={k.recovered === null ? plural(k.disposedThisYear, 'asset') : `${money(k.currency, k.recovered)} recovered`} color="#126B34" onClick={() => set({ status: 'completed' })} />
          <KpiTile label="Rejected" value={num(k.rejectedThisYear)} sub="this year" color="#A61B1B" onClick={() => set({ status: 'rejected' })} />
        </div>
      )}

      <Split
        side={
          <>
            <SideTitle>Rules</SideTitle>
            <SideNote title="Approval" text={data ? (data.chain.length ? data.chain.join(', then ') : 'No approval chain is set up') : '…'} />
            <SideNote title="After disposal" text="Tag voided; asset kept in the register as Disposed" />
          </>
        }
      >
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input type="search" aria-label="Search disposals" placeholder="Search request or asset" value={filters.q} onChange={(e) => set({ q: e.target.value })} style={{ ...inputStyle, flex: '1 1 180px' }} />
          <select aria-label="Filter by status" value={filters.status} onChange={(e) => set({ status: e.target.value })} style={inputStyle}>
            {STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <select aria-label="Filter by branch" value={filters.branchId} onChange={(e) => set({ branchId: e.target.value })} style={inputStyle}>
            {canViewAll && <option value="">All branches</option>}
            {options.branches.filter((b) => b.inScope).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>

        {!data ? (
          <><CardSkeleton lines={2} /><TableSkeleton rows={5} columns={5} /></>
        ) : data.rows.length === 0 ? (
          <EmptyState module="operations" message="No disposal request matches these filters." />
        ) : (
          <TableCard label="Disposals">
            <thead>
              <tr>
                <th style={thStyle}>Request</th>
                <th style={thStyle}>Assets</th>
                <th style={thStyle}>Method</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>Book value</th>
                <th style={thStyle}>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id}>
                  <td style={tdStyle}>
                    <button type="button" style={{ ...linkBtn, fontWeight: 700 }} onClick={() => onOpen(r.id)}>{r.code}</button>
                    <span style={subStyle}>{r.requestedRole} · {shortDate(r.requestedAt)}</span>
                  </td>
                  <td style={tdStyle}>{r.assets}<span style={subStyle}>{r.branch}</span></td>
                  <td style={tdStyle}>{r.methodLabel}</td>
                  <td style={{ ...tdStyle, textAlign: 'right' }} className="tabular-nums">{money(r.currency, r.bookValue)}</td>
                  <td style={tdStyle}><Chip label={r.statusLabel} /></td>
                </tr>
              ))}
            </tbody>
          </TableCard>
        )}
        {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} label="Disposal pages" />}
      </Split>
    </>
  );
}
