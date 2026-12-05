import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, linkBtn, Notice, primaryBtn, secondaryBtn, smallBtn } from '../audits/auditsUi';
import { api, download, isoToday, money, shortDate, uploadFile, type AssetMaintenance, type MaintenanceOptions } from './operationsApi';
import { linkStyle, subStyle, useLoad, useSubmit } from './opsUi';

type View = 'overview' | 'record' | 'send' | 'cancel' | 'edit';
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 } as const;

/** Everything about one asset's service: schedules, the open visit, past records and the actions. */
export function ServiceModal({ assetId, scheduleId, startWith = 'overview', onClose, onChanged }: {
  assetId: string;
  scheduleId?: string | null;
  startWith?: View;
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const [tick, setTick] = useState(0);
  const { data, error: loadError } = useLoad(() => api<AssetMaintenance>(`/api/operations/maintenance/assets/${assetId}`), assetId, tick);
  const [options, setOptions] = useState<MaintenanceOptions | null>(null);
  const [view, setView] = useState<View>(startWith);
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const { busy, error, run } = useSubmit();
  const [form, setForm] = useState({ scheduleId: scheduleId ?? '', kind: 'corrective', vendorId: '', date: isoToday(), cost: '', what: '', condition: '', note: '', every: '3', cert: false, remind: true });
  const [report, setReport] = useState<File | null>(null);
  const [certificate, setCertificate] = useState<File | null>(null);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  const canManage = data?.canManage ?? false;
  useEffect(() => {
    if (!canManage) return;
    api<MaintenanceOptions>('/api/operations/maintenance/options').then(setOptions).catch(() => setOptions(null));
  }, [canManage]);

  /** Fill the form from the chosen schedule or the open visit. */
  const begin = (next: View, forSchedule = scheduleId ?? data?.visit?.scheduleId ?? data?.schedules[0]?.id ?? '') => {
    const s = data?.schedules.find((x) => x.id === forSchedule);
    set({ scheduleId: forSchedule, kind: data?.visit?.kind ?? s?.kind ?? 'corrective', vendorId: data?.visit?.vendorId ?? s?.vendorId ?? '', date: isoToday() });
    setMessage(null);
    setView(next);
  };
  const [primed, setPrimed] = useState(false);
  useEffect(() => {
    if (data && !primed) {
      setPrimed(true);
      if (startWith !== 'overview') begin(startWith);
    }
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const schedule = data?.schedules.find((s) => s.id === form.scheduleId);
  const needsCertificate = schedule?.certificateRequired ?? false;

  /** Runs a change, then returns to the overview with fresh data. */
  const done = async (text: string) => {
    setView('overview');
    setReport(null);
    setCertificate(null);
    setMessage(text);
    setTick((n) => n + 1);
    onChanged(text);
  };
  const [working, setWorking] = useState(false);
  const act = (fn: () => Promise<string>) =>
    void run(async () => {
      setWorking(true);
      try {
        await done(await fn());
      } finally {
        setWorking(false);
      }
    });
  const waiting = busy && working;

  const record = () =>
    act(async () => {
      const reportFile = report ? await uploadFile(report) : null;
      const certificateFile = certificate ? await uploadFile(certificate) : null;
      const r = await api<{ nextDue: string | null }>('/api/operations/maintenance/records', 'POST', {
        assetId, scheduleId: form.scheduleId || null, kind: form.kind, performedOn: form.date, vendorId: form.vendorId || null,
        cost: form.cost === '' ? null : Number(form.cost), whatWasDone: form.what.trim(), conditionAfter: form.condition || null,
        reportFileId: reportFile?.id ?? null, certificateFileId: certificateFile?.id ?? null,
      });
      set({ what: '', cost: '' });
      return `Service recorded for ${data!.asset.code}.${r.nextDue ? ` Next due ${shortDate(r.nextDue)}.` : ''}`;
    });

  const blocked =
    waiting ||
    (view === 'record' && (form.what.trim().length < 3 || !form.date || (needsCertificate && !certificate))) ||
    (view === 'cancel' && form.note.trim().length < 3);
  const submit = () => {
    if (view === 'record') record();
    else if (view === 'send') {
      act(async () => {
        await api('/api/operations/maintenance/send', 'POST', { assetId, scheduleId: form.scheduleId || null, kind: form.kind, vendorId: form.vendorId || null, sentOn: form.date, note: form.note.trim() || null });
        return `${data!.asset.code} is now under maintenance.`;
      });
    } else if (view === 'cancel') {
      act(async () => {
        await api('/api/operations/maintenance/cancel-visit', 'POST', { assetId, reason: form.note.trim() });
        return `Service visit of ${data!.asset.code} cancelled.`;
      });
    } else if (view === 'edit') {
      act(async () => {
        await api(`/api/operations/maintenance/schedules/${editing}`, 'PUT', { everyMonths: Number(form.every), vendorId: form.vendorId || null, certificateRequired: form.cert, remindDaysBefore: form.remind ? 14 : null });
        return 'Schedule changed.';
      });
    }
  };

  const title = { overview: 'Maintenance', record: 'Record service', send: 'Send for service', cancel: 'Cancel service visit', edit: 'Change schedule' }[view];
  const vendorSelect = (
    <label style={labelStyle}>
      Done by
      <select style={inputStyle} value={form.vendorId} onChange={(e) => set({ vendorId: e.target.value })}>
        <option value="">Internal team</option>
        {options?.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}{v.contract ? ' (service contract)' : ''}</option>)}
      </select>
    </label>
  );
  const kindSelect = (
    <label style={labelStyle}>
      Type
      <select style={inputStyle} value={form.kind} onChange={(e) => set({ kind: e.target.value })}>
        {options?.kinds.map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
      </select>
    </label>
  );
  const scheduleSelect = (
    <label style={labelStyle}>
      Schedule
      <select style={inputStyle} value={form.scheduleId} onChange={(e) => { const s = data?.schedules.find((x) => x.id === e.target.value); set({ scheduleId: e.target.value, ...(s && { kind: s.kind, vendorId: s.vendorId ?? '' }) }); }}>
        <option value="">Not on a schedule</option>
        {data?.schedules.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select>
    </label>
  );

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title={title}
      subtitle={data ? `${data.asset.code} · ${data.asset.name}` : 'Loading…'}
      width={640}
      topOffset={40}
      footer={
        view === 'overview' ? (
          <>
            <button type="button" style={secondaryBtn} onClick={onClose}>Close</button>
            {canManage && data?.visit && <button type="button" style={secondaryBtn} onClick={() => { set({ note: '' }); setView('cancel'); }}>Cancel visit</button>}
            {canManage && data && !data.visit && !data.asset.unavailable && <button type="button" style={secondaryBtn} onClick={() => begin('send')}>Send for service</button>}
            {canManage && data && !['missing', 'disposed'].includes(data.asset.status) && <button type="button" style={primaryBtn} onClick={() => begin('record')}>Record service</button>}
          </>
        ) : (
          <>
            <button type="button" style={secondaryBtn} onClick={() => setView('overview')}>Back</button>
            <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={submit}>
              {view === 'record' ? 'Save record' : view === 'send' ? 'Send for service' : view === 'cancel' ? 'Cancel visit' : 'Save schedule'}
            </button>
          </>
        )
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
        {(error || loadError) && <Notice tone="error">{error ?? loadError}</Notice>}
        {message && view === 'overview' && <Notice tone="success">{message}</Notice>}
        {!data ? (
          !loadError && <span>Loading…</span>
        ) : view === 'overview' ? (
          <>
            <Link to={`/assets/${data.asset.code}`} style={linkStyle}>Open asset record</Link>
            {data.visit && <Notice tone="warning">Under maintenance since {shortDate(data.visit.sentOn)} · {data.visit.vendor ?? 'Internal team'}</Notice>}
            {!data.visit && data.asset.unavailable && <Notice tone="warning">This asset {data.asset.unavailable}, so it cannot be sent for service now.</Notice>}
            <strong>Schedules</strong>
            {data.schedules.length === 0 && <span style={{ color: '#4A5A78' }}>Not on a schedule.</span>}
            {data.schedules.map((s) => (
              <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', border: '1px solid #EEF1F6', borderRadius: 10, padding: 10 }}>
                <span>
                  {s.label} · next due {shortDate(s.nextDue)}
                  <span style={subStyle}>{s.vendor ?? 'Internal team'}{s.certificateRequired ? ' · certificate required' : ''}</span>
                </span>
                {s.editable && (
                  <span style={{ display: 'flex', gap: 8 }}>
                    <button type="button" style={smallBtn} onClick={() => { setEditing(s.id); set({ every: String(s.everyMonths), vendorId: s.vendorId ?? '', cert: s.certificateRequired, remind: s.remindDaysBefore !== null }); setView('edit'); }}>Change</button>
                    <button type="button" style={disabledStyle(smallBtn, waiting)} disabled={waiting} onClick={() => act(async () => { await api(`/api/operations/maintenance/schedules/${s.id}`, 'PUT', { isActive: false }); return `Schedule "${s.label}" stopped.`; })}>Stop schedule</button>
                  </span>
                )}
              </div>
            ))}
            <strong>Service history</strong>
            {data.history.length === 0 && <span style={{ color: '#4A5A78' }}>No service recorded yet.</span>}
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 220, overflowY: 'auto' }} tabIndex={0} aria-label="Service history">
              {data.history.map((h) => (
                <li key={h.id} style={{ borderTop: '1px solid #EEF1F6', paddingTop: 8 }}>
                  {shortDate(h.performedOn)} · {h.kind} · {h.vendor ?? 'Internal team'}{h.cost !== null ? ` · ${money(h.currency, h.cost)}` : ''}
                  <span style={subStyle}>{h.what}</span>
                  {(['report', 'certificate'] as const).filter((w) => h[w]).map((w) => (
                    <button key={w} type="button" style={{ ...linkBtn, marginRight: 12 }} onClick={() => void run(async () => download(`/api/operations/maintenance/records/${h.id}/${w}`, h[w]!))}>
                      {w === 'report' ? 'Report' : 'Certificate'}: {h[w]}
                    </button>
                  ))}
                </li>
              ))}
            </ul>
          </>
        ) : view === 'cancel' ? (
          <label style={labelStyle}>
            Why is the visit cancelled?
            <input style={inputStyle} value={form.note} maxLength={500} onChange={(e) => set({ note: e.target.value })} />
          </label>
        ) : view === 'edit' ? (
          <>
            <div style={grid}>
              <label style={labelStyle}>
                Every (months)
                <input type="number" min={1} max={120} style={inputStyle} value={form.every} onChange={(e) => set({ every: e.target.value })} />
              </label>
              {vendorSelect}
            </div>
            <label><input type="checkbox" checked={form.cert} onChange={(e) => set({ cert: e.target.checked })} /> Certificate required (upload when the service is recorded)</label>
            <label><input type="checkbox" checked={form.remind} onChange={(e) => set({ remind: e.target.checked })} /> Remind the location custodian 14 days before</label>
          </>
        ) : (
          <>
            <div style={grid}>
              {scheduleSelect}
              {kindSelect}
              {vendorSelect}
              <label style={labelStyle}>
                {view === 'record' ? 'Service date' : 'Date sent'}
                <input type="date" style={inputStyle} value={form.date} max={isoToday()} onChange={(e) => set({ date: e.target.value })} />
              </label>
              {view === 'record' && (
                <>
                  <label style={labelStyle}>
                    Cost (optional)
                    <input type="number" min={0} step="0.01" style={inputStyle} value={form.cost} onChange={(e) => set({ cost: e.target.value })} />
                  </label>
                  <label style={labelStyle}>
                    Condition after (optional)
                    <select style={inputStyle} value={form.condition} onChange={(e) => set({ condition: e.target.value })}>
                      <option value="">Unchanged</option>
                      {options?.conditions.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                    </select>
                  </label>
                </>
              )}
            </div>
            {view === 'record' ? (
              <>
                <label style={labelStyle}>
                  What was done
                  <textarea style={{ ...inputStyle, height: 'auto', padding: 10, resize: 'vertical' }} rows={3} value={form.what} maxLength={2000} onChange={(e) => set({ what: e.target.value })} />
                </label>
                <div style={grid}>
                  <label style={labelStyle}>
                    Service report (PDF or image)
                    <input type="file" accept="application/pdf,image/png,image/jpeg" onChange={(e) => setReport(e.target.files?.[0] ?? null)} />
                  </label>
                  <label style={labelStyle}>
                    Certificate {needsCertificate ? '(required)' : '(optional)'}
                    <input type="file" accept="application/pdf,image/png,image/jpeg" onChange={(e) => setCertificate(e.target.files?.[0] ?? null)} />
                  </label>
                </div>
              </>
            ) : (
              <label style={labelStyle}>
                Fault or instruction (optional)
                <input style={inputStyle} value={form.note} maxLength={500} onChange={(e) => set({ note: e.target.value })} />
              </label>
            )}
          </>
        )}
      </div>
    </ModalWindow>
  );
}
