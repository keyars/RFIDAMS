import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test.describe('06 · Add / edit asset', () => {
  test('matches add asset form design and validation', async ({
    page,
  }, testInfo) => {
    await page.goto('/assets/new');
    await waitForFonts(page);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '07-asset-form.png');
    }

    // Inline error clears when numeric RAM entered
    await expect(page.getByText('Enter a number, e.g. 16')).toBeVisible();
    await page.getByLabel(/RAM \(GB\)/).fill('32');
    await expect(page.getByText('Enter a number, e.g. 16')).toBeHidden();
  });
});
