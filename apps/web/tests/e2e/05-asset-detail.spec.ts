import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  waitForFonts,
} from './helpers/screenshot';

test.describe('05 · Live PostgreSQL Asset Detail', () => {
  test('renders live DB asset detail across Overview, Financial, RFID Tag, and Timeline tabs', async ({
    page,
  }) => {
    await page.goto('/assets/AST-000412');
    await waitForFonts(page);

    await expect(page.getByRole('heading', { name: /AST-000412/ })).toBeVisible({ timeout: 10_000 });
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    // Financial tab (visible for Company Admin with asset.view_financial)
    await page.getByRole('tab', { name: 'Financial' }).click();
    await expect(page.getByRole('heading', { name: /Financial Valuation/i })).toBeVisible();

    // RFID Tag tab (read-only handheld-only policy)
    await page.getByRole('tab', { name: /RFID Tag/i }).click();
    await expect(page.getByText(/exclusively on enrolled Chainway handhelds/i)).toBeVisible();

    // Timeline tab
    await page.getByRole('tab', { name: /Timeline/i }).click();
    await expect(page.getByRole('heading', { name: /Activity & History/i })).toBeVisible();
  });
});
