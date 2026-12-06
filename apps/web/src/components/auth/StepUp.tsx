import { useCallback, useRef, useState, type ReactNode } from 'react';
import { ModalWindow } from '../overlay/ModalWindow';
import { SecError, secApi } from '../../lib/securityApi';
import { primaryBtn, secondaryBtn } from '../../pages/audits/auditsUi';
import { CodeInput } from './TwoFactorParts';

/**
 * Risky actions ask for a fresh authenticator code first. `run(action)` tries the action; if the server says a fresh code
 * is needed, a small window asks for one, then the action is tried again.
 */
export function useFresh(): { run: <T>(action: () => Promise<T>) => Promise<T>; modal: ReactNode } {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState(false);
  const [busy, setBusy] = useState(false);
  const waiting = useRef<{ resolve: () => void; reject: (e: Error) => void } | null>(null);

  const ask = useCallback(() => new Promise<void>((resolve, reject) => {
    waiting.current = { resolve, reject };
    setCode(''); setError(null); setHint(false); setOpen(true);
  }), []);

  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    try {
      return await action();
    } catch (e) {
      if (!(e instanceof SecError) || e.code !== 'MFA_FRESH_REQUIRED') throw e;
      await ask();
      return action();
    }
  }, [ask]);

  async function submit(value: string) {
    if (busy) return;
    setBusy(true); setError(null); setHint(false);
    try {
      await secApi('/api/auth/mfa/step-up', 'POST', { code: value });
      setOpen(false);
      waiting.current?.resolve();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That code was not accepted.');
      setHint(e instanceof SecError && e.data.clockHint === true);
      setCode('');
    } finally { setBusy(false); }
  }
  const cancel = () => { setOpen(false); waiting.current?.reject(new Error('Cancelled.')); };

  const modal = (
    <ModalWindow open={open} onClose={cancel} title="Type a fresh code" subtitle="Open your authenticator app and type the 6 digits it shows now." module="settings" width={420}
      footer={<><button type="button" style={secondaryBtn} onClick={cancel}>Cancel</button><button type="button" style={{ ...primaryBtn, opacity: code.length === 6 && !busy ? 1 : 0.6 }} disabled={code.length !== 6 || busy} onClick={() => void submit(code)}>Continue</button></>}>
      <form onSubmit={(e) => { e.preventDefault(); if (code.length === 6) void submit(code); }} style={{ display: 'grid', gap: 10 }}>
        <CodeInput value={code} onChange={setCode} onComplete={(v) => void submit(v)} disabled={busy} autoFocus label="Fresh six-digit code" />
        {error && <div role="alert" style={{ fontSize: 13, color: '#B42318', fontWeight: 600 }}>{error}{hint && <div style={{ fontWeight: 400 }}>Check that your phone&apos;s date and time are set automatically.</div>}</div>}
        <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>Used for risky actions such as changing your phone, making new recovery codes or resetting someone else. It stays open for a few minutes.</p>
      </form>
    </ModalWindow>
  );
  return { run, modal };
}
