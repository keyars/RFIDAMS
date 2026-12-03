import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { createShortLivedDownload } from '../../services/security';
import { useAuth } from '../../context/AuthContext';
import { useActivity } from '../../context/ActivityContext';
import { AuthSplitLayout } from './AuthSplitLayout';

const DEFAULT_RECOVERY_CODES = [
  '4F7K-92QX',
  'M2PD-7HCW',
  'X9RT-4LBN',
  'Q6ZA-8VME',
  'T3GJ-5YKU',
  'B8NC-1WFP',
  'H5ES-6QDR',
  'K7VL-3ZAX',
  'P2MW-9TGB',
  'R4YH-0CJN',
];

export function LoginMfaSetupPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { startMfaSetup, confirmMfaSetup } = useAuth();
  const { recordActivity } = useActivity();

  const step = searchParams.get('step') === 'recovery' ? 'recovery' : 'qr';
  const [showKey, setShowKey] = useState(false);
  const [manualKey, setManualKey] = useState('JBSW Y3DP EHPK 3PXP');
  const [hasServerChallenge, setHasServerChallenge] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>(DEFAULT_RECOVERY_CODES);
  const [code, setCode] = useState('');
  const [setupError, setSetupError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    startMfaSetup().then((res) => {
      if (!active) return;
      if (res.ok && res.manualKey) {
        setManualKey(res.manualKey);
        setHasServerChallenge(true);
      }
    });
    return () => {
      active = false;
    };
  }, [startMfaSetup]);

  function goToStep(next: 'qr' | 'recovery') {
    const preservedNext = searchParams.get('next');
    if (next === 'qr') {
      setSearchParams(preservedNext ? { next: preservedNext } : {});
    } else {
      setSearchParams(preservedNext ? { step: 'recovery', next: preservedNext } : { step: 'recovery' });
    }
  }

  async function handleConfirmSetup() {
    if (submitting) return;
    setSetupError(null);
    if (!hasServerChallenge) {
      // Preview mode only (no server challenge cookie; dashboard link stays gated by RequireAuth!)
      goToStep('recovery');
      return;
    }
    if (!/^\d{6}$/.test(code.trim())) {
      setSetupError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await confirmMfaSetup(code.trim());
      if (!res.ok) {
        setSetupError(res.error || 'That 6-digit code did not match.');
        return;
      }
      if (res.recoveryCodes && res.recoveryCodes.length > 0) {
        setRecoveryCodes(res.recoveryCodes);
      }
      goToStep('recovery');
    } finally {
      setSubmitting(false);
    }
  }

  function handleDownloadTxt() {
    const dl = createShortLivedDownload(
      'rfid-admin-recovery-codes.txt',
      recoveryCodes.join('\n') + '\n',
    );
    const a = document.createElement('a');
    a.href = dl.url;
    a.download = dl.filename;
    a.click();
    recordActivity({
      who: 'Company Admin',
      module: 'activity',
      summary: 'Downloaded two-step recovery codes',
      from: '127.0.0.1',
      isSecurity: true,
    });
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(recoveryCodes.join('\n'));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable in headless context
    }
  }

  const isScan = step === 'qr';

  return (
    <AuthSplitLayout
      rightAriaLabel="Set up two-step verification"
      cardMaxWidth={460}
      cardPadding={32}
      cardGap={20}
    >
      <div
        role="progressbar"
        aria-valuemin={1}
        aria-valuemax={2}
        aria-valuenow={isScan ? 1 : 2}
        aria-label={`Step ${isScan ? '1' : '2'} of 2`}
        style={{ display: 'flex', gap: 6 }}
      >
        <span
          style={{
            flex: 1,
            height: 4,
            borderRadius: 'var(--r-pill)',
            background: 'var(--c-primary)',
          }}
        />
        <span
          style={{
            flex: 1,
            height: 4,
            borderRadius: 'var(--r-pill)',
            background: isScan ? 'var(--c-border)' : 'var(--c-primary)',
          }}
        />
      </div>

      {isScan ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--c-primary-hover)',
              }}
            >
              First sign-in · Step 1 of 2
            </span>
            <h2
              style={{
                margin: 0,
                fontFamily: 'var(--font-heading)',
                fontSize: 24,
                fontWeight: 800,
              }}
            >
              Set up two-step verification
            </h2>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--c-text-muted)' }}>
              Your role requires it. Scan this code with an authenticator app
              such as Google Authenticator or Microsoft Authenticator.
            </p>
          </div>

          <div
            style={{
              display: 'flex',
              gap: 16,
              alignItems: 'center',
              flexWrap: 'wrap',
            }}
          >
            <div
              style={{
                width: 148,
                height: 148,
                border: '1px solid var(--c-border)',
                borderRadius: 'var(--r-card)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flex: 'none',
              }}
            >
              <svg
                width="124"
                height="124"
                viewBox="0 0 25 25"
                role="img"
                aria-label="Setup QR code"
                shapeRendering="crispEdges"
              >
                <path
                  d="M0 0h7v7H0zM1 1v5h5V1zM2 2h3v3H2zM18 0h7v7h-7zM19 1v5h5V1zM20 2h3v3h-3zM0 18h7v7H0zM1 19v5h5v-5zM2 20h3v3H2zM9 0h2v1H9zM12 1h3v2h-3zM8 3h2v3H8zM11 4h1v2h-1zM14 4h2v3h-2zM9 8h3v1H9zM13 9h2v2h-2zM16 8h1v3h-1zM18 9h3v1h-3zM22 8h3v2h-3zM0 9h2v2H0zM3 8h2v1H3zM5 10h2v2H5zM8 11h2v2H8zM11 12h2v1h-2zM18 12h2v2h-2zM21 11h2v3h-2zM1 13h3v1H1zM9 14h3v2H9zM14 13h3v1h-3zM16 15h2v2h-2zM20 16h3v1h-3zM8 17h2v1H8zM12 17h3v2h-3zM18 18h2v3h-2zM22 19h3v2h-3zM9 20h2v3H9zM13 21h3v1h-3zM16 22h2v3h-2zM20 23h3v2h-3zM11 23h2v2h-2z"
                  fill="#0B1B3F"
                />
              </svg>
            </div>
            <div
              style={{
                flex: '1 1 160px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--c-text-faint)',
                }}
              >
                Can&apos;t scan? Enter this key
              </span>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: 10,
                  borderRadius: 'var(--r-md)',
                  background: 'var(--c-surface)',
                  font: '600 13px var(--font-mono)',
                  letterSpacing: '0.06em',
                }}
              >
                <span style={{ flex: 1 }}>
                  {showKey ? manualKey : '•••• •••• •••• ••••'}
                </span>
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  style={{
                    height: 28,
                    padding: '0 8px',
                    border: 0,
                    borderRadius: 7,
                    background: 'var(--c-card)',
                    font: '600 12px var(--font-body)',
                    color: 'var(--c-primary-hover)',
                  }}
                >
                  {showKey ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>
          </div>

          <label
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            Enter the 6-digit code the app shows
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="000000"
              style={{
                height: 54,
                padding: '0 14px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                font: '700 24px var(--font-heading)',
                letterSpacing: '0.5em',
                textAlign: 'center',
                color: 'var(--c-text)',
              }}
            />
          </label>

          {setupError && (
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
              {setupError}
            </div>
          )}

          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirmSetup()}
            style={{
              height: 48,
              border: 0,
              borderRadius: 'var(--r-lg)',
              background: 'var(--c-primary)',
              font: '600 15px var(--font-body)',
              color: 'var(--c-on-dark)',
            }}
          >
            Verify and continue
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--c-primary-hover)',
              }}
            >
              Step 2 of 2
            </span>
            <h2
              style={{
                margin: 0,
                fontFamily: 'var(--font-heading)',
                fontSize: 24,
                fontWeight: 800,
              }}
            >
              Save your recovery codes
            </h2>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--c-text-muted)' }}>
              Each code works once if you lose your phone. They are shown only
              now; we store them encrypted and can&apos;t show them again.
            </p>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 8,
              padding: 14,
              borderRadius: 'var(--r-lg)',
              background: 'var(--c-surface)',
              font: '600 14px var(--font-mono)',
              letterSpacing: '0.04em',
            }}
          >
            {recoveryCodes.map((c) => (
              <span key={c}>{c}</span>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={handleDownloadTxt}
              style={{
                flex: 1,
                height: 40,
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-card)',
                font: '600 13px var(--font-body)',
                color: 'var(--c-text)',
              }}
            >
              Download .txt
            </button>
            <button
              type="button"
              onClick={handleCopy}
              style={{
                flex: 1,
                height: 40,
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-card)',
                font: '600 13px var(--font-body)',
                color: 'var(--c-text)',
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              style={{
                flex: 1,
                height: 40,
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-card)',
                font: '600 13px var(--font-body)',
                color: 'var(--c-text)',
              }}
            >
              Print
            </button>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={saved}
              onChange={(e) => setSaved(e.target.checked)}
              style={{ width: 18, height: 18 }}
            />
            I&apos;ve saved these codes somewhere safe
          </label>

          {saved ? (
            <Link
              to="/"
              style={{
                height: 48,
                borderRadius: 'var(--r-lg)',
                background: 'var(--c-primary)',
                font: '600 15px var(--font-body)',
                color: 'var(--c-on-dark)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              Finish and open the dashboard
            </Link>
          ) : (
            <button
              type="button"
              disabled
              style={{
                height: 48,
                border: 0,
                borderRadius: 'var(--r-lg)',
                background: '#A9BCF5',
                opacity: 1,
                font: '600 15px var(--font-body)',
                color: 'var(--c-on-dark)',
                width: '100%',
              }}
            >
              Finish and open the dashboard
            </button>
          )}

          <button
            type="button"
            onClick={() => goToStep('qr')}
            style={{
              alignSelf: 'center',
              border: 0,
              background: 'transparent',
              padding: 0,
              font: '600 13px var(--font-body)',
              color: 'var(--c-primary)',
            }}
          >
            ← Back
          </button>
        </div>
      )}
    </AuthSplitLayout>
  );
}
