import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { CodeInput, RecoveryCodes, SetupQr } from '../../components/auth/TwoFactorParts';
import { AuthSplitLayout } from './AuthSplitLayout';

const muted = { margin: 0, fontSize: 14, color: 'var(--c-text-muted)' } as const;
const primaryBtn = { height: 48, border: 0, borderRadius: 'var(--r-md)', background: 'var(--c-primary)', color: '#fff', font: '600 15px var(--font-body)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none', width: '100%' } as const;

/**
 * First sign-in with two-step required: scan a real QR with an authenticator app, type one code from it, then save recovery codes.
 * Nothing on this page is a sample: the QR, the key and the codes all come from the server for this person.
 */
export function LoginMfaSetupPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { startMfaSetup, confirmMfaSetup } = useAuth();

  const [start, setStart] = useState<{ otpauthUrl: string; manualKey: string; issuer?: string; email?: string } | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [clockHint, setClockHint] = useState(false);
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let active = true;
    void startMfaSetup().then((res) => {
      if (!active) return;
      if (res.ok && res.otpauthUrl && res.manualKey) setStart({ otpauthUrl: res.otpauthUrl, manualKey: res.manualKey, issuer: res.issuer, email: res.email });
      else setStartError(res.error || 'Sign in with your email and password first.');
    });
    return () => { active = false; };
  }, [startMfaSetup]);

  const next = (() => { const n = searchParams.get('next'); return n && n.startsWith('/') && !n.startsWith('//') ? n : '/'; })();
  const onRecovery = codes !== null && codes.length > 0;

  async function confirm(value = code) {
    if (busy) return;
    if (!/^\d{6}$/.test(value)) { setError('Enter the 6-digit code from your authenticator app.'); return; }
    setBusy(true); setError(null); setClockHint(false);
    try {
      const res = await confirmMfaSetup(value);
      if (!res.ok) { setError(res.error || 'That 6-digit code did not match.'); setClockHint(Boolean(res.clockHint)); setCode(''); return; }
      const made = res.recoveryCodes ?? [];
      // The company may have switched recovery codes off: then there is nothing to save
      if (made.length === 0) navigate(next, { replace: true }); else setCodes(made);
    } finally { setBusy(false); }
  }

  return (
    <AuthSplitLayout rightAriaLabel="Set up two-step verification" cardMaxWidth={460} cardPadding={32} cardGap={20}>
      <div role="progressbar" aria-valuemin={1} aria-valuemax={2} aria-valuenow={onRecovery ? 2 : 1} aria-label={`Step ${onRecovery ? '2' : '1'} of 2`} style={{ display: 'flex', gap: 6 }}>
        <span style={{ flex: 1, height: 4, borderRadius: 'var(--r-pill)', background: 'var(--c-primary)' }} />
        <span style={{ flex: 1, height: 4, borderRadius: 'var(--r-pill)', background: onRecovery ? 'var(--c-primary)' : 'var(--c-border)' }} />
      </div>

      {startError ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 24, fontWeight: 800 }}>Sign in first</h2>
          <p role="alert" style={muted}>{startError} The set-up step lasts five minutes after you enter your password.</p>
          <Link to="/login" style={primaryBtn}>Go to sign in</Link>
        </div>
      ) : !onRecovery ? (
        <form style={{ display: 'flex', flexDirection: 'column', gap: 18 }} onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-primary-hover)' }}>First sign-in · Step 1 of 2</span>
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 24, fontWeight: 800 }}>Set up two-step verification</h2>
            <p style={muted}>
              Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, Authy, 1Password and others work), choose <strong>Scan a QR code</strong>, and point it at this code.
            </p>
          </div>
          <SetupQr otpauthUrl={start?.otpauthUrl ?? null} manualKey={start?.manualKey ?? null} />
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Enter the 6-digit code the app shows
            <CodeInput value={code} onChange={setCode} onComplete={(v) => void confirm(v)} disabled={busy || !start} />
          </label>
          {error && (
            <div role="alert" style={{ padding: 10, borderRadius: 'var(--r-md)', background: 'var(--c-danger-bg)', color: 'var(--c-danger-fg)', fontSize: 13, fontWeight: 600 }}>
              {error}
              {clockHint && <div style={{ fontWeight: 400, marginTop: 4 }}>Check that your phone&apos;s date and time are set automatically.</div>}
            </div>
          )}
          <button type="submit" disabled={busy || !start || code.length !== 6} style={{ ...primaryBtn, opacity: busy || !start || code.length !== 6 ? 0.6 : 1 }}>
            Verify and continue
          </button>
        </form>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-primary-hover)' }}>Step 2 of 2</span>
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 24, fontWeight: 800 }}>Save your recovery codes</h2>
            <p style={muted}>Each code works once if you lose your phone. They are shown only now; only an unreadable form of each is kept, so they cannot be shown again. You can make a new set later in My security.</p>
          </div>
          <RecoveryCodes codes={codes!} title="Recovery codes" saved={saved} onSaved={setSaved} />
          <button type="button" disabled={!saved} onClick={() => navigate(next, { replace: true })} style={{ ...primaryBtn, opacity: saved ? 1 : 0.6, cursor: saved ? 'pointer' : 'not-allowed' }}>
            Finish and open the dashboard
          </button>
        </div>
      )}
    </AuthSplitLayout>
  );
}
