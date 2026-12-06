import { useState } from 'react';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { cardStyle, dangerOutlineBtn, disabledStyle, h2Style, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { useLoad, useSubmit } from '../operations/opsUi';
import { api, num, plural, shortDate, sizeMb, type Release, type ReleasePage } from './devicesApi';
import { INDIGO, INDIGO_TEXT, INDIGO_TINT, noteStyle, Pill, type Tone } from './devicesUi';

const BADGE: Record<string, Tone> = { Pilot: 'indigo', 'Rolling out': 'indigo', Paused: 'amber', Stable: 'green', Replaced: 'grey', Blocked: 'red', Withdrawn: 'red' };

export function ReleasesView({ tick, onChanged }: { tick: number; onChanged: (message: string) => void }) {
  const { data, error, reload } = useLoad(() => api<ReleasePage>('/api/devices/releases'), 'releases', tick);
  const action = useSubmit();
  const [modal, setModal] = useState<{ kind: 'minimum' | 'key' } | { kind: 'withdraw'; release: Release } | null>(null);

  if (error) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  if (!data) return <><CardSkeleton lines={2} /><CardSkeleton lines={3} /></>;

  const changed = (message: string) => {
    setModal(null);
    onChanged(message);
    void reload();
  };
  const act = (r: Release, what: 'pause' | 'resume' | 'expand', message: string) =>
    void action.run(async () => {
      await api(`/api/devices/releases/${r.id}/${what}`, 'POST', {});
      changed(message);
      action.reset();
    });
  const key = data.rules.releaseCertSha256;

  const group = (r: Release) => {
    if (r.status === 'rolling_out' || r.status === 'paused') return `${r.target === 'pilot' ? 'Pilot group' : r.target === 'ten' ? '10% of handhelds' : 'All handhelds'} · ${plural(r.of, 'handheld')}`;
    if (r.badge === 'Stable') return 'All handhelds';
    if (r.badge === 'Blocked') return 'Must update';
    return r.replacedBy ? `Replaced by ${r.replacedBy}` : 'No longer offered';
  };
  const count = (r: Release) =>
    r.status === 'rolling_out' || r.status === 'paused' || r.badge === 'Stable' ? `${num(r.installed)} of ${num(r.of)} installed` : `${num(r.installed)} still on it`;

  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 24px', alignItems: 'center', padding: '12px 14px', borderRadius: 12, background: INDIGO_TINT, color: INDIGO_TEXT, fontSize: 13 }}>
        <span>
          <strong>Minimum allowed version:</strong> {data.rules.minVersionName ?? 'none'} — older apps must update before they can sign in
        </span>
        {data.canManage && <button type="button" style={{ ...secondaryBtn, height: 30, fontSize: 12 }} onClick={() => setModal({ kind: 'minimum' })}>Change minimum</button>}
        <span>
          <strong>Signing key:</strong> {key ? `release key · SHA-256 ${key.slice(0, 4).toUpperCase()}…${key.slice(-4).toUpperCase()}` : 'not set. APKs cannot be uploaded until it is.'}
        </span>
        {data.canManage && <button type="button" style={{ ...secondaryBtn, height: 30, fontSize: 12 }} onClick={() => setModal({ kind: 'key' })}>{key ? 'Change key' : 'Set release key'}</button>}
      </div>

      {action.error && <Notice tone="error">{action.error}</Notice>}

      {data.releases.length === 0 ? (
        <EmptyState module="devices" message="No app version has been uploaded yet." />
      ) : (
        data.releases.map((r) => {
          const active = r.status === 'rolling_out' || r.status === 'paused';
          const pct = r.of ? Math.round((r.installed / r.of) * 100) : 0;
          return (
            <section key={r.id} aria-label={`Version ${r.versionName}`} style={{ ...cardStyle, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 16 }}>
              <div style={{ flex: '2 1 320px', minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <h2 style={h2Style}>Version {r.versionName}</h2>
                  <Pill tone={BADGE[r.badge] ?? 'grey'}>{r.badge}</Pill>
                </div>
                {r.whatsNew && <p style={{ margin: '4px 0 0', fontSize: 13, color: '#4A5A78' }}>{r.whatsNew}</p>}
                <p style={{ margin: '4px 0 0', fontSize: 12, color: '#5B6B88' }}>
                  {active ? `Uploaded ${shortDate(r.uploadedAt)}${r.uploadedBy ? ` by ${r.uploadedBy}` : ''}` : `Released ${shortDate(r.releasedAt ?? r.uploadedAt)}`} · {sizeMb(r.sizeBytes)} · code {r.versionCode}
                </p>
                {!r.hasFile && r.status !== 'withdrawn' && <p style={{ margin: '4px 0 0', fontSize: 12, color: '#8A4B00' }}>The APK file is not on this server, so handhelds cannot download it.</p>}
                {r.failed > 0 && <p style={{ margin: '4px 0 0', fontSize: 12, color: '#A61B1B' }}>{plural(r.failed, 'handheld')} could not install it</p>}
              </div>
              <div style={{ flex: '1 1 220px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, color: '#4A5A78', marginBottom: 6 }}>
                  <span>{group(r)}</span>
                  <strong className="tabular-nums">{count(r)}</strong>
                </div>
                <div role="progressbar" aria-label={`Installed ${r.versionName}`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} style={{ height: 8, borderRadius: 999, background: '#EEF1F6', overflow: 'hidden' }}>
                  <div style={{ width: `${pct}%`, height: '100%', background: INDIGO }} />
                </div>
              </div>
              {data.canManage && r.status !== 'withdrawn' && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {r.status === 'rolling_out' && <button type="button" style={disabledStyle(secondaryBtn, action.busy)} disabled={action.busy} onClick={() => act(r, 'pause', `Rollout of ${r.versionName} paused.`)}>Pause</button>}
                  {r.status === 'paused' && <button type="button" style={disabledStyle(secondaryBtn, action.busy)} disabled={action.busy} onClick={() => act(r, 'resume', `Rollout of ${r.versionName} resumed.`)}>Resume</button>}
                  {active && <button type="button" style={disabledStyle({ ...primaryBtn, background: INDIGO }, action.busy)} disabled={action.busy} onClick={() => act(r, 'expand', `${r.versionName} is now offered to all handhelds.`)}>Roll out to all</button>}
                  <button type="button" style={dangerOutlineBtn} onClick={() => setModal({ kind: 'withdraw', release: r })}>Withdraw</button>
                </div>
              )}
            </section>
          );
        })
      )}

      {modal?.kind === 'minimum' && <MinimumModal data={data} onClose={() => setModal(null)} onDone={changed} />}
      {modal?.kind === 'key' && <KeyModal onClose={() => setModal(null)} onDone={changed} />}
      {modal?.kind === 'withdraw' && <WithdrawModal release={modal.release} onClose={() => setModal(null)} onDone={changed} />}
    </>
  );
}

type Done = { onClose: () => void; onDone: (message: string) => void };

function Footer({ label, blocked, onClose, onSave }: { label: string; blocked: boolean; onClose: () => void; onSave: () => void }) {
  return (
    <>
      <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
      <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={onSave}>{label}</button>
    </>
  );
}

function WithdrawModal({ release, onClose, onDone }: Done & { release: Release }) {
  const { busy, error, run } = useSubmit();
  const save = () =>
    void run(async () => {
      await api(`/api/devices/releases/${release.id}/withdraw`, 'POST', {});
      onDone(`Version ${release.versionName} withdrawn.`);
    });
  return (
    <ModalWindow open onClose={onClose} module="devices" destructive title={`Withdraw version ${release.versionName}`} topOffset={60} footer={<Footer label="Withdraw version" blocked={busy} onClose={onClose} onSave={save} />}>
      {error && <Notice tone="error">{error}</Notice>}
      <p style={noteStyle}>Handhelds are no longer offered this version and cannot download it. Handhelds that already installed it keep it. This cannot be undone.</p>
    </ModalWindow>
  );
}

function MinimumModal({ data, onClose, onDone }: Done & { data: ReleasePage }) {
  const released = new Set(data.releases.filter((r) => r.status === 'released').map((r) => r.versionCode));
  const choices = data.versions.filter((v) => released.has(v.code) || v.code === data.rules.minVersionCode);
  const [code, setCode] = useState(data.rules.minVersionCode);
  const [blockedCount, setBlockedCount] = useState<number | null>(null);
  const { busy, error, run } = useSubmit();
  const pick = (next: number) => {
    setCode(next);
    setBlockedCount(null);
    api<{ blocked: number }>(`/api/devices/releases/minimum-impact?code=${next}`).then((r) => setBlockedCount(r.blocked)).catch(() => {});
  };
  const save = () =>
    void run(async () => {
      await api('/api/devices/releases/minimum', 'PUT', { versionCode: code });
      onDone(`Minimum allowed version set to ${choices.find((c) => c.code === code)?.name}.`);
    });
  return (
    <ModalWindow open onClose={onClose} module="devices" title="Minimum allowed version" topOffset={60} footer={<Footer label="Save minimum" blocked={busy || code === data.rules.minVersionCode} onClose={onClose} onSave={save} />}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <label style={labelStyle}>
          Oldest version that may sign in
          <select style={inputStyle} value={code} onChange={(e) => pick(Number(e.target.value))}>
            {choices.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </label>
        <p style={noteStyle}>{code === data.rules.minVersionCode ? 'Choose a released version.' : blockedCount === null ? 'Counting…' : `${plural(blockedCount, 'handheld')} must update before anyone can sign in on ${blockedCount === 1 ? 'it' : 'them'}.`}</p>
      </div>
    </ModalWindow>
  );
}

function KeyModal({ onClose, onDone }: Done) {
  const [value, setValue] = useState('');
  const { busy, error, run } = useSubmit();
  const clean = value.replace(/[^0-9a-f]/gi, '');
  const save = () =>
    void run(async () => {
      await api('/api/devices/releases/signing-key', 'PUT', { sha256: value.trim() });
      onDone('Company release key saved.');
    });
  return (
    <ModalWindow open onClose={onClose} module="devices" title="Company release key" topOffset={60} footer={<Footer label="Save key" blocked={busy || clean.length !== 64} onClose={onClose} onSave={save} />}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <label style={labelStyle}>
          SHA-256 fingerprint of the signing certificate
          <input style={{ ...inputStyle, fontFamily: 'monospace' }} value={value} maxLength={100} onChange={(e) => setValue(e.target.value)} />
        </label>
        <p style={noteStyle}>Run <code>apksigner verify --print-certs your-app.apk</code> and paste the "certificate SHA-256 digest". Only APKs signed with this certificate are accepted.</p>
      </div>
    </ModalWindow>
  );
}
