import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { CodeInput, RecoveryCodes, SetupQr } from '../../components/auth/TwoFactorParts';
import { useFresh } from '../../components/auth/StepUp';
import { SecError, secApi, type MfaStart, type MfaStatus, type MySession, type SignInRow } from '../../lib/securityApi';
import { dangerOutlineBtn, inputStyle, primaryBtn, secondaryBtn, smallBtn } from '../audits/auditsUi';
import { noteStyle } from '../devices/devicesUi';
import { Card } from '../settings/settingsUi';
import { ago, when } from '../settings/settingsApi';

type Flow =
  | { kind: 'scan'; start: MfaStart; code: string; error: string | null; hint: boolean; busy: boolean }
  | { kind: 'codes'; codes: string[]; heading: string; saved: boolean }
  | { kind: 'off'; password: string; error: string | null; busy: boolean }
  | null;

const row = { display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' } as const;

export function MySecurityPage() {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [sessions, setSessions] = useState<MySession[]>([]);
  const [history, setHistory] = useState<SignInRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [flow, setFlow] = useState<Flow>(null);
  const fresh = useFresh();

  const load = useCallback(async () => {
    try {
      const [s, ss, h] = await Promise.all([
        secApi<MfaStatus>('/api/auth/mfa'),
        secApi<{ items: MySession[] }>('/api/auth/sessions'),
        secApi<{ items: SignInRow[] }>('/api/auth/sign-ins'),
      ]);
      setStatus(s); setSessions(ss.items); setHistory(h.items); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load your security settings.'); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const fail = (e: unknown) => { if (e instanceof Error && e.message !== 'Cancelled.') setError(e.message); };

  async function begin() {
    setError(null); setNotice(null);
    try {
      const start = await fresh.run(() => secApi<MfaStart>('/api/auth/mfa/change/start', 'POST', {}));
      setFlow({ kind: 'scan', start, code: '', error: null, hint: false, busy: false });
    } catch (e) { fail(e); }
  }

  async function confirm(value: string) {
    if (flow?.kind !== 'scan' || flow.busy) return;
    setFlow({ ...flow, busy: true, error: null, hint: false });
    try {
      const res = await fresh.run(() => secApi<{ mode: 'enrol' | 'change'; recoveryCodes: string[] }>('/api/auth/mfa/change/confirm', 'POST', { code: value }));
      if (res.recoveryCodes.length > 0) setFlow({ kind: 'codes', codes: res.recoveryCodes, heading: 'Save your recovery codes', saved: false });
      else { setFlow(null); setNotice(res.mode === 'change' ? 'Your two-step sign-in now uses the new phone.' : 'Two-step sign-in is on.'); }
      await load();
      if (res.recoveryCodes.length === 0) return;
      setNotice(res.mode === 'change' ? 'Your two-step sign-in now uses the new phone.' : 'Two-step sign-in is on.');
    } catch (e) {
      setFlow((f) => (f?.kind === 'scan' ? { ...f, busy: false, code: '', error: e instanceof Error ? e.message : 'That code was not accepted.', hint: e instanceof SecError && e.data.clockHint === true } : f));
    }
  }

  async function newCodes() {
    setError(null); setNotice(null);
    try {
      const res = await fresh.run(() => secApi<{ recoveryCodes: string[] }>('/api/auth/mfa/recovery/regenerate', 'POST', {}));
      setFlow({ kind: 'codes', codes: res.recoveryCodes, heading: 'Your new recovery codes', saved: false });
      await load();
    } catch (e) { fail(e); }
  }

  async function turnOff() {
    if (flow?.kind !== 'off' || flow.busy) return;
    setFlow({ ...flow, busy: true, error: null });
    try {
      await fresh.run(() => secApi('/api/auth/mfa/disable', 'POST', { password: flow.password }));
      setFlow(null); setNotice('Two-step sign-in is off.'); await load();
    } catch (e) { setFlow((f) => (f?.kind === 'off' ? { ...f, busy: false, error: e instanceof Error ? e.message : 'Could not turn it off.' } : f)); }
  }

  const endOne = (id: string) => { setError(null); void secApi(`/api/auth/sessions/${id}`, 'DELETE').then(() => { setNotice('Signed out of that device.'); return load(); }).catch(fail); };
  const endOthers = () => { setError(null); void secApi<{ ended: number }>('/api/auth/sessions/revoke-others', 'POST', {}).then((r) => { setNotice(r.ended === 0 ? 'You were not signed in anywhere else.' : `Signed out of ${r.ended} other ${r.ended === 1 ? 'device' : 'devices'}.`); return load(); }).catch(fail); };

  const locked = status?.lockedUntil ? `Two-step sign-in is locked until ${when(status.lockedUntil)} after too many wrong codes.` : null;

  return (
    <AppShell>
      <PageHeader module="settings" breadcrumbs={[{ label: 'My security' }]} title="My security" hideSampleLabel />
      {error && <div role="alert" style={{ ...noteStyle, background: '#FDECEC', color: '#B42318' }}>{error}</div>}
      {notice && <div role="status" style={{ ...noteStyle, background: '#E7F6EC', color: '#146C2E' }}>{notice}</div>}
      {fresh.modal}

      <Card title="Two-step sign-in" help="A 6-digit code from an app on your phone, asked for after your password.">
        {!status ? <p style={noteStyle}>Loading…</p> : (
          <>
            <div style={row}>
              <div style={{ display: 'grid', gap: 2 }}>
                <strong data-testid="mfa-state">{status.enabled ? 'On' : 'Off'}</strong>
                <span style={{ fontSize: 13, color: '#4A5A78' }}>
                  {status.enabled ? `Since ${when(status.enrolledAt)}${status.lastUsedAt ? ` · last used ${ago(status.lastUsedAt)}` : ''}` : status.requirement === 'required' ? 'Your company requires it.' : status.requirement === 'grace' ? `Required soon: by ${when(status.graceEndsAt)}.` : 'Not required for you, but it keeps your account safer.'}
                </span>
              </div>
              {flow === null && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" style={primaryBtn} onClick={() => void begin()}>{status.enabled ? 'Move to a new phone' : 'Turn on'}</button>
                  {status.enabled && status.canTurnOff && <button type="button" style={dangerOutlineBtn} onClick={() => setFlow({ kind: 'off', password: '', error: null, busy: false })}>Turn off</button>}
                </div>
              )}
            </div>
            {locked && <p role="alert" style={{ ...noteStyle, background: '#FFF4E0', color: '#8A4B00' }}>{locked}</p>}
            {status.enabled && !status.canTurnOff && <p style={noteStyle}>Your company requires two-step sign-in, so it cannot be turned off here.</p>}

            {flow?.kind === 'scan' && (
              <form onSubmit={(e) => { e.preventDefault(); void confirm(flow.code); }} style={{ display: 'grid', gap: 14, maxWidth: 460 }}>
                <p style={{ margin: 0, fontSize: 14 }}>Open your authenticator app, choose <strong>Scan a QR code</strong> and point it here. {flow.start.mode === 'change' && 'Your old phone keeps working until you confirm the new one.'}</p>
                <SetupQr otpauthUrl={flow.start.otpauthUrl} manualKey={flow.start.manualKey} />
                <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Enter the 6-digit code the app shows
                  <CodeInput value={flow.code} onChange={(v) => setFlow({ ...flow, code: v })} onComplete={(v) => void confirm(v)} disabled={flow.busy} label="Six-digit code from the new phone" />
                </label>
                {flow.error && <div role="alert" style={{ fontSize: 13, color: '#B42318', fontWeight: 600 }}>{flow.error}{flow.hint && <div style={{ fontWeight: 400 }}>Check that your phone&apos;s date and time are set automatically.</div>}</div>}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="submit" style={{ ...primaryBtn, opacity: flow.code.length === 6 && !flow.busy ? 1 : 0.6 }} disabled={flow.code.length !== 6 || flow.busy}>Verify and turn on</button>
                  <button type="button" style={secondaryBtn} onClick={() => setFlow(null)}>Cancel</button>
                </div>
              </form>
            )}

            {flow?.kind === 'off' && (
              <form onSubmit={(e) => { e.preventDefault(); void turnOff(); }} style={{ display: 'grid', gap: 10, maxWidth: 360 }}>
                <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 600 }}>Your password
                  <input type="password" autoComplete="current-password" style={inputStyle} value={flow.password} onChange={(e) => setFlow({ ...flow, password: e.target.value })} />
                </label>
                {flow.error && <div role="alert" style={{ fontSize: 13, color: '#B42318', fontWeight: 600 }}>{flow.error}</div>}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="submit" style={dangerOutlineBtn} disabled={!flow.password || flow.busy}>Turn off two-step</button>
                  <button type="button" style={secondaryBtn} onClick={() => setFlow(null)}>Cancel</button>
                </div>
              </form>
            )}
          </>
        )}
      </Card>

      {flow?.kind === 'codes' && (
        <Card title={flow.heading} help="Each code works once. They are shown only now.">
          <RecoveryCodes codes={flow.codes} title="Recovery codes" saved={flow.saved} onSaved={(v) => setFlow({ ...flow, saved: v })} />
          <div><button type="button" style={{ ...primaryBtn, opacity: flow.saved ? 1 : 0.6 }} disabled={!flow.saved} onClick={() => setFlow(null)}>Done</button></div>
        </Card>
      )}

      {status?.enabled && status.recoveryEnabled && flow?.kind !== 'codes' && (
        <Card title="Recovery codes" help="For when your phone is lost or broken. Each works once.">
          <div style={row}>
            <span data-testid="recovery-left">{status.recoveryLeft} of 10 left{status.recoveryLeft < 3 ? ' · running low' : ''}</span>
            <button type="button" style={secondaryBtn} onClick={() => void newCodes()}>Make new codes</button>
          </div>
          <p style={noteStyle}>Making new codes ends the old set at once.</p>
        </Card>
      )}

      <Card title="Where I am signed in" actions={sessions.length > 1 ? <button type="button" style={smallBtn} onClick={endOthers}>Sign out everywhere else</button> : undefined}>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
          {sessions.map((s) => (
            <li key={s.id} style={{ ...row, padding: '8px 0', borderTop: '1px solid #EEF1F6' }}>
              <span style={{ display: 'grid' }}>
                <strong style={{ fontSize: 14 }}>{s.device}{s.current ? ' · this device' : ''}</strong>
                <span style={{ fontSize: 12, color: '#6B7A95' }}>{s.ip ?? 'Unknown address'} · active {ago(s.lastSeenAt)} · since {when(s.createdAt)}</span>
              </span>
              {!s.current && <button type="button" style={smallBtn} onClick={() => endOne(s.id)}>Sign out</button>}
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Recent sign-ins" help="The last 20, including ones that were refused.">
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
          {history.length === 0 && <li style={noteStyle}>Nothing yet.</li>}
          {history.map((h, i) => (
            <li key={i} style={{ ...row, fontSize: 13 }}>
              <span><span aria-hidden="true" style={{ color: h.ok ? '#146C2E' : '#B42318' }}>{h.ok ? '✓' : '✕'}</span> <span className="sr-only">{h.ok ? 'Signed in: ' : 'Refused: '}</span>{h.what}</span>
              <span style={{ color: '#6B7A95' }}>{when(h.at)}{h.ip ? ` · ${h.ip}` : ''}</span>
            </li>
          ))}
        </ul>
      </Card>
    </AppShell>
  );
}
