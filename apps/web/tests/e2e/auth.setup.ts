import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test as setup } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const authFile = path.resolve(__dirname, '../../playwright/.auth/admin.json');

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function generateTotp(secretBase32: string): string {
  const clean = secretBase32.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const key = Buffer.from(bytes);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter), 0);
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(bin % 1_000_000).padStart(6, '0');
}

setup('authenticate as Company Admin (Sara Thomas) via real API + 2FA', async ({ request }) => {
  fs.mkdirSync(path.dirname(authFile), { recursive: true });

  const loginRes = await request.post('/api/auth/login', {
    data: {
      email: 'sara.thomas@company.example',
      password: process.env.DEV_SEED_PASSWORD || 'Admin@RFID2026!',
    },
  });
  expect(loginRes.ok()).toBeTruthy();

  const totp = generateTotp('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');
  const mfaRes = await request.post('/api/auth/mfa/verify', {
    data: { code: totp },
  });
  expect(mfaRes.ok()).toBeTruthy();

  const meRes = await request.get('/api/auth/me');
  expect(meRes.ok()).toBeTruthy();

  await request.storageState({ path: authFile });
});
