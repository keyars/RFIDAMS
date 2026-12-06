import { Link } from 'react-router-dom';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import { cardStyle, disabledStyle, h2Style, Notice, primaryBtn, smallBtn, tdStyle, thStyle } from '../audits/auditsUi';
import { subStyle, useLoad, useSubmit } from '../operations/opsUi';
import { ago, api, type DeviceSummary, type EnrolCode } from './devicesApi';
import { INDIGO_TEXT, INDIGO_TINT, Pill, type Tone } from './devicesUi';

const STATUS: Record<EnrolCode['status'], [string, Tone]> = {
  active: ['Active', 'indigo'], waiting: ['Waiting for approval', 'amber'], used: ['Used', 'green'], expired: ['Expired', 'grey'], cancelled: ['Cancelled', 'grey'],
};

const STEPS = [
  ['Create a one-time code', 'Pick the branch and settings profile. The code works once and expires in 15 minutes.'],
  ['Open the app on the handheld', 'Scan the QR or type the code. The handheld makes its own key pair.'],
  ['Approve the handheld', 'It appears here as Waiting for approval with its serial number.'],
  ['Users sign in with their PIN', 'Only on approved handhelds, and only for branches the user can access.'],
];

export function EnrolmentView({ summary, branchId, tick, onCreate, onChanged }: { summary: DeviceSummary; branchId: string; tick: number; onCreate: () => void; onChanged: (message: string) => void }) {
  const { data, error, reload } = useLoad(() => api<{ codes: EnrolCode[] }>(`/api/devices/enrolment-codes${branchId ? `?branchId=${branchId}` : ''}`), `codes:${branchId}`, tick);
  const action = useSubmit();
  const act = (url: string, message: string) =>
    void action.run(async () => {
      await api(url, 'POST', {});
      onChanged(message);
      await reload();
      action.reset();
    });

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
      <section style={{ ...cardStyle, flex: '1 1 320px' }}>
        <h2 style={h2Style}>How enrolment works</h2>
        <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {STEPS.map(([title, text], i) => (
            <li key={title} style={{ display: 'flex', gap: 12 }}>
              <span aria-hidden="true" style={{ width: 26, height: 26, flex: 'none', borderRadius: 999, background: INDIGO_TINT, color: INDIGO_TEXT, display: 'grid', placeItems: 'center', fontSize: 12, fontWeight: 700 }}>{i + 1}</span>
              <span>
                <span style={{ display: 'block', fontSize: 14, fontWeight: 700 }}>{title}</span>
                <span style={{ fontSize: 13, color: '#4A5A78' }}>{text}</span>
              </span>
            </li>
          ))}
        </ol>
        {summary.can.enrol && <button type="button" style={{ ...primaryBtn, alignSelf: 'flex-start' }} onClick={onCreate}>Create enrolment code</button>}
      </section>

      <section style={{ ...cardStyle, flex: '999 1 480px', minWidth: 0 }}>
        <h2 style={h2Style}>Enrolment codes</h2>
        {action.error && <Notice tone="error">{action.error}</Notice>}
        {error ? (
          <ErrorBanner message={error} onRetry={() => void reload()} />
        ) : !data ? (
          <TableSkeleton rows={4} columns={4} />
        ) : data.codes.length === 0 ? (
          <EmptyState module="devices" message="No enrolment code has been created yet." />
        ) : (
          <div style={{ overflowX: 'auto' }} tabIndex={0}>
            <table style={{ width: '100%', minWidth: 460, borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={thStyle}>Code for</th>
                  <th style={thStyle}>Created by</th>
                  <th style={thStyle}>Status</th>
                  <th style={thStyle}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {data.codes.map((c) => (
                  <tr key={c.id}>
                    <td style={tdStyle}>
                      <strong>{c.branch} · {c.deviceId ? <Link to={`/devices/handhelds/${c.deviceId}`} style={{ color: '#1F5EFF' }}>{c.name}</Link> : c.name}</strong>
                      <span style={subStyle}>{c.serialNumber ? `Serial ${c.serialNumber} · ${ago(c.usedAt)}` : `Created ${ago(c.createdAt)}`}</span>
                    </td>
                    <td style={tdStyle}>{c.by ?? '—'}</td>
                    <td style={tdStyle}><Pill tone={STATUS[c.status][1]}>{STATUS[c.status][0]}</Pill></td>
                    <td style={{ ...tdStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {summary.can.enrol && c.status === 'active' && (
                        <button type="button" style={{ ...disabledStyle(smallBtn, action.busy), color: '#B91C1C' }} disabled={action.busy} aria-label={`Cancel code for ${c.name}`} onClick={() => act(`/api/devices/enrolment-codes/${c.id}/cancel`, `Code for ${c.name} cancelled.`)}>Cancel</button>
                      )}
                      {summary.can.enrol && c.status === 'waiting' && c.deviceId && (
                        <span style={{ display: 'inline-flex', gap: 6 }}>
                          <button type="button" style={disabledStyle(smallBtn, action.busy)} disabled={action.busy} aria-label={`Approve ${c.name}`} onClick={() => act(`/api/devices/${c.deviceId}/approve`, `${c.name} is approved. Users can now sign in on it.`)}>Approve</button>
                          <button type="button" style={{ ...disabledStyle(smallBtn, action.busy), color: '#B91C1C' }} disabled={action.busy} aria-label={`Reject ${c.name}`} onClick={() => act(`/api/devices/${c.deviceId}/reject`, `${c.name} was rejected.`)}>Reject</button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
