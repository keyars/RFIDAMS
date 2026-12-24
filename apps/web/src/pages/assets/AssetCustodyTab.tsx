import { useEffect, useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { api, shortDate } from '../operations/operationsApi';
import { disabledStyle, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn, smallBtn, tdStyle, thStyle } from '../audits/auditsUi';

interface CustodyEvent {
  id: string;
  kind: 'checkout' | 'usage_log';
  code: string;
  recipientName: string;
  recipientCode: string;
  actorName: string;
  startedAt: string;
  endedAt: string | null;
  dueAt: string | null;
  durationMinutes: number;
  status: string;
  conditionOut: string | null;
  conditionIn: string | null;
  purpose: string | null;
  channel: string;
  meterReading: string | null;
  meterUnit: string | null;
}

interface CustodyPayload {
  summary: {
    assetId: string;
    assetCode: string;
    assetName: string;
    status: string;
    trackingMode: 'rfid' | 'qr_barcode' | 'tagless';
    usageCount: number;
    totalUsageMinutes: number;
    uniqueUsers: number;
    lastUsedAt: string | null;
    idleDays: number | null;
    serviceEveryNUses: number | null;
    lastServicedUsageCount: number;
    currentCustodian: { name: string; code: string } | null;
    openCheckoutId: string | null;
  };
  events: CustodyEvent[];
}

interface SelfVerifyReq {
  id: string;
  url: string;
  recipientName: string;
  status: string;
  conditionReported: string | null;
  note: string | null;
  respondedAt: string | null;
  createdAt: string;
}

interface EmpOption {
  id: string;
  code: string;
  name: string;
}

const MODE_LABELS: Record<'rfid' | 'qr_barcode' | 'tagless', { label: string; hint: string; color: string; bg: string }> = {
  rfid: { label: 'RFID Tagged', hint: 'Tracked with UHF RFID handheld scanner', color: '#0F5C5C', bg: '#E6F4F1' },
  qr_barcode: { label: 'QR / Barcode', hint: 'Tracked with camera QR or barcode — no RFID tag needed', color: '#1D4ED8', bg: '#EFF6FF' },
  tagless: { label: 'Tagless (No RFID)', hint: 'Tracked by custody, check-out & usage logs — zero labels required', color: '#92400E', bg: '#FEF3C7' },
};

function fmtDuration(mins: number): string {
  if (mins <= 0) return '—';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs}h`;
  return `${Math.round(hrs / 24)}d`;
}

export function AssetCustodyTab({
  assetId,
  assetCode,
  assetName,
  canManage,
  onChanged,
}: {
  assetId: string;
  assetCode: string;
  assetName: string;
  canManage: boolean;
  onChanged?: () => void;
}) {
  const [data, setData] = useState<CustodyPayload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [modal, setModal] = useState<'issue' | 'return' | 'usage' | null>(null);
  const [savingMode, setSavingMode] = useState(false);
  const [verifyReqs, setVerifyReqs] = useState<SelfVerifyReq[]>([]);
  const [creatingVerify, setCreatingVerify] = useState(false);
  const [latestLink, setLatestLink] = useState<string | null>(null);
  const [ruleInput, setRuleInput] = useState('');
  const [savingRule, setSavingRule] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  useEffect(() => {
    let alive = true;
    setErr(null);
    api<CustodyPayload>(`/api/operations/assets/${assetId}/custody`)
      .then((res) => {
        if (alive) {
          setData(res);
          setRuleInput(res.summary.serviceEveryNUses ? String(res.summary.serviceEveryNUses) : '');
        }
      })
      .catch((e: Error) => { if (alive) setErr(e.message); });
    api<{ requests: SelfVerifyReq[] }>(`/api/hybrid/self-verify?assetId=${assetId}`)
      .then((r) => { if (alive) setVerifyReqs(r.requests); })
      .catch(() => {});
    return () => { alive = false; };
  }, [assetId, tick]);

  const createVerifyLink = async () => {
    setCreatingVerify(true);
    setErr(null);
    try {
      const res = await api<{ url: string; emailSent?: boolean; recipientEmail?: string | null }>('/api/hybrid/self-verify', 'POST', { assetId });
      setLatestLink(res.url);
      if (navigator.clipboard) void navigator.clipboard.writeText(res.url).catch(() => {});
      setMsg(
        res.emailSent && res.recipientEmail
          ? `1-Click Self-Verification email sent to ${res.recipientEmail} and link copied to clipboard.`
          : '1-Click Self-Verification link generated and copied to clipboard.',
      );
      setTick((t) => t + 1);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not create verification link.');
    } finally {
      setCreatingVerify(false);
    }
  };

  const saveMaintenanceRule = async (resetCounter = false) => {
    setSavingRule(true);
    setErr(null);
    try {
      const parsed = ruleInput.trim() === '' ? null : Math.max(1, Number(ruleInput));
      await api(`/api/hybrid/assets/${assetId}/maintenance-rule`, 'PATCH', {
        serviceEveryNUses: Number.isFinite(parsed) ? parsed : null,
        resetCounter,
      });
      reload(parsed ? `Usage maintenance rule saved: auto-service every ${parsed} uses.` : 'Usage maintenance rule disabled.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not save maintenance rule.');
    } finally {
      setSavingRule(false);
    }
  };

  const downloadPdf = async (kind: 'custody' | 'qr') => {
    setDownloadingPdf(true);
    setErr(null);
    try {
      const res = kind === 'custody'
        ? await fetch(`/api/hybrid/assets/${assetId}/custody-report.pdf`, { credentials: 'include' })
        : await fetch('/api/hybrid/qr-sheet.pdf', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assetIds: [assetId] }),
        });
      if (!res.ok) throw new Error('Could not generate PDF.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = kind === 'custody' ? `Custody-Report-${assetCode}.pdf` : `QR-Label-${assetCode}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not download PDF.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const reload = (notice: string) => {
    setMsg(notice);
    setModal(null);
    setTick((t) => t + 1);
    onChanged?.();
  };

  const setTrackingMode = async (trackingMode: 'rfid' | 'qr_barcode' | 'tagless') => {
    setSavingMode(true);
    setErr(null);
    try {
      await api(`/api/operations/assets/${assetId}/tracking-mode`, 'PATCH', { trackingMode });
      reload(`Tracking mode updated to ${MODE_LABELS[trackingMode].label}.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not update tracking mode.');
    } finally {
      setSavingMode(false);
    }
  };

  if (err && !data) return <Notice tone="error">{err}</Notice>;
  if (!data) return <div style={{ padding: 20, fontSize: 13, color: '#5A7678' }}>Loading custody &amp; usage history…</div>;

  const s = data.summary;
  const modeInfo = MODE_LABELS[s.trackingMode];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {msg && <Notice tone="success">{msg}</Notice>}
      {err && <Notice tone="error">{err}</Notice>}

      {/* Tracking Mode + Action Bar (Mobile-responsive for iPhone & Desktop) */}
      <section style={{
        background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)',
        padding: 16, display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', justifyContent: 'space-between',
      }}>
        <div>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--c-text-muted)', textTransform: 'uppercase', letterSpacing: 0.6 }}>
            Tracking Mode
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
            {(['rfid', 'qr_barcode', 'tagless'] as const).map((m) => {
              const active = s.trackingMode === m;
              const meta = MODE_LABELS[m];
              return (
                <button
                  key={m}
                  type="button"
                  disabled={!canManage || savingMode}
                  onClick={() => void setTrackingMode(m)}
                  style={{
                    border: active ? `1.5px solid ${meta.color}` : '1px solid var(--c-border)',
                    background: active ? meta.bg : '#FFFFFF',
                    color: active ? meta.color : '#4A5A78',
                    borderRadius: 999, padding: '6px 12px', fontSize: 12, fontWeight: 700,
                    cursor: canManage ? 'pointer' : 'default',
                  }}
                >
                  {meta.label}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 12, color: 'var(--c-text-muted)', marginTop: 6 }}>{modeInfo.hint}</div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canManage && s.status !== 'disposed' && (
            <>
              {s.openCheckoutId ? (
                <button type="button" style={primaryBtn} onClick={() => setModal('return')}>Return Asset</button>
              ) : (
                <button type="button" style={primaryBtn} onClick={() => setModal('issue')}>Issue / Check-Out (No RFID)</button>
              )}
              <button type="button" style={secondaryBtn} onClick={() => setModal('usage')}>+ Log Use</button>
              <button type="button" style={secondaryBtn} disabled={creatingVerify} onClick={() => void createVerifyLink()}>
                {creatingVerify ? 'Creating…' : '1-Click Verify Link'}
              </button>
            </>
          )}
          <button type="button" style={secondaryBtn} disabled={downloadingPdf} onClick={() => void downloadPdf('custody')}>
            Custody PDF
          </button>
          <button type="button" style={secondaryBtn} disabled={downloadingPdf} onClick={() => void downloadPdf('qr')}>
            QR Label PDF
          </button>
        </div>
      </section>

      {latestLink && (
        <div style={{ background: '#ECFDF5', border: '1px solid #A7F3D0', borderRadius: 12, padding: '12px 14px', display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ fontSize: 12.5, color: '#065F46', wordBreak: 'break-all' }}>
            <strong>1-Click Self-Verification Link (copied):</strong>{' '}
            <a href={latestLink} target="_blank" rel="noreferrer" style={{ color: '#0F766E', fontWeight: 700 }}>{latestLink}</a>
          </div>
          <button type="button" style={smallBtn} onClick={() => { if (navigator.clipboard) void navigator.clipboard.writeText(latestLink); setMsg('Link copied.'); }}>
            Copy Link
          </button>
        </div>
      )}

      {/* Usage-Triggered Preventive Maintenance + Self-Verification Status */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 12 }}>
        <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--c-text-muted)', textTransform: 'uppercase', letterSpacing: 0.5 }}>
            Usage-Triggered Preventive Maintenance
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13 }}>Service every</span>
            <input
              type="number"
              min={1}
              max={10000}
              placeholder="Off"
              disabled={!canManage || savingRule}
              value={ruleInput}
              onChange={(e) => setRuleInput(e.target.value)}
              style={{ ...inputStyle, width: 82 }}
            />
            <span style={{ fontSize: 13 }}>uses</span>
            {canManage && (
              <button type="button" style={smallBtn} disabled={savingRule} onClick={() => void saveMaintenanceRule(false)}>
                {savingRule ? 'Saving…' : 'Save Rule'}
              </button>
            )}
          </div>
          {s.serviceEveryNUses ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 12, color: '#475569' }}>
                Progress since last service: <strong>{Math.max(0, s.usageCount - s.lastServicedUsageCount)} / {s.serviceEveryNUses} uses</strong>
              </div>
              <div style={{ height: 7, borderRadius: 999, background: '#E2E8F0', overflow: 'hidden' }}>
                <div style={{
                  height: '100%',
                  width: `${Math.min(100, Math.round((Math.max(0, s.usageCount - s.lastServicedUsageCount) / s.serviceEveryNUses) * 100))}%`,
                  background: '#0F766E',
                }} />
              </div>
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>Enter a number (e.g. 25) to auto-create preventive maintenance tickets by usage count.</div>
          )}
        </section>

        <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--c-text-muted)', textTransform: 'uppercase', letterSpacing: 0.5 }}>
            Employee Self-Verification ({verifyReqs.length})
          </div>
          {verifyReqs.length === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--c-text-muted)' }}>
              No self-verification links sent yet. Click <strong>1-Click Verify Link</strong> above to verify remote custody without an RFID scan.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {verifyReqs.slice(0, 3).map((r) => (
                <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, gap: 8, borderBottom: '1px solid #F1F5F9', paddingBottom: 4 }}>
                  <span><strong>{r.recipientName}</strong> · {shortDate(r.createdAt)}</span>
                  <span style={{
                    padding: '2px 8px', borderRadius: 999, fontWeight: 700, fontSize: 11,
                    background: r.status === 'confirmed' ? '#ECFDF5' : r.status === 'reported_issue' ? '#FEF2F2' : '#FEF3C7',
                    color: r.status === 'confirmed' ? '#065F46' : r.status === 'reported_issue' ? '#991B1B' : '#92400E',
                  }}>
                    {r.status === 'confirmed' ? 'Confirmed' : r.status === 'reported_issue' ? `Issue (${r.conditionReported ?? 'reported'})` : r.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* 4 Usage & Custody KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        <StatCard label="Times Used" value={String(s.usageCount)} sub="check-outs + quick uses" accent="#0F5C5C" />
        <StatCard label="Total Usage Time" value={fmtDuration(s.totalUsageMinutes)} sub="cumulative active time" accent="#1B2A6B" />
        <StatCard label="Unique Recipients" value={String(s.uniqueUsers)} sub="employees who held it" accent="#035C8F" />
        <StatCard
          label={s.currentCustodian ? 'Currently With' : 'Idle Since Last Use'}
          value={s.currentCustodian ? s.currentCustodian.name : s.idleDays !== null ? `${s.idleDays}d` : 'Never used'}
          sub={s.currentCustodian ? s.currentCustodian.code : s.lastUsedAt ? `last used ${shortDate(s.lastUsedAt)}` : 'ready to issue'}
          accent={s.currentCustodian ? '#0B7A58' : '#8A4B00'}
        />
      </div>

      {/* Complete Chronological Custody & Usage History Ledger */}
      <section style={{
        background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)',
        padding: 16, overflowX: 'auto',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <h3 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 15 }}>
            Custody &amp; Usage History ({data.events.length})
          </h3>
          <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
            Complete record of who held or used this asset
          </span>
        </div>

        {data.events.length === 0 ? (
          <div style={{ padding: '20px 8px', fontSize: 13, color: 'var(--c-text-muted)' }}>
            No custody or usage logs yet. Use <strong>Issue / Check-Out</strong> or <strong>+ Log Use</strong> to start tracking.
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr>
                <th style={thStyle}>Type</th>
                <th style={thStyle}>Given To / Used By</th>
                <th style={thStyle}>Issued / Started</th>
                <th style={thStyle}>Returned / Ended</th>
                <th style={thStyle}>Duration</th>
                <th style={thStyle}>Condition</th>
                <th style={thStyle}>Purpose / Meter</th>
              </tr>
            </thead>
            <tbody>
              {data.events.map((ev) => (
                <tr key={`${ev.kind}-${ev.id}`}>
                  <td style={tdStyle}>
                    <span style={{
                      display: 'inline-block', padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700,
                      background: ev.kind === 'checkout' ? '#E6F4F1' : '#EFF6FF',
                      color: ev.kind === 'checkout' ? '#0F5C5C' : '#1D4ED8',
                    }}>
                      {ev.kind === 'checkout' ? ev.code : 'Quick Use'}
                    </span>
                  </td>
                  <td style={tdStyle}>
                    <strong>{ev.recipientName}</strong>
                    <div style={{ fontSize: 11, color: '#5A7678' }}>{ev.recipientCode} · by {ev.actorName}</div>
                  </td>
                  <td style={tdStyle}>{shortDate(ev.startedAt)}</td>
                  <td style={tdStyle}>{ev.endedAt ? shortDate(ev.endedAt) : <span style={{ color: '#0B7A58', fontWeight: 700 }}>Currently Out</span>}</td>
                  <td style={tdStyle}>{fmtDuration(ev.durationMinutes)}</td>
                  <td style={tdStyle}>
                    {ev.conditionOut || ev.conditionIn ? `${ev.conditionOut ?? '—'} → ${ev.conditionIn ?? '—'}` : '—'}
                  </td>
                  <td style={tdStyle}>
                    {ev.purpose || '—'}
                    {ev.meterReading && (
                      <div style={{ fontSize: 11, color: '#0F5C5C', fontWeight: 600 }}>
                        Meter: {ev.meterReading} {ev.meterUnit ?? ''}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {modal === 'issue' && (
        <IssueModal
          assetId={assetId}
          assetCode={assetCode}
          assetName={assetName}
          onClose={() => setModal(null)}
          onDone={(m) => reload(m)}
        />
      )}
      {modal === 'return' && s.openCheckoutId && (
        <ReturnModal
          checkoutId={s.openCheckoutId}
          assetCode={assetCode}
          onClose={() => setModal(null)}
          onDone={(m) => reload(m)}
        />
      )}
      {modal === 'usage' && (
        <LogUsageModal
          assetId={assetId}
          assetCode={assetCode}
          assetName={assetName}
          onClose={() => setModal(null)}
          onDone={(m) => reload(m)}
        />
      )}
    </div>
  );
}

function StatCard({ label, value, sub, accent }: { label: string; value: string; sub: string; accent: string }) {
  return (
    <div style={{
      background: 'var(--c-card)', border: '1px solid var(--c-border)', borderLeft: `4px solid ${accent}`,
      borderRadius: 'var(--r-card)', padding: '12px 14px',
    }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--c-text-muted)', textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 800, color: '#102426', marginTop: 4 }}>{value}</div>
      <div style={{ fontSize: 11, color: '#5A7678', marginTop: 2 }}>{sub}</div>
    </div>
  );
}

function EmployeePicker({ value, onChange }: { value: EmpOption | null; onChange: (e: EmpOption | null) => void }) {
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<EmpOption[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const term = q.trim();
    const url = term ? `/api/operations/employees?q=${encodeURIComponent(term)}` : '/api/operations/employees';
    api<{ employees: EmpOption[] }>(url)
      .then((r) => { if (alive) setOpts(r.employees); })
      .catch(() => { if (alive) setOpts([]); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [q]);

  if (value) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px', border: '1px solid #0F5C5C', borderRadius: 8, background: '#E6F4F1', fontSize: 13 }}>
        <span><strong>{value.code}</strong> - {value.name}</span>
        <button type="button" style={smallBtn} onClick={() => onChange(null)}>Change</button>
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <input style={inputStyle} placeholder="Search or pick by employee code or name…" value={q} onChange={(e) => setQ(e.target.value)} />
      {opts.length > 0 ? (
        <div style={{ border: '1px solid #D5E2E2', borderRadius: 8, maxHeight: 170, overflowY: 'auto', background: '#FFF' }}>
          {opts.map((e) => (
            <button key={e.id} type="button" onClick={() => { onChange(e); setQ(''); }}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', border: 0, borderBottom: '1px solid #F0F4F4', background: 'transparent', cursor: 'pointer', fontSize: 13 }}>
              <strong style={{ color: '#0F5C5C' }}>{e.code}</strong> - {e.name}
            </button>
          ))}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: '#5A7678' }}>
          {loading ? 'Loading employees…' : 'No matching employees found.'}
        </div>
      )}
    </div>
  );
}

function IssueModal({ assetId, assetCode, assetName, onClose, onDone }: { assetId: string; assetCode: string; assetName: string; onClose: () => void; onDone: (m: string) => void }) {
  const [emp, setEmp] = useState<EmpOption | null>(null);
  const [dueDate, setDueDate] = useState('');
  const [condition, setCondition] = useState<'excellent' | 'good' | 'fair' | 'poor'>('good');
  const [purpose, setPurpose] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    if (!emp) { setErr('Please choose an employee.'); return; }
    setBusy(true); setErr(null);
    try {
      await api('/api/operations/checkouts', 'POST', {
        employeeId: emp.id, assetIds: [assetId], dueDate: dueDate || null, condition, purpose: purpose.trim() || null, note: note.trim() || null, channel: 'web',
      });
      onDone(`Issued ${assetCode} to ${emp.name}.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Issue failed.');
    } finally { setBusy(false); }
  };

  return (
    <ModalWindow open onClose={onClose} module="operations" title={`Issue ${assetCode}`} subtitle={assetName} topOffset={60}
      footer={<><button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button><button type="button" style={disabledStyle(primaryBtn, busy || !emp)} disabled={busy || !emp} onClick={() => void submit()}>Confirm Issue</button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {err && <Notice tone="error">{err}</Notice>}
        <label style={labelStyle}>Employee<EmployeePicker value={emp} onChange={setEmp} /></label>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label style={labelStyle}>Due date (optional)<input type="date" style={inputStyle} min={new Date().toISOString().slice(0, 10)} value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></label>
          <label style={labelStyle}>Condition out
            <select style={inputStyle} value={condition} onChange={(e) => setCondition(e.target.value as 'excellent' | 'good' | 'fair' | 'poor')}>
              <option value="excellent">Excellent</option><option value="good">Good</option><option value="fair">Fair</option><option value="poor">Poor</option>
            </select>
          </label>
        </div>
        <label style={labelStyle}>Purpose / Project<input style={inputStyle} placeholder="e.g., Site visit, Project Alpha, Desk allocation" value={purpose} onChange={(e) => setPurpose(e.target.value)} /></label>
        <label style={labelStyle}>Notes (optional)<input style={inputStyle} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      </div>
    </ModalWindow>
  );
}

function ReturnModal({ checkoutId, assetCode, onClose, onDone }: { checkoutId: string; assetCode: string; onClose: () => void; onDone: (m: string) => void }) {
  const [condition, setCondition] = useState<'excellent' | 'good' | 'fair' | 'poor'>('good');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      await api(`/api/operations/checkouts/${checkoutId}/return`, 'POST', { condition, note: note.trim() || null });
      onDone(`${assetCode} returned and usage time recorded.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Return failed.');
    } finally { setBusy(false); }
  };

  return (
    <ModalWindow open onClose={onClose} module="operations" title={`Return ${assetCode}`} subtitle="Record return condition and close check-out" topOffset={60}
      footer={<><button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button><button type="button" style={disabledStyle(primaryBtn, busy)} disabled={busy} onClick={() => void submit()}>Confirm Return</button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {err && <Notice tone="error">{err}</Notice>}
        <label style={labelStyle}>Condition on return
          <select style={inputStyle} value={condition} onChange={(e) => setCondition(e.target.value as 'excellent' | 'good' | 'fair' | 'poor')}>
            <option value="excellent">Excellent</option><option value="good">Good</option><option value="fair">Fair</option><option value="poor">Poor / Needs Repair</option>
          </select>
        </label>
        <label style={labelStyle}>Return note (optional)<input style={inputStyle} placeholder="Any wear, missing accessory, or handover remark" value={note} onChange={(e) => setNote(e.target.value)} /></label>
      </div>
    </ModalWindow>
  );
}

function LogUsageModal({ assetId, assetCode, assetName, onClose, onDone }: { assetId: string; assetCode: string; assetName: string; onClose: () => void; onDone: (m: string) => void }) {
  const [emp, setEmp] = useState<EmpOption | null>(null);
  const [duration, setDuration] = useState('60');
  const [meterReading, setMeterReading] = useState('');
  const [meterUnit, setMeterUnit] = useState('hours');
  const [purpose, setPurpose] = useState('');
  const [conditionAfter, setConditionAfter] = useState<'excellent' | 'good' | 'fair' | 'poor'>('good');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      await api(`/api/operations/assets/${assetId}/usage`, 'POST', {
        employeeId: emp?.id ?? null,
        durationMinutes: Number(duration) || 30,
        meterReading: meterReading ? Number(meterReading) : null,
        meterUnit: meterReading ? meterUnit : null,
        purpose: purpose.trim() || null,
        conditionAfter,
      });
      onDone(`Logged usage session for ${assetCode}.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not log usage.');
    } finally { setBusy(false); }
  };

  return (
    <ModalWindow open onClose={onClose} module="operations" title={`Log Use · ${assetCode}`} subtitle={assetName} topOffset={60}
      footer={<><button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button><button type="button" style={disabledStyle(primaryBtn, busy)} disabled={busy} onClick={() => void submit()}>Save Usage Log</button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {err && <Notice tone="error">{err}</Notice>}
        <label style={labelStyle}>Used by (optional)<EmployeePicker value={emp} onChange={setEmp} /></label>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label style={labelStyle}>Duration (minutes)<input type="number" min={1} style={inputStyle} value={duration} onChange={(e) => setDuration(e.target.value)} /></label>
          <label style={labelStyle}>Condition after
            <select style={inputStyle} value={conditionAfter} onChange={(e) => setConditionAfter(e.target.value as 'excellent' | 'good' | 'fair' | 'poor')}>
              <option value="excellent">Excellent</option><option value="good">Good</option><option value="fair">Fair</option><option value="poor">Poor</option>
            </select>
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label style={labelStyle}>Meter reading (optional)<input type="number" step="0.1" style={inputStyle} placeholder="e.g., 145.5" value={meterReading} onChange={(e) => setMeterReading(e.target.value)} /></label>
          <label style={labelStyle}>Meter unit
            <select style={inputStyle} value={meterUnit} onChange={(e) => setMeterUnit(e.target.value)}>
              <option value="hours">Hours</option><option value="km">Kilometers</option><option value="cycles">Cycles</option><option value="copies">Copies</option>
            </select>
          </label>
        </div>
        <label style={labelStyle}>Purpose / Note<input style={inputStyle} placeholder="e.g., Client demo, Calibration run, Lab batch #4" value={purpose} onChange={(e) => setPurpose(e.target.value)} /></label>
      </div>
    </ModalWindow>
  );
}
