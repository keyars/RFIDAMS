import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { cardStyle, h2Style, tdStyle, thStyle } from '../audits/auditsUi';
import { INDIGO } from '../devices/devicesUi';
import { TableCard, useLoad } from '../operations/opsUi';
import { api, plural, SCOPE_LABEL, type Matrix, type RoleCard } from './usersApi';

export function RolesView({ tick }: { tick: number }) {
  const [view, setView] = useState<'cards' | 'matrix'>('cards');
  return (
    <>
      <div role="group" aria-label="Roles view" style={{ display: 'flex', gap: 6 }}>
        {(['cards', 'matrix'] as const).map((v) => (
          <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} style={{ height: 34, padding: '0 14px', borderRadius: 999, border: `1px solid ${view === v ? INDIGO : '#E3E8F0'}`, background: view === v ? '#EEEDFC' : '#FFFFFF', font: '600 13px Inter, sans-serif', cursor: 'pointer' }}>
            {v === 'cards' ? 'Roles' : 'Who can do what'}
          </button>
        ))}
      </div>
      {view === 'cards' ? <Cards tick={tick} /> : <MatrixTable tick={tick} />}
    </>
  );
}

function Cards({ tick }: { tick: number }) {
  const { data, error, reload } = useLoad(() => api<{ roles: RoleCard[]; canManage: boolean }>('/api/roles'), 'roles', tick);
  if (error) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  if (!data) return <CardSkeleton lines={4} />;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12 }}>
      {data.roles.map((r) => (
        <Link key={r.id} to={`/roles/${r.id}`} style={{ ...cardStyle, textDecoration: 'none', color: 'inherit', gap: 6, borderTop: `4px solid ${r.colour ?? '#475569'}` }}>
          <h2 style={h2Style}>{r.name}</h2>
          <span style={{ fontSize: 12, color: '#5B6B88', minHeight: 32 }}>{r.description ?? ''}</span>
          <span style={{ fontSize: 13 }}>{plural(r.users, 'user')} · {plural(r.permissions, 'permission')}</span>
          <span style={{ fontSize: 12, color: '#5B6B88' }}>{SCOPE_LABEL[r.dataScope] ?? r.dataScope} · {r.builtIn ? 'Built in' : 'Custom'}</span>
        </Link>
      ))}
    </div>
  );
}

const MARK = { full: ['●', 'Full access', '#126B34'], own: ['◐', 'Own branches only', '#8A4B00'], none: ['—', 'No access', '#94A3B8'] } as const;

function MatrixTable({ tick }: { tick: number }) {
  const { data, error, reload } = useLoad(() => api<Matrix>('/api/roles/matrix'), 'matrix', tick);
  if (error) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  if (!data) return <CardSkeleton lines={6} />;
  return (
    <>
      <p style={{ margin: 0, fontSize: 12, color: '#5B6B88' }}>● full access · ◐ own branches only · — none. Second-person approval is marked ✱.</p>
      <TableCard label="Who can do what" minWidth={760}>
        <thead>
          <tr>
            <th style={thStyle}>Permission</th>
            {data.roles.map((r) => <th key={r.id} style={{ ...thStyle, textAlign: 'center' }}><Link to={`/roles/${r.id}`} style={{ color: '#0B1B3F' }}>{r.name}</Link></th>)}
          </tr>
        </thead>
        {data.modules.map((m) => (
          <tbody key={m.module}>
            <tr><td colSpan={data.roles.length + 1} style={{ ...tdStyle, background: '#F7F9FC', fontWeight: 700, textTransform: 'capitalize' }}>{m.module}</td></tr>
            {m.permissions.map((p) => (
              <tr key={p.key}>
                <td style={tdStyle}>{p.label}{p.secondPerson && <span title="Needs a second person to approve"> ✱</span>}</td>
                {data.roles.map((r) => {
                  const [mark, label, colour] = MARK[p.levels[r.id] ?? 'none'];
                  return <td key={r.id} style={{ ...tdStyle, textAlign: 'center', color: colour }}><span aria-label={label}>{mark}</span></td>;
                })}
              </tr>
            ))}
          </tbody>
        ))}
      </TableCard>
    </>
  );
}
