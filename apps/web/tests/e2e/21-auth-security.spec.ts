import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';

// Always run security suite strictly unauthenticated
test.use({ storageState: { cookies: [], origins: [] } });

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

const PROTECTED_ROUTES = [
  '/',
  '/assets',
  '/assets/new',
  '/assets/import',
  '/locations',
  '/masters',
  '/tags/print',
  '/tags/templates',
  '/audits/today',
  '/missing/workbench',
  '/operations/transfers',
  '/reports',
  '/devices/handhelds',
  '/users',
  '/roles',
  '/settings/company',
  '/activity',
  '/dev/components',
];

test.describe('21 · Authentication & Route Protection Security', () => {
  test('blocks every protected page when logged out and redirects to /login', async ({ page }) => {
    for (const route of PROTECTED_ROUTES) {
      await page.goto(route);
      await expect(page).toHaveURL(/\/login(\?|$)/);
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    }
  });

  test('rejects bad credentials & handheld-only account, then completes real login + 2FA + reload + sign out', async ({
    page,
  }) => {
    // 1. Deep-link while logged out -> redirects to /login?next=%2Fassets
    await page.goto('/assets');
    await expect(page).toHaveURL(/\/login\?next=%2Fassets/);

    // 2. Handheld-only user (Ravi Menon) is rejected on web admin
    await page.getByLabel('Work email').fill('ravi.menon@company.example');
    await page.getByLabel('Password', { exact: true }).fill('Admin@RFID2026!');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('alert')).toContainText('Chainway handheld sign-in only');

    // 3. Wrong password shows real server error
    await page.getByLabel('Work email').fill('sara.thomas@company.example');
    await page.getByLabel('Password', { exact: true }).fill('DefinitelyWrong123!');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('alert')).toContainText('Email or password is incorrect');

    // 4. Correct email + Argon2id password -> advances to 2FA step
    await page.getByLabel('Password', { exact: true }).fill('Admin@RFID2026!');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/login\?step=2fa/);

    // 5. Wrong 2FA code rejected
    await page.getByLabel('Verification code').fill('000000');
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    await expect(page.getByRole('alert')).toContainText('incorrect or expired');

    // 6. Valid RFC 6238 TOTP code signs in and returns to originally requested /assets
    const totp = generateTotp('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');
    await page.getByLabel('Verification code').fill(totp);
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    await expect(page).toHaveURL(/\/assets$/);
    await expect(page.getByRole('button', { name: /Sara Thomas/ })).toBeVisible();

    // 7. Reloading the page keeps session active via HttpOnly cookie + /api/auth/me
    await page.reload();
    await expect(page).toHaveURL(/\/assets$/);
    await expect(page.getByRole('button', { name: /Sara Thomas/ })).toBeVisible();

    // 8. Sign out revokes DB session, redirects to /login, and blocks /assets again
    await page.getByRole('button', { name: /Sara Thomas/ }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);

    await page.goto('/assets');
    await expect(page).toHaveURL(/\/login\?next=%2Fassets/);
  });

  test('dev demo user autofill populates credentials and live TOTP without bypassing real API auth', async ({
    page,
  }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: /Sara · Company Admin/ }).click();
    await expect(page.getByLabel('Work email')).toHaveValue('sara.thomas@company.example');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/login\?step=2fa/);

    await page.getByRole('button', { name: 'Auto-fill 6-digit code' }).click();
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('button', { name: /Sara Thomas/ })).toBeVisible();

    // Verify all 13 main sidebar menu links render for Company Admin
    const sidebar = page.getByRole('navigation', { name: 'Main' });
    for (const label of [
      'Dashboard',
      'Assets',
      'Locations',
      'Masters',
      'Tags & Printing',
      'Audits',
      'Missing',
      'Operations',
      'Reports',
      'Devices',
      'Users & Roles',
      'Settings',
      'Activity log',
    ]) {
      await expect(sidebar.getByRole('link', { name: new RegExp(label) })).toBeVisible();
    }
  });

  test('Remember me creates 365-day session with silent refresh, and expired session auto-redirects to Login', async ({
    page,
    context,
  }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: /Sara · Company Admin/ }).click();
    await page.getByRole('checkbox', { name: /Remember me/i }).check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/login\?step=2fa/);

    await page.getByRole('button', { name: 'Auto-fill 6-digit code' }).click();
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    await expect(page).toHaveURL(/\/$/);
    const dashboardTotal = async (branch: string) => (await (await page.request.get(`/api/dashboard?branch=${branch}`)).json()).kpis[0].value as string;
    const allTotal = await dashboardTotal('all');
    const dubaiTotal = await dashboardTotal('DXB');
    await expect(page.getByText(allTotal, { exact: true })).toBeVisible({ timeout: 10_000 });

    // 1. Verify persistent Remember Me refresh cookie expires > 300 days from now
    const cookies = await context.cookies();
    const refreshCookie = cookies.find((c) => c.name === 'rfid_refresh');
    expect(refreshCookie).toBeTruthy();
    const nowSec = Math.floor(Date.now() / 1000);
    expect(refreshCookie!.expires - nowSec).toBeGreaterThan(300 * 24 * 60 * 60);

    // 2. Expire ONLY the short-lived access cookie -> Dashboard silently refreshes via rfid_refresh
    await context.clearCookies({ name: 'rfid_access' });
    await page.getByRole('button', { name: /All branches/ }).click();
    await page.getByRole('menuitem', { name: /Dubai HQ/ }).click();
    await expect(page.getByText(dubaiTotal, { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/$/);

    // 3. Expire the ENTIRE session (both cookies cleared) -> auto-logout & redirect to /login?reason=session-expired
    //    NEVER stays on Dashboard showing "Authentication required"
    await context.clearCookies();
    await page.getByRole('button', { name: /Dubai HQ/ }).click();
    await page.getByRole('menuitem', { name: /All branches/ }).click();
    await expect(page).toHaveURL(/\/login\?reason=session-expired/);
    await expect(page.getByRole('status')).toContainText('Your session has timed out');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });
});
