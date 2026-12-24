import { useCallback, useEffect, useState } from 'react';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { getIndustryTerminology } from '../../config/industryPresets';
import { Button } from '../../components/primitives/Button';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { AssetKitCard } from './AssetKitCard';

interface ComplianceContract {
  id: string;
  contractType: 'warranty' | 'amc' | 'cmc' | 'calibration' | 'insurance' | 'lease';
  contractNumber: string | null;
  vendorName: string;
  coverageScope: string | null;
  startDate: string;
  endDate: string;
  daysRemaining: number;
  annualCost: number | null;
  currency: string;
  slaResponseHours: number | null;
  slaUptimePct: number | null;
  status: 'active' | 'expired' | 'cancelled' | 'renewed';
  notes: string | null;
}

interface ComplianceCalibration {
  id: string;
  calibratedAt: string;
  nextDueDate: string;
  result: 'pass' | 'fail' | 'conditional';
  certificateNumber: string;
  calibratedBy: string;
  labName: string | null;
  standardRef: string | null;
  notes: string | null;
}

interface AssetComplianceResponse {
  today: string;
  asset: {
    id: string;
    assetCode: string;
    name: string;
    riskTier: 'life_support' | 'critical' | 'general';
    ownershipMode: 'owned' | 'leased' | 'demo' | 'consignment';
    udiCode: string | null;
    calibrationIntervalDays: number | null;
    lastCalibratedAt: string | null;
    nextCalibrationDue: string | null;
    calibrationStatus: 'overdue' | 'due_soon' | 'valid' | 'not_required';
    daysToDue: number | null;
    sanitizationStatus: 'ready' | 'in_use' | 'needs_sanitization' | 'in_sterilization' | 'quarantined';
    currency: string;
  };
  counts: {
    maintenanceLogs: number;
    issuesTotal: number;
    issuesOpen: number;
  };
  contracts: ComplianceContract[];
  calibrations: ComplianceCalibration[];
}

const RISK_LABEL: Record<string, { label: string; bg: string; fg: string }> = {
  life_support: { label: 'Life-Support (Class III)', bg: '#FEE2E2', fg: '#991B1B' },
  critical: { label: 'Critical (Class II)', bg: '#FEF3C7', fg: '#92400E' },
  general: { label: 'General (Class I)', bg: '#EEF2F6', fg: '#334155' },
};

const SANIT_LABEL: Record<string, { label: string; bg: string; fg: string }> = {
  ready: { label: 'Ready / Clean', bg: '#DCFCE7', fg: '#166534' },
  in_use: { label: 'In Use', bg: '#DBEAFE', fg: '#1E40AF' },
  needs_sanitization: { label: 'Needs Sanitization', bg: '#FEF3C7', fg: '#92400E' },
  in_sterilization: { label: 'In Sterilization', bg: '#E0E7FF', fg: '#3730A3' },
  quarantined: { label: 'Quarantined', bg: '#FEE2E2', fg: '#991B1B' },
};

const CONTRACT_LABEL: Record<string, string> = {
  warranty: 'Warranty',
  amc: 'AMC',
  cmc: 'CMC',
  calibration: 'Calibration',
  insurance: 'Insurance',
  lease: 'Lease',
};

const OWNERSHIP_LABEL: Record<string, string> = {
  owned: 'Owned',
  leased: 'Leased / Rented',
  demo: 'Demo / Trial',
  consignment: 'Vendor Consignment',
};

function fmtShortDate(v: string | null | undefined): string {
  if (!v) return '—';
  const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function daysPillStyle(days: number): { bg: string; fg: string; text: string } {
  if (days < 0) return { bg: '#FEE2E2', fg: '#991B1B', text: `${Math.abs(days)}d expired` };
  if (days <= 30) return { bg: '#FEE2E2', fg: '#991B1B', text: `${days}d left` };
  if (days <= 60) return { bg: '#FEF3C7', fg: '#92400E', text: `${days}d left` };
  if (days <= 90) return { bg: '#FFF7ED', fg: '#9A3412', text: `${days}d left` };
  return { bg: '#DCFCE7', fg: '#166534', text: `${days}d left` };
}

export async function downloadHistoryCardPdf(assetId: string, assetCode: string): Promise<void> {
  const res = await apiFetch(`/api/assets/${assetId}/history-card.pdf`);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || 'Could not generate Equipment History Card PDF.');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Equipment-History-${assetCode}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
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

export function AssetComplianceTab({
  assetId,
  assetCode,
  canManage,
  onChanged,
}: {
  assetId: string;
  assetCode: string;
  canManage: boolean;
  onChanged?: () => void;
}) {
  const { user } = useAuth();
  const term = getIndustryTerminology(user?.industryType, user?.industryConfig);
  const [data, setData] = useState<AssetComplianceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);

  const [clinicalOpen, setClinicalOpen] = useState(false);
  const [contractOpen, setContractOpen] = useState(false);
  const [calOpen, setCalOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Clinical form state
  const [riskTier, setRiskTier] = useState<'life_support' | 'critical' | 'general'>('general');
  const [ownershipMode, setOwnershipMode] = useState<'owned' | 'leased' | 'demo' | 'consignment'>('owned');
  const [udiCode, setUdiCode] = useState('');
  const [calInterval, setCalInterval] = useState('');
  const [nextCalDue, setNextCalDue] = useState('');
  const [sanitStatus, setSanitStatus] = useState<'ready' | 'in_use' | 'needs_sanitization' | 'in_sterilization' | 'quarantined'>('ready');

  // Contract form state
  const [cType, setCType] = useState<'warranty' | 'amc' | 'cmc' | 'calibration' | 'insurance' | 'lease'>('amc');
  const [cNumber, setCNumber] = useState('');
  const [cVendor, setCVendor] = useState('');
  const [cScope, setCScope] = useState('');
  const [cStart, setCStart] = useState(() => new Date().toISOString().slice(0, 10));
  const [cEnd, setCEnd] = useState(() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [cCost, setCCost] = useState('');
  const [cSlaResp, setCSlaResp] = useState('');
  const [cSlaUptime, setCSlaUptime] = useState('');
  const [cNotes, setCNotes] = useState('');

  // Calibration form state
  const [calDate, setCalDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [calNextDue, setCalNextDue] = useState(() => {
    const d = new Date();
    d.setMonth(d.getMonth() + 6);
    return d.toISOString().slice(0, 10);
  });
  const [calResult, setCalResult] = useState<'pass' | 'fail' | 'conditional'>('pass');
  const [calCert, setCalCert] = useState('');
  const [calBy, setCalBy] = useState('');
  const [calLab, setCalLab] = useState('');
  const [calStd, setCalStd] = useState(term.standardRef);
  const [calNotes, setCalNotes] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/assets/${assetId}/compliance`);
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to load compliance data.');
      }
      const json = (await res.json()) as AssetComplianceResponse;
      setData(json);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [assetId]);

  useEffect(() => {
    void load();
  }, [load]);

  function openClinicalModal() {
    if (!data) return;
    setRiskTier(data.asset.riskTier);
    setOwnershipMode(data.asset.ownershipMode);
    setUdiCode(data.asset.udiCode ?? '');
    setCalInterval(data.asset.calibrationIntervalDays ? String(data.asset.calibrationIntervalDays) : '');
    setNextCalDue(data.asset.nextCalibrationDue ?? '');
    setSanitStatus(data.asset.sanitizationStatus);
    setClinicalOpen(true);
  }

  async function saveClinical() {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/assets/${assetId}/clinical`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          riskTier,
          ownershipMode,
          udiCode: udiCode.trim() || null,
          calibrationIntervalDays: calInterval.trim() ? Number(calInterval) : null,
          nextCalibrationDue: nextCalDue.trim() || null,
          sanitizationStatus: sanitStatus,
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to save clinical profile.');
      }
      setClinicalOpen(false);
      setNotice('Clinical profile updated.');
      await load();
      onChanged?.();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function saveContract() {
    if (!cVendor.trim()) {
      setError('Vendor name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/assets/${assetId}/contracts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contractType: cType,
          contractNumber: cNumber.trim() || null,
          vendorName: cVendor.trim(),
          coverageScope: cScope.trim() || null,
          startDate: cStart,
          endDate: cEnd,
          annualCost: cCost.trim() ? Number(cCost) : null,
          currency: data?.asset.currency || 'USD',
          slaResponseHours: cSlaResp.trim() ? Number(cSlaResp) : null,
          slaUptimePct: cSlaUptime.trim() ? Number(cSlaUptime) : null,
          notes: cNotes.trim() || null,
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to add coverage contract.');
      }
      setContractOpen(false);
      setCNumber('');
      setCVendor('');
      setCScope('');
      setCCost('');
      setCSlaResp('');
      setCSlaUptime('');
      setCNotes('');
      setNotice('Coverage contract added.');
      await load();
      onChanged?.();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function updateContractStatus(contractId: string, status: 'renewed' | 'expired' | 'active') {
    setError(null);
    try {
      const res = await apiFetch(`/api/compliance/contracts/${contractId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to update contract.');
      }
      setNotice(`Contract marked as ${status}.`);
      await load();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    }
  }

  async function deleteContract(contractId: string) {
    setError(null);
    try {
      const res = await apiFetch(`/api/compliance/contracts/${contractId}`, { method: 'DELETE' });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to delete contract.');
      }
      setNotice('Contract removed.');
      await load();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    }
  }

  async function saveCalibration() {
    if (!calCert.trim() || !calBy.trim()) {
      setError('Certificate number and engineer name are required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/assets/${assetId}/calibrations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          calibratedAt: calDate,
          nextDueDate: calNextDue,
          result: calResult,
          certificateNumber: calCert.trim(),
          calibratedBy: calBy.trim(),
          labName: calLab.trim() || null,
          standardRef: calStd.trim() || term.standardRef,
          notes: calNotes.trim() || null,
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to record calibration.');
      }
      setCalOpen(false);
      setCalCert('');
      setCalBy('');
      setCalLab('');
      setCalNotes('');
      setNotice('Calibration certificate recorded and next due date updated.');
      await load();
      onChanged?.();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function setReadiness(next: typeof sanitStatus) {
    setError(null);
    try {
      const res = await apiFetch(`/api/assets/${assetId}/readiness`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sanitizationStatus: next }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to update readiness.');
      }
      setNotice(`${term.readinessLabel} set to ${term.readinessLabels[next]}.`);
      await load();
      onChanged?.();
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setError((err as Error).message);
    }
  }

  async function handlePdf() {
    setPdfBusy(true);
    setError(null);
    try {
      await downloadHistoryCardPdf(assetId, assetCode);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setPdfBusy(false);
    }
  }

  if (loading && !data) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <CardSkeleton lines={3} />
        <CardSkeleton lines={5} />
      </div>
    );
  }

  if (!data) {
    return <ErrorBanner message={error || 'Unable to load compliance details.'} onRetry={() => void load()} />;
  }

  const a = data.asset;
  const riskColors: Record<string, { bg: string; fg: string }> = {
    life_support: { bg: '#FEE2E2', fg: '#991B1B' },
    critical: { bg: '#FEF3C7', fg: '#92400E' },
    general: { bg: '#EEF2F6', fg: '#334155' },
  };
  const sanitColors: Record<string, { bg: string; fg: string }> = {
    ready: { bg: '#DCFCE7', fg: '#166534' },
    in_use: { bg: '#DBEAFE', fg: '#1E40AF' },
    needs_sanitization: { bg: '#FEF3C7', fg: '#92400E' },
    in_sterilization: { bg: '#E0E7FF', fg: '#3730A3' },
    quarantined: { bg: '#FEE2E2', fg: '#991B1B' },
  };
  const riskMeta = { ...(riskColors[a.riskTier] ?? riskColors.general), label: term.riskLabels[a.riskTier] ?? RISK_LABEL[a.riskTier]?.label ?? a.riskTier };
  const sanitMeta = { ...(sanitColors[a.sanitizationStatus] ?? sanitColors.ready), label: term.readinessLabels[a.sanitizationStatus] ?? SANIT_LABEL[a.sanitizationStatus]?.label ?? a.sanitizationStatus };

  const calBanner =
    a.calibrationStatus === 'overdue'
      ? { bg: '#FEE2E2', border: '#FCA5A5', fg: '#991B1B', title: 'OVERDUE — DO NOT USE (CALIBRATION LOCKOUT)', sub: `Expired ${Math.abs(a.daysToDue ?? 0)} days ago (${fmtShortDate(a.nextCalibrationDue)}). Quarantine or re-calibrate before clinical use.` }
      : a.calibrationStatus === 'due_soon'
        ? { bg: '#FEF3C7', border: '#FCD34D', fg: '#92400E', title: `Calibration Due Soon (${a.daysToDue ?? 0} days remaining)`, sub: `Next calibration scheduled on ${fmtShortDate(a.nextCalibrationDue)}.` }
        : a.calibrationStatus === 'valid'
          ? { bg: '#DCFCE7', border: '#86EFAC', fg: '#166534', title: 'Calibrated & Valid — Cleared for Use', sub: `Next calibration due ${fmtShortDate(a.nextCalibrationDue)} (${a.daysToDue ?? 0} days remaining).` }
          : { bg: '#F1F5F9', border: '#CBD5E1', fg: '#334155', title: 'No Calibration Schedule Set', sub: 'Assign a calibration interval or record a certificate to enable expiry monitoring.' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      {notice && (
        <div role="status" style={{ padding: '10px 14px', borderRadius: 'var(--r-md)', background: 'var(--c-success-bg)', color: 'var(--c-success-fg)', fontSize: 13, fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* Calibration Lockout / Status Banner */}
      <div
        role={a.calibrationStatus === 'overdue' ? 'alert' : 'status'}
        style={{
          padding: '14px 18px',
          borderRadius: 'var(--r-card)',
          background: calBanner.bg,
          border: `1.5px solid ${calBanner.border}`,
          color: calBanner.fg,
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <div>
          <div style={{ fontWeight: 800, fontSize: 14.5 }}>{calBanner.title}</div>
          <div style={{ fontSize: 12.5, marginTop: 2 }}>{calBanner.sub}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="secondary" disabled={pdfBusy} onClick={() => void handlePdf()}>
            {pdfBusy ? 'Generating PDF…' : 'Equipment History Card (PDF)'}
          </Button>
          {canManage && (
            <Button variant="primary" onClick={() => setCalOpen(true)}>
              + Record Calibration
            </Button>
          )}
        </div>
      </div>

      {/* Industry Profile */}
      <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>{term.profileTitle}</h2>
          {canManage && (
            <Button variant="secondary" onClick={openClinicalModal}>Edit profile</Button>
          )}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14, fontSize: 13 }}>
          <div>
            <div style={{ color: 'var(--c-text-muted)', fontSize: 12 }}>Risk Tier</div>
            <span style={{ display: 'inline-block', marginTop: 4, padding: '3px 9px', borderRadius: 999, background: riskMeta.bg, color: riskMeta.fg, fontWeight: 700, fontSize: 12 }}>
              {riskMeta.label}
            </span>
          </div>
          <div>
            <div style={{ color: 'var(--c-text-muted)', fontSize: 12 }}>{term.readinessLabel}</div>
            <span style={{ display: 'inline-block', marginTop: 4, padding: '3px 9px', borderRadius: 999, background: sanitMeta.bg, color: sanitMeta.fg, fontWeight: 700, fontSize: 12 }}>
              {sanitMeta.label}
            </span>
          </div>
          <div>
            <div style={{ color: 'var(--c-text-muted)', fontSize: 12 }}>Ownership Mode</div>
            <div style={{ fontWeight: 600, marginTop: 4 }}>{OWNERSHIP_LABEL[a.ownershipMode] ?? a.ownershipMode}</div>
          </div>
          <div>
            <div style={{ color: 'var(--c-text-muted)', fontSize: 12 }}>{term.idLabel}</div>
            <div style={{ fontWeight: 600, marginTop: 4, fontFamily: 'monospace' }}>{a.udiCode || '—'}</div>
          </div>
          <div>
            <div style={{ color: 'var(--c-text-muted)', fontSize: 12 }}>Calibration Interval</div>
            <div style={{ fontWeight: 600, marginTop: 4 }}>{a.calibrationIntervalDays ? `Every ${a.calibrationIntervalDays} days` : '—'}</div>
          </div>
          <div>
            <div style={{ color: 'var(--c-text-muted)', fontSize: 12 }}>Service History</div>
            <div style={{ fontWeight: 600, marginTop: 4 }}>{data.counts.maintenanceLogs} maint · {data.counts.issuesOpen} open / {data.counts.issuesTotal} issues</div>
          </div>
        </div>
        {canManage && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingTop: 10, borderTop: '1px solid var(--c-row-divider)' }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-text-muted)', marginRight: 4 }}>1-Tap {term.readinessLabel}:</span>
            {(['ready', 'in_use', 'needs_sanitization', 'in_sterilization', 'quarantined'] as const).map((st) => {
              const active = a.sanitizationStatus === st;
              const col = sanitColors[st] ?? sanitColors.ready;
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => void setReadiness(st)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 999,
                    border: active ? `1.5px solid ${col.fg}` : '1px solid var(--c-border)',
                    background: active ? col.bg : 'var(--c-card)',
                    color: active ? col.fg : 'var(--c-text-2)',
                    fontSize: 12,
                    fontWeight: active ? 700 : 500,
                    cursor: 'pointer',
                  }}
                >
                  {term.readinessLabels[st]}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Coverage Contracts Ledger */}
      <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
            Coverage Contracts ({data.contracts.length})
          </h2>
          {canManage && (
            <Button variant="primary" onClick={() => setContractOpen(true)}>+ Add Coverage Contract</Button>
          )}
        </div>
        {data.contracts.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>No Warranty, AMC, CMC, Calibration, Insurance, or Lease contracts recorded yet.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                  <th style={{ padding: '8px 10px' }}>Type</th>
                  <th style={{ padding: '8px 10px' }}>Contract # / Vendor</th>
                  <th style={{ padding: '8px 10px' }}>Valid Period</th>
                  <th style={{ padding: '8px 10px' }}>Expiry</th>
                  <th style={{ padding: '8px 10px' }}>Annual Cost</th>
                  <th style={{ padding: '8px 10px' }}>SLA</th>
                  <th style={{ padding: '8px 10px' }}>Status</th>
                  {canManage && <th style={{ padding: '8px 10px' }}>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {data.contracts.map((ct) => {
                  const pill = daysPillStyle(ct.daysRemaining);
                  return (
                    <tr key={ct.id} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                      <td style={{ padding: '9px 10px', fontWeight: 700 }}>{CONTRACT_LABEL[ct.contractType] ?? ct.contractType}</td>
                      <td style={{ padding: '9px 10px' }}>
                        <div style={{ fontWeight: 600 }}>{ct.vendorName}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--c-text-muted)' }}>{ct.contractNumber || '—'}</div>
                      </td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>{fmtShortDate(ct.startDate)} – {fmtShortDate(ct.endDate)}</td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                        {ct.status === 'active' ? (
                          <span style={{ padding: '2px 8px', borderRadius: 999, background: pill.bg, color: pill.fg, fontSize: 11.5, fontWeight: 700 }}>{pill.text}</span>
                        ) : '—'}
                      </td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                        {ct.annualCost !== null ? `${ct.currency} ${ct.annualCost.toLocaleString('en-US', { minimumFractionDigits: 2 })}` : '—'}
                      </td>
                      <td style={{ padding: '9px 10px', fontSize: 12, whiteSpace: 'nowrap' }}>
                        {[ct.slaResponseHours ? `${ct.slaResponseHours}h resp` : null, ct.slaUptimePct !== null ? `${ct.slaUptimePct}% uptime` : null].filter(Boolean).join(' · ') || '—'}
                      </td>
                      <td style={{ padding: '9px 10px', fontWeight: 600, textTransform: 'capitalize' }}>{ct.status}</td>
                      {canManage && (
                        <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'flex', gap: 6 }}>
                            {ct.status === 'active' && (
                              <>
                                <button type="button" onClick={() => void updateContractStatus(ct.id, 'renewed')} style={{ fontSize: 11.5, border: '1px solid var(--c-border)', background: 'var(--c-card)', borderRadius: 6, padding: '3px 7px', cursor: 'pointer' }}>Mark renewed</button>
                                <button type="button" onClick={() => void updateContractStatus(ct.id, 'expired')} style={{ fontSize: 11.5, border: '1px solid var(--c-border)', background: 'var(--c-card)', borderRadius: 6, padding: '3px 7px', cursor: 'pointer' }}>Mark expired</button>
                              </>
                            )}
                            <button type="button" onClick={() => void deleteContract(ct.id)} style={{ fontSize: 11.5, border: '1px solid #FCA5A5', background: '#FEF2F2', color: '#991B1B', borderRadius: 6, padding: '3px 7px', cursor: 'pointer' }}>Delete</button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Calibration Certificate History */}
      <AssetKitCard assetId={assetId} canManage={canManage} />

      <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
          Calibration Certificate Log ({data.calibrations.length})
        </h2>
        {data.calibrations.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>No calibration certificates recorded yet.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                  <th style={{ padding: '8px 10px' }}>Calibrated On</th>
                  <th style={{ padding: '8px 10px' }}>Next Due</th>
                  <th style={{ padding: '8px 10px' }}>Certificate #</th>
                  <th style={{ padding: '8px 10px' }}>Lab / Engineer</th>
                  <th style={{ padding: '8px 10px' }}>Standard</th>
                  <th style={{ padding: '8px 10px' }}>Result</th>
                </tr>
              </thead>
              <tbody>
                {data.calibrations.map((c) => {
                  const resBadge = c.result === 'pass' ? { bg: '#DCFCE7', fg: '#166534' } : c.result === 'fail' ? { bg: '#FEE2E2', fg: '#991B1B' } : { bg: '#FEF3C7', fg: '#92400E' };
                  return (
                    <tr key={c.id} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>{fmtShortDate(c.calibratedAt)}</td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap', fontWeight: 600 }}>{fmtShortDate(c.nextDueDate)}</td>
                      <td style={{ padding: '9px 10px', fontFamily: 'monospace', fontSize: 12 }}>{c.certificateNumber}</td>
                      <td style={{ padding: '9px 10px' }}>
                        <div style={{ fontWeight: 600 }}>{c.calibratedBy}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--c-text-muted)' }}>{c.labName || '—'}</div>
                      </td>
                      <td style={{ padding: '9px 10px' }}>{c.standardRef || term.standardRef}</td>
                      <td style={{ padding: '9px 10px' }}>
                        <span style={{ padding: '2px 8px', borderRadius: 999, background: resBadge.bg, color: resBadge.fg, fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase' }}>{c.result}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Edit Clinical Profile Modal */}
      <ModalWindow
        open={clinicalOpen}
        onClose={() => { if (!saving) setClinicalOpen(false); }}
        module="assets"
        title={`Edit ${term.profileTitle}`}
        subtitle={`Asset ${assetCode}`}
        width={520}
        footer={
          <>
            <Button variant="secondary" disabled={saving} onClick={() => setClinicalOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={saving} onClick={() => void saveClinical()}>{saving ? 'Saving…' : 'Save profile'}</Button>
          </>
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <label style={labelStyle}>
            Risk Tier
            <select style={inputStyle} value={riskTier} onChange={(e) => setRiskTier(e.target.value as typeof riskTier)}>
              <option value="life_support">{term.riskLabels.life_support}</option>
              <option value="critical">{term.riskLabels.critical}</option>
              <option value="general">{term.riskLabels.general}</option>
            </select>
          </label>
          <label style={labelStyle}>
            Ownership Mode
            <select style={inputStyle} value={ownershipMode} onChange={(e) => setOwnershipMode(e.target.value as typeof ownershipMode)}>
              <option value="owned">Owned</option>
              <option value="leased">Leased / Rented</option>
              <option value="demo">Demo / Trial</option>
              <option value="consignment">Vendor Consignment</option>
            </select>
          </label>
          <label style={labelStyle}>
            {term.idLabel}
            <input style={inputStyle} value={udiCode} onChange={(e) => setUdiCode(e.target.value)} placeholder="e.g. TAG-2026-001" />
          </label>
          <label style={labelStyle}>
            {term.readinessLabel}
            <select style={inputStyle} value={sanitStatus} onChange={(e) => setSanitStatus(e.target.value as typeof sanitStatus)}>
              <option value="ready">{term.readinessLabels.ready}</option>
              <option value="in_use">{term.readinessLabels.in_use}</option>
              <option value="needs_sanitization">{term.readinessLabels.needs_sanitization}</option>
              <option value="in_sterilization">{term.readinessLabels.in_sterilization}</option>
              <option value="quarantined">{term.readinessLabels.quarantined}</option>
            </select>
          </label>
          <label style={labelStyle}>
            Calibration Interval (days)
            <input style={inputStyle} type="number" min={1} value={calInterval} onChange={(e) => setCalInterval(e.target.value)} placeholder="180" />
          </label>
          <label style={labelStyle}>
            Next Calibration Due
            <input style={inputStyle} type="date" value={nextCalDue} onChange={(e) => setNextCalDue(e.target.value)} />
          </label>
        </div>
      </ModalWindow>

      {/* Add Coverage Contract Modal */}
      <ModalWindow
        open={contractOpen}
        onClose={() => { if (!saving) setContractOpen(false); }}
        module="assets"
        title="Add Coverage Contract"
        subtitle={`Warranty, AMC, CMC, Calibration, Insurance, or Lease for ${assetCode}`}
        width={560}
        footer={
          <>
            <Button variant="secondary" disabled={saving} onClick={() => setContractOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={saving} onClick={() => void saveContract()}>{saving ? 'Saving…' : 'Save contract'}</Button>
          </>
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <label style={labelStyle}>
            Contract Type
            <select style={inputStyle} value={cType} onChange={(e) => setCType(e.target.value as typeof cType)}>
              <option value="amc">AMC</option>
              <option value="cmc">CMC</option>
              <option value="warranty">Warranty</option>
              <option value="calibration">Calibration</option>
              <option value="insurance">Insurance</option>
              <option value="lease">Lease</option>
            </select>
          </label>
          <label style={labelStyle}>
            Contract Number
            <input style={inputStyle} value={cNumber} onChange={(e) => setCNumber(e.target.value)} placeholder="CMC-2026-001" />
          </label>
          <label style={{ ...labelStyle, gridColumn: '1 / -1' }}>
            Vendor Name *
            <input style={inputStyle} value={cVendor} onChange={(e) => setCVendor(e.target.value)} placeholder="e.g. Drager Medical Systems" />
          </label>
          <label style={labelStyle}>
            Start Date
            <input style={inputStyle} type="date" value={cStart} onChange={(e) => setCStart(e.target.value)} />
          </label>
          <label style={labelStyle}>
            End Date
            <input style={inputStyle} type="date" value={cEnd} onChange={(e) => setCEnd(e.target.value)} />
          </label>
          <label style={labelStyle}>
            Annual Cost ({a.currency})
            <input style={inputStyle} type="number" min={0} step="0.01" value={cCost} onChange={(e) => setCCost(e.target.value)} placeholder="0.00" />
          </label>
          <label style={labelStyle}>
            SLA Response (hours)
            <input style={inputStyle} type="number" min={1} value={cSlaResp} onChange={(e) => setCSlaResp(e.target.value)} placeholder="4" />
          </label>
          <label style={labelStyle}>
            SLA Uptime (%)
            <input style={inputStyle} type="number" min={0} max={100} step="0.1" value={cSlaUptime} onChange={(e) => setCSlaUptime(e.target.value)} placeholder="99.0" />
          </label>
          <label style={{ ...labelStyle, gridColumn: '1 / -1' }}>
            Coverage Scope
            <input style={inputStyle} value={cScope} onChange={(e) => setCScope(e.target.value)} placeholder="Parts, PM visits, sensors, remote diagnostics…" />
          </label>
          <label style={{ ...labelStyle, gridColumn: '1 / -1' }}>
            Notes
            <input style={inputStyle} value={cNotes} onChange={(e) => setCNotes(e.target.value)} placeholder="Renewal instructions or SLA notes" />
          </label>
        </div>
      </ModalWindow>

      {/* Record Calibration Modal */}
      <ModalWindow
        open={calOpen}
        onClose={() => { if (!saving) setCalOpen(false); }}
        module="assets"
        title="Record Calibration Certificate"
        subtitle={`Updates calibration status & lockout for ${assetCode}`}
        width={520}
        footer={
          <>
            <Button variant="secondary" disabled={saving} onClick={() => setCalOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={saving} onClick={() => void saveCalibration()}>{saving ? 'Saving…' : 'Record calibration'}</Button>
          </>
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <label style={labelStyle}>
            Calibrated On
            <input style={inputStyle} type="date" value={calDate} onChange={(e) => setCalDate(e.target.value)} />
          </label>
          <label style={labelStyle}>
            Next Due Date *
            <input style={inputStyle} type="date" value={calNextDue} onChange={(e) => setCalNextDue(e.target.value)} />
          </label>
          <label style={labelStyle}>
            Certificate Number *
            <input style={inputStyle} value={calCert} onChange={(e) => setCalCert(e.target.value)} placeholder={term.certPlaceholder} />
          </label>
          <label style={labelStyle}>
            Result
            <select style={inputStyle} value={calResult} onChange={(e) => setCalResult(e.target.value as typeof calResult)}>
              <option value="pass">Pass</option>
              <option value="conditional">Conditional</option>
              <option value="fail">Fail</option>
            </select>
          </label>
          <label style={labelStyle}>
            Calibrated By *
            <input style={inputStyle} value={calBy} onChange={(e) => setCalBy(e.target.value)} placeholder="Engineer name" />
          </label>
          <label style={labelStyle}>
            Lab / Vendor
            <input style={inputStyle} value={calLab} onChange={(e) => setCalLab(e.target.value)} placeholder="MedCert BioLabs" />
          </label>
          <label style={{ ...labelStyle, gridColumn: '1 / -1' }}>
            Standard Reference
            <input style={inputStyle} value={calStd} onChange={(e) => setCalStd(e.target.value)} placeholder={term.standardRef} />
          </label>
          <label style={{ ...labelStyle, gridColumn: '1 / -1' }}>
            Notes
            <input style={inputStyle} value={calNotes} onChange={(e) => setCalNotes(e.target.value)} placeholder="Measured tolerances & remarks" />
          </label>
        </div>
      </ModalWindow>
    </div>
  );
}
