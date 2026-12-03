import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useActivity } from '../../context/ActivityContext';
import { AuthSplitLayout } from './AuthSplitLayout';

type LoginStep = 'login' | '2fa' | 'forgot';

export function LoginPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { signIn } = useAuth();
  const { recordActivity } = useActivity();

  const stepParam = searchParams.get('step');
  const step: LoginStep =
    stepParam === '2fa' || stepParam === 'forgot' ? stepParam : 'login';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [showError, setShowError] = useState(searchParams.get('error') === '1');
  const [attemptsLeft, setAttemptsLeft] = useState(3);
  const [lockedOut, setLockedOut] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotSent, setForgotSent] = useState(false);

  function goToStep(next: LoginStep) {
    if (next === 'login') {
      setSearchParams({});
      setUseRecovery(false);
      setForgotSent(false);
    } else {
      setSearchParams({ step: next });
      setShowError(false);
    }
  }

  function handleContinue() {
    if (lockedOut) return;
    if (password.length > 0 && password.length < 12) {
      const nextLeft = Math.max(0, attemptsLeft - 1);
      setAttemptsLeft(nextLeft);
      if (nextLeft === 0) setLockedOut(true);
      setShowError(true);
      return;
    }
    goToStep('2fa');
  }

  function handleVerify() {
    signIn(email || 'admin@company.com');
    recordActivity({
      who: email || 'Company Admin',
      module: 'activity',
      summary: 'Signed in to web admin with two-step verification',
      from: '127.0.0.1',
      isSecurity: true,
    });
    navigate('/');
  }

  return (
    <AuthSplitLayout rightAriaLabel="Sign in" cardMaxWidth={420} cardPadding={36} cardGap={22}>
      {step === 'login' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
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
              {lockedOut
                ? 'Account is locked for 15 minutes after 5 wrong attempts.'
                : `Email or password is incorrect. ${attemptsLeft} attempts left before the account is locked for 15 minutes.`}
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
                id="pw"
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

          <button
            type="button"
            disabled={lockedOut}
            onClick={handleContinue}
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
              onClick={() => setShowError((v) => !v)}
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
        </div>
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
              stroke="#1F5EFF"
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
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                placeholder="000000"
                style={{
                  height: 56,
                  padding: '0 14px',
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 'var(--r-md)',
                  font: '700 26px var(--font-heading)',
                  letterSpacing: '0.5em',
                  textAlign: 'center',
                  color: 'var(--c-text)',
                }}
              />
            </label>
          )}

          <button
            type="button"
            onClick={handleVerify}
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
            Lost your phone? Ask your Company Admin to reset two-step
            verification. Resets are approved and logged.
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
              stroke="#1F5EFF"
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
              Request sent. If the email belongs to an account, your admin will
              contact you with a temporary password. You&apos;ll set a new one
              when you sign in.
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
              <button
                type="button"
                onClick={() => setForgotSent(true)}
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
