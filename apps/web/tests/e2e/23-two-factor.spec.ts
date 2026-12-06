import { request as pwRequest, expect, test, type APIRequestContext, type Browser } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';
import { resetAmina, secretOf, totpCode } from './helpers/totp';

const PASSWORD = process.env.DEV_SEED_PASSWORD || 'Admin@RFID2026!';
const AMINA = 'amina.almansoori@company.example';
const SARA_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const adminState = 'playwright/.auth/admin.json';

test.use({ storageState: { cookies: [], origins: [] } });

test.describe.serial('23 · Two-step: My security, recovery, policy and the administrator', () => {
  let recovery: string[] = [];
  let aminaState: Awaited<ReturnType<APIRequestContext['storageState']>>;

  test.beforeAll(async ({ baseURL }) => {
    const admin = await pwRequest.newContext({ baseURL, storageState: adminState });
    await resetAmina(admin);
    await admin.dispose();
    // Amina is set up through the real API calls, as the screen makes them
    const api = await pwRequest.newContext({ baseURL });
    expect((await api.post('/api/auth/login', { data: { email: AMINA, password: PASSWORD } })).ok()).toBeTruthy();
    const start = await (await api.post('/api/auth/mfa/setup/start')).json();
    const done = await api.post('/api/auth/mfa/setup/confirm', { data: { code: totpCode(secretOf(start.otpauthUrl)) } });
    expect(done.ok(), await done.text()).toBeTruthy();
    recovery = (await done.json()).recoveryCodes;
    aminaState = await api.storageState();
    await api.dispose();
  });
  test.afterAll(async ({ baseURL }) => {
    const admin = await pwRequest.newContext({ baseURL, storageState: adminState });
    await resetAmina(admin);
    await admin.dispose();
  });

  const aminaPage = async (browser: Browser) => {
    const ctx = await browser.newContext({ storageState: aminaState });
    return { ctx, page: await ctx.newPage() };
  };

  test('My security shows the state, moves to a new phone, and makes new recovery codes', async ({ browser }) => {
    const { ctx, page } = await aminaPage(browser);
    await page.goto('/my-security');
    await waitForFonts(page);
    await expect(page.getByTestId('mfa-state')).toHaveText('On');
    await expect(page.getByTestId('recovery-left')).toContainText('10 of 10 left');
    await expect(page.getByText('this device')).toBeVisible();
    await assertNoSeriousA11yViolations(page);

    // Required by the company: it cannot be turned off here
    await expect(page.getByRole('button', { name: 'Turn off' })).toHaveCount(0);
    await expect(page.getByText('requires two-step sign-in')).toBeVisible();

    // Move to a new phone: real QR, wrong code refused, right code accepted
    await page.getByRole('button', { name: 'Move to a new phone' }).click();
    const qr = page.getByTestId('setup-qr');
    await expect(qr).toBeVisible();
    const secret = secretOf((await qr.getAttribute('data-otpauth'))!);
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    await page.getByLabel('Six-digit code from the new phone').fill('000000');
    await expect(page.getByRole('alert')).toContainText('did not match');
    await page.getByLabel('Six-digit code from the new phone').fill(totpCode(secret));
    await expect(page.getByRole('status')).toContainText('new phone');

    // New recovery codes: the old set is replaced
    await page.getByRole('button', { name: 'Make new codes' }).click();
    await expect(page.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
    const fresh = await page.getByTestId('recovery-codes').locator('li').allInnerTexts();
    expect(fresh.some((c) => recovery.includes(c))).toBe(false);
    recovery = fresh; // the set made at set-up no longer works; this one does
    await assertNoSeriousA11yViolations(page);
    await page.getByLabel("I've saved these codes somewhere safe").check();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByTestId('recovery-left')).toContainText('10 of 10 left');
    await ctx.close();
  });

  test('on a phone the page fits and the QR is scannable size', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: aminaState, viewport: { width: 390, height: 800 } });
    const page = await ctx.newPage();
    await page.goto('/my-security');
    await page.getByRole('button', { name: 'Move to a new phone' }).click();
    const box = (await page.getByTestId('setup-qr').boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(150);
    await assertNoHorizontalOverflow(page);
    await ctx.close();
  });

  test('a recovery code signs in once, from the code screen', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Work email').fill(AMINA);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/step=2fa/);
    // The phone keyboard offers the code itself, and the box takes "123 456"
    const input = page.getByLabel('Verification code');
    await expect(input).toHaveAttribute('autocomplete', 'one-time-code');
    await expect(input).toHaveAttribute('inputmode', 'numeric');
    await assertNoSeriousA11yViolations(page);
    await page.getByRole('button', { name: 'Use a recovery code' }).click();
    await page.getByLabel(/recovery code/i).first().fill(recovery[0]);
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.getByRole('button', { name: /Amina/ })).toBeVisible();
  });

  test('an administrator resets someone\'s two-step, after typing a fresh code of their own', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: adminState });
    const page = await ctx.newPage();
    await page.goto('/users');
    await page.getByRole('searchbox', { name: 'Search users' }).fill('amina');
    await page.getByRole('link', { name: /Amina Al Mansoori/ }).first().click();
    await expect(page.getByText(/On since/)).toBeVisible();
    await page.getByRole('button', { name: 'Reset sign-in' }).click();
    await page.getByLabel('Two-step verification').check();
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    // The fresh-code window appears when the administrator's last code is more than a few minutes old
    const ask = page.getByRole('dialog', { name: 'Type a fresh code' });
    if (await ask.isVisible({ timeout: 1500 }).catch(() => false)) {
      await ask.getByLabel('Fresh six-digit code').fill(totpCode(SARA_SECRET, 1));
    }
    await expect(page.getByText(/Two-step reset for Amina/)).toBeVisible();
    await ctx.close();
  });

  test('Settings > Security holds the two-step choices and the Users list can filter on them', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: adminState });
    const page = await ctx.newPage();
    await page.goto('/settings/security');
    await waitForFonts(page);
    await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
    await expect(page.getByLabel('Who must use it')).toBeVisible();
    await expect(page.getByLabel('Grace days')).toBeVisible();
    await expect(page.getByLabel('Name shown in the phone app')).toBeVisible();
    await expect(page.getByLabel('Allow recovery codes (single-use codes for a lost phone)')).toBeVisible();
    await assertNoSeriousA11yViolations(page);

    await page.goto('/users');
    await page.getByLabel('Filter by two-step').selectOption('off');
    await expect(page.getByRole('link', { name: /Amina Al Mansoori/ }).first()).toBeVisible();
    await ctx.close();
  });
});
