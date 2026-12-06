import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AuthSplitLayout } from './AuthSplitLayout';

/** Pages opened from a link an administrator sent: accept an invite, or set a new password. */

const field = { height: 46, padding: '0 14px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: 'inherit', fontSize: 14 } as const;
const button = { height: 46, border: 0, borderRadius: 'var(--r-md)', background: 'var(--c-primary)', color: '#FFFFFF', font: '600 15px Inter, sans-serif', cursor: 'pointer' } as const;

async function call<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Something went wrong. Try again.');
  return data as T;
}

function Card({ title, lead, children }: { title: string; lead?: string; children: React.ReactNode }) {
  return (
    <AuthSplitLayout rightAriaLabel={title}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 24 }}>{title}</h2>
        {lead && <p style={{ margin: 0, fontSize: 14, color: 'var(--c-text-muted)' }}>{lead}</p>}
      </div>
      {children}
    </AuthSplitLayout>
  );
}

const Problem = ({ text }: { text: string }) => (
  <div role="alert" style={{ padding: 12, borderRadius: 'var(--r-md)', background: 'var(--c-danger-bg)', color: 'var(--c-danger-fg)', fontSize: 13, fontWeight: 500 }}>{text}</div>
);

function Dead({ title, text }: { title: string; text: string }) {
  return (
    <Card title={title} lead={text}>
      <Link to="/login" style={{ fontSize: 14, fontWeight: 600, color: 'var(--c-primary)' }}>Go to sign in</Link>
    </Card>
  );
}

interface InviteInfo { name: string | null; email: string; role: string; company: string; signsIn: 'web' | 'handheld' | 'both'; loginId: string | null; passwordMinLength: number; pinLength: number }

export function InvitePage() {
  const { token = '' } = useParams();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [dead, setDead] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    call<InviteInfo>(`/api/auth/invite/${encodeURIComponent(token)}`).then(setInfo).catch((e: Error) => setDead(e.message));
  }, [token]);

  if (dead) return <Dead title="This invite cannot be used" text={dead} />;
  if (!info) return <Card title="Opening your invite…">{null}</Card>;
  if (done) {
    return (
      <Card title="You are all set" lead={info.signsIn === 'handheld' ? 'Sign in on your handheld with your user ID and PIN.' : 'Your account is ready. Sign in with your email and password. You will set up two-step verification next.'}>
        {info.signsIn !== 'handheld' && <Link to="/login" style={{ ...button, display: 'grid', placeItems: 'center', textDecoration: 'none' }}>Go to sign in</Link>}
      </Card>
    );
  }

  const web = info.signsIn !== 'handheld';
  const hand = info.signsIn !== 'web';
  const submit = async () => {
    setError(null);
    if (web && password !== again) return setError('The two passwords do not match.');
    setBusy(true);
    try {
      await call(`/api/auth/invite/${encodeURIComponent(token)}/accept`, { ...(web && { password }), ...(hand && { pin }) });
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={`Welcome${info.name ? `, ${info.name}` : ''}`} lead={`${info.company} has invited you as ${info.role}. Choose how you will sign in.`}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>Email: <strong>{info.email}</strong>{info.loginId && <> · Handheld user ID: <strong>{info.loginId}</strong></>}</p>
        {web && (
          <>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Password
              <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} style={field} />
              <span style={{ fontWeight: 400, color: 'var(--c-text-muted)' }}>At least {info.passwordMinLength} characters. A short phrase of several words works well.</span>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Type it again
              <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} style={field} />
            </label>
          </>
        )}
        {hand && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Handheld PIN
            <input inputMode="numeric" autoComplete="off" type="password" value={pin} maxLength={12} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} style={field} />
            <span style={{ fontWeight: 400, color: 'var(--c-text-muted)' }}>{info.pinLength} digits. Not a run like 123456 or the same digit repeated.</span>
          </label>
        )}
        {error && <Problem text={error} />}
        <button type="submit" disabled={busy} style={{ ...button, opacity: busy ? 0.6 : 1 }}>{busy ? 'Saving…' : 'Create my account'}</button>
      </form>
    </Card>
  );
}

export function ResetPage() {
  const { token = '' } = useParams();
  const [info, setInfo] = useState<{ name: string; email: string; passwordMinLength: number } | null>(null);
  const [dead, setDead] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    call<NonNullable<typeof info>>(`/api/auth/reset/${encodeURIComponent(token)}`).then(setInfo).catch((e: Error) => setDead(e.message));
  }, [token]);

  if (dead) return <Dead title="This link cannot be used" text={dead} />;
  if (!info) return <Card title="Opening your link…">{null}</Card>;
  if (done) {
    return (
      <Card title="Password changed" lead="You were signed out everywhere. Sign in with your new password.">
        <Link to="/login" style={{ ...button, display: 'grid', placeItems: 'center', textDecoration: 'none' }}>Go to sign in</Link>
      </Card>
    );
  }
  const submit = async () => {
    setError(null);
    if (password !== again) return setError('The two passwords do not match.');
    setBusy(true);
    try {
      await call(`/api/auth/reset/${encodeURIComponent(token)}`, { password });
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Choose a new password" lead={`For ${info.email}. This link works once.`}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
          New password
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} style={field} />
          <span style={{ fontWeight: 400, color: 'var(--c-text-muted)' }}>At least {info.passwordMinLength} characters.</span>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
          Type it again
          <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} style={field} />
        </label>
        {error && <Problem text={error} />}
        <button type="submit" disabled={busy} style={{ ...button, opacity: busy ? 0.6 : 1 }}>{busy ? 'Saving…' : 'Set password'}</button>
      </form>
    </Card>
  );
}
