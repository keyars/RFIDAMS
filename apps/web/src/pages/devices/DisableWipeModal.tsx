import { useState } from 'react';
import { ChoiceCard } from '../../components/forms/ChoiceCard';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, Notice, secondaryBtn } from '../audits/auditsUi';
import { useSubmit } from '../operations/opsUi';
import { api, plural, type DeviceDetail } from './devicesApi';
import { dangerBtn } from './devicesUi';

export function DisableWipeModal({ device, canWipeOnly, onClose, onDone }: { device: DeviceDetail; canWipeOnly: boolean; onClose: () => void; onDone: (message: string) => void }) {
  const [choice, setChoice] = useState<'disable' | 'wipe'>(canWipeOnly ? 'wipe' : 'disable');
  const [reason, setReason] = useState('');
  const { busy, error, run } = useSubmit();
  const blocked = busy || reason.trim().length < 3;

  const confirm = () =>
    void run(async () => {
      await api(`/api/devices/${device.id}/${choice === 'disable' ? 'disable' : 'wipe-request'}`, 'POST', { reason: reason.trim() });
      onDone(choice === 'disable' ? `${device.name} is disabled.` : `${device.name} is disabled. The wipe waits for a second person to approve it.`);
    });

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="devices"
      destructive
      title="Disable or wipe handheld"
      subtitle={`${device.name} · Chainway ${device.model} · ${device.branch}`}
      topOffset={60}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button type="button" style={disabledStyle(dangerBtn, blocked)} disabled={blocked} onClick={confirm}>Confirm</button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <legend style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>What should happen to {device.name}?</legend>
          {!canWipeOnly && (
            <ChoiceCard name="what" value="disable" module="devices" checked={choice === 'disable'} onChange={() => setChoice('disable')} title="Disable"
              subtitle={`Blocks sign-in at once. Data waiting to sync (${plural(device.pending, 'scan')}) is kept and can upload when you enable it again.`} />
          )}
          <ChoiceCard name="what" value="wipe" danger checked={choice === 'wipe'} onChange={() => setChoice('wipe')} title="Wipe app data and remove"
            subtitle="Use for a lost or stolen handheld. It is disabled now. After a second person approves, the app's data is erased the next time it goes online. Unsynced scans are lost." />
        </fieldset>
        <label style={labelStyle}>
          Reason (kept in the activity log)
          <input style={inputStyle} value={reason} maxLength={300} placeholder="For example: reported lost at Jebel Ali Yard" onChange={(e) => setReason(e.target.value)} />
        </label>
      </div>
    </ModalWindow>
  );
}
