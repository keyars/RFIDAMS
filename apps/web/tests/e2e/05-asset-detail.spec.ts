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

    // Overview tab shows live Asset Timeline immediately (Added, Tagged, Verified/Audited)
    await expect(page.getByRole('heading', { name: /Asset Timeline/i })).toBeVisible();

    // Financial tab (visible for Company Admin with asset.view_financial)
    await page.getByRole('tab', { name: 'Financial' }).click();
    await expect(page.getByRole('heading', { name: /Financial Valuation/i })).toBeVisible();

    // RFID Tag tab (read-only handheld-only policy)
    await page.getByRole('tab', { name: /RFID Tag/i }).click();
    await expect(page.getByText(/exclusively on enrolled Chainway handhelds/i)).toBeVisible();

    // Timeline tab shows full lifecycle badges (Added, Tagged, Verified/Audited Found)
    await page.getByRole('tab', { name: /Timeline/i }).click();
    await expect(page.getByRole('heading', { name: /Activity & History/i })).toBeVisible();
    await expect(page.getByText('Added', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Tagged', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Verified · Found|Audited · Found/).first()).toBeVisible();

    // Verify a Missing asset shows "Audited · Missing" and "Added" in its Timeline
    await page.goto('/assets?view=missing');
    await waitForFonts(page);
    await page.locator('tbody tr a').first().click();
    await expect(page.getByRole('heading', { name: /Asset Timeline/i })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('tab', { name: /Timeline/i }).click();
    await expect(page.getByText('Audited · Missing', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Added', { exact: true }).first()).toBeVisible();
  });
});
