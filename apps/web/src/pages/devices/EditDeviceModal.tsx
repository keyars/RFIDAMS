import { useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { useSubmit } from '../operations/opsUi';
import { api, type DeviceDetail, type DeviceSummary } from './devicesApi';
import { noteStyle } from './devicesUi';

export function EditDeviceModal({ device, summary, onClose, onDone }: { device: DeviceDetail; summary: DeviceSummary; onClose: () => void; onDone: (message: string) => void }) {
  const [form, setForm] = useState({ name: device.name, branchId: device.branchId, profileId: device.profileId ?? '', isPilot: device.isPilot });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const { busy, error, run } = useSubmit();
  const changes = {
    ...(form.name.trim() !== device.name && { name: form.name.trim() }),
    ...(form.branchId !== device.branchId && { branchId: form.branchId }),
    ...(form.profileId && form.profileId !== (device.profileId ?? '') && { profileId: form.profileId }),
    ...(form.isPilot !== device.isPilot && { isPilot: form.isPilot }),
  };
  const blocked = busy || Object.keys(changes).length === 0 || form.name.trim().length < 2;

  const save = () =>
    void run(async () => {
      await api(`/api/devices/${device.id}`, 'PATCH', changes);
      onDone(`${form.name.trim()} saved.`);
    });

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="devices"
      title="Edit handheld"
      subtitle={`Serial ${device.serialNumber}`}
      topOffset={60}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={save}>Save</button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <label style={labelStyle}>
          Device name
          <input style={inputStyle} value={form.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label style={labelStyle}>
          Branch
          <select style={inputStyle} value={form.branchId} onChange={(e) => set({ branchId: e.target.value })}>
            {summary.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        <label style={labelStyle}>
          Settings profile
          <select style={inputStyle} value={form.profileId} onChange={(e) => set({ profileId: e.target.value })}>
            {!device.profileId && <option value="">None</option>}
            {summary.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
          <input type="checkbox" checked={form.isPilot} onChange={(e) => set({ isPilot: e.target.checked })} />
          Pilot group: gets new app versions first
        </label>
        {form.branchId !== device.branchId && <p style={noteStyle}>Moving the handheld signs its user out and clears its allowed branches.</p>}
      </div>
    </ModalWindow>
  );
}
