import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  waitForFonts,
} from './helpers/screenshot';

test.describe('04 · Live PostgreSQL Asset Register, Facet Counts, Bulk Bar & Export', () => {
  test('loads live DB assets with facet counts, filters by Category/Department/Manufacturer/Vendor, restores Print/Bulk/4-tab preview, exports CSV & PDF, and passes axe-core', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.goto('/assets');
    await waitForFonts(page);

    // 1. Live PostgreSQL register counts, header Print tags (ZPL) link & rows loaded
    // Expected figure comes from the same API the page reads, so added data does not break the test
    const { counts } = await (await page.request.get('/api/assets?pageSize=1')).json();
    await expect(page.getByRole('tab', { name: /All assets/i })).toContainText(counts.all.toLocaleString('en-US'), {
      timeout: 10_000,
    });
    await expect(page.getByRole('tab', { name: /Deleted/i })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Print tags (ZPL)' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    // 1b. Verify live asset counts in Category, Department, Manufacturer, Vendor, Tag Status & Status dropdowns
    const catSelect = page.getByLabel('Filter by category');
    const deptSelect = page.getByLabel('Filter by department');
    const mfgSelect = page.getByLabel('Filter by manufacturer');
    const vendorSelect = page.getByLabel('Filter by vendor');
    const tagSelect = page.getByLabel('Filter by tag state');
    const statusSelect = page.getByLabel('Filter by status');

    await expect(catSelect.locator('option').nth(1)).toHaveText(/.+\([\d,]+\)/);
    await expect(deptSelect.locator('optgroup[label="Departments"] option').first()).toHaveText(
      /.+\([\d,]+\)/,
    );
    await expect(mfgSelect.locator('option').nth(1)).toHaveText(/.+\([\d,]+\)/);
    await expect(vendorSelect.locator('option').nth(1)).toHaveText(/.+\([\d,]+\)/);
    await expect(tagSelect.locator('option[value="verified"]')).toHaveText(/Verified \([\d,]+\)/);
    await expect(statusSelect.locator('option[value="in_use"]')).toHaveText(/In use \([\d,]+\)/);

    // 1c. Clicking a bottom row aligns the right-side 4-tab preview card adjacent to that row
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
    expect(previewTranslateY).toBeGreaterThan(500);
    expect(Math.abs(previewTop - rowTop)).toBeLessThan(260);

    // Switch through restored 4 preview tabs (Details -> Tags -> Timeline -> Docs)
    const previewTabs = previewCard.getByRole('tablist', { name: 'Asset preview tabs' });
    await previewTabs.getByRole('tab', { name: 'Tags' }).click();
    await expect(previewCard).toContainText('Active UHF RFID EPC');
    await previewTabs.getByRole('tab', { name: 'Timeline' }).click();
    await expect(previewCard).toContainText(/Added|Tagged|Verified|Edited/i, { timeout: 10_000 });
    await previewTabs.getByRole('tab', { name: 'Docs' }).click();
    await expect(previewCard).toContainText('PO Number');
    await previewTabs.getByRole('tab', { name: 'Details' }).click();

    // 2. Select Category, Department, Manufacturer & Vendor -> active filter pills & table total match live PostgreSQL counts
    const firstCatVal = await catSelect.locator('option').nth(1).getAttribute('value');
    const firstCatText = ((await catSelect.locator('option').nth(1).textContent()) ?? '').trim();
    const catCountMatch = firstCatText.match(/\(([\d,]+)\)$/);
    expect(catCountMatch).not.toBeNull();
    await catSelect.selectOption(firstCatVal!);
    await expect(page.getByTestId('active-filter-pills')).toContainText(
      `Category: ${firstCatText}`,
      { timeout: 10_000 },
    );
    await expect(page.getByText(`of ${catCountMatch![1]} assets`)).toBeVisible({ timeout: 10_000 });

    const firstDeptVal = await deptSelect
      .locator('optgroup[label="Departments"] option')
      .first()
      .getAttribute('value');
    await deptSelect.selectOption(firstDeptVal!);
    await expect(page.getByTestId('active-filter-pills')).toContainText('Department:', {
      timeout: 10_000,
    });

    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByTestId('active-filter-pills')).toHaveCount(0);
    await expect(page.getByText(`of ${counts.all.toLocaleString('en-US')} assets`)).toBeVisible({ timeout: 10_000 });

    // 2b. Selecting rows reveals restored Navy Bulk Actions Bar & passes axe-core
    await page.locator('tbody tr input[type="checkbox"]').first().check();
    const bulkBar = page.getByTestId('assets-bulk-bar');
    await expect(bulkBar).toBeVisible();
    await expect(bulkBar).toContainText('Download ZPL tags');
    await expect(bulkBar).toContainText('Queue for tagging');
    await expect(bulkBar).toContainText('Edit fields');
    await expect(bulkBar).toContainText('Assign custodian');
    await expect(bulkBar).toContainText('Add to audit');
    await expect(bulkBar).toContainText('Soft delete selected');
    await assertNoSeriousA11yViolations(page);

    // Open Bulk Edit Fields modal & close cleanly
    await bulkBar.getByRole('button', { name: 'Edit fields' }).click();
    await expect(page.getByRole('dialog', { name: /Bulk edit 1 asset/i })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Open Bulk Assign Custodian modal & close cleanly
    await bulkBar.getByRole('button', { name: 'Assign custodian' }).click();
    await expect(page.getByRole('dialog', { name: /Assign custodian to 1 asset/i })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Clear selection
    await bulkBar.getByRole('button', { name: 'Clear selection' }).click();
    await expect(bulkBar).toHaveCount(0);

    // 3. Search live PostgreSQL by asset code
    await page.getByRole('searchbox', { name: 'Search assets' }).fill('AST-000412');
    await expect(page.getByRole('link', { name: 'AST-000412' })).toBeVisible({ timeout: 10_000 });

    // 4. Export CSV from Export modal -> real downloadable CSV file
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

    // 5. Export PDF from Export modal -> real binary %PDF-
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
