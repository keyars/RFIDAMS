import { useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import { useBranchFilter } from '../../context/BranchContext';
import { cardStyle, inputStyle, Pager, tdStyle, thStyle } from '../audits/auditsUi';
import { cardGrid, INDIGO } from '../devices/devicesUi';
import { subStyle, TableCard, useLoad } from '../operations/opsUi';
import { ago, api, num, plural, SIGNS_LABEL, type SignsIn, type UserList, type UserState, type UsersSummary } from './usersApi';
import { Avatar, RoleChip, StatePill, STATE } from './usersUi';

export interface UserFilters { state: '' | UserState; roleId: string; signsIn: '' | SignsIn; twoStep: '' | 'on' | 'off'; q: string }
export const userParams = (f: UserFilters, branchId: string) => ({
  ...(branchId && { branchId }),
  ...(f.state && { state: f.state }),
  ...(f.roleId && { roleId: f.roleId }),
  ...(f.signsIn && { signsIn: f.signsIn }),
  ...(f.twoStep && { twoStep: f.twoStep }),
  ...(f.q.trim() && { q: f.q.trim() }),
});

export function UsersView({ summary, filters, onFilters, tick }: { summary: UsersSummary; filters: UserFilters; onFilters: (f: UserFilters) => void; tick: number }) {
  const { branchId, setBranch, canViewAll } = useBranchFilter();
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ ...userParams(filters, branchId), page: String(page) }).toString();
  const { data, error, reload } = useLoad(() => api<UserList>(`/api/users?${query}`), query, tick);
  const set = (patch: Partial<UserFilters>) => {
    setPage(1);
    onFilters({ ...filters, ...patch });
  };

  const cards = [
    { state: 'active', label: 'Active', value: summary.active, sub: `of ${plural(summary.total, 'user')}` },
    { state: 'locked', label: 'Locked', value: summary.locked, sub: summary.locked ? 'need an unlock' : 'nobody locked out' },
    { state: 'invited', label: 'Invited', value: summary.invited, sub: `${plural(summary.invites, 'invite')} waiting` },
    { state: 'disabled', label: 'Deactivated', value: summary.disabled, sub: 'cannot sign in' },
  ] as const;

  return (
    <>
      <div style={cardGrid}>
        {cards.map((c) => {
          const on = filters.state === c.state;
          return (
            <button key={c.state} type="button" aria-pressed={on} onClick={() => set({ state: on ? '' : c.state })} style={{ ...cardStyle, gap: 4, padding: 16, textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer', borderColor: on ? INDIGO : '#E3E8F0' }}>
              <span style={{ fontSize: 13, color: '#4A5A78' }}>{c.label}</span>
              <span className="tabular-nums" style={{ fontSize: 26, fontWeight: 800 }}>{num(c.value)}</span>
              <span style={{ fontSize: 12, color: '#5B6B88' }}>{c.sub}</span>
            </button>
          );
        })}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input type="search" aria-label="Search users" placeholder="Search name, email or user ID" value={filters.q} maxLength={60} onChange={(e) => set({ q: e.target.value })} style={{ ...inputStyle, flex: '1 1 200px' }} />
        <select aria-label="Filter by branch" value={branchId} onChange={(e) => setBranch(e.target.value)} style={inputStyle}>
          {canViewAll && <option value="">Branch: All</option>}
          {summary.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <select aria-label="Filter by role" value={filters.roleId} onChange={(e) => set({ roleId: e.target.value })} style={inputStyle}>
          <option value="">Role: All</option>
          {summary.roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <select aria-label="Filter by status" value={filters.state} onChange={(e) => set({ state: e.target.value as UserFilters['state'] })} style={inputStyle}>
          <option value="">Status: All</option>
          {(Object.keys(STATE) as UserState[]).map((s) => <option key={s} value={s}>{STATE[s].label}</option>)}
        </select>
        <select aria-label="Filter by sign-in" value={filters.signsIn} onChange={(e) => set({ signsIn: e.target.value as UserFilters['signsIn'] })} style={inputStyle}>
          <option value="">Signs in: Any</option>
          {(Object.keys(SIGNS_LABEL) as SignsIn[]).map((s) => <option key={s} value={s}>{SIGNS_LABEL[s]}</option>)}
        </select>
        <select aria-label="Filter by two-step" value={filters.twoStep} onChange={(e) => set({ twoStep: e.target.value as UserFilters['twoStep'] })} style={inputStyle}>
          <option value="">Two-step: Any</option>
          <option value="on">Two-step on</option>
          <option value="off">Two-step off</option>
        </select>
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void reload()} />
      ) : !data ? (
        <TableSkeleton rows={8} columns={7} />
      ) : data.rows.length === 0 ? (
        <EmptyState module="users" message="No user matches these filters." />
      ) : (
        <TableCard label="Users" minWidth={900}>
          <thead>
            <tr>{['User', 'Role', 'Branch access', 'Signs in on', 'Two-step', 'Status', 'Last active'].map((h) => <th key={h} style={thStyle}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.id}>
                <td style={tdStyle}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Avatar name={r.name} colour={r.roleColour} />
                    <span>
                      <Link to={`/users/${r.id}`} style={{ fontWeight: 700, color: '#1F5EFF', textDecoration: 'none' }}>{r.name}</Link>
                      <span style={subStyle}>{r.email ?? r.loginId}</span>
                    </span>
                  </span>
                </td>
                <td style={tdStyle}><RoleChip name={r.role} colour={r.roleColour} /></td>
                <td style={tdStyle}>{r.branches === null ? 'All branches' : r.branches.length === 0 ? <span style={{ color: '#B42318' }}>No branch</span> : r.branches.length <= 2 ? r.branches.map((b) => b.name).join(', ') : `${r.branches.length} branches`}</td>
                <td style={tdStyle}>{SIGNS_LABEL[r.signsIn]}</td>
                <td style={tdStyle}>{r.signsIn === 'handheld' ? '—' : r.twoStep ? 'On' : 'Not set up'}</td>
                <td style={tdStyle}><StatePill state={r.state} /></td>
                <td style={tdStyle}>{ago(r.lastActiveAt)}{r.device && <span style={subStyle}>on {r.device}</span>}</td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      )}
      {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} label="User pages" />}
    </>
  );
}
