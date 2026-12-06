import { useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { apiFetch } from '../../lib/apiClient';
import { disabledStyle, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { useSubmit } from '../operations/opsUi';
import { api, plural, sizeMb, type DeviceSummary } from './devicesApi';
import { INDIGO_TEXT, INDIGO_TINT, noteStyle } from './devicesUi';

interface Checked {
  uploadKey: string;
  fileName: string;
  versionName: string;
  versionCode: number;
  sizeBytes: number;
}

export function UploadModal({ summary, onClose, onDone }: { summary: DeviceSummary; onClose: () => void; onDone: (message: string) => void }) {
  const [checked, setChecked] = useState<Checked | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [form, setForm] = useState({ whatsNew: '', target: summary.pilotCount ? 'pilot' : 'ten', installTiming: 'when_idle' });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const { busy, error, run } = useSubmit();

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setChecked(null);
    setCheckError(null);
    setChecking(file.name);
    try {
      const body = new FormData();
      body.append('file', file);
      const res = await apiFetch('/api/devices/releases/check', { method: 'POST', body });
      const data = (await res.json().catch(() => ({}))) as Checked & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `The upload failed (${res.status}).`);
      setChecked(data);
    } catch (e) {
      setCheckError((e as Error).message);
    }
    setChecking(null);
  };

  const publish = () =>
    void run(async () => {
      await api('/api/devices/releases', 'POST', {
        uploadKey: checked!.uploadKey, fileName: checked!.fileName, whatsNew: form.whatsNew.trim() || undefined, target: form.target, installTiming: form.installTiming,
      });
      onDone(`Version ${checked!.versionName} published.`);
    });

  const blocked = busy || !checked;

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="devices"
      title="Upload app release"
      subtitle="Signed Android APK"
      topOffset={60}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={publish}>Start rollout</button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {(checkError || error) && <Notice tone="error">{checkError ?? error}</Notice>}
        <label style={{ ...labelStyle, padding: 12, border: '1px dashed #C7C4F0', borderRadius: 12, background: INDIGO_TINT, color: INDIGO_TEXT }}>
          APK file (up to 200 MB)
          <input type="file" accept=".apk,application/vnd.android.package-archive" disabled={Boolean(checking)} onChange={(e) => void choose(e.target.files?.[0])} />
          {checking && <span role="status">Checking {checking}…</span>}
          {checked && (
            <span role="status" style={{ color: '#126B34' }}>
              {checked.fileName} · {sizeMb(checked.sizeBytes)} · Signature matches the release key · version {checked.versionName} (code {checked.versionCode})
            </span>
          )}
        </label>
        <label style={labelStyle}>
          What's new
          <textarea style={{ ...inputStyle, height: 72, padding: 10, resize: 'vertical' }} value={form.whatsNew} maxLength={1000} onChange={(e) => set({ whatsNew: e.target.value })} />
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          <label style={labelStyle}>
            First roll out to
            <select style={inputStyle} value={form.target} onChange={(e) => set({ target: e.target.value })}>
              <option value="pilot" disabled={!summary.pilotCount}>Pilot group ({plural(summary.pilotCount, 'handheld')})</option>
              <option value="ten">10% of handhelds</option>
              <option value="all">All handhelds</option>
            </select>
          </label>
          <label style={labelStyle}>
            Install
            <select style={inputStyle} value={form.installTiming} onChange={(e) => set({ installTiming: e.target.value })}>
              <option value="when_idle">When no audit is running</option>
              <option value="next_sign_in">At the next sign-in</option>
            </select>
          </label>
        </div>
        <p style={noteStyle}>Only APKs signed with the company's release key are accepted. Handhelds check the file's SHA-256 before installing.</p>
      </div>
    </ModalWindow>
  );
}
