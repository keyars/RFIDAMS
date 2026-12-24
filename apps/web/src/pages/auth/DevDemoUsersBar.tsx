import { useEffect, useState } from 'react';

interface DemoAccount {
  label: string;
  role: string;
  email: string;
  password: string;
  totpSecret?: string;
  recoveryCode?: string;
  note?: string;
}

const DEV_DEMO_PASSWORD = (import.meta.env.VITE_DEV_DEMO_PASSWORD as string | undefined) || 'Admin@RFID2026!';

const DEMO_ACCOUNTS: readonly DemoAccount[] = [
  {
    label: 'Sara Thomas',
    role: 'Company Admin',
    email: 'sara.thomas@company.example',
    password: DEV_DEMO_PASSWORD,
    totpSecret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
    recoveryCode: '4F7K-92QX',
  },
  {
    label: 'Omar Haddad',
    role: 'Branch Manager',
    email: 'omar.haddad@company.example',
    password: DEV_DEMO_PASSWORD,
    totpSecret: 'OMARHADDADDEV2FAOMARHADDADDEV2FA',
    recoveryCode: 'B8NC-1WFP',
  },
  {
    label: 'Leena George',
    role: 'Finance',
    email: 'leena.george@company.example',
    password: DEV_DEMO_PASSWORD,
    totpSecret: 'LEENAGEORGEDEV2FLEENAGEORGEDEV2F',
    recoveryCode: 'K7VL-3ZAX',
  },
  {
    label: 'Amina Al Mansoori',
    role: 'First-time 2FA',
    email: 'amina.almansoori@company.example',
    password: DEV_DEMO_PASSWORD,
  },
  {
    label: 'Ravi Menon',
    role: 'Handheld only',
    email: 'ravi.menon@company.example',
    password: DEV_DEMO_PASSWORD,
  },
];

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(str: string): Uint8Array<ArrayBuffer> {
  const clean = str.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const buf = new ArrayBuffer(out.length);
  new Uint8Array(buf).set(out);
  return new Uint8Array(buf);
}

async function computeWebTotp(secretBase32: string): Promise<string> {
  const keyBytes = decodeBase32(secretBase32);
  const cryptoKey = await window.crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const counter = Math.floor(Date.now() / 1000 / 30);
  const counterBuf = new ArrayBuffer(8);
  const view = new DataView(counterBuf);
  view.setUint32(0, Math.floor(counter / 0x100000000), false);
  view.setUint32(4, counter >>> 0, false);

  const sig = new Uint8Array(await window.crypto.subtle.sign('HMAC', cryptoKey, counterBuf));
  const offset = sig[sig.length - 1] & 0x0f;
  const bin =
    ((sig[offset] & 0x7f) << 24) |
    ((sig[offset + 1] & 0xff) << 16) |
    ((sig[offset + 2] & 0xff) << 8) |
    (sig[offset + 3] & 0xff);
  return String(bin % 1_000_000).padStart(6, '0');
}

function shortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length > 1 && /^(dr|mr|ms|mrs|eng|prof)\.?$/i.test(parts[0])) {
    return `${parts[0]} ${parts[1]}`;
  }
  return parts[0] || fullName;
}

export interface DevDemoOrgSummary {
  code: string;
  name: string;
  roles?: Array<{ roleName: string; email: string; loginId: string; fullName: string }>;
}

interface DevDemoUsersBarProps {
  step: 'login' | '2fa' | 'forgot';
  activeEmail: string;
  selectedOrg?: DevDemoOrgSummary | null;
  onFillCredentials: (email: string, password: string) => void;
  onFillTotp: (code: string) => void;
  onFillRecovery: (code: string) => void;
}

/**
 * Strictly development-only demo user autofill helper (tree-shaken in production builds).
 * Never bypasses auth — only populates form inputs so sign-in still flows through real API + 2FA.
 */
export function DevDemoUsersBar({
  step,
  activeEmail,
  selectedOrg,
  onFillCredentials,
  onFillTotp,
  onFillRecovery,
}: DevDemoUsersBarProps) {
  const [filledLabel, setFilledLabel] = useState<string | null>(null);

  useEffect(() => {
    setFilledLabel(null);
  }, [selectedOrg?.code]);

  if (!(import.meta.env.DEV || import.meta.env.VITE_SHOW_DEMO_LOGINS === 'true') || step === 'forgot') {
    return null;
  }

  let accounts: DemoAccount[];
  if (selectedOrg && selectedOrg.code !== 'ACME-UAE' && selectedOrg.roles?.length) {
    accounts = selectedOrg.roles.map((r) => ({
      label: r.fullName,
      role: r.roleName,
      email: r.email,
      password: DEV_DEMO_PASSWORD,
    }));
  } else {
    const existingEmails = new Set(DEMO_ACCOUNTS.map((a) => a.email.toLowerCase()));
    const extraRoles: DemoAccount[] = (selectedOrg?.roles ?? [])
      .filter((r) => !existingEmails.has(r.email.toLowerCase()))
      .map((r) => ({
        label: r.fullName,
        role: r.roleName,
        email: r.email,
        password: DEV_DEMO_PASSWORD,
      }));
    accounts = [...DEMO_ACCOUNTS, ...extraRoles];
  }

  const matchedAccount =
    accounts.find((a) => a.email.toLowerCase() === activeEmail.trim().toLowerCase()) ??
    accounts[0] ??
    DEMO_ACCOUNTS[0];

  if (step === '2fa') {
    if (!matchedAccount.totpSecret) return null;
    return (
      <div
        aria-label="Development demo verification helper"
        style={{
          padding: '10px 14px',
          borderRadius: 'var(--r-lg)',
          border: '1px dashed var(--c-border-input)',
          background: 'var(--c-card)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-text-muted)' }}>
          Dev · {matchedAccount.label}
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            onClick={async () => {
              const code = await computeWebTotp(matchedAccount.totpSecret!);
              onFillTotp(code);
              setFilledLabel('Live 6-digit code filled');
            }}
            style={{
              height: 28,
              padding: '0 10px',
              border: '1px solid var(--c-border-input)',
              borderRadius: 'var(--r-sm)',
              background: 'var(--c-primary-tint)',
              color: 'var(--c-primary-hover)',
              font: '600 12px var(--font-body)',
              cursor: 'pointer',
            }}
          >
            Auto-fill 6-digit code
          </button>
          {matchedAccount.recoveryCode && (
            <button
              type="button"
              onClick={() => {
                onFillRecovery(matchedAccount.recoveryCode!);
                setFilledLabel('Recovery code filled');
              }}
              style={{
                height: 28,
                padding: '0 10px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-sm)',
                background: 'var(--c-subtle)',
                color: 'var(--c-text-2)',
                font: '600 12px var(--font-body)',
                cursor: 'pointer',
              }}
            >
              Recovery code
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      aria-label="Development demo user autofill"
      style={{
        padding: '10px 14px',
        borderRadius: 'var(--r-lg)',
        border: '1px dashed var(--c-border-input)',
        background: 'var(--c-card)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--c-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
          {selectedOrg ? `Dev · ${selectedOrg.name} autofill` : 'Dev · Demo user autofill'}
        </span>
        <span style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>
          {filledLabel ?? 'Click to fill credentials'}
        </span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {accounts.map((acc) => (
          <button
            key={acc.email}
            type="button"
            onClick={() => {
              onFillCredentials(acc.email, acc.password);
              setFilledLabel(`Filled ${acc.label} (${acc.role})`);
            }}
            style={{
              height: 28,
              padding: '0 9px',
              border: '1px solid var(--c-border-input)',
              borderRadius: 'var(--r-sm)',
              background:
                activeEmail.trim().toLowerCase() === acc.email.toLowerCase()
                  ? 'var(--c-primary-tint)'
                  : 'var(--c-surface)',
              color:
                activeEmail.trim().toLowerCase() === acc.email.toLowerCase()
                  ? 'var(--c-primary-hover)'
                  : 'var(--c-text-2)',
              font: '600 11px var(--font-body)',
              cursor: 'pointer',
            }}
          >
            {shortName(acc.label)} · {acc.role}
          </button>
        ))}
      </div>
    </div>
  );
}
