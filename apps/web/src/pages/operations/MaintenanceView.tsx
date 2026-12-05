import { useBranchFilter } from '../../context/BranchContext';
import { useState } from 'react';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { inputStyle, KpiTile, linkBtn, Pager, secondaryBtn, tdStyle, thStyle } from '../audits/auditsUi';
import { ContractModal } from './ContractModal';
import { api, money, num, plural, shortDate, type Contract, type MaintenanceList, type OpsOptions } from './operationsApi';
import { Chip, kpiGrid, SideNote, SideTitle, Split, subStyle, TableCard, useLoad } from './opsUi';
import { ServiceModal } from './ServiceModal';

export interface MaintenanceFilters {
  status: string;
  branchId: string;
  q: string;
}

const STATUSES = [['all', 'All due dates'], ['overdue', 'Overdue'], ['due_soon', 'Due soon'], ['planned', 'Planned'], ['done', 'Done this week'], ['away', 'Under maintenance']] as const;

export const maintenanceParams = (f: MaintenanceFilters) => ({ ...(f.status !== 'all' && { status: f.status }), ...(f.branchId && { branchId: f.branchId }), ...(f.q.trim() && { q: f.q.trim() }) });

export function MaintenanceView({ options, filters, onFilters, tick, canEditContracts, onChanged }: {
  options: OpsOptions;
  filters: MaintenanceFilters;
  onFilters: (f: MaintenanceFilters) => void;
  tick: number;
  canEditContracts: boolean;
  onChanged: (message: string) => void;
}) {
  const { canViewAll } = useBranchFilter();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<{ assetId: string; scheduleId: string | null } | null>(null);
  const [contract, setContract] = useState<Contract | 'new' | null>(null);
  const query = new URLSearchParams({ ...maintenanceParams(filters), page: String(page) }).toString();
  const { data, error, reload } = useLoad(() => api<MaintenanceList>(`/api/operations/maintenance?${query}`), query, tick);
  const set = (patch: Partial<MaintenanceFilters>) => {
    setPage(1);
    onFilters({ ...filters, ...patch });
  };

  if (error) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  const k = data?.kpis;

  return (
    <>
      {k && (
        <div style={kpiGrid}>
          <KpiTile label="Due this week" value={num(k.dueSoon)} sub={`${num(k.underContract)} under contract`} color="#8A4B00" onClick={() => set({ status: 'due_soon' })} />
          <KpiTile label="Overdue" value={num(k.overdue)} sub={k.overdue && k.oldestDays !== null ? `oldest ${plural(k.oldestDays, 'day')}` : 'nothing overdue'} color="#A61B1B" onClick={() => set({ status: 'overdue' })} />
          <KpiTile label="Under maintenance now" value={num(k.away)} sub="away from location" color="#9A3A06" onClick={() => set({ status: 'away' })} />
          <KpiTile label="Service cost · this year" value={k.cost === null ? 'Restricted' : money(k.currency, k.cost)} sub="finance view" />
        </div>
      )}

      <Split
        side={
          <>
            <SideTitle>Contracts expiring</SideTitle>
            {data?.contracts.length === 0 && <p style={{ margin: 0, fontSize: 13, color: '#4A5A78' }}>No service contract recorded.</p>}
            {data?.contracts.map((c) => {
              const note = <SideNote title={c.vendor} text={`${c.name} · ends ${shortDate(c.endsOn)}`} tint={c.expiringSoon ? '#FFF4E0' : '#F7F9FC'} />;
              return canEditContracts ? (
                <button key={c.id} type="button" onClick={() => setContract(c)} style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit' }}>{note}</button>
              ) : (
                <div key={c.id}>{note}</div>
              );
            })}
            {canEditContracts && <button type="button" style={secondaryBtn} onClick={() => setContract('new')}>+ Add contract</button>}
          </>
        }
      >
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input type="search" aria-label="Search maintenance" placeholder="Search asset code or name" value={filters.q} onChange={(e) => set({ q: e.target.value })} style={{ ...inputStyle, flex: '1 1 180px' }} />
          <select aria-label="Filter by status" value={filters.status} onChange={(e) => set({ status: e.target.value })} style={inputStyle}>
            {STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <select aria-label="Filter by branch" value={filters.branchId} onChange={(e) => set({ branchId: e.target.value })} style={inputStyle}>
            {canViewAll && <option value="">All branches</option>}
            {options.branches.filter((b) => b.inScope).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>

        {!data ? (
          <><CardSkeleton lines={2} /><TableSkeleton rows={6} columns={5} /></>
        ) : data.rows.length === 0 ? (
          <EmptyState module="operations" message="Nothing matches these filters." />
        ) : (
          <TableCard label="Maintenance due">
            <thead>
              <tr>
                <th style={thStyle}>Asset</th>
                <th style={thStyle}>Schedule</th>
                <th style={thStyle}>{filters.status === 'away' ? 'Sent' : 'Due'}</th>
                <th style={thStyle}>Done by</th>
                <th style={thStyle}>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={`${r.assetId}:${r.scheduleId ?? r.visitId}`}>
                  <td style={tdStyle}><button type="button" style={linkBtn} onClick={() => setOpen({ assetId: r.assetId, scheduleId: r.scheduleId })}>{r.assetCode}</button><span style={subStyle}>{r.assetName}</span></td>
                  <td style={tdStyle}>{r.schedule}</td>
                  <td style={tdStyle}>{shortDate(r.due)}</td>
                  <td style={tdStyle}>{r.doneBy}</td>
                  <td style={tdStyle}><Chip label={r.statusLabel} /></td>
                </tr>
              ))}
            </tbody>
          </TableCard>
        )}
        {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} label="Maintenance pages" />}
      </Split>

      {open && <ServiceModal assetId={open.assetId} scheduleId={open.scheduleId} onClose={() => setOpen(null)} onChanged={onChanged} />}
      {contract && <ContractModal contract={contract === 'new' ? null : contract} onClose={() => setContract(null)} onDone={(m) => { setContract(null); onChanged(m); }} />}
    </>
  );
}
