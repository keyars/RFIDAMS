import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { Button } from '../../components/primitives/Button';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';

interface RecallEvent {
  id: string;
  title: string;
  searchQuery: string;
  serialPrefix: string | null;
  reason: string;
  affectedCount: number;
  status: 'active' | 'resolved';
  createdAt: string;
  resolvedAt: string | null;
  issuedByName: string | null;
  resolvedByName: string | null;
}

interface PreviewAsset {
  id: string;
  assetCode: string;
  name: string;
  serialNumber: string | null;
  udiCode: string | null;
  locationName: string;
  branchName: string;
  sanitizationStatus: string;
  manufacturerName: string | null;
  modelName: string | null;
}

const inputStyle: React.CSSProperties = {
  height: 38,
  padding: '0 10px',
  border: '1px solid var(--c-border-input)',
  borderRadius: 'var(--r-md)',
  fontSize: 13.5,
  background: 'var(--c-card)',
  color: 'var(--c-text)',
};

const labelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
  fontSize: 12.5,
  fontWeight: 600,
  color: 'var(--c-text-2)',
};

export function RecallsView({ tick }: { tick: number }) {
  const { hasPermission } = useAuth();
  const canManage = hasPermission('asset.update') || hasPermission('maintenance.manage');

  const [recalls, setRecalls] = useState<RecallEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [q, setQ] = useState('');
  const [serialPrefix, setSerialPrefix] = useState('');
  const [matches, setMatches] = useState<PreviewAsset[]>([]);
  const [searching, setSearching] = useState(false);

  const [title, setTitle] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/recalls');
      if (!res.ok) throw new Error('Failed to load recall events.');
      setRecalls(((await res.json()) as { recalls: RecallEvent[] }).recalls);
    } catch (e) {
      if (!(e instanceof SessionExpiredError)) setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, tick]);

  useEffect(() => {
    if (q.trim().length < 2) {
      setMatches([]);
      return;
    }
    let alive = true;
    setSearching(true);
    const params = new URLSearchParams({ q: q.trim() });
    if (serialPrefix.trim()) params.set('serialPrefix', serialPrefix.trim());
    apiFetch(`/api/recalls/preview?${params.toString()}`)
      .then(async (res) => {
        if (!res.ok) return [];
        return ((await res.json()) as { matches: PreviewAsset[] }).matches;
      })
      .then((rows) => {
        if (alive) setMatches(rows);
      })
      .catch(() => {
        if (alive) setMatches([]);
      })
      .finally(() => {
        if (alive) setSearching(false);
      });
    return () => { alive = false; };
  }, [q, serialPrefix]);

  async function runQuarantine() {
    if (!title.trim() || !reason.trim() || q.trim().length < 2 || matches.length === 0) {
      setError('Enter a search query matching assets, plus recall title and reason.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/recalls/quarantine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(),
          searchQuery: q.trim(),
          serialPrefix: serialPrefix.trim(),
          reason: reason.trim(),
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Could not execute recall quarantine.');
      }
      const out = (await res.json()) as { affectedCount: number };
      setNotice(`Quarantined ${out.affectedCount} matching asset(s) and notified administrators.`);
      setTitle('');
      setReason('');
      setQ('');
      setSerialPrefix('');
      setMatches([]);
      await load();
    } catch (e) {
      if (!(e instanceof SessionExpiredError)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function resolveRecall(id: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/recalls/${id}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ restoreReady: true }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Could not resolve recall.');
      }
      setNotice('Recall resolved and quarantined assets released back to Ready.');
      await load();
    } catch (e) {
      if (!(e instanceof SessionExpiredError)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      {notice && (
        <div role="status" style={{ padding: '10px 14px', borderRadius: 'var(--r-md)', background: 'var(--c-success-bg)', color: 'var(--c-success-fg)', fontSize: 13, fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* Search & 1-Click Quarantine Broadcast */}
      {canManage && (
        <section style={{ background: 'var(--c-card)', border: '1px solid #FCA5A5', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, color: '#991B1B' }}>
              Manufacturer Recall Search &amp; 1-Click Quarantine
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--c-text-muted)' }}>
              Search by manufacturer, model, asset name, code, serial number, or UDI to preview affected assets and quarantine them in one click.
            </p>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            <label style={labelStyle}>
              Search Manufacturer / Model / Asset *
              <input style={inputStyle} value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Drager, MacBook, MED-VENT" />
            </label>
            <label style={labelStyle}>
              Serial Prefix (optional)
              <input style={inputStyle} value={serialPrefix} onChange={(e) => setSerialPrefix(e.target.value)} placeholder="e.g. SN-2025" />
            </label>
            <label style={labelStyle}>
              Recall / Advisory Title *
              <input style={inputStyle} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. FDA Field Safety Notice #2026-14" />
            </label>
            <label style={labelStyle}>
              Reason / Action Required *
              <input style={inputStyle} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Hold pending firmware / battery swap" />
            </label>
          </div>

          {q.trim().length >= 2 && (
            <div style={{ border: '1px solid var(--c-border)', borderRadius: 10, padding: 12, background: '#FEF2F2' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: matches.length ? 10 : 0 }}>
                <strong style={{ fontSize: 13, color: '#991B1B' }}>
                  {searching ? 'Searching…' : `${matches.length} matching active asset(s)`}
                </strong>
                {matches.length > 0 && (
                  <Button variant="destructive" disabled={busy || !title.trim() || !reason.trim()} onClick={() => void runQuarantine()}>
                    {busy ? 'Quarantining…' : `Quarantine All ${matches.length} Asset(s)`}
                  </Button>
                )}
              </div>
              {matches.length > 0 && (
                <div style={{ maxHeight: 190, overflowY: 'auto', background: '#FFFFFF', borderRadius: 8, border: '1px solid #FECACA' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                    <tbody>
                      {matches.map((m) => (
                        <tr key={m.id} style={{ borderTop: '1px solid #FEE2E2' }}>
                          <td style={{ padding: '7px 10px', fontWeight: 700 }}>{m.assetCode}</td>
                          <td style={{ padding: '7px 10px' }}>{m.name}</td>
                          <td style={{ padding: '7px 10px', color: 'var(--c-text-muted)' }}>{m.locationName}</td>
                          <td style={{ padding: '7px 10px', fontFamily: 'monospace', fontSize: 11.5 }}>{m.serialNumber || m.udiCode || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Recall Event History */}
      <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
          Recall Quarantine History ({recalls.length})
        </h2>
        {loading ? (
          <CardSkeleton lines={3} />
        ) : recalls.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>No recall quarantine events issued yet.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                  <th style={{ padding: '8px 10px' }}>Recall</th>
                  <th style={{ padding: '8px 10px' }}>Criteria</th>
                  <th style={{ padding: '8px 10px' }}>Affected</th>
                  <th style={{ padding: '8px 10px' }}>Status</th>
                  <th style={{ padding: '8px 10px' }}>Issued By</th>
                  {canManage && <th style={{ padding: '8px 10px' }}>Action</th>}
                </tr>
              </thead>
              <tbody>
                {recalls.map((r) => (
                  <tr key={r.id} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                    <td style={{ padding: '9px 10px' }}>
                      <div style={{ fontWeight: 700 }}>{r.title}</div>
                      <div style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>{r.reason}</div>
                    </td>
                    <td style={{ padding: '9px 10px' }}>
                      <code>{r.searchQuery}</code>{r.serialPrefix ? ` · SN: ${r.serialPrefix}*` : ''}
                    </td>
                    <td style={{ padding: '9px 10px', fontWeight: 700 }}>{r.affectedCount} asset(s)</td>
                    <td style={{ padding: '9px 10px' }}>
                      <span style={{
                        padding: '2px 8px', borderRadius: 999, fontSize: 11.5, fontWeight: 700,
                        background: r.status === 'active' ? '#FEE2E2' : '#DCFCE7',
                        color: r.status === 'active' ? '#991B1B' : '#166534',
                        textTransform: 'uppercase',
                      }}>
                        {r.status}
                      </span>
                    </td>
                    <td style={{ padding: '9px 10px', fontSize: 12 }}>
                      {r.issuedByName || 'Admin'}
                      <div style={{ color: 'var(--c-text-muted)' }}>{new Date(r.createdAt).toLocaleDateString()}</div>
                    </td>
                    {canManage && (
                      <td style={{ padding: '9px 10px' }}>
                        {r.status === 'active' ? (
                          <button type="button" disabled={busy} onClick={() => void resolveRecall(r.id)} style={{ fontSize: 12, fontWeight: 600, padding: '4px 10px', borderRadius: 6, border: '1px solid #86EFAC', background: '#DCFCE7', color: '#166534', cursor: 'pointer' }}>
                            Resolve &amp; Release
                          </button>
                        ) : (
                          <Link to="/operations/utilization" style={{ fontSize: 12, color: 'var(--c-primary)', textDecoration: 'none' }}>View assets</Link>
                        )}
                      </td>
                    )}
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
