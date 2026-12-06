import { useEffect, useMemo, useRef, useState } from 'react';
import { qrSvg } from '../../lib/codes';

/** Six digits, shown as "123 456". Accepts a paste of "123 456", calls onComplete when the sixth digit arrives. */
export function CodeInput({ value, onChange, onComplete, disabled, id, label = 'Six-digit code', autoFocus }: {
  value: string; onChange: (v: string) => void; onComplete?: (v: string) => void; disabled?: boolean; id?: string; label?: string; autoFocus?: boolean;
}) {
  const shown = value.length > 3 ? `${value.slice(0, 3)} ${value.slice(3)}` : value;
  return (
    <input
      id={id}
      aria-label={label}
      type="text"
      inputMode="numeric"
      autoComplete="one-time-code"
      autoFocus={autoFocus}
      disabled={disabled}
      spellCheck={false}
      value={shown}
      placeholder="000 000"
      onChange={(e) => {
        const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
        onChange(digits);
        if (digits.length === 6) onComplete?.(digits);
      }}
      style={{ height: 52, border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', padding: '0 14px', font: '700 24px var(--font-heading)', letterSpacing: '0.18em', textAlign: 'center', width: '100%', boxSizing: 'border-box', background: 'var(--c-card)', color: 'var(--c-text)' }}
    />
  );
}

/** The QR a phone reads, drawn here from the link the server made (nothing is sent to any outside site) */
export function SetupQr({ otpauthUrl, manualKey, size = 200 }: { otpauthUrl: string | null; manualKey: string | null; size?: number }) {
  const [showKey, setShowKey] = useState(false);
  const [copied, setCopied] = useState(false);
  const qr = useMemo(() => (otpauthUrl ? qrSvg(otpauthUrl) : null), [otpauthUrl]);
  const quiet = 2;
  return (
    <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
      <div style={{ width: size, height: size, flex: 'none', border: '1px solid var(--c-border)', borderRadius: 'var(--r-md)', background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {qr ? (
          <svg width={size - 8} height={size - 8} viewBox={`${-quiet} ${-quiet} ${qr.size + quiet * 2} ${qr.size + quiet * 2}`} role="img" aria-label="QR code to scan with your authenticator app" shapeRendering="crispEdges" data-testid="setup-qr" data-otpauth={otpauthUrl ?? undefined}>
            <path d={qr.path} fill="#000" />
          </svg>
        ) : (
          <span style={{ fontSize: 13, color: 'var(--c-text-muted)' }} role="status">Preparing…</span>
        )}
      </div>
      <div style={{ flex: '1 1 180px', display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-text-faint)' }}>Can&apos;t scan? Enter this key</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 10, borderRadius: 'var(--r-md)', background: 'var(--c-surface)', font: '600 13px var(--font-mono)', letterSpacing: '0.06em', flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 0, wordBreak: 'break-all' }} data-testid="setup-key">{manualKey ? (showKey ? manualKey : '•••• •••• •••• ••••') : '…'}</span>
          <button type="button" disabled={!manualKey} onClick={() => setShowKey((v) => !v)} style={miniBtn}>{showKey ? 'Hide' : 'Show'}</button>
          <button type="button" disabled={!manualKey} onClick={() => { void navigator.clipboard?.writeText((manualKey ?? '').replace(/\s+/g, '')).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 2000); }).catch(() => {}); }} style={miniBtn}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
        {otpauthUrl && (
          <a href={otpauthUrl} style={{ font: '600 13px var(--font-body)', color: 'var(--c-primary-hover)' }}>On this phone? Open in your authenticator app</a>
        )}
      </div>
    </div>
  );
}
const miniBtn: React.CSSProperties = { height: 28, padding: '0 8px', border: 0, borderRadius: 7, background: 'var(--c-card)', font: '600 12px var(--font-body)', color: 'var(--c-primary-hover)', cursor: 'pointer' };

/** Prints the codes alone, in a hidden frame, so the rest of the page does not print */
export function printCodes(codes: string[], title: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(`<!doctype html><title>${title.replace(/</g, '')}</title><body style="font:16px ui-monospace,Menlo,monospace"><h3 style="font-family:sans-serif">${title.replace(/</g, '')}</h3><p style="font-family:sans-serif;font-size:13px">Each code works once. Keep this page somewhere safe.</p><ol>${codes.map((c) => `<li style="margin:6px 0">${c}</li>`).join('')}</ol></body>`);
  doc.close();
  frame.contentWindow!.focus();
  frame.contentWindow!.print();
  window.setTimeout(() => frame.remove(), 2000);
}

/** The recovery codes with Copy, Download and Print, and the "I have saved them" box that must be ticked before moving on */
export function RecoveryCodes({ codes, title, filename = 'recovery-codes.txt', saved, onSaved }: { codes: string[]; title: string; filename?: string; saved: boolean; onSaved: (v: boolean) => void }) {
  const [copied, setCopied] = useState(false);
  const url = useRef<string | null>(null);
  useEffect(() => () => { if (url.current) URL.revokeObjectURL(url.current); }, []);
  function download() {
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = URL.createObjectURL(new Blob([`${title}\n\n${codes.join('\n')}\n`], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url.current;
    a.download = filename;
    a.click();
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <ul data-testid="recovery-codes" style={{ listStyle: 'none', margin: 0, padding: 14, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px 16px', background: 'var(--c-surface)', borderRadius: 'var(--r-md)', font: '600 14px var(--font-mono)' }}>
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" onClick={download} style={actionBtn}>Download .txt</button>
        <button type="button" style={actionBtn} onClick={() => { void navigator.clipboard?.writeText(codes.join('\n')).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 2000); }).catch(() => {}); }}>{copied ? 'Copied' : 'Copy'}</button>
        <button type="button" style={actionBtn} onClick={() => printCodes(codes, title)}>Print</button>
      </div>
      <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 14, cursor: 'pointer' }}>
        <input type="checkbox" checked={saved} onChange={(e) => onSaved(e.target.checked)} style={{ width: 18, height: 18 }} />
        I&apos;ve saved these codes somewhere safe
      </label>
    </div>
  );
}
const actionBtn: React.CSSProperties = { height: 36, padding: '0 14px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)', font: '600 13px var(--font-body)', color: 'var(--c-text)', cursor: 'pointer' };
