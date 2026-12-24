import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { AuthSplitLayout } from './AuthSplitLayout';
// The demo helper holds fixed sign-in secrets, so it is loaded only in development: a production build leaves it out
const DevDemoUsersBar = (import.meta.env.DEV || import.meta.env.VITE_SHOW_DEMO_LOGINS === 'true') ? lazy(() => import('./DevDemoUsersBar').then((m) => ({ default: m.DevDemoUsersBar }))) : null;
import { CodeInput } from '../../components/auth/TwoFactorParts';

type LoginStep = 'login' | '2fa' | 'forgot';

interface DemoOrgRole {
  roleName: string;
  email: string;
  loginId: string;
  fullName: string;
}

interface DemoOrg {
  id: string;
  code: string;
  name: string;
  industryType: string;
  industryLabel: string;
  shortLabel: string;
  colour: string;
  tagline: string;
  adminEmail: string;
  assetCount: number;
  roles?: DemoOrgRole[];
}

function sanitizeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/login')) {
    return '/';
  }
  return raw;
}

export function LoginPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { isAuthenticated, loginWithPassword, verifyMfa, forgotPassword } = useAuth();

  const stepParam = searchParams.get('step');
  const step: LoginStep =
    stepParam === '2fa' || stepParam === 'forgot' ? stepParam : 'login';
  const nextPath = sanitizeNextPath(searchParams.get('next'));
  const sessionExpiredNotice = searchParams.get('reason') === 'session-expired';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const passwordRef = useRef<HTMLInputElement>(null);
  const [demoOrgs, setDemoOrgs] = useState<DemoOrg[]>([]);
  const [selectedOrgCode, setSelectedOrgCode] = useState<string>('');
  const [selectedRoleName, setSelectedRoleName] = useState<string>('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [showError, setShowError] = useState(searchParams.get('error') === '1');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [attemptsLeft, setAttemptsLeft] = useState(3);
  const [lockedOut, setLockedOut] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [clockHint, setClockHint] = useState(false);
  // The company may switch recovery codes off; the sign-in answer says so
  const [recoveryEnabled, setRecoveryEnabled] = useState(true);
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotSent, setForgotSent] = useState(false);
  const [forgotError, setForgotError] = useState<string | null>(null);

  // Load multi-industry organizations for the Login organization selector
  useEffect(() => {
    let alive = true;
    fetch('/api/auth/demo-orgs', { method: 'GET' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { organizations?: DemoOrg[] } | null) => {
        if (alive && d?.organizations?.length) {
          setDemoOrgs(d.organizations);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const selectedOrg = demoOrgs.find((o) => o.code === selectedOrgCode) ?? null;

  function handleSelectOrg(code: string) {
    setSelectedOrgCode(code);
    const found = demoOrgs.find((o) => o.code === code);
    const defaultRole = found?.roles?.find((r) => r.roleName === 'Company Admin') ?? found?.roles?.[0];
    setSelectedRoleName(defaultRole?.roleName ?? '');
    const nextEmail = defaultRole?.email || found?.adminEmail;
    if (nextEmail) {
      setEmail(nextEmail);
      setShowError(false);
      setErrorMessage(null);
      requestAnimationFrame(() => passwordRef.current?.focus());
    }
  }

  function handleSelectRole(role: DemoOrgRole) {
    setSelectedRoleName(role.roleName);
    setEmail(role.email);
    setShowError(false);
    setErrorMessage(null);
    requestAnimationFrame(() => passwordRef.current?.focus());
  }

  // If already authenticated with a live session and no explicit preview param, redirect straight into app
  useEffect(() => {
    if (isAuthenticated && !stepParam && searchParams.get('error') !== '1') {
      navigate(nextPath, { replace: true });
    }
  }, [isAuthenticated, stepParam, searchParams, nextPath, navigate]);

  function goToStep(next: LoginStep) {
    const preservedNext = searchParams.get('next');
    if (next === 'login') {
      setSearchParams(preservedNext ? { next: preservedNext } : {});
      setUseRecovery(false);
      setForgotSent(false);
      setMfaError(null);
      setForgotError(null);
    } else {
      setSearchParams(preservedNext ? { step: next, next: preservedNext } : { step: next });
      setShowError(false);
      setErrorMessage(null);
      setMfaError(null);
    }
  }

  async function handleContinue() {
    if (lockedOut || submitting) return;
    if (!email.trim() || !password) {
      setErrorMessage('Enter your work email and password.');
      setShowError(true);
      return;
    }

    setSubmitting(true);
    setShowError(false);
    setErrorMessage(null);
    try {
      const res = await loginWithPassword(email.trim(), password, rememberMe);
      if (!res.ok) {
        if (typeof res.attemptsLeft === 'number') setAttemptsLeft(res.attemptsLeft);
        if (res.locked) setLockedOut(true);
        setErrorMessage(res.error || 'Email or password is incorrect.');
        setShowError(true);
        return;
      }

      if (res.next === 'signed_in') {
        navigate(nextPath, { replace: true });
        return;
      }
      if (res.next === 'mfa_setup') {
        const preservedNext = searchParams.get('next');
        navigate(
          preservedNext
            ? `/login/setup-2fa?next=${encodeURIComponent(preservedNext)}`
            : '/login/setup-2fa',
        );
        return;
      }
      setRecoveryEnabled(res.recoveryEnabled !== false);
      setUseRecovery(false);
      goToStep('2fa');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerify(typed?: string) {
    if (submitting) return;
    const code = typed ?? (useRecovery ? recoveryCode.trim() : mfaCode.trim());
    if (!code) {
      setMfaError(
        useRecovery
          ? 'Enter one of your unused recovery codes.'
          : 'Enter the 6-digit code from your authenticator app.',
      );
      return;
    }

    setSubmitting(true);
    setMfaError(null);
    setClockHint(false);
    try {
      const res = await verifyMfa(code, useRecovery);
      if (!res.ok) {
        setMfaError(res.error || 'Verification code is incorrect.');
        setClockHint(Boolean(res.clockHint));
        // A wrong or used code is cleared so the next one is typed fresh
        if (!useRecovery) setMfaCode('');
        return;
      }
      navigate(nextPath, { replace: true });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForgotSubmit() {
    if (submitting) return;
    setForgotError(null);
    if (!forgotEmail.trim()) {
      setForgotError('Enter your work email.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await forgotPassword(forgotEmail.trim());
      if (!res.ok) {
        setForgotError(res.error || 'Enter a valid work email.');
        return;
      }
      setForgotSent(true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthSplitLayout
      rightAriaLabel="Sign in"
      cardMaxWidth={420}
      cardPadding={36}
      cardGap={22}
      belowCard={
        DevDemoUsersBar && (
          <Suspense fallback={null}>
        <DevDemoUsersBar
          step={step}
          activeEmail={email}
          selectedOrg={selectedOrg}
          onFillCredentials={(demoEmail, demoPw) => {
            setEmail(demoEmail);
            setPassword(demoPw);
            const matchedRole = selectedOrg?.roles?.find(
              (r) => r.email.toLowerCase() === demoEmail.toLowerCase(),
            );
            if (matchedRole) setSelectedRoleName(matchedRole.roleName);
            setShowError(false);
            setErrorMessage(null);
            setLockedOut(false);
          }}
          onFillTotp={(code) => {
            setUseRecovery(false);
            setMfaCode(code);
            setMfaError(null);
          }}
          onFillRecovery={(code) => {
            setUseRecovery(true);
            setRecoveryCode(code);
            setMfaError(null);
          }}
        />
          </Suspense>
        )
      }
    >
      {step === 'login' && (
        <form
          method="post"
          autoComplete="on"
          onSubmit={(e) => {
            e.preventDefault();
            void handleContinue();
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 22 }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h2
              style={{
                margin: 0,
                fontFamily: 'var(--font-heading)',
                fontSize: 26,
                fontWeight: 800,
              }}
            >
              Sign in
            </h2>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--c-text-muted)' }}>
              Use your work email and password.
            </p>
          </div>

          {sessionExpiredNotice && !showError && (
            <div
              role="status"
              style={{
                padding: '12px 14px',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-primary-tint)',
                border: '1px solid var(--c-border)',
                color: 'var(--c-text)',
                fontSize: 13,
                fontWeight: 500,
              }}
            >
              Your session has timed out. Please sign in again to continue.
            </div>
          )}

          {showError && (
            <div
              role="alert"
              style={{
                padding: '12px 14px',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-danger-bg)',
                color: 'var(--c-danger-fg)',
                fontSize: 13,
                fontWeight: 500,
              }}
            >
              {errorMessage
                ? errorMessage
                : lockedOut
                  ? 'Account is locked for 15 minutes after 5 wrong attempts.'
                  : `Email or password is incorrect. ${attemptsLeft} attempts left before the account is locked for 15 minutes.`}
            </div>
          )}

          {demoOrgs.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <label htmlFor="org-select" style={{ fontSize: 13, fontWeight: 600 }}>
                  Organization
                </label>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--c-primary)' }}>
                  {demoOrgs.length} Industries Ready
                </span>
              </div>
              <select
                id="org-select"
                value={selectedOrgCode}
                onChange={(e) => handleSelectOrg(e.target.value)}
                style={{
                  height: 46,
                  padding: '0 14px',
                  border: `1.5px solid ${selectedOrg ? selectedOrg.colour : 'var(--c-border-input)'}`,
                  borderRadius: 'var(--r-md)',
                  font: '500 14px var(--font-body)',
                  color: 'var(--c-text)',
                  background: 'var(--c-card)',
                  cursor: 'pointer',
                }}
              >
                <option value="">Choose an industry organization (or type any email)…</option>
                {demoOrgs.map((org, idx) => (
                  <option key={org.id} value={org.code}>
                    {idx + 1}. {org.name} — {org.industryLabel}
                  </option>
                ))}
              </select>
              {selectedOrg && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '8px 12px',
                    borderRadius: 'var(--r-md)',
                    background: `${selectedOrg.colour}12`,
                    border: `1px solid ${selectedOrg.colour}40`,
                    fontSize: 12,
                    lineHeight: 1.4,
                  }}
                >
                  <div style={{ minWidth: 0, width: '100%' }}>
                    <div style={{ fontWeight: 700, color: selectedOrg.colour }}>
                      {selectedOrg.industryLabel} · {selectedOrg.assetCount.toLocaleString('en-US')} assets
                    </div>
                    <div style={{ color: 'var(--c-text-2)', marginTop: 2 }}>
                      {selectedOrg.tagline}
                    </div>
                    {selectedOrg.roles && selectedOrg.roles.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 8 }}>
                        <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--c-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                          Prefill login email by role
                        </span>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {selectedOrg.roles.map((r) => {
                            const active = selectedRoleName === r.roleName;
                            return (
                              <button
                                key={r.roleName}
                                type="button"
                                onClick={() => handleSelectRole(r)}
                                title={r.email}
                                style={{
                                  padding: '4px 10px',
                                  borderRadius: 999,
                                  border: active ? `1.5px solid ${selectedOrg.colour}` : '1px solid var(--c-border)',
                                  background: active ? selectedOrg.colour : '#FFFFFF',
                                  color: active ? '#FFFFFF' : 'var(--c-text)',
                                  fontSize: 11.5,
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                {r.roleName}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          <label
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            Work email
            <input
              id="login-email"
              name="username"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              style={{
                height: 46,
                padding: '0 14px',
                border: `1px solid ${showError ? 'var(--c-danger)' : 'var(--c-border-input)'}`,
                borderRadius: 'var(--r-md)',
                font: '400 15px var(--font-body)',
                color: 'var(--c-text)',
                background: 'var(--c-card)',
              }}
            />
          </label>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'baseline',
              }}
            >
              <label htmlFor="pw" style={{ fontSize: 13, fontWeight: 600 }}>
                Password
              </label>
              <button
                type="button"
                onClick={() => goToStep('forgot')}
                style={{
                  border: 0,
                  background: 'transparent',
                  padding: 0,
                  font: '600 13px var(--font-body)',
                  color: 'var(--c-primary)',
                }}
              >
                Forgot password?
              </button>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                height: 46,
                border: `1px solid ${showError ? 'var(--c-danger)' : 'var(--c-border-input)'}`,
                borderRadius: 'var(--r-md)',
                padding: '0 6px 0 14px',
                background: 'var(--c-card)',
              }}
            >
              <input
                ref={passwordRef}
                id="pw"
                name="password"
                type={showPw ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 12 characters"
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 40,
                  border: 0,
                  outline: 0,
                  font: '400 15px var(--font-body)',
                  color: 'var(--c-text)',
                  background: 'transparent',
                }}
              />
              <button
                type="button"
                onClick={() => setShowPw((v) => !v)}
                style={{
                  height: 34,
                  padding: '0 10px',
                  border: 0,
                  borderRadius: 'var(--r-sm)',
                  background: 'var(--c-subtle-2)',
                  font: '600 12px var(--font-body)',
                  color: 'var(--c-text-2)',
                }}
              >
                {showPw ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              cursor: 'pointer',
              userSelect: 'none',
            }}
          >
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              style={{
                width: 16,
                height: 16,
                marginTop: 2,
                accentColor: 'var(--c-primary)',
                cursor: 'pointer',
              }}
            />
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--c-text)' }}>
                Remember me
              </span>
              <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                Keep me signed in on this browser until I log out
              </span>
            </span>
          </label>

          <button
            type="submit"
            disabled={lockedOut || submitting}
            style={{
              height: 48,
              border: 0,
              borderRadius: 'var(--r-lg)',
              background: 'var(--c-primary)',
              font: '600 15px var(--font-body)',
              color: 'var(--c-on-dark)',
            }}
          >
            Continue
          </button>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: 10,
              fontSize: 12,
            }}
          >
            <button
              type="button"
              onClick={() => {
                setErrorMessage(null);
                setShowError((v) => !v);
              }}
              style={{
                border: 0,
                background: 'transparent',
                padding: 0,
                font: '500 12px var(--font-body)',
                color: 'var(--c-text-faint)',
              }}
            >
              Preview error state
            </button>
            <Link to="/login/setup-2fa" style={{ fontWeight: 600 }}>
              First sign-in? Preview setup
            </Link>
          </div>
        </form>
      )}

      {step === '2fa' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
          <button
            type="button"
            onClick={() => goToStep('login')}
            style={{
              alignSelf: 'flex-start',
              border: 0,
              background: 'transparent',
              padding: 0,
              font: '600 13px var(--font-body)',
              color: 'var(--c-primary)',
            }}
          >
            ← Back
          </button>
          <span
            style={{
              width: 52,
              height: 52,
              borderRadius: 'var(--r-card)',
              background: 'var(--c-primary-tint)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <svg
              width="26"
              height="26"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--c-primary)"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M8 2h8a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18h2M10 9h4M10 12h4" />
            </svg>
          </span>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h2
              style={{
                margin: 0,
                fontFamily: 'var(--font-heading)',
                fontSize: 26,
                fontWeight: 800,
              }}
            >
              Two-step verification
            </h2>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--c-text-muted)' }}>
              Enter the 6-digit code from your authenticator app.
            </p>
          </div>

          {useRecovery ? (
            <label
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              Recovery code
              <input
                type="text"
                autoComplete="off"
                value={recoveryCode}
                onChange={(e) => setRecoveryCode(e.target.value)}
                placeholder="xxxx-xxxx-xxxx"
                style={{
                  height: 50,
                  padding: '0 14px',
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 'var(--r-md)',
                  font: '500 17px var(--font-mono)',
                  letterSpacing: '0.08em',
                  color: 'var(--c-text)',
                }}
              />
            </label>
          ) : (
            <label
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              Verification code
              <CodeInput value={mfaCode} onChange={setMfaCode} onComplete={(v) => void handleVerify(v)} disabled={submitting} autoFocus label="Verification code" />
            </label>
          )}

          {mfaError && (
            <div
              role="alert"
              style={{
                padding: '12px 14px',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-danger-bg)',
                color: 'var(--c-danger-fg)',
                fontSize: 13,
                fontWeight: 500,
              }}
            >
              {mfaError}
              {clockHint && <div style={{ fontWeight: 400, marginTop: 4 }}>Check that your phone&apos;s date and time are set automatically.</div>}
            </div>
          )}

          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleVerify()}
            style={{
              height: 48,
              border: 0,
              borderRadius: 'var(--r-lg)',
              background: 'var(--c-primary)',
              font: '600 15px var(--font-body)',
              color: 'var(--c-on-dark)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            Verify and sign in
          </button>

          {recoveryEnabled && (
          <button
            type="button"
            onClick={() => setUseRecovery((v) => !v)}
            style={{
              alignSelf: 'center',
              border: 0,
              background: 'transparent',
              padding: 0,
              font: '600 13px var(--font-body)',
              color: 'var(--c-primary)',
            }}
          >
            {useRecovery ? 'Use authenticator code instead' : 'Use a recovery code'}
          </button>
          )}

          <p
            style={{
              margin: 0,
              padding: 12,
              borderRadius: 'var(--r-md)',
              background: 'var(--c-surface)',
              fontSize: 12,
              color: 'var(--c-text-muted)',
            }}
          >
            {recoveryEnabled ? 'Lost your phone? Use one of your recovery codes, or ask your Company Admin to reset two-step verification.' : 'Lost your phone? Ask your Company Admin to reset two-step verification.'} Resets are logged.
          </p>
        </div>
      )}

      {step === 'forgot' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <button
            type="button"
            onClick={() => goToStep('login')}
            style={{
              alignSelf: 'flex-start',
              border: 0,
              background: 'transparent',
              padding: 0,
              font: '600 13px var(--font-body)',
              color: 'var(--c-primary)',
            }}
          >
            ← Back to sign in
          </button>
          <span
            style={{
              width: 52,
              height: 52,
              borderRadius: 'var(--r-card)',
              background: 'var(--c-primary-tint)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <svg
              width="26"
              height="26"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--c-primary)"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5zM12 15v2" />
            </svg>
          </span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h2
              style={{
                margin: 0,
                fontFamily: 'var(--font-heading)',
                fontSize: 26,
                fontWeight: 800,
              }}
            >
              Reset your password
            </h2>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--c-text-muted)' }}>
              For security, passwords are reset by your Company Admin. Enter
              your work email and we&apos;ll send them a reset request.
            </p>
          </div>

          {forgotSent ? (
            <div
              role="status"
              style={{
                padding: 14,
                borderRadius: 'var(--r-md)',
                background: 'var(--c-success-bg)',
                color: 'var(--c-success-fg)',
                fontSize: 13,
                fontWeight: 500,
              }}
            >
              Request sent. If the email belongs to an account, your admin has
              been told and will send you a reset link. The link works once
              and for 30 minutes.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <label
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                Work email
                <input
                  type="email"
                  autoComplete="username"
                  value={forgotEmail}
                  onChange={(e) => setForgotEmail(e.target.value)}
                  placeholder="name@company.com"
                  style={{
                    height: 46,
                    padding: '0 14px',
                    border: '1px solid var(--c-border-input)',
                    borderRadius: 'var(--r-md)',
                    font: '400 15px var(--font-body)',
                    color: 'var(--c-text)',
                  }}
                />
              </label>
              {forgotError && (
                <div
                  role="alert"
                  style={{
                    padding: '12px 14px',
                    borderRadius: 'var(--r-md)',
                    background: 'var(--c-danger-bg)',
                    color: 'var(--c-danger-fg)',
                    fontSize: 13,
                    fontWeight: 500,
                  }}
                >
                  {forgotError}
                </div>
              )}
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleForgotSubmit()}
                style={{
                  height: 48,
                  border: 0,
                  borderRadius: 'var(--r-lg)',
                  background: 'var(--c-primary)',
                  font: '600 15px var(--font-body)',
                  color: 'var(--c-on-dark)',
                }}
              >
                Send reset request
              </button>
            </div>
          )}

          <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>
            The message is the same whether or not the email exists, so nobody
            can use this page to find out who has an account.
          </p>
        </div>
      )}
    </AuthSplitLayout>
  );
}
