import { test, expect } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

test('Audit result review shows live counts, tabs, decisions and session facts', async ({ page }) => {
  await page.goto('/audits/review');
  await waitForFonts(page);
  const table = page.getByRole('region', { name: 'Audits waiting for approval' });
  await expect(table.getByRole('button', { name: /^AUD-/ }).first()).toBeVisible({ timeout: 15_000 });
  await table.getByRole('button', { name: /^AUD-/ }).first().click();

  await expect(page).toHaveURL(/\/audits\/sessions\/[0-9a-f-]{36}/);
  await expect(page.getByTestId('result-tiles')).toContainText('Expected');
  await expect(page.getByRole('heading', { name: 'Review and approve' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Session' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /^Missing \d+/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: /^Found [\d,]+/ })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  await page.getByRole('tab', { name: /^Found [\d,]+/ }).click();
  await expect(page.locator('table tbody tr').first()).toBeVisible();
  await assertNoSeriousA11yViolations(page);

  // Export result downloads a CSV
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export result' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^AUD-.*-result\.csv$/);

  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export PDF' }).click()]);
  expect(pdf.suggestedFilename()).toMatch(/^AUD-.*-result\.pdf$/);
});
