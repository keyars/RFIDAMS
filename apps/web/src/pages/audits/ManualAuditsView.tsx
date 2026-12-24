import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, shortDate } from '../operations/operationsApi';
import { Notice, secondaryBtn, smallBtn, tdStyle, thStyle } from './auditsUi';

interface LocationSummary {
  locationId: string;
  locationCode: string;
  locationName: string;
  branchName: string;
  totalAssets: number;
  verifiedCount: number;
  presentCount: number;
  inUseCount: number;
  damagedCount: number;
  missingCount: number;
  lastVerifiedAt: string | null;
  lastAuditor: string | null;
}

interface RecentVerification {
  id: string;
  assetId: string;
  assetCode: string;
  assetName: string;
  locationName: string;
  source: string;
  outcome: string;
  note: string | null;
  verifiedAt: string;
  auditor: string;
}

export function ManualAuditsView({ branchId, refreshKey }: { branchId: string | null; refreshKey: number }) {
  const [locations, setLocations] = useState<LocationSummary[]>([]);
  const [recent, setRecent] = useState<RecentVerification[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setErr(null);
    const qs = branchId ? `?branchId=${encodeURIComponent(branchId)}` : '';
    api<{ locations: LocationSummary[]; recent: RecentVerification[] }>(`/api/hybrid/manual-audits${qs}`)
      .then((res) => {
        if (!alive) return;
        setLocations(res.locations);
        setRecent(res.recent);
        setLoading(false);
      })
      .catch((e: Error) => {
        if (!alive) return;
        setErr(e.message);
        setLoading(false);
      });
    return () => { alive = false; };
  }, [branchId, refreshKey]);

  const downloadPdf = async (loc: LocationSummary) => {
    setDownloadingId(loc.locationId);
    setErr(null);
    try {
      const res = await fetch(`/api/hybrid/locations/${loc.locationId}/audit-report.pdf`, { credentials: 'include' });
      if (!res.ok) throw new Error('Could not generate location audit PDF.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Location-Audit-${loc.locationCode}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Download failed.');
    } finally {
      setDownloadingId(null);
    }
  };

  if (err && locations.length === 0) return <Notice tone="error">{err}</Notice>;
  if (loading && locations.length === 0) return <div style={{ padding: 20, fontSize: 13.5, color: '#5A7678' }}>Loading Manual &amp; QR Audit records…</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {err && <Notice tone="error">{err}</Notice>}

      <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 16, overflowX: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h3 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>Location Manual &amp; QR Audit Coverage</h3>
            <p style={{ margin: '3px 0 0', fontSize: 12.5, color: 'var(--c-text-muted)' }}>
              Locations verified via Mobile Manual Checklist, Camera QR, or Employee Self-Verification
            </p>
          </div>
          <span style={{ fontSize: 12, fontWeight: 700, color: '#0F766E' }}>{locations.length} locations with assets</span>
        </div>

        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr>
              <th style={thStyle}>Location</th>
              <th style={thStyle}>Verified</th>
              <th style={thStyle}>Present / In Use</th>
              <th style={thStyle}>Damaged</th>
              <th style={thStyle}>Missing</th>
              <th style={thStyle}>Last Audited</th>
              <th style={thStyle}>Report</th>
            </tr>
          </thead>
          <tbody>
            {locations.map((l) => {
              const pct = l.totalAssets > 0 ? Math.round((l.verifiedCount / l.totalAssets) * 100) : 0;
              return (
                <tr key={l.locationId}>
                  <td style={tdStyle}>
                    <strong>{l.locationName}</strong>
                    <div style={{ fontSize: 11.5, color: '#64748B' }}>{l.locationCode} · {l.branchName}</div>
                  </td>
                  <td style={tdStyle}>
                    <strong>{l.verifiedCount} / {l.totalAssets}</strong> <span style={{ color: '#0F766E', fontWeight: 700 }}>({pct}%)</span>
                  </td>
                  <td style={tdStyle}><span style={{ color: '#065F46', fontWeight: 700 }}>{l.presentCount + l.inUseCount}</span></td>
                  <td style={tdStyle}><span style={{ color: l.damagedCount > 0 ? '#B45309' : '#94A3B8', fontWeight: 700 }}>{l.damagedCount}</span></td>
                  <td style={tdStyle}><span style={{ color: l.missingCount > 0 ? '#B91C1C' : '#94A3B8', fontWeight: 700 }}>{l.missingCount}</span></td>
                  <td style={tdStyle}>
                    {l.lastVerifiedAt ? (
                      <>
                        {shortDate(l.lastVerifiedAt)}
                        {l.lastAuditor && <div style={{ fontSize: 11, color: '#64748B' }}>by {l.lastAuditor}</div>}
                      </>
                    ) : <span style={{ color: '#94A3B8' }}>Not yet</span>}
                  </td>
                  <td style={tdStyle}>
                    <button
                      type="button"
                      style={smallBtn}
                      disabled={downloadingId === l.locationId}
                      onClick={() => void downloadPdf(l)}
                    >
                      {downloadingId === l.locationId ? 'Generating…' : 'Audit PDF'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 16, overflowX: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 15 }}>Recent Manual &amp; QR Verification Activity ({recent.length})</h3>
          <Link to="/operations/checkouts" style={{ ...secondaryBtn, textDecoration: 'none', padding: '6px 12px', fontSize: 12 }}>Open Tagless Checklist</Link>
        </div>
        {recent.length === 0 ? (
          <div style={{ padding: 16, fontSize: 13, color: 'var(--c-text-muted)' }}>No manual or QR verifications recorded yet.</div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr>
                <th style={thStyle}>Asset</th>
                <th style={thStyle}>Location</th>
                <th style={thStyle}>Outcome</th>
                <th style={thStyle}>Method / Auditor</th>
                <th style={thStyle}>Note</th>
                <th style={thStyle}>Date</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((r) => (
                <tr key={r.id}>
                  <td style={tdStyle}>
                    <Link to={`/assets/${r.assetId}/custody`} style={{ color: '#0F766E', fontWeight: 700, textDecoration: 'none' }}>
                      {r.assetCode}
                    </Link>
                    <div style={{ fontSize: 11.5, color: '#475569' }}>{r.assetName}</div>
                  </td>
                  <td style={tdStyle}>{r.locationName || '—'}</td>
                  <td style={tdStyle}>
                    <span style={{
                      padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700,
                      background: r.outcome === 'missing' ? '#FEF2F2' : r.outcome === 'damaged' ? '#FEF3C7' : '#ECFDF5',
                      color: r.outcome === 'missing' ? '#991B1B' : r.outcome === 'damaged' ? '#92400E' : '#065F46',
                    }}>
                      {r.outcome.replace('_', ' ').toUpperCase()}
                    </span>
                  </td>
                  <td style={tdStyle}>
                    {r.source === 'qr_scan' ? 'Camera QR' : r.source === 'self_verify' ? '1-Click Self-Verify' : 'Manual Checklist'}
                    <div style={{ fontSize: 11, color: '#64748B' }}>{r.auditor}</div>
                  </td>
                  <td style={tdStyle}>{r.note || '—'}</td>
                  <td style={tdStyle}>{shortDate(r.verifiedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
