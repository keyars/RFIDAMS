import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  waitForFonts,
} from './helpers/screenshot';

test.describe('04 · Live PostgreSQL Asset Register & Export', () => {
  test('loads live DB assets, searches, filters, exports CSV & PDF, and passes axe-core', async ({
    page,
  }) => {
    await page.goto('/assets');
    await waitForFonts(page);

    // 1. Live PostgreSQL register counts & rows loaded
    await expect(page.getByRole('tab', { name: /All assets/i })).toContainText(/105,0\d\d/, { timeout: 10_000 });
    await expect(page.getByRole('tab', { name: /Deleted/i })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    // 1b. Clicking a bottom row aligns the right-side preview card adjacent to that row
    const previewCard = page.getByTestId('asset-adjacent-preview');
    await expect(previewCard).toBeVisible();
    const rows = page.locator('tbody tr');
    await expect(rows.nth(19)).toBeVisible();
    await rows.nth(19).click();
    await page.waitForTimeout(250);
    const [rowTop, previewTop, previewTranslateY] = await Promise.all([
      rows.nth(19).evaluate((el) => Math.round(el.getBoundingClientRect().top)),
      previewCard.evaluate((el) => Math.round(el.getBoundingClientRect().top)),
      previewCard.evaluate((el) => {
        const m = getComputedStyle(el).transform;
        const match = m.match(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,[^,]+,\s*([^)]+)\)/);
        return match ? Math.round(Number(match[1])) : 0;
      }),
    ]);
    // Preview card translated down to sit right beside row #20 (within clamped bottom margin)
    expect(previewTranslateY).toBeGreaterThan(500);
    expect(Math.abs(previewTop - rowTop)).toBeLessThan(260);

    // 2. Search live PostgreSQL by asset code
    await page.getByRole('searchbox', { name: 'Search assets' }).fill('AST-000412');
    await expect(page.getByRole('link', { name: 'AST-000412' })).toBeVisible({ timeout: 10_000 });

    // 3. Export CSV from Export modal -> real downloadable CSV file
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const expDialog = page.getByRole('dialog', { name: 'Export Asset Register' });
    await expect(expDialog).toBeVisible();
    await assertNoSeriousA11yViolations(page);

    const [csvDl] = await Promise.all([
      page.waitForEvent('download'),
      expDialog.getByRole('button', { name: 'Download CSV' }).click(),
    ]);
    expect(csvDl.suggestedFilename()).toMatch(/^rfidams-assets-all-\d{4}-\d{2}-\d{2}\.csv$/);
    const csvPath = await csvDl.path();
    const csvContent = await readFile(csvPath!, 'utf8');
    expect(csvContent).toContain('AST-000412');

    // 4. Export PDF from Export modal -> real binary %PDF-
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const expDialog2 = page.getByRole('dialog', { name: 'Export Asset Register' });
    await expDialog2.getByRole('radio', { name: /Formatted Register PDF/i }).check();
    const [pdfDl] = await Promise.all([
      page.waitForEvent('download'),
      expDialog2.getByRole('button', { name: 'Download PDF' }).click(),
    ]);
    expect(pdfDl.suggestedFilename()).toMatch(/^rfidams-assets-all-\d{4}-\d{2}-\d{2}\.pdf$/);
    const pdfPath = await pdfDl.path();
    const pdfBytes = await readFile(pdfPath!);
    expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });
});
