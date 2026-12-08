import { useState } from 'react';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { useLoad, useSubmit } from '../operations/opsUi';
import { api, plural, type DeviceSummary, type Profile, type SettingOptions, type Settings } from './devicesApi';
import { noteStyle } from './devicesUi';
import { SettingsFields } from './SettingsFields';

interface ProfilePage {
  profiles: Profile[];
  options: SettingOptions;
  canEdit: boolean;
}

const FRESH: Settings = { rfidPowerDbm: 20, gen2Session: 'S1', scanMode: 'rfid', autoLockMinutes: 5, allowedBranchIds: [], offlineLimitHours: 72, weakReadDbm: -65 };

export function ProfilesModal({ summary, onClose, onChanged }: { summary: DeviceSummary; onClose: () => void; onChanged: (message: string) => void }) {
  const [tick, setTick] = useState(0);
  const { data, error, reload } = useLoad(() => api<ProfilePage>('/api/devices/profiles'), 'profiles', tick);
  const [editing, setEditing] = useState<{ id: string | null; name: string; settings: Settings } | null>(null);
  const action = useSubmit();

  const done = (message: string) => {
    setEditing(null);
    setTick((n) => n + 1);
    onChanged(message);
    action.reset();
  };
  const save = () =>
    void action.run(async () => {
      const e = editing!;
      await api(e.id ? `/api/devices/profiles/${e.id}` : '/api/devices/profiles', e.id ? 'PUT' : 'POST', { name: e.name.trim(), ...e.settings });
      done(`Profile "${e.name.trim()}" saved.`);
    });
  const retire = (p: Profile) =>
    void action.run(async () => {
      await api(`/api/devices/profiles/${p.id}/retire`, 'POST', {});
      done(`Profile "${p.name}" retired.`);
    });
  const blocked = action.busy || !editing || editing.name.trim().length < 2;

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="devices"
      title="Settings profiles"
      subtitle="Shared remote settings for handhelds"
      topOffset={40}
      footer={
        editing ? (
          <>
            <button type="button" style={secondaryBtn} onClick={() => setEditing(null)}>Back</button>
            <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={save}>Save profile</button>
          </>
        ) : (
          <>
            <button type="button" style={secondaryBtn} onClick={onClose}>Close</button>
            {data?.canEdit && <button type="button" style={primaryBtn} onClick={() => setEditing({ id: null, name: '', settings: FRESH })}>+ New profile</button>}
          </>
        )
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {action.error && <Notice tone="error">{action.error}</Notice>}
        {error ? (
          <ErrorBanner message={error} onRetry={() => void reload()} />
        ) : !data ? (
          <CardSkeleton lines={4} />
        ) : editing ? (
          <>
            <label style={labelStyle}>
              Profile name
              <input style={inputStyle} value={editing.name} maxLength={60} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </label>
            <SettingsFields value={editing.settings} onChange={(settings) => setEditing({ ...editing, settings })} options={data.options} branches={summary.branches} />
          </>
        ) : (
          <>
            {!data.canEdit && <p style={noteStyle}>Profiles apply to every branch, so only company-wide users can change them.</p>}
            {data.profiles.map((p) => (
              <div key={p.id} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: 10, border: '1px solid #E3E8F0', borderRadius: 10 }}>
                <span>
                  <strong style={{ display: 'block', fontSize: 14 }}>{p.name}</strong>
                  <span style={{ fontSize: 12, color: '#5B6B88' }}>{p.settings.rfidPowerDbm} dBm · {p.settings.gen2Session} · {p.settings.scanMode === 'rfid' ? 'RFID' : 'Barcode'} · {plural(p.devices, 'handheld')}</span>
                </span>
                {data.canEdit && (
                  <span style={{ display: 'flex', gap: 8 }}>
                    <button type="button" style={secondaryBtn} aria-label={`Edit profile ${p.name}`} onClick={() => setEditing({ id: p.id, name: p.name, settings: p.settings })}>Edit</button>
                    <button type="button" style={disabledStyle(secondaryBtn, action.busy || p.devices > 0)} disabled={action.busy || p.devices > 0} aria-label={`Retire profile ${p.name}`} title={p.devices ? 'Move its handhelds to another profile first' : undefined} onClick={() => retire(p)}>Retire</button>
                  </span>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </ModalWindow>
  );
}
