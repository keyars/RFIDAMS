import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

// Run login screen tests strictly unauthenticated
test.use({ storageState: { cookies: [], origins: [] } });

test.describe('01 · Login page', () => {
  test('matches default sign in, two-step code, forgot password and error state', async ({
    page,
  }, testInfo) => {
    await page.goto('/login');
    await waitForFonts(page);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    // Remember me option is visible and toggleable on Login screen
    const rememberBox = page.getByRole('checkbox', { name: /Remember me/i });
    await expect(rememberBox).toBeVisible();
    await expect(rememberBox).not.toBeChecked();
    await rememberBox.check();
    await expect(rememberBox).toBeChecked();
    await rememberBox.uncheck();

    // Preview error state
    await page.getByRole('button', { name: 'Preview error state' }).click();
    await expect(page.getByRole('alert')).toContainText(
      'Email or password is incorrect',
    );
    await page.getByRole('button', { name: 'Preview error state' }).click();

    // Two-step verification view (via real password authentication)
    await page.getByLabel('Work email').fill('sara.thomas@company.example');
    await page.getByLabel('Password', { exact: true }).fill('Admin@RFID2026!');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/step=2fa/);
    await assertNoSeriousA11yViolations(page);
    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '01-login--two-step-code.png');
    }

    // Forgot password view
    await page.getByRole('button', { name: '← Back' }).click();
    await page.getByRole('button', { name: 'Forgot password?' }).click();
    await expect(page).toHaveURL(/step=forgot/);
    await assertNoSeriousA11yViolations(page);
    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '01-login--forgot-password.png');
    }

    // Send reset request shows neutral message
    await page.getByLabel('Work email').fill('sara.thomas@company.example');
    await page.getByRole('button', { name: 'Send reset request' }).click();
    await expect(page.getByRole('status')).toContainText(
      'If the email belongs to an account',
    );
  });
});
