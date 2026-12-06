import { useState } from 'react';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import { smallBtn, tdStyle, thStyle } from '../audits/auditsUi';
import { Pill, type Tone } from '../devices/devicesUi';
import { subStyle, TableCard, useLoad } from '../operations/opsUi';
import { SecretWindow } from './SecretWindow';
import { api, SIGNS_LABEL, when, type InviteRow } from './usersApi';
import { RoleChip } from './usersUi';

const TONE: Record<InviteRow['state'], { label: string; tone: Tone }> = {
  pending: { label: 'Waiting', tone: 'indigo' },
  expired: { label: 'Expired', tone: 'amber' },
  accepted: { label: 'Accepted', tone: 'green' },
  revoked: { label: 'Cancelled', tone: 'grey' },
};

export function InvitesView({ canManage, tick, onChanged }: { canManage: boolean; tick: number; onChanged: (m: string) => void }) {
  const { data, error, reload } = useLoad(() => api<{ rows: InviteRow[] }>('/api/invites'), 'invites', tick);
  const [link, setLink] = useState<{ name: string; link: string; expiresAt: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const resend = async (r: InviteRow) => {
    try {
      const out = await api<{ link: string; expiresAt: string }>(`/api/invites/${r.id}/resend`, 'POST', {});
      setLink({ name: r.name ?? r.email, ...out });
      void reload();
    } catch (e) { setProblem((e as Error).message); }
  };
  const cancel = async (r: InviteRow) => {
    try {
      await api(`/api/invites/${r.id}/revoke`, 'POST', {});
      onChanged(`Invite for ${r.name ?? r.email} cancelled.`);
    } catch (e) { setProblem((e as Error).message); }
  };

  if (error) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  if (!data) return <TableSkeleton rows={5} columns={6} />;
  if (data.rows.length === 0) return <EmptyState module="users" message="No invites yet. Use “Invite a user” to add someone." />;
  return (
    <>
      {problem && <p role="alert" style={{ color: '#B42318', fontSize: 13, margin: 0 }}>{problem}</p>}
      <TableCard label="Invites" minWidth={860}>
        <thead>
          <tr>{['Person', 'Role', 'Branches', 'Signs in on', 'Status', 'Sent', ''].map((h, i) => <th key={i} style={thStyle}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.id}>
              <td style={tdStyle}><strong>{r.name ?? r.email}</strong><span style={subStyle}>{r.email}</span></td>
              <td style={tdStyle}><RoleChip name={r.role} colour={r.roleColour} /></td>
              <td style={tdStyle}>{r.branches.length ? r.branches.join(', ') : 'All branches'}</td>
              <td style={tdStyle}>{SIGNS_LABEL[r.signsIn]}</td>
              <td style={tdStyle}>
                <Pill tone={TONE[r.state].tone} dot>{TONE[r.state].label}</Pill>
                <span style={subStyle}>{r.state === 'pending' ? `until ${when(r.expiresAt)}` : r.state === 'accepted' ? when(r.acceptedAt) : r.state === 'revoked' ? when(r.revokedAt) : `ended ${when(r.expiresAt)}`}</span>
              </td>
              <td style={tdStyle}>{when(r.sentAt)}<span style={subStyle}>by {r.invitedBy}{r.resendCount ? ` · resent ${r.resendCount}×` : ''}</span></td>
              <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>
                {canManage && (r.state === 'pending' || r.state === 'expired') && (
                  <span style={{ display: 'flex', gap: 6 }}>
                    <button type="button" style={smallBtn} onClick={() => void resend(r)}>New link</button>
                    {r.state === 'pending' && <button type="button" style={smallBtn} onClick={() => void cancel(r)}>Cancel</button>}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </TableCard>
      {link && <SecretWindow title="New invite link" intro={`Send this to ${link.name}. The old link no longer works. This one works once, until ${when(link.expiresAt)}.`} rows={[{ label: 'Invite link', value: link.link }]} warning="Copy it now. For safety it cannot be shown again; make another from this list if needed." onClose={() => setLink(null)} />}
    </>
  );
}
