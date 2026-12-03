import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test.describe('03 · Dashboard & Customize widgets', () => {
  test('matches default dashboard and customize widgets drawer', async ({
    page,
  }, testInfo) => {
    await page.goto('/');
    await waitForFonts(page);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '03-dashboard.png');
    }

    // Open customize drawer
    await page.getByRole('button', { name: 'Customize widgets' }).click();
    await expect(page).toHaveURL(/customize=1/);
    const drawer = page.getByRole('dialog', { name: 'Customize widgets' });
    await expect(drawer).toBeVisible();
    await assertNoSeriousA11yViolations(page);

    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '04-dashboard-customize.png');
    }

    // Toggle a widget and save
    const toggle = drawer.getByRole('switch', { name: 'Show Due soon' });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await drawer.getByRole('button', { name: 'Reset to default' }).click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await drawer.getByRole('button', { name: 'Save layout' }).click();
    await expect(drawer).toBeHidden();
  });
});
