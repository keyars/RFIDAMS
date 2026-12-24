import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';

interface SelfVerifyData {
  companyName: string;
  recipientName: string;
  status: 'pending' | 'confirmed' | 'reported_issue' | 'expired';
  conditionReported: string | null;
  note: string | null;
  expiresAt: string;
  respondedAt: string | null;
  asset: {
    code: string;
    name: string;
    serialNumber: string | null;
    category: string;
    branch: string;
    location: string;
  };
}

export function SelfVerifyPage() {
  const { token = '' } = useParams();
  const [data, setData] = useState<SelfVerifyData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showIssue, setShowIssue] = useState(false);
  const [condition, setCondition] = useState<'good' | 'fair' | 'damaged' | 'missing'>('damaged');
  const [note, setNote] = useState('');
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`/api/public/self-verify/${encodeURIComponent(token)}`, { cache: 'no-store' })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'Verification link not found.');
        return j as SelfVerifyData;
      })
      .then((res) => { if (alive) setData(res); })
      .catch((e: Error) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, [token]);

  const submit = async (action: 'confirm' | 'report_issue') => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch(`/api/public/self-verify/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          condition: action === 'confirm' ? 'good' : condition,
          note: note.trim() || undefined,
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Could not submit verification.');
      setDoneMsg(
        action === 'confirm'
          ? 'Thank you! Your custody confirmation has been recorded.'
          : 'Issue reported. The asset team has been notified automatically.',
      );
      setData((prev) => prev ? { ...prev, status: action === 'confirm' ? 'confirmed' : 'reported_issue', respondedAt: new Date().toISOString() } : prev);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not submit verification.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', background: '#F1F5F9', padding: '24px 16px', fontFamily: 'system-ui, -apple-system, sans-serif' }}>
      <div style={{ maxWidth: 480, margin: '0 auto', background: '#FFFFFF', borderRadius: 16, overflow: 'hidden', boxShadow: '0 8px 30px rgba(15,23,42,0.08)', border: '1px solid #E2E8F0' }}>
        <div style={{ background: '#0F172A', padding: '20px 24px', color: '#FFFFFF' }}>
          <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: 1.2, color: '#2DD4BF', textTransform: 'uppercase' }}>
            ASSET LITE · 1-Click Asset Verification
          </div>
          <h1 style={{ margin: '6px 0 0', fontSize: 20, fontWeight: 800 }}>
            {data?.companyName ?? 'Custody Verification'}
          </h1>
        </div>

        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {err && (
            <div style={{ padding: '12px 14px', borderRadius: 10, background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', fontSize: 13 }}>
              {err}
            </div>
          )}

          {!data && !err && (
            <div style={{ padding: 20, textAlign: 'center', color: '#64748B', fontSize: 14 }}>Loading verification request…</div>
          )}

          {data && (
            <>
              <div style={{ fontSize: 14, color: '#334155', lineHeight: 1.5 }}>
                Hi <strong>{data.recipientName}</strong>, please confirm that the following asset is still in your custody:
              </div>

              <div style={{ background: '#F8FAFC', border: '1px solid #CBD5E1', borderRadius: 12, padding: 16, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#0F766E' }}>{data.asset.code}</div>
                <div style={{ fontSize: 17, fontWeight: 800, color: '#0F172A' }}>{data.asset.name}</div>
                <div style={{ fontSize: 13, color: '#475569' }}>
                  {data.asset.category} · {data.asset.branch} ({data.asset.location})
                </div>
                {data.asset.serialNumber && (
                  <div style={{ fontSize: 12, color: '#64748B' }}>Serial: {data.asset.serialNumber}</div>
                )}
              </div>

              {doneMsg ? (
                <div style={{ padding: 16, borderRadius: 12, background: '#ECFDF5', border: '1px solid #A7F3D0', color: '#065F46', fontSize: 14, fontWeight: 600 }}>
                  {doneMsg}
                </div>
              ) : data.status === 'confirmed' ? (
                <div style={{ padding: 16, borderRadius: 12, background: '#ECFDF5', border: '1px solid #A7F3D0', color: '#065F46', fontSize: 14 }}>
                  <strong>Already confirmed.</strong> Thank you for verifying this asset.
                </div>
              ) : data.status === 'reported_issue' ? (
                <div style={{ padding: 16, borderRadius: 12, background: '#FFFBEB', border: '1px solid #FDE68A', color: '#92400E', fontSize: 14 }}>
                  <strong>Issue already reported</strong> ({data.conditionReported ?? 'issue'}). The operations team has been notified.
                </div>
              ) : data.status === 'expired' ? (
                <div style={{ padding: 16, borderRadius: 12, background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', fontSize: 14 }}>
                  This verification link has expired. Please request a fresh link from your Asset Officer.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void submit('confirm')}
                    style={{
                      width: '100%', padding: '14px 16px', borderRadius: 12, border: 0, cursor: 'pointer',
                      background: '#0F766E', color: '#FFFFFF', fontSize: 15, fontWeight: 700,
                      opacity: busy ? 0.6 : 1,
                    }}
                  >
                    {busy ? 'Submitting…' : 'Yes, I Have This Asset (Good Condition)'}
                  </button>

                  {!showIssue ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setShowIssue(true)}
                      style={{
                        width: '100%', padding: '12px 16px', borderRadius: 12, border: '1px solid #CBD5E1',
                        background: '#FFFFFF', color: '#991B1B', fontSize: 14, fontWeight: 700, cursor: 'pointer',
                      }}
                    >
                      Report Issue / Damaged / Missing
                    </button>
                  ) : (
                    <div style={{ border: '1px solid #FECACA', background: '#FFF5F5', borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: '#991B1B' }}>Report Asset Issue</div>
                      <select
                        value={condition}
                        onChange={(e) => setCondition(e.target.value as 'good' | 'fair' | 'damaged' | 'missing')}
                        style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 14 }}
                      >
                        <option value="damaged">Damaged / Needs Repair</option>
                        <option value="missing">Missing / Do Not Have It</option>
                        <option value="fair">Working with Minor Issue</option>
                      </select>
                      <textarea
                        rows={3}
                        placeholder="Add details (optional)…"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 14, resize: 'vertical' }}
                      />
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void submit('report_issue')}
                          style={{ flex: 1, padding: '11px 14px', borderRadius: 10, border: 0, background: '#B91C1C', color: '#FFFFFF', fontWeight: 700, fontSize: 14, cursor: 'pointer' }}
                        >
                          Submit Report
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setShowIssue(false)}
                          style={{ padding: '11px 14px', borderRadius: 10, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#334155', fontWeight: 600, fontSize: 14, cursor: 'pointer' }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
