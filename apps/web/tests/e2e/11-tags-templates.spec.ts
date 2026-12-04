import { test, expect } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

test('ZPL templates load live versions, open the New template window, and reject forbidden commands', async ({ page }) => {
  await page.goto('/tags/templates');
  await waitForFonts(page);

  await expect(page).toHaveURL(/\/tags\/templates\/[0-9a-f-]{36}/);
  await expect(page.getByRole('navigation', { name: 'Templates by tag type' })).toContainText('On-metal 50 × 20 mm');
  await expect(page.getByText('5 of 5 passed')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('region', { name: 'Versions' })).toContainText(/v\d+ · current/);
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  // New template window
  await page.getByRole('button', { name: '+ New template' }).click();
  await expect(page.getByRole('dialog', { name: 'New ZPL template' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Forbidden ZPL command (^JU) is flagged live and rejected on save (server re-checks too)
  await page.getByRole('button', { name: 'Edit ZPL source' }).click();
  const textarea = page.getByLabel('ZPL template source');
  await textarea.fill('^XA\n^JUS\n^FO30,30^A0N,28,28^FH_^FD{{asset_name}}^FS\n^XZ');
  await expect(page.getByText('4 of 5 passed')).toBeVisible();
  await page.getByRole('button', { name: /^Save as v\d+$/ }).click();
  await expect(page.getByRole('alert')).toContainText('^JU');

  // Discard restores the saved version
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByText('5 of 5 passed')).toBeVisible();
});
