import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { getIndustryTerminology } from '../../config/industryPresets';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { downloadHistoryCardPdf } from '../assets/AssetComplianceTab';

interface ComplianceSummaryResponse {
  today: string;
  summary: {
    overdueCalibrations: number;
    dueSoonCalibrations: number;
    validCalibrations: number;
    expiring30: number;
    expiring60: number;
    expiring90: number;
    expiredContracts: number;
    activeContracts: number;
    totalAnnualSpend: number;
    currency: string;
  };
  contracts: Array<{
    id: string;
    assetId: string;
    assetCode: string;
    assetName: string;
    branchName: string;
    locationName: string;
    riskTier: string;
    contractType: string;
    contractNumber: string | null;
    vendorName: string;
    startDate: string;
    endDate: string;
    daysRemaining: number;
    annualCost: number | null;
    currency: string;
    slaResponseHours: number | null;
    slaUptimePct: number | null;
    status: string;
    effectiveStatus: string;
  }>;
  calibrations: Array<{
    assetId: string;
    assetCode: string;
    assetName: string;
    branchName: string;
    locationName: string;
    riskTier: string;
    sanitizationStatus: string;
    lastCalibratedAt: string | null;
    nextCalibrationDue: string | null;
    calibrationStatus: 'overdue' | 'due_soon' | 'valid' | 'not_required';
    daysToDue: number | null;
    latestCertNumber: string | null;
    latestResult: string | null;
    latestLabName: string | null;
  }>;
}

const CONTRACT_LABEL: Record<string, string> = {
  warranty: 'Warranty',
  amc: 'AMC',
  cmc: 'CMC',
  calibration: 'Calibration',
  insurance: 'Insurance',
  lease: 'Lease',
};

function fmtDate(v: string | null): string {
  if (!v) return '—';
  const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function pillBtn(active: boolean): React.CSSProperties {
  return {
    padding: '5px 12px',
    borderRadius: 999,
    border: active ? '1px solid #006A71' : '1px solid var(--c-border)',
    background: active ? '#006A71' : 'var(--c-card)',
    color: active ? '#FFFFFF' : 'var(--c-text-2)',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  };
}

export function ComplianceView({ branchId, tick }: { branchId: string; tick: number }) {
  const { user } = useAuth();
  const term = getIndustryTerminology(user?.industryType, user?.industryConfig);
  const [data, setData] = useState<ComplianceSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [calFilter, setCalFilter] = useState<'all' | 'overdue' | 'due_soon' | 'valid'>('all');
  const [windowDays, setWindowDays] = useState<number>(90);
  const [contractType, setContractType] = useState<string>('all');
  const [pdfBusyId, setPdfBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (branchId) params.set('branchId', branchId);
      params.set('windowDays', String(windowDays));
      if (contractType !== 'all') params.set('contractType', contractType);
      if (calFilter !== 'all') params.set('calibrationStatus', calFilter);
      const res = await apiFetch(`/api/compliance/summary?${params.toString()}`);
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to load coverage & calibration summary.');
      }
      setData((await res.json()) as ComplianceSummaryResponse);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [branchId, windowDays, contractType, calFilter]);

  useEffect(() => {
    void load();
  }, [load, tick]);

  if (loading && !data) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <CardSkeleton lines={2} />
        <TableSkeleton rows={5} columns={6} />
      </div>
    );
  }

  if (error || !data) {
    return <ErrorBanner message={error || 'Unable to load compliance summary.'} onRetry={() => void load()} />;
  }

  const s = data.summary;
  const kpis = [
    { label: 'Calibration Overdue (Lockout)', value: String(s.overdueCalibrations), bg: '#FEF2F2', border: '#FCA5A5', fg: '#991B1B', sub: 'Remove from clinical use' },
    { label: 'Calibration Due ≤ 30d', value: String(s.dueSoonCalibrations), bg: '#FFFBEB', border: '#FCD34D', fg: '#92400E', sub: `${s.validCalibrations} valid & compliant` },
    { label: 'Contracts Expiring ≤ 30d / 90d', value: `${s.expiring30} / ${s.expiring90}`, bg: '#FFF7ED', border: '#FDBA74', fg: '#9A3412', sub: `${s.expiredContracts} expired` },
    { label: 'Active Annual Contract Spend', value: `${s.currency} ${s.totalAnnualSpend.toLocaleString('en-US', { maximumFractionDigits: 0 })}`, bg: '#F0FDFA', border: '#99F6E4', fg: '#115E59', sub: `${s.activeContracts} active contracts` },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* KPI cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14 }}>
        {kpis.map((k) => (
          <div key={k.label} style={{ background: k.bg, border: `1px solid ${k.border}`, borderRadius: 'var(--r-card)', padding: '14px 16px' }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: k.fg }}>{k.label}</div>
            <div style={{ fontSize: 24, fontWeight: 800, color: k.fg, marginTop: 4 }}>{k.value}</div>
            <div style={{ fontSize: 12, color: k.fg, opacity: 0.85, marginTop: 2 }}>{k.sub}</div>
          </div>
        ))}
      </div>

      {/* 1. Calibration Compliance & Lockout Watchlist */}
      <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
            Calibration Compliance &amp; Lockout Watchlist ({data.calibrations.length})
          </h2>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {(['all', 'overdue', 'due_soon', 'valid'] as const).map((f) => (
              <button key={f} type="button" style={pillBtn(calFilter === f)} onClick={() => setCalFilter(f)}>
                {f === 'all' ? 'All' : f === 'overdue' ? 'Overdue' : f === 'due_soon' ? 'Due Soon' : 'Valid'}
              </button>
            ))}
          </div>
        </div>
        {data.calibrations.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>No assets match this calibration filter.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                  <th style={{ padding: '8px 10px' }}>Asset</th>
                  <th style={{ padding: '8px 10px' }}>Location</th>
                  <th style={{ padding: '8px 10px' }}>Risk Tier</th>
                  <th style={{ padding: '8px 10px' }}>Next Due</th>
                  <th style={{ padding: '8px 10px' }}>Status</th>
                  <th style={{ padding: '8px 10px' }}>Latest Cert</th>
                  <th style={{ padding: '8px 10px' }}>History Card</th>
                </tr>
              </thead>
              <tbody>
                {data.calibrations.map((c) => {
                  const badge =
                    c.calibrationStatus === 'overdue'
                      ? { bg: '#FEE2E2', fg: '#991B1B', label: `OVERDUE (${Math.abs(c.daysToDue ?? 0)}d)` }
                      : c.calibrationStatus === 'due_soon'
                        ? { bg: '#FEF3C7', fg: '#92400E', label: `Due in ${c.daysToDue ?? 0}d` }
                        : c.calibrationStatus === 'valid'
                          ? { bg: '#DCFCE7', fg: '#166534', label: `Valid (${c.daysToDue ?? 0}d)` }
                          : { bg: '#EEF2F6', fg: '#475569', label: 'Unscheduled' };
                  return (
                    <tr key={c.assetId} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                      <td style={{ padding: '9px 10px' }}>
                        <Link to={`/assets/${c.assetId}/compliance`} style={{ color: 'var(--c-primary)', fontWeight: 700, textDecoration: 'none' }}>
                          {c.assetCode}
                        </Link>
                        <div style={{ fontSize: 12, color: 'var(--c-text-2)' }}>{c.assetName}</div>
                      </td>
                      <td style={{ padding: '9px 10px' }}>{c.locationName}</td>
                      <td style={{ padding: '9px 10px' }}>{term.riskLabels[c.riskTier as keyof typeof term.riskLabels] ?? c.riskTier.replace('_', '-')}</td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>{fmtDate(c.nextCalibrationDue)}</td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                        <span style={{ padding: '2px 8px', borderRadius: 999, background: badge.bg, color: badge.fg, fontSize: 11.5, fontWeight: 700 }}>{badge.label}</span>
                      </td>
                      <td style={{ padding: '9px 10px', fontFamily: 'monospace', fontSize: 12 }}>{c.latestCertNumber || '—'}</td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                        <button
                          type="button"
                          disabled={pdfBusyId === c.assetId}
                          onClick={() => {
                            setPdfBusyId(c.assetId);
                            downloadHistoryCardPdf(c.assetId, c.assetCode)
                              .catch((e: Error) => setError(e.message))
                              .finally(() => setPdfBusyId(null));
                          }}
                          style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid var(--c-border)', background: 'var(--c-card)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                        >
                          {pdfBusyId === c.assetId ? 'PDF…' : 'History Card PDF'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2. Coverage & AMC/CMC Expiry Watchlist */}
      <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
            Coverage &amp; AMC / CMC Expiry Watchlist ({data.contracts.length})
          </h2>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {([30, 60, 90, 3650] as const).map((w) => (
              <button key={w} type="button" style={pillBtn(windowDays === w)} onClick={() => setWindowDays(w)}>
                {w === 3650 ? 'All' : `≤ ${w}d`}
              </button>
            ))}
            <select
              value={contractType}
              onChange={(e) => setContractType(e.target.value)}
              style={{ height: 30, borderRadius: 999, border: '1px solid var(--c-border)', padding: '0 10px', fontSize: 12, background: 'var(--c-card)' }}
            >
              <option value="all">All Types</option>
              <option value="amc">AMC</option>
              <option value="cmc">CMC</option>
              <option value="warranty">Warranty</option>
              <option value="calibration">Calibration</option>
              <option value="insurance">Insurance</option>
              <option value="lease">Lease</option>
            </select>
          </div>
        </div>
        {data.contracts.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>No contracts expiring within this window.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                  <th style={{ padding: '8px 10px' }}>Asset</th>
                  <th style={{ padding: '8px 10px' }}>Type</th>
                  <th style={{ padding: '8px 10px' }}>Vendor / Contract #</th>
                  <th style={{ padding: '8px 10px' }}>End Date</th>
                  <th style={{ padding: '8px 10px' }}>Days Left</th>
                  <th style={{ padding: '8px 10px' }}>Annual Cost</th>
                  <th style={{ padding: '8px 10px' }}>SLA</th>
                </tr>
              </thead>
              <tbody>
                {data.contracts.map((ct) => {
                  const badge =
                    ct.daysRemaining < 0
                      ? { bg: '#FEE2E2', fg: '#991B1B', label: `${Math.abs(ct.daysRemaining)}d expired` }
                      : ct.daysRemaining <= 30
                        ? { bg: '#FEE2E2', fg: '#991B1B', label: `${ct.daysRemaining}d left` }
                        : ct.daysRemaining <= 60
                          ? { bg: '#FEF3C7', fg: '#92400E', label: `${ct.daysRemaining}d left` }
                          : { bg: '#DCFCE7', fg: '#166534', label: `${ct.daysRemaining}d left` };
                  return (
                    <tr key={ct.id} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                      <td style={{ padding: '9px 10px' }}>
                        <Link to={`/assets/${ct.assetId}/compliance`} style={{ color: 'var(--c-primary)', fontWeight: 700, textDecoration: 'none' }}>
                          {ct.assetCode}
                        </Link>
                        <div style={{ fontSize: 12, color: 'var(--c-text-2)' }}>{ct.assetName}</div>
                      </td>
                      <td style={{ padding: '9px 10px', fontWeight: 700 }}>{CONTRACT_LABEL[ct.contractType] ?? ct.contractType}</td>
                      <td style={{ padding: '9px 10px' }}>
                        <div style={{ fontWeight: 600 }}>{ct.vendorName}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--c-text-muted)' }}>{ct.contractNumber || '—'}</div>
                      </td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>{fmtDate(ct.endDate)}</td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                        <span style={{ padding: '2px 8px', borderRadius: 999, background: badge.bg, color: badge.fg, fontSize: 11.5, fontWeight: 700 }}>{badge.label}</span>
                      </td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                        {ct.annualCost !== null ? `${ct.currency} ${ct.annualCost.toLocaleString('en-US', { minimumFractionDigits: 2 })}` : '—'}
                      </td>
                      <td style={{ padding: '9px 10px', fontSize: 12, whiteSpace: 'nowrap' }}>
                        {[ct.slaResponseHours ? `${ct.slaResponseHours}h` : null, ct.slaUptimePct !== null ? `${ct.slaUptimePct}%` : null].filter(Boolean).join(' · ') || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
