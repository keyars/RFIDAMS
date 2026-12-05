import { useBranchFilter } from '../../context/BranchContext';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { inputStyle, KpiTile, Pager, tdStyle, thStyle } from '../audits/auditsUi';
import { api, num, plural, shortDate, type OpsOptions, type TransferList } from './operationsApi';
import { Chip, kpiGrid, linkStyle, SideNote, SideTitle, Split, subStyle, TableCard, useLoad } from './opsUi';

export interface TransferFilters {
  status: string;
  branchId: string;
  q: string;
}

const STATUSES = [
  ['all', 'All statuses'], ['requested', 'Waiting approval'], ['approved', 'Approved'], ['in_transit', 'In transit'],
  ['discrepancy', 'With discrepancy'], ['received', 'Received'], ['cancelled', 'Cancelled or rejected'],
] as const;

export const transferParams = (f: TransferFilters) => ({ ...(f.status !== 'all' && { status: f.status }), ...(f.branchId && { branchId: f.branchId }), ...(f.q.trim() && { q: f.q.trim() }) });

export function TransfersView({ options, filters, onFilters, tick }: { options: OpsOptions; filters: TransferFilters; onFilters: (f: TransferFilters) => void; tick: number }) {
  const { canViewAll } = useBranchFilter();
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ ...transferParams(filters), page: String(page) }).toString();
  const { data, error, reload } = useLoad(() => api<TransferList>(`/api/operations/transfers?${query}`), query, tick);
  const set = (patch: Partial<TransferFilters>) => {
    setPage(1);
    onFilters({ ...filters, ...patch });
  };

  if (error) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  const k = data?.kpis;

  return (
    <>
      {k && (
        <div style={kpiGrid}>
          <KpiTile label="Waiting approval" value={num(k.waiting)} sub={k.waiting && k.oldestDays !== null ? `oldest ${plural(k.oldestDays, 'day')}` : 'nothing waiting'} color="#8A4B00" onClick={() => set({ status: 'requested' })} />
          <KpiTile label="In transit" value={num(k.inTransit)} sub={`${plural(k.assetsOnRoad, 'asset')} on the road${k.late ? ` · ${k.late} late` : ''}`} color="#9A3A06" onClick={() => set({ status: 'in_transit' })} />
          <KpiTile label="Discrepancies" value={num(k.discrepancies)} sub="not all received" color="#A61B1B" onClick={() => set({ status: 'discrepancy' })} />
          <KpiTile label="Received this month" value={num(k.received)} sub={plural(k.receivedAssets, 'asset')} color="#126B34" />
        </div>
      )}

      <Split
        side={
          <>
            <SideTitle>How a transfer works</SideTitle>
            <SideNote title="1 · Request" text="From the web or the handheld" />
            <SideNote title="2 · Approve" text={options.transferChain.length ? `${options.transferChain.join(', then ')} of the sending branch` : 'No approval chain is set up'} />
            <SideNote title="3 · Scan out" text="Handheld at the sending branch; assets go In transit" tint="#FFF8F3" />
            <SideNote title="4 · Scan in" text="Handheld at the receiving branch; anything not scanned is a discrepancy" tint="#FFF8F3" />
          </>
        }
      >
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input type="search" aria-label="Search transfers" placeholder="Search code or branch" value={filters.q} onChange={(e) => set({ q: e.target.value })} style={{ ...inputStyle, flex: '1 1 180px' }} />
          <select aria-label="Filter by status" value={filters.status} onChange={(e) => set({ status: e.target.value })} style={inputStyle}>
            {STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <select aria-label="Filter by branch" value={filters.branchId} onChange={(e) => set({ branchId: e.target.value })} style={inputStyle}>
            {canViewAll && <option value="">All branches</option>}
            {options.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>

        {!data ? (
          <><CardSkeleton lines={2} /><TableSkeleton rows={5} columns={5} /></>
        ) : data.rows.length === 0 ? (
          <EmptyState module="operations" message="No transfer matches these filters." />
        ) : (
          <TableCard label="Transfers">
            <thead>
              <tr>
                <th style={thStyle}>Transfer</th>
                <th style={thStyle}>Route</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>Assets</th>
                <th style={thStyle}>Requested</th>
                <th style={thStyle}>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id}>
                  <td style={tdStyle}><Link to={`/operations/transfers/${r.id}`} style={linkStyle}>{r.code}</Link></td>
                  <td style={tdStyle}>{r.from} → {r.to}<span style={subStyle}>{r.reason ?? '—'}</span></td>
                  <td style={{ ...tdStyle, textAlign: 'right' }} className="tabular-nums">{r.assets ? num(r.assets) : '—'}</td>
                  <td style={tdStyle}>{shortDate(r.requestedAt)}<span style={subStyle}>{r.requestedBy}</span></td>
                  <td style={tdStyle}><Chip label={r.statusLabel} /></td>
                </tr>
              ))}
            </tbody>
          </TableCard>
        )}
        {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} label="Transfer pages" />}
      </Split>
    </>
  );
}
