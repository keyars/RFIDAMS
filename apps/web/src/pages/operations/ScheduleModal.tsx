import { useEffect, useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { api, isoToday, num, type MaintenanceOptions, type PickAsset } from './operationsApi';
import { ORANGE_TEXT, ORANGE_TINT, subStyle, useLoad, useSubmit } from './opsUi';

export function ScheduleModal({ companyWide, onClose, onDone }: { companyWide: boolean; onClose: () => void; onDone: (message: string) => void }) {
  const [options, setOptions] = useState<MaintenanceOptions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [target, setTarget] = useState(companyWide ? '' : 'asset'); // "category:id", "sub_category:id" or "asset"
  const [assetQ, setAssetQ] = useState('');
  const [asset, setAsset] = useState<PickAsset | null>(null);
  const [form, setForm] = useState({ kind: 'inspection', months: '3', vendorId: '', cert: false, remind: true, firstDue: '' });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const { busy, error, run } = useSubmit();

  useEffect(() => {
    api<MaintenanceOptions>('/api/operations/maintenance/options').then(setOptions).catch((e: Error) => setLoadError(e.message));
  }, []);

  const q = assetQ.trim();
  const found = useLoad(
    () => (target !== 'asset' || q.length < 2 ? Promise.resolve({ assets: [] as PickAsset[] }) : api<{ assets: PickAsset[] }>(`/api/operations/pick-assets?availableOnly=false&q=${encodeURIComponent(q)}`)),
    `${target}:${q}`,
    0,
  );

  const [type, id] = target.split(':');
  const chosen = options?.targets.find((t) => t.type === type && t.id === id);
  const targetId = type === 'asset' ? asset?.id : id;
  const months = Number(form.months);
  const blocked = busy || !targetId || !options;

  const submit = () =>
    run(async () => {
      const r = await api<{ assets: number }>('/api/operations/maintenance/schedules', 'POST', {
        targetType: type, targetId, kind: form.kind, everyMonths: months, vendorId: form.vendorId || null,
        certificateRequired: form.cert, remindDaysBefore: form.remind ? 14 : null, firstDueOn: type === 'asset' && form.firstDue ? form.firstDue : null,
      });
      onDone(`Maintenance schedule created for ${num(r.assets)} asset${r.assets === 1 ? '' : 's'}.`);
    });

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title="New maintenance schedule"
      subtitle="Creates due dates for every matching asset"
      width={600}
      topOffset={60}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={() => void submit()}>Create schedule</button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 13 }}>
        {(error || loadError) && <Notice tone="error">{error ?? loadError}</Notice>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <label style={labelStyle}>
            Applies to
            <select style={inputStyle} value={target} onChange={(e) => { setTarget(e.target.value); setAsset(null); }}>
              {companyWide && <option value="">Choose…</option>}
              <option value="asset">One asset</option>
              {options?.targets.filter((t) => t.assets > 0).map((t) => (
                <option key={t.id} value={`${t.type}:${t.id}`}>{t.type === 'category' ? 'Category' : 'Sub-category'}: {t.name} ({num(t.assets)} assets)</option>
              ))}
            </select>
          </label>
          <label style={labelStyle}>
            Type
            <select style={inputStyle} value={form.kind} onChange={(e) => set({ kind: e.target.value })}>
              {options?.kinds.filter((k) => k.code !== 'corrective').map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
            </select>
          </label>
          <label style={labelStyle}>
            Every
            <select style={inputStyle} value={form.months} onChange={(e) => set({ months: e.target.value })}>
              {[1, 3, 6, 12, 24].map((m) => <option key={m} value={m}>{m} month{m === 1 ? '' : 's'}</option>)}
            </select>
          </label>
          <label style={labelStyle}>
            Done by
            <select style={inputStyle} value={form.vendorId} onChange={(e) => set({ vendorId: e.target.value })}>
              <option value="">Internal team</option>
              {options?.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}{v.contract ? ' (service contract)' : ''}</option>)}
            </select>
          </label>
        </div>
        {type === 'asset' && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={labelStyle}>
                Asset
                <input type="search" style={inputStyle} placeholder="Search code, name or serial" value={asset ? `${asset.code} · ${asset.name}` : assetQ} onChange={(e) => { setAsset(null); setAssetQ(e.target.value); }} />
              </label>
              {!asset && found.data && found.data.assets.length > 0 && (
                <div style={{ maxHeight: 140, overflowY: 'auto', border: '1px solid #E3E8F0', borderRadius: 10 }} role="group" aria-label="Matching assets">
                  {found.data.assets.map((a) => (
                    <button key={a.id} type="button" onClick={() => setAsset(a)} style={{ display: 'block', width: '100%', textAlign: 'left', border: 0, borderTop: '1px solid #EEF1F6', background: '#FFFFFF', padding: '6px 10px', cursor: 'pointer', font: 'inherit' }}>
                      <strong>{a.code}</strong> {a.name}<span style={subStyle}>{a.location}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <label style={labelStyle}>
              First due (default in two weeks)
              <input type="date" style={inputStyle} min={isoToday()} value={form.firstDue} onChange={(e) => set({ firstDue: e.target.value })} />
            </label>
          </div>
        )}
        <label><input type="checkbox" checked={form.cert} onChange={(e) => set({ cert: e.target.checked })} /> Certificate required (upload when the service is recorded)</label>
        <label><input type="checkbox" checked={form.remind} onChange={(e) => set({ remind: e.target.checked })} /> Remind the location custodian 14 days before</label>
        {chosen && (
          <p style={{ margin: 0, padding: '10px 12px', borderRadius: 10, background: ORANGE_TINT, color: ORANGE_TEXT }}>
            First due dates are spread over the next {Math.min(months, 3)} month{Math.min(months, 3) === 1 ? '' : 's'} so the {num(chosen.assets)} assets aren't all due on one day.
          </p>
        )}
      </div>
    </ModalWindow>
  );
}
