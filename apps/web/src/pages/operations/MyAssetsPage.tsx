import { useEffect, useState } from 'react';
import { AppShell } from '../../components/shell/AppShell';
import { api, shortDate } from './operationsApi';
import { Notice, primaryBtn, secondaryBtn, smallBtn } from '../audits/auditsUi';

interface MyAsset {
  id: string;
  assetCode: string;
  name: string;
  status: string;
  condition: string | null;
  trackingMode: string;
  branchName: string;
  locationName: string;
  checkedOutAt: string | null;
  dueAt: string | null;
  lastVerifiedAt: string | null;
}

export function MyAssetsPage() {
  const [employee, setEmployee] = useState<{ code: string; name: string } | null>(null);
  const [assets, setAssets] = useState<MyAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [issueId, setIssueId] = useState<string | null>(null);
  const [issueCond, setIssueCond] = useState<'damaged' | 'missing' | 'fair'>('damaged');
  const [issueNote, setIssueNote] = useState('');

  const load = () => {
    setLoading(true);
    setErr(null);
    api<{ employee: { code: string; name: string } | null; assets: MyAsset[] }>('/api/hybrid/my-assets')
      .then((res) => { setEmployee(res.employee); setAssets(res.assets); setLoading(false); })
      .catch((e: Error) => { setErr(e.message); setLoading(false); });
  };

  useEffect(() => { load(); }, []);

  const submit = async (assetId: string, action: 'confirm' | 'report_issue') => {
    setBusyId(assetId);
    setErr(null);
    setMsg(null);
    try {
      await api(`/api/hybrid/my-assets/${assetId}/confirm`, 'POST', {
        action,
        condition: action === 'confirm' ? 'good' : issueCond,
        note: action === 'report_issue' ? issueNote.trim() || undefined : undefined,
      });
      setIssueId(null);
      setIssueNote('');
      setMsg(action === 'confirm' ? 'Custody confirmed! Thank you.' : 'Issue reported and operations team notified.');
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not submit update.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AppShell activeModule="operations">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 920 }}>
        <div>
          <h1 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 22 }}>My Held Assets</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13.5, color: 'var(--c-text-muted)' }}>
            {employee ? `${employee.name} (${employee.code}) — confirm custody in one tap or report any damage.` : 'Self-service view of assets currently issued to you.'}
          </p>
        </div>

        {msg && <Notice tone="success">{msg}</Notice>}
        {err && <Notice tone="error">{err}</Notice>}

        {loading ? (
          <div style={{ padding: 20, color: 'var(--c-text-muted)', fontSize: 13.5 }}>Loading your assigned assets…</div>
        ) : assets.length === 0 ? (
          <div style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 12, padding: 24, fontSize: 14, color: 'var(--c-text-muted)' }}>
            No assets are currently assigned to your employee profile.
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 14 }}>
            {assets.map((a) => (
              <div key={a.id} style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 14, padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#0F766E' }}>{a.assetCode}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: '#EFF6FF', color: '#1D4ED8' }}>
                    {a.trackingMode.toUpperCase()}
                  </span>
                </div>
                <div style={{ fontSize: 16, fontWeight: 800 }}>{a.name}</div>
                <div style={{ fontSize: 12.5, color: 'var(--c-text-muted)' }}>
                  {a.branchName} · {a.locationName}
                </div>
                <div style={{ fontSize: 12, color: '#475569' }}>
                  {a.dueAt ? `Due: ${shortDate(a.dueAt)}` : 'Assigned custodian'} · Last verified: {a.lastVerifiedAt ? shortDate(a.lastVerifiedAt) : 'Not yet'}
                </div>

                {issueId === a.id ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 6, borderTop: '1px solid #E2E8F0' }}>
                    <select value={issueCond} onChange={(e) => setIssueCond(e.target.value as 'damaged' | 'missing' | 'fair')} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13 }}>
                      <option value="damaged">Damaged / Needs Repair</option>
                      <option value="missing">Missing</option>
                      <option value="fair">Minor Issue</option>
                    </select>
                    <input
                      type="text"
                      placeholder="Short note (optional)…"
                      value={issueNote}
                      onChange={(e) => setIssueNote(e.target.value)}
                      style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13 }}
                    />
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" style={primaryBtn} disabled={busyId === a.id} onClick={() => void submit(a.id, 'report_issue')}>Submit</button>
                      <button type="button" style={secondaryBtn} onClick={() => setIssueId(null)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                    <button type="button" style={{ ...smallBtn, background: '#0F766E', color: '#FFFFFF', border: 0 }} disabled={busyId === a.id} onClick={() => void submit(a.id, 'confirm')}>
                      {busyId === a.id ? 'Saving…' : 'Confirm Custody'}
                    </button>
                    <button type="button" style={smallBtn} onClick={() => setIssueId(a.id)}>Report Issue</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
}
