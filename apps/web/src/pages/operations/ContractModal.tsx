import { useEffect, useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { api, type Contract, type MaintenanceOptions } from './operationsApi';
import { useSubmit } from './opsUi';

export function ContractModal({ contract, onClose, onDone }: { contract: Contract | null; onClose: () => void; onDone: (message: string) => void }) {
  const [options, setOptions] = useState<MaintenanceOptions | null>(null);
  const [form, setForm] = useState({
    vendorId: contract?.vendorId ?? '', name: contract?.name ?? '', startsOn: contract?.startsOn ?? '', endsOn: contract?.endsOn ?? '',
    value: contract?.value === null || contract?.value === undefined ? '' : String(contract.value), note: contract?.note ?? '',
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const { busy, error, run } = useSubmit();

  useEffect(() => {
    api<MaintenanceOptions>('/api/operations/maintenance/options').then(setOptions).catch(() => setOptions(null));
  }, []);

  const blocked = busy || !form.vendorId || form.name.trim().length < 2 || !form.endsOn;
  const save = (isActive: boolean) =>
    void run(async () => {
      await api(contract ? `/api/operations/maintenance/contracts/${contract.id}` : '/api/operations/maintenance/contracts', contract ? 'PUT' : 'POST', {
        vendorId: form.vendorId, name: form.name.trim(), startsOn: form.startsOn || null, endsOn: form.endsOn,
        value: form.value === '' ? null : Number(form.value), note: form.note.trim() || null, isActive,
      });
      onDone(isActive ? `Contract "${form.name.trim()}" saved.` : `Contract "${form.name.trim()}" ended.`);
    });

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title={contract ? 'Service contract' : 'New service contract'}
      subtitle="Shown under Contracts expiring"
      topOffset={60}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          {contract && <button type="button" style={disabledStyle(secondaryBtn, blocked)} disabled={blocked} onClick={() => save(false)}>End contract</button>}
          <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={() => save(true)}>Save contract</button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <label style={labelStyle}>
          Vendor
          <select style={inputStyle} value={form.vendorId} onChange={(e) => set({ vendorId: e.target.value })}>
            <option value="">Choose a vendor</option>
            {options?.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </label>
        <label style={labelStyle}>
          Contract name
          <input style={inputStyle} value={form.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
          <label style={labelStyle}>
            Starts
            <input type="date" style={inputStyle} value={form.startsOn} onChange={(e) => set({ startsOn: e.target.value })} />
          </label>
          <label style={labelStyle}>
            Ends
            <input type="date" style={inputStyle} value={form.endsOn} onChange={(e) => set({ endsOn: e.target.value })} />
          </label>
          <label style={labelStyle}>
            Value (optional)
            <input type="number" min={0} style={inputStyle} value={form.value} onChange={(e) => set({ value: e.target.value })} />
          </label>
        </div>
        <label style={labelStyle}>
          Note (optional)
          <input style={inputStyle} value={form.note} maxLength={500} onChange={(e) => set({ note: e.target.value })} />
        </label>
      </div>
    </ModalWindow>
  );
}
