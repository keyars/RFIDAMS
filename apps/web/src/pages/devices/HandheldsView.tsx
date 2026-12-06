import { useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import { useBranchFilter } from '../../context/BranchContext';
import { cardStyle, inputStyle, Pager, tdStyle, thStyle } from '../audits/auditsUi';
import { subStyle, TableCard, useLoad } from '../operations/opsUi';
import { ago, api, num, plural, type DeviceList, type DeviceState, type DeviceSummary } from './devicesApi';
import { Battery, cardGrid, dotColor, INDIGO, Pill, STATE } from './devicesUi';

export interface DeviceFilters {
  state: '' | DeviceState;
  model: string;
  appVersion: string;
  q: string;
}

export const deviceParams = (f: DeviceFilters, branchId: string) => ({
  ...(branchId && { branchId }),
  ...(f.state && { state: f.state }),
  ...(f.model && { model: f.model }),
  ...(f.appVersion && { appVersion: f.appVersion }),
  ...(f.q.trim() && { q: f.q.trim() }),
});

export function HandheldsView({ summary, filters, onFilters, tick }: { summary: DeviceSummary; filters: DeviceFilters; onFilters: (f: DeviceFilters) => void; tick: number }) {
  const { branchId, setBranch, canViewAll } = useBranchFilter();
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ ...deviceParams(filters, branchId), page: String(page) }).toString();
  const { data, error, reload } = useLoad(() => api<DeviceList>(`/api/devices?${query}`), query, tick);
  const set = (patch: Partial<DeviceFilters>) => {
    setPage(1);
    onFilters({ ...filters, ...patch });
  };

  const cards = [
    { state: 'online', label: 'Online', value: summary.online, sub: `of ${plural(summary.total, 'handheld')}` },
    { state: 'syncing', label: 'Syncing now', value: summary.syncing, sub: `${plural(summary.syncingScans, 'scan')} uploading` },
    { state: 'offline', label: 'Offline', value: summary.offline, sub: `${num(summary.offlineOverDay)} not seen for over 24 h` },
    { state: 'disabled', label: 'Disabled', value: summary.disabled, sub: summary.wiping ? `${plural(summary.wiping, 'wipe')} in progress` : 'no wipe in progress' },
  ] as const;

  return (
    <>
      <div style={cardGrid}>
        {cards.map((c) => {
          const on = filters.state === c.state;
          return (
            <button
              key={c.state}
              type="button"
              aria-pressed={on}
              onClick={() => set({ state: on ? '' : c.state })}
              style={{ ...cardStyle, gap: 4, padding: 16, textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer', borderColor: on ? INDIGO : '#E3E8F0' }}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#4A5A78' }}>
                <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 999, background: dotColor(STATE[c.state].tone) }} />
                {c.label}
              </span>
              <span className="tabular-nums" style={{ fontSize: 26, fontWeight: 800 }}>{num(c.value)}</span>
              <span style={{ fontSize: 12, color: '#5B6B88' }}>{c.sub}</span>
            </button>
          );
        })}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input type="search" aria-label="Search handhelds" placeholder="Search name, serial or user" value={filters.q} maxLength={60} onChange={(e) => set({ q: e.target.value })} style={{ ...inputStyle, flex: '1 1 200px' }} />
        <select aria-label="Filter by branch" value={branchId} onChange={(e) => setBranch(e.target.value)} style={inputStyle}>
          {canViewAll && <option value="">Branch: All</option>}
          {summary.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <select aria-label="Filter by status" value={filters.state} onChange={(e) => set({ state: e.target.value as DeviceFilters['state'] })} style={inputStyle}>
          <option value="">Status: All</option>
          {(Object.keys(STATE) as DeviceState[]).map((s) => <option key={s} value={s}>{STATE[s].label}</option>)}
        </select>
        <select aria-label="Filter by model" value={filters.model} onChange={(e) => set({ model: e.target.value })} style={inputStyle}>
          <option value="">Model: All</option>
          {summary.models.map((m) => <option key={m} value={m}>Chainway {m}</option>)}
        </select>
        <select aria-label="Filter by app version" value={filters.appVersion} onChange={(e) => set({ appVersion: e.target.value })} style={inputStyle}>
          <option value="">App version: All</option>
          {summary.appVersions.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void reload()} />
      ) : !data ? (
        <TableSkeleton rows={8} columns={8} />
      ) : data.rows.length === 0 ? (
        <EmptyState module="devices" message="No handheld matches these filters." />
      ) : (
        <TableCard label="Handhelds" minWidth={860}>
          <thead>
            <tr>
              {['Handheld', 'Status', 'Signed in', 'Branch', 'Battery', 'App'].map((h) => <th key={h} style={thStyle}>{h}</th>)}
              <th style={{ ...thStyle, textAlign: 'right' }}>Waiting to sync</th>
              <th style={thStyle}>Last seen</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.id}>
                <td style={tdStyle}>
                  <Link to={`/devices/handhelds/${r.id}`} style={{ fontWeight: 700, color: '#1F5EFF', textDecoration: 'none' }}>{r.name}</Link>
                  <span style={subStyle}>Chainway {r.model}</span>
                </td>
                <td style={tdStyle}>
                  <Pill tone={STATE[r.state].tone} dot>{STATE[r.state].label}</Pill>
                  {r.wipe && <span style={{ ...subStyle, color: '#A61B1B' }}>{r.wipe === 'approved' ? 'Wipe on next contact' : 'Wipe waiting approval'}</span>}
                </td>
                <td style={tdStyle}>{r.user ?? '—'}</td>
                <td style={tdStyle}>{r.branch}</td>
                <td style={tdStyle}><Battery pct={r.battery} charging={r.charging} /></td>
                <td style={{ ...tdStyle, color: r.outdated ? '#B42318' : undefined, fontWeight: r.outdated ? 700 : 400 }}>
                  {r.appVersion ?? '—'}{r.isPilot ? ' pilot' : ''}{r.outdated && <span className="sr-only"> (out of date)</span>}
                </td>
                <td style={{ ...tdStyle, textAlign: 'right' }} className="tabular-nums">{num(r.pending)}</td>
                <td style={tdStyle}>{ago(r.lastSeenAt)}{r.state === 'disabled' && r.reason && <span style={subStyle}>{r.reason}</span>}</td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      )}
      {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} label="Handheld pages" />}
    </>
  );
}
