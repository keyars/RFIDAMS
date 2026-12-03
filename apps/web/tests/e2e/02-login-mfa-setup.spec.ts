import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

// Run first-time 2FA setup tests strictly unauthenticated
test.use({ storageState: { cookies: [], origins: [] } });

test.describe('02 · First-time two-step setup', () => {
  test('matches QR setup and recovery codes screens', async ({
    page,
  }, testInfo) => {
    await page.goto('/login/setup-2fa');
    await waitForFonts(page);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '02-login-mfa-setup.png');
    }

    // Toggle manual key reveal
    await page.getByRole('button', { name: 'Show' }).click();
    await expect(page.getByText('JBSW Y3DP EHPK 3PXP')).toBeVisible();

    // Advance to recovery codes
    await page.getByRole('button', { name: 'Verify and continue' }).click();
    await expect(page).toHaveURL(/step=recovery/);
    await assertNoSeriousA11yViolations(page);

    const finishBtn = page.getByRole('button', {
      name: 'Finish and open the dashboard',
    });
    await expect(finishBtn).toBeDisabled();

    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '02-login-mfa-setup--recovery-codes.png');
    }

    // Tick checkbox to enable dashboard link
    await page
      .getByLabel("I've saved these codes somewhere safe")
      .check();
    await expect(
      page.getByRole('link', { name: 'Finish and open the dashboard' }),
    ).toBeVisible();
  });
});
