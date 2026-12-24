import { useEffect, useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { useSubmit } from '../operations/opsUi';
import { api, type DeviceSummary } from './devicesApi';
import { noteStyle } from './devicesUi';

interface Made {
  id: string;
  code: string;
  expiresAt: string;
  qrSvg: string;
  server?: string;
}

export function EnrolModal({
  summary,
  defaultBranchId,
  initialDevice,
  autoCreate = false,
  onClose,
  onChanged,
}: {
  summary: DeviceSummary;
  defaultBranchId: string;
  initialDevice?: { id?: string; name: string; branchId: string; profileId: string | null };
  autoCreate?: boolean;
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const [form, setForm] = useState({
    branchId: initialDevice?.branchId ?? (summary.branches.some((b) => b.id === defaultBranchId) ? defaultBranchId : summary.branches[0]?.id ?? ''),
    name: initialDevice?.name ?? '',
    profileId: initialDevice?.profileId ?? summary.profiles[0]?.id ?? '',
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const [made, setMade] = useState<Made | null>(null);
  const [status, setStatus] = useState<{ status: string; deviceId: string | null; serialNumber: string | null } | null>(null);
  const [now, setNow] = useState(Date.now());
  const create = useSubmit();
  const follow = useSubmit();

  useEffect(() => {
    if (initialDevice?.name) {
      if (autoCreate && form.branchId && form.profileId) {
        void create.run(async () => {
          const r = await api<Made>('/api/devices/enrolment-codes', 'POST', {
            branchId: form.branchId,
            name: initialDevice.name.trim(),
            profileId: form.profileId,
            forDeviceId: initialDevice.id,
          });
          setMade(r);
          setNow(Date.now());
          onChanged(`Enrolment code created for ${initialDevice.name.trim()}.`);
        });
      }
      return;
    }
    api<{ name: string }>('/api/devices/next-name?model=C72').then((r) => setForm((f) => (f.name ? f : { ...f, name: r.name }))).catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Countdown, and watch for the handheld using the code
  useEffect(() => {
    if (!made) return;
    const clock = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => {
      api<NonNullable<typeof status>>(`/api/devices/enrolment-codes/${made.id}`).then(setStatus).catch(() => {});
    }, 3000);
    return () => {
      clearInterval(clock);
      clearInterval(poll);
    };
  }, [made]);

  const left = made ? Math.max(0, Math.floor((new Date(made.expiresAt).getTime() - now) / 1000)) : 0;
  const used = status?.status === 'waiting' || status?.status === 'used';
  const dead = Boolean(made) && !used && (left === 0 || status?.status === 'expired' || status?.status === 'cancelled');

  const submit = () =>
    void create.run(async () => {
      const r = await api<Made>('/api/devices/enrolment-codes', 'POST', { branchId: form.branchId, name: form.name.trim(), profileId: form.profileId });
      setMade(r);
      setNow(Date.now());
      onChanged(`Enrolment code created for ${form.name.trim()}.`);
    });
  const cancelCode = () =>
    void follow.run(async () => {
      await api(`/api/devices/enrolment-codes/${made!.id}/cancel`, 'POST', {});
      onChanged(`Code for ${form.name.trim()} cancelled.`);
      onClose();
    });
  const approve = () =>
    void follow.run(async () => {
      await api(`/api/devices/${status!.deviceId}/approve`, 'POST', {});
      onChanged(`${form.name.trim()} is approved. Users can now sign in on it.`);
      onClose();
    });

  const blocked = create.busy || !form.branchId || !form.profileId || form.name.trim().length < 2;

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="devices"
      title="Enrol a handheld"
      subtitle="One-time code · single use"
      topOffset={60}
      width={580}
      footer={
        !made ? (
          <>
            <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
            <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={submit}>Create enrolment code</button>
          </>
        ) : (
          <>
            {!used && !dead && <button type="button" style={disabledStyle(secondaryBtn, follow.busy)} disabled={follow.busy} onClick={cancelCode}>Cancel code</button>}
            {status?.status === 'waiting' && <button type="button" style={disabledStyle(secondaryBtn, follow.busy)} disabled={follow.busy} onClick={approve}>Approve handheld</button>}
            <button type="button" style={primaryBtn} onClick={onClose}>Done</button>
          </>
        )
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {(create.error || follow.error) && <Notice tone="error">{create.error ?? follow.error}</Notice>}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
          <div style={{ flex: '1 1 260px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <label style={labelStyle}>
              Branch
              <select style={inputStyle} value={form.branchId} disabled={Boolean(made)} onChange={(e) => set({ branchId: e.target.value })}>
                {summary.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
            <label style={labelStyle}>
              Device name
              <input style={inputStyle} value={form.name} maxLength={40} disabled={Boolean(made)} onChange={(e) => set({ name: e.target.value })} />
            </label>
            <label style={labelStyle}>
              Settings profile
              <select style={inputStyle} value={form.profileId} disabled={Boolean(made) || summary.profiles.length === 0} onChange={(e) => set({ profileId: e.target.value })}>
                {summary.profiles.length === 0 ? (
                  <option value="">No settings profiles yet — create one first</option>
                ) : (
                  summary.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)
                )}
              </select>
            </label>
          </div>
          {made && !used && (
            <div style={{ flex: '0 1 200px', textAlign: 'center', padding: 12, border: '1px solid #E3E8F0', borderRadius: 12, background: '#F7F9FC', opacity: dead ? 0.4 : 1 }}>
              <img src={`data:image/svg+xml;utf8,${encodeURIComponent(made.qrSvg)}`} alt="QR code to scan with the handheld app" width={160} height={160} />
              {made.server && <div data-testid="enrol-server" style={{ fontSize: 11, color: '#4A5A78', wordBreak: 'break-all' }}>Server in the QR: {made.server}</div>}
              <div data-testid="enrol-code" style={{ fontSize: 20, fontWeight: 800, letterSpacing: 4 }}>{made.code}</div>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#A61B1B' }}>
                {dead ? 'No longer valid' : `Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} · single use`}
              </div>
            </div>
          )}
        </div>
        {used ? (
          <Notice tone={status?.status === 'waiting' ? 'warning' : 'success'}>
            {status?.status === 'waiting' ? `A handheld with serial ${status.serialNumber} used the code and waits for approval.` : `Handheld ${status?.serialNumber} is enrolled and approved.`}
          </Notice>
        ) : (
          <p style={noteStyle}>Scan this QR or type the code in the app's first screen. The handheld creates its own key pair; the private key never leaves it. An admin approves the device before anyone can sign in. The server address in the QR is for testing on this computer only until the handheld app is built.</p>
        )}
      </div>
    </ModalWindow>
  );
}
