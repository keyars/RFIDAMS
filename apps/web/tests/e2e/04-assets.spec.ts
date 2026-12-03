import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test.describe('04 · Asset register', () => {
  test('matches default register, saved views, bulk bar, and side panel tabs', async ({
    page,
  }, testInfo) => {
    await page.goto('/assets');
    await waitForFonts(page);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '05-assets.png');
    }

    // Side panel mini-tabs
    const panel = page.getByRole('complementary', { name: 'Asset details' });
    await panel.getByRole('tab', { name: 'Tags' }).click();
    await expect(page).toHaveURL(/panel=tags/);
    await expect(panel).toContainText('Tags are bound and replaced on the handheld only');

    await panel.getByRole('tab', { name: 'Timeline' }).click();
    await expect(page).toHaveURL(/panel=timeline/);

    await panel.getByRole('tab', { name: 'Documents' }).click();
    await expect(page).toHaveURL(/panel=documents/);

    // Saved views tabs
    await page.getByRole('tab', { name: /Missing/ }).click();
    await expect(page).toHaveURL(/view=missing/);
    await expect(page.getByText('AST-000421')).toBeVisible();

    await page.getByRole('tab', { name: /Untagged/ }).click();
    await expect(page).toHaveURL(/view=untagged/);

    await page.getByRole('tab', { name: /Checked out/ }).click();
    await expect(page).toHaveURL(/view=checked-out/);
  });
});
