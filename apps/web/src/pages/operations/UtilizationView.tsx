import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { getIndustryTerminology } from '../../config/industryPresets';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { Button } from '../../components/primitives/Button';
import { ModalWindow } from '../../components/overlay/ModalWindow';

interface UtilizationResponse {
  summary: {
    portfolioUptimePct: number;
    avgMttrHours: number;
    avgMtbfDays: number;
    idleHighValueCount: number;
    openBreakdowns: number;
    slaBreaches: number;
    totalTco: number;
    currency: string;
  };
  assets: Array<{
    assetId: string;
    assetCode: string;
    assetName: string;
    branchName: string;
    locationName: string;
    riskTier: string;
    sanitizationStatus: 'ready' | 'in_use' | 'needs_sanitization' | 'in_sterilization' | 'quarantined';
    usageCount: number;
    totalUsageHours: number;
    lastUsedAt: string | null;
    daysSinceUsed: number | null;
    isIdle: boolean;
    purchaseCost: number;
    contractSpend: number;
    repairCost: number;
    tco: number;
    costPerUse: number | null;
    repairRatioPct: number;
    recommendation: 'replace_review' | 'watch' | 'healthy';
    uptimePct: number;
    downtimeCount: number;
    currency: string;
  }>;
  downtimeLogs: Array<{
    id: string;
    assetId: string;
    assetCode: string;
    assetName: string;
    locationName: string;
    reportedAt: string;
    vendorRespondedAt: string | null;
    restoredAt: string | null;
    downtimeHours: number;
    responseHours: number | null;
    vendorName: string | null;
    slaTargetHours: number | null;
    slaBreached: boolean;
    cause: string | null;
    resolution: string | null;
    repairCost: number;
    currency: string;
    status: 'open' | 'vendor_responded' | 'restored';
  }>;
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

function fmtMoney(n: number, cur: string) {
  return `${cur} ${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

export function UtilizationView({ branchId, tick }: { branchId: string; tick: number }) {
  const { user, hasPermission } = useAuth();
  const term = getIndustryTerminology(user?.industryType, user?.industryConfig);
  const canManage = hasPermission('asset.update') || hasPermission('maintenance.manage') || hasPermission('checkout.manage');

  const [data, setData] = useState<UtilizationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [onlyIdle, setOnlyIdle] = useState(false);

  const [dtOpen, setDtOpen] = useState(false);
  const [dtAssetId, setDtAssetId] = useState('');
  const [dtVendor, setDtVendor] = useState('');
  const [dtSla, setDtSla] = useState('8');
  const [dtCause, setDtCause] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/utilization/summary${branchId ? `?branchId=${branchId}` : ''}`);
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to load utilization & SLA analytics.');
      }
      const json = (await res.json()) as UtilizationResponse;
      setData(json);
      if (!dtAssetId && json.assets.length > 0) setDtAssetId(json.assets[0].assetId);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [branchId, dtAssetId]);

  useEffect(() => {
    void load();
  }, [load, tick]);

  async function logDowntime() {
    if (!dtAssetId || !dtCause.trim()) {
      setError('Select an asset and enter a breakdown cause.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/assets/${dtAssetId}/downtime`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vendorName: dtVendor.trim() || null,
          slaTargetHours: Number(dtSla) || 8,
          cause: dtCause.trim(),
          quarantineAsset: true,
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to log breakdown.');
      }
      setDtOpen(false);
      setDtCause('');
      setDtVendor('');
      setNotice('Breakdown logged and asset flagged as quarantined.');
      await load();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function actDowntime(id: string, action: 'vendor_responded' | 'restored') {
    setError(null);
    try {
      const res = await apiFetch(`/api/utilization/downtime/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          resolution: action === 'restored' ? 'Restored to service' : 'Vendor engineer acknowledged',
          markAssetReady: action === 'restored',
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Could not update breakdown status.');
      }
      setNotice(action === 'restored' ? 'Asset restored to service and marked ready.' : 'Vendor response recorded.');
      await load();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    }
  }

  if (loading && !data) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <CardSkeleton lines={2} />
        <TableSkeleton rows={5} columns={6} />
      </div>
    );
  }

  if (error || !data) {
    return <ErrorBanner message={error || 'Unable to load utilization data.'} onRetry={() => void load()} />;
  }

  const s = data.summary;
  const shownAssets = onlyIdle ? data.assets.filter((a) => a.isIdle) : data.assets;

  const kpis = [
    { label: 'Portfolio Uptime (90d)', value: `${s.portfolioUptimePct}%`, bg: '#F0FDFA', border: '#99F6E4', fg: '#115E59', sub: `MTBF: ${s.avgMtbfDays} days` },
    { label: 'Avg MTTR (Repair Time)', value: `${s.avgMttrHours} hrs`, bg: '#EFF6FF', border: '#93C5FD', fg: '#1E40AF', sub: `${s.openBreakdowns} open · ${s.slaBreaches} SLA breach` },
    { label: 'Idle High-Value (≥ 30d)', value: String(s.idleHighValueCount), bg: '#FFFBEB', border: '#FCD34D', fg: '#92400E', sub: 'Under-utilized equipment alert' },
    { label: 'Total Cost of Ownership', value: fmtMoney(s.totalTco, s.currency), bg: '#F8FAFC', border: '#CBD5E1', fg: '#0F172A', sub: 'Purchase + contracts + repairs' },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {notice && (
        <div role="status" style={{ padding: '10px 14px', borderRadius: 'var(--r-md)', background: 'var(--c-success-bg)', color: 'var(--c-success-fg)', fontSize: 13, fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* KPI Row */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14 }}>
        {kpis.map((k) => (
          <div key={k.label} style={{ background: k.bg, border: `1px solid ${k.border}`, borderRadius: 'var(--r-card)', padding: '14px 16px' }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: k.fg }}>{k.label}</div>
            <div style={{ fontSize: 24, fontWeight: 800, color: k.fg, marginTop: 4 }}>{k.value}</div>
            <div style={{ fontSize: 12, color: k.fg, opacity: 0.85, marginTop: 2 }}>{k.sub}</div>
          </div>
        ))}
      </div>

      {/* Breakdown & Vendor SLA Tracker */}
      <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
            Breakdown SLA &amp; Downtime Tracker ({data.downtimeLogs.length})
          </h2>
          {canManage && (
            <Button variant="primary" onClick={() => setDtOpen(true)}>+ Log Breakdown</Button>
          )}
        </div>
        {data.downtimeLogs.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>No breakdown events recorded yet — 100% uptime!</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                  <th style={{ padding: '8px 10px' }}>Asset</th>
                  <th style={{ padding: '8px 10px' }}>Cause / Vendor</th>
                  <th style={{ padding: '8px 10px' }}>SLA / Response</th>
                  <th style={{ padding: '8px 10px' }}>Downtime</th>
                  <th style={{ padding: '8px 10px' }}>Status</th>
                  {canManage && <th style={{ padding: '8px 10px' }}>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {data.downtimeLogs.map((d) => (
                  <tr key={d.id} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                    <td style={{ padding: '9px 10px' }}>
                      <Link to={`/assets/${d.assetId}/compliance`} style={{ color: 'var(--c-primary)', fontWeight: 700, textDecoration: 'none' }}>{d.assetCode}</Link>
                      <div style={{ fontSize: 12, color: 'var(--c-text-2)' }}>{d.assetName}</div>
                    </td>
                    <td style={{ padding: '9px 10px' }}>
                      <div style={{ fontWeight: 600 }}>{d.cause || '—'}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--c-text-muted)' }}>{d.vendorName || 'Internal team'}</div>
                    </td>
                    <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                      <div>Target: {d.slaTargetHours ?? '—'}h · Resp: {d.responseHours !== null ? `${d.responseHours}h` : 'pending'}</div>
                      {d.slaBreached && (
                        <span style={{ display: 'inline-block', marginTop: 2, padding: '1px 7px', borderRadius: 999, background: '#FEE2E2', color: '#991B1B', fontSize: 11, fontWeight: 700 }}>
                          SLA BREACHED
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>{d.downtimeHours}h</td>
                    <td style={{ padding: '9px 10px', textTransform: 'capitalize', fontWeight: 600 }}>{d.status.replace('_', ' ')}</td>
                    {canManage && (
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', gap: 6 }}>
                          {d.status === 'open' && (
                            <button type="button" onClick={() => void actDowntime(d.id, 'vendor_responded')} style={{ fontSize: 11.5, border: '1px solid var(--c-border)', background: 'var(--c-card)', borderRadius: 6, padding: '4px 8px', cursor: 'pointer' }}>
                              Vendor responded
                            </button>
                          )}
                          {d.status !== 'restored' && (
                            <button type="button" onClick={() => void actDowntime(d.id, 'restored')} style={{ fontSize: 11.5, border: '1px solid #86EFAC', background: '#DCFCE7', color: '#166534', borderRadius: 6, padding: '4px 8px', fontWeight: 600, cursor: 'pointer' }}>
                              Mark restored
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Utilization, TCO & Cost-per-Use */}
      <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
            Utilization, Cost-per-Use &amp; Repair vs. Replace ({shownAssets.length})
          </h2>
          <button
            type="button"
            onClick={() => setOnlyIdle((v) => !v)}
            style={{
              padding: '5px 12px',
              borderRadius: 999,
              border: onlyIdle ? '1px solid #D97706' : '1px solid var(--c-border)',
              background: onlyIdle ? '#FEF3C7' : 'var(--c-card)',
              color: onlyIdle ? '#92400E' : 'var(--c-text-2)',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {onlyIdle ? 'Showing Idle Only ✓' : 'Filter Idle (≥ 30d)'}
          </button>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                <th style={{ padding: '8px 10px' }}>Asset</th>
                <th style={{ padding: '8px 10px' }}>{term.readinessLabel}</th>
                <th style={{ padding: '8px 10px' }}>Uses / Hours</th>
                <th style={{ padding: '8px 10px' }}>Uptime (90d)</th>
                <th style={{ padding: '8px 10px' }}>TCO</th>
                <th style={{ padding: '8px 10px' }}>Cost / Use</th>
                <th style={{ padding: '8px 10px' }}>Alert / Signal</th>
              </tr>
            </thead>
            <tbody>
              {shownAssets.map((a) => (
                <tr key={a.assetId} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                  <td style={{ padding: '9px 10px' }}>
                    <Link to={`/assets/${a.assetId}/custody`} style={{ color: 'var(--c-primary)', fontWeight: 700, textDecoration: 'none' }}>{a.assetCode}</Link>
                    <div style={{ fontSize: 12, color: 'var(--c-text-2)' }}>{a.assetName}</div>
                  </td>
                  <td style={{ padding: '9px 10px', fontSize: 12 }}>{term.readinessLabels[a.sanitizationStatus] ?? a.sanitizationStatus}</td>
                  <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                    <strong>{a.usageCount}</strong> uses · {a.totalUsageHours}h
                    <div style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>{a.daysSinceUsed !== null ? `Last used ${a.daysSinceUsed}d ago` : 'Never logged'}</div>
                  </td>
                  <td style={{ padding: '9px 10px', whiteSpace: 'nowrap', fontWeight: 700, color: a.uptimePct < 98 ? '#B45309' : '#166534' }}>
                    {a.uptimePct}%
                  </td>
                  <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>{fmtMoney(a.tco, a.currency)}</td>
                  <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>{a.costPerUse !== null ? fmtMoney(a.costPerUse, a.currency) : '—'}</td>
                  <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {a.isIdle && (
                        <span style={{ padding: '2px 8px', borderRadius: 999, background: '#FEF3C7', color: '#92400E', fontSize: 11, fontWeight: 700 }}>
                          Idle ≥ 30d
                        </span>
                      )}
                      {a.recommendation === 'replace_review' ? (
                        <span style={{ padding: '2px 8px', borderRadius: 999, background: '#FEE2E2', color: '#991B1B', fontSize: 11, fontWeight: 700 }}>
                          Replace Review ({a.repairRatioPct}%)
                        </span>
                      ) : a.recommendation === 'watch' ? (
                        <span style={{ padding: '2px 8px', borderRadius: 999, background: '#FFF7ED', color: '#9A3412', fontSize: 11, fontWeight: 700 }}>
                          Watch Repair ({a.repairRatioPct}%)
                        </span>
                      ) : !a.isIdle ? (
                        <span style={{ padding: '2px 8px', borderRadius: 999, background: '#DCFCE7', color: '#166534', fontSize: 11, fontWeight: 700 }}>
                          Healthy
                        </span>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <ModalWindow
        open={dtOpen}
        onClose={() => { if (!saving) setDtOpen(false); }}
        module="operations"
        title="Log Equipment Breakdown / Downtime"
        subtitle="Starts vendor SLA clock and optionally quarantines asset"
        width={500}
        footer={
          <>
            <Button variant="secondary" disabled={saving} onClick={() => setDtOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={saving} onClick={() => void logDowntime()}>{saving ? 'Saving…' : 'Log Breakdown'}</Button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <label style={labelStyle}>
            Asset *
            <select style={inputStyle} value={dtAssetId} onChange={(e) => setDtAssetId(e.target.value)}>
              {data.assets.map((a) => (
                <option key={a.assetId} value={a.assetId}>{a.assetCode} - {a.assetName}</option>
              ))}
            </select>
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={labelStyle}>
              Vendor / Service Team
              <input style={inputStyle} value={dtVendor} onChange={(e) => setDtVendor(e.target.value)} placeholder="e.g. OEM Service" />
            </label>
            <label style={labelStyle}>
              SLA Target (hours)
              <input style={inputStyle} type="number" min={1} value={dtSla} onChange={(e) => setDtSla(e.target.value)} />
            </label>
          </div>
          <label style={labelStyle}>
            Breakdown Cause *
            <input style={inputStyle} value={dtCause} onChange={(e) => setDtCause(e.target.value)} placeholder="Describe symptom or fault" />
          </label>
        </div>
      </ModalWindow>
    </div>
  );
}
