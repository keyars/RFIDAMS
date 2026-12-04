import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

test.describe.serial('10 · Live Tags & Printing (Print tags, batches, batch detail, tag types)', () => {
  test('all four views load live data with zero overflow and zero serious a11y issues', async ({ page }) => {
    await page.goto('/tags/print');
    await waitForFonts(page);
    await expect(page.getByRole('heading', { name: 'Print tags' })).toBeVisible();
    await expect(page.getByText(/Applied labels are confirmed on the handheld, never here/)).toBeVisible();
    await expect(page.getByTestId('printable-count')).not.toContainText('…', { timeout: 15_000 });
    await expect(page.getByRole('button', { name: /On-metal 50 × 20 mm/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Recent print batches' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    await page.getByRole('tab', { name: 'Print batches' }).click();
    await expect(page.getByRole('heading', { name: 'Print batches' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'PB-2041', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Tagging jobs' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    await page.getByRole('button', { name: 'PB-2041', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'PB-2041', exact: true })).toBeVisible();
    await expect(page.getByTestId('batch-tiles')).toContainText('Confirmed on handheld');
    await expect(page.getByRole('heading', { name: 'Labels in print order' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    await page.getByRole('tab', { name: 'Tag types' }).click();
    await expect(page.getByRole('heading', { name: 'Tag types' })).toBeVisible();
    await expect(page.getByRole('article', { name: /Tag type On-metal 50 × 20 mm/ })).toContainText('Assets tagged');
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);
  });

  test('select one asset in Assets → generate a batch → download a real escaped .zpl → void it', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'viewport-1480', 'Mutating flow runs once');

    // Pick a not-tagged asset from the live Assets register API
    await page.goto('/assets?view=untagged');
    await waitForFonts(page);
    const res = await page.request.get('/api/assets?tagState=not_tagged,printed&pageSize=10&sortBy=asset_code&sortDir=desc');
    expect(res.ok()).toBe(true);
    const assetCode: string = (await res.json()).items[0].assetCode;

    await page.goto(`/tags/print?asset=${encodeURIComponent(assetCode)}`);
    await waitForFonts(page);
    await expect(page.getByTestId('printable-count')).toContainText(/^1\s/, { timeout: 15_000 });
    await expect(page.getByText(assetCode).first()).toBeVisible();
    await page.getByRole('button', { name: /On-metal 50 × 20 mm/ }).click();
    await expect(page.getByTestId('label-preview')).toContainText(assetCode);

    await page.getByRole('button', { name: 'Generate 1 labels (.zpl)' }).click();
    const confirm = page.getByRole('dialog', { name: 'Generate 1 labels?' });
    await expect(confirm).toBeVisible();
    await assertNoSeriousA11yViolations(page);

    // Generating starts the .zpl download automatically
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 20_000 }),
      confirm.getByRole('button', { name: 'Generate and download' }).click(),
    ]);
    const doneDialog = page.getByRole('dialog', { name: /PB-\d+ is ready/ });
    await expect(doneDialog).toBeVisible({ timeout: 15_000 });
    await expect(doneDialog).toContainText('Downloaded 1 file');
    const batchCode = (/PB-\d+/.exec(download.suggestedFilename()) ?? [''])[0];
    expect(batchCode).toMatch(/^PB-\d+$/);
    expect(download.suggestedFilename()).toBe(`${batchCode}.zpl`);
    await doneDialog.getByText('Close', { exact: true }).click();

    // Jobs tray lists the batch with a working download
    await page.getByRole('button', { name: 'Background jobs' }).click();
    await expect(page.getByRole('dialog', { name: 'Background jobs' })).toContainText(batchCode);
    await page.keyboard.press('Escape');
    const text = await readFile((await download.path())!, 'utf8');
    expect(text.startsWith('^XA')).toBe(true);
    expect(text).toContain(assetCode);
    expect(text).toMatch(/\^RFW,H\^FDE28011606001[0-9A-F]{12}\^FS/);

    // Batch detail shows the logged download, then void the label (asset returns to Not tagged)
    await page.goto(`/tags/batches/${batchCode}`);
    await expect(page.getByRole('heading', { name: batchCode, exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Downloads' })).not.toContainText('Not downloaded yet');
    await page.getByRole('checkbox', { name: new RegExp(`Select label 1 \\(${assetCode}\\)`) }).check();
    await page.getByRole('button', { name: 'Void selected' }).click();
    const dialog = page.getByRole('dialog', { name: /Void 1 label/ });
    await dialog.getByLabel('Reason').fill('E2E test cleanup');
    await dialog.getByRole('button', { name: 'Void', exact: true }).click();
    await expect(page.getByText(`Voided batch ${batchCode}`)).toBeVisible();
    await expect(page.getByText('Voided', { exact: true }).first()).toBeVisible();
    await assertNoSeriousA11yViolations(page);
  });
});
