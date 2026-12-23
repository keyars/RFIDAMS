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
    currentCustodian: { name: string; code: string } | null;
    openCheckoutId: string | null;
  };
  events: CustodyEvent[];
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

  useEffect(() => {
    let alive = true;
    setErr(null);
    api<CustodyPayload>(`/api/operations/assets/${assetId}/custody`)
      .then((res) => { if (alive) setData(res); })
      .catch((e: Error) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, [assetId, tick]);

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

        {canManage && s.status !== 'disposed' && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {s.openCheckoutId ? (
              <button type="button" style={primaryBtn} onClick={() => setModal('return')}>Return Asset</button>
            ) : (
              <button type="button" style={primaryBtn} onClick={() => setModal('issue')}>Issue / Check-Out (No RFID)</button>
            )}
            <button type="button" style={secondaryBtn} onClick={() => setModal('usage')}>+ Log Use</button>
          </div>
        )}
      </section>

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

  useEffect(() => {
    if (q.trim().length < 2) { setOpts([]); return; }
    let alive = true;
    api<{ employees: EmpOption[] }>(`/api/operations/employees?q=${encodeURIComponent(q.trim())}`)
      .then((r) => { if (alive) setOpts(r.employees); })
      .catch(() => { if (alive) setOpts([]); });
    return () => { alive = false; };
  }, [q]);

  if (value) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px', border: '1px solid #0F5C5C', borderRadius: 8, background: '#E6F4F1', fontSize: 13 }}>
        <span><strong>{value.name}</strong> ({value.code})</span>
        <button type="button" style={smallBtn} onClick={() => onChange(null)}>Change</button>
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <input style={inputStyle} placeholder="Type employee name or code (2+ chars)…" value={q} onChange={(e) => setQ(e.target.value)} />
      {opts.length > 0 && (
        <div style={{ border: '1px solid #D5E2E2', borderRadius: 8, maxHeight: 150, overflowY: 'auto', background: '#FFF' }}>
          {opts.map((e) => (
            <button key={e.id} type="button" onClick={() => { onChange(e); setQ(''); setOpts([]); }}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', border: 0, borderBottom: '1px solid #F0F4F4', background: 'transparent', cursor: 'pointer', fontSize: 13 }}>
              <strong>{e.name}</strong> <span style={{ color: '#5A7678' }}>· {e.code}</span>
            </button>
          ))}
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
