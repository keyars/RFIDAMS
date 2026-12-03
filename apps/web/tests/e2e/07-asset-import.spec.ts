import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test.describe('07 · Import assets', () => {
  test('matches dry-run import wizard and enqueues background import', async ({
    page,
  }, testInfo) => {
    await page.goto('/assets/import');
    await waitForFonts(page);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '08-asset-import.png');
    }

    await expect(page.getByText('=HYPERLINK("http…")')).toBeVisible();
    await page.getByRole('button', { name: 'Import 12,289 assets' }).click();
    await expect(
      page.getByRole('button', { name: /Import queued in background/i }),
    ).toBeDisabled();
  });
});
