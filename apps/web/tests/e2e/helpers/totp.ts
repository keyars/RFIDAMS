import crypto from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { expect } from '@playwright/test';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** The 6-digit code an authenticator app shows for this key, `stepsAhead` 30-second steps from now */
export function totpCode(secretBase32: string, stepsAhead = 0): string {
  const clean = secretBase32.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | BASE32.indexOf(ch);
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30) + stepsAhead), 0);
  const h = crypto.createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const o = h[h.length - 1] & 0x0f;
  const bin = ((h[o] & 0x7f) << 24) | ((h[o + 1] & 0xff) << 16) | ((h[o + 2] & 0xff) << 8) | (h[o + 3] & 0xff);
  return String(bin % 1_000_000).padStart(6, '0');
}

/** The key inside a setup link (otpauth://totp/...?secret=...) */
export const secretOf = (otpauthUrl: string): string => new URL(otpauthUrl).searchParams.get('secret') ?? '';

/**
 * Puts Amina Al Mansoori (the demo account kept for first-time set-up) back to "no two-step", using the administrator's own session.
 * The administrator types a fresh code first, as the real screen would.
 */
export async function resetAmina(admin: APIRequestContext) {
  const code = totpCode('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');
  const step = await admin.post('/api/auth/mfa/step-up', { data: { code } });
  expect(step.ok(), await step.text()).toBeTruthy();
  const list = await (await admin.get('/api/users?q=amina')).json();
  const amina = (list.rows ?? [])[0];
  expect(amina, 'Amina is in the demo data').toBeTruthy();
  if (amina.twoStep) {
    const r = await admin.post(`/api/users/${amina.id}/reset-mfa`, { data: {} });
    expect(r.ok(), await r.text()).toBeTruthy();
  }
  return amina.id as string;
}
