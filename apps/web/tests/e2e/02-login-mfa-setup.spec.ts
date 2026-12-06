import { request as pwRequest, expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';
import { resetAmina, secretOf, totpCode } from './helpers/totp';

const PASSWORD = process.env.DEV_SEED_PASSWORD || 'Admin@RFID2026!';
const AMINA = 'amina.almansoori@company.example';

// The real first-time set-up, signed out, with the demo account kept for it
test.use({ storageState: { cookies: [], origins: [] } });

test.describe.serial('02 · First-time two-step setup', () => {
  const adminState = 'playwright/.auth/admin.json';

  test.beforeAll(async ({ baseURL }) => {
    const admin = await pwRequest.newContext({ baseURL, storageState: adminState });
    await resetAmina(admin);
    await admin.dispose();
  });
  test.afterAll(async ({ baseURL }) => {
    const admin = await pwRequest.newContext({ baseURL, storageState: adminState });
    await resetAmina(admin);
    await admin.dispose();
  });

  test('a real QR and key, then the recovery codes, then in', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Work email').fill(AMINA);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/login\/setup-2fa/);
    await waitForFonts(page);

    // The QR holds the real link; nothing on the page is a sample
    const qr = page.getByTestId('setup-qr');
    await expect(qr).toBeVisible();
    const link = (await qr.getAttribute('data-otpauth'))!;
    expect(link).toMatch(/^otpauth:\/\/totp\//);
    expect(decodeURIComponent(link)).toContain(AMINA);
    const secret = secretOf(link);
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    await expect(page.getByText('JBSW Y3DP EHPK 3PXP')).toHaveCount(0);

    // The written key matches the QR
    await page.getByRole('button', { name: 'Show' }).click();
    await expect(page.getByTestId('setup-key')).toHaveText(secret.match(/.{1,4}/g)!.join(' '));
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    // A wrong code is refused with the clock hint after the second try
    await page.getByLabel('Six-digit code').fill('000000');
    await expect(page.getByRole('alert')).toContainText('did not match');
    await expect(page).toHaveURL(/setup-2fa/);

    // The right code (typed as a phone would show it) turns it on and moves to the recovery codes
    await page.getByLabel('Six-digit code').fill(totpCode(secret));
    await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
    await expect(page.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
    await assertNoSeriousA11yViolations(page);

    const finish = page.getByRole('button', { name: 'Finish and open the dashboard' });
    await expect(finish).toBeDisabled();
    await page.getByLabel("I've saved these codes somewhere safe").check();
    await finish.click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('button', { name: /Amina/ })).toBeVisible();
  });

  test('setup without signing in first does not show a made-up screen', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    await page.goto('/login/setup-2fa');
    await expect(page.getByRole('heading', { name: 'Sign in first' })).toBeVisible();
    await expect(page.getByTestId('setup-qr')).toHaveCount(0);
    await ctx.close();
  });
});
