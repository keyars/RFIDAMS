import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  waitForFonts,
} from './helpers/screenshot';

test.describe('07 · Live Asset Import Template, Dry-Run Preview, Commit & Revert Key', () => {
  test('downloads sample template, runs dry-run preview, commits with Revert Key, and reverts with key', async ({
    page,
  }, testInfo) => {
    await page.goto('/assets/import');
    await waitForFonts(page);
    await expect(page.getByRole('heading', { name: 'Import assets' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    // 1. Download real Sample CSV Template
    const [tplDl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download sample template (.csv)' }).first().click(),
    ]);
    expect(tplDl.suggestedFilename()).toBe('rfidams-asset-import-template.csv');
    const tplPath = await tplDl.path();
    const tplText = await readFile(tplPath!, 'utf8');
    expect(tplText).toContain('Asset Code,Asset Name,Category');

    // Run live commit & revert on viewport-1480 so parallel projects don't collide
    if (testInfo.project.name !== 'viewport-1480') {
      return;
    }

    // 2. Load sample CSV directly into wizard -> Step 2 (Map Columns)
    await page.getByRole('button', { name: 'Load sample CSV directly into preview' }).click();
    await expect(page.getByRole('heading', { name: /Map CSV columns/i })).toBeVisible({ timeout: 10_000 });

    // 3. Step 3: Dry-run Preview & Confirm before Commit
    await page.getByRole('button', { name: /Preview & validate rows/i }).click();
    await expect(page.getByText(/Preview only — no assets have been saved/i)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('heading', { name: /Import preview/i })).toBeVisible();
    await assertNoSeriousA11yViolations(page);

    // 4. Step 4: Confirm & Commit Import -> receives one-time Revert Key
    await page.getByRole('button', { name: /Confirm & commit import/i }).click();
    const keyEl = page.getByTestId('import-revert-key');
    await expect(keyEl).toBeVisible({ timeout: 10_000 });
    const revertKey = (await keyEl.textContent())?.trim() ?? '';
    expect(revertKey).toMatch(/^REV-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    // 5. Click Revert this import -> verify wrong key rejected, then exact key reverts cleanly!
    await page.getByRole('button', { name: 'Revert this import' }).click();
    const revDialog = page.getByRole('dialog', { name: /Revert import/i });
    await expect(revDialog).toBeVisible();

    await revDialog.getByLabel('Revert Key *').fill('REV-0000-0000');
    await revDialog.getByRole('button', { name: 'Confirm revert' }).click();
    await expect(revDialog.getByRole('alert')).toContainText('Invalid Revert Key');

    await revDialog.getByLabel('Revert Key *').fill(revertKey);
    await revDialog.getByRole('button', { name: 'Confirm revert' }).click();
    await expect(revDialog).toBeHidden({ timeout: 10_000 });
    await expect(page.getByRole('status')).toContainText('Reverted import');
  });
});
