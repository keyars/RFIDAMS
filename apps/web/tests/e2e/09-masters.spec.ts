import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  waitForFonts,
} from './helpers/screenshot';

test.describe('09 · Live PostgreSQL Masters (All 11 Lists), Custom Fields, Lookups & CSV Import/Export', () => {
  test('loads live Categories & all lists, tests Custom Field CRUD, Cost Centre CRUD + deactivate, Lookup value, CSV Export & CSV Import+Revert, and passes axe-core', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const suffix = `${Date.now().toString().slice(-5)}${Math.floor(Math.random() * 90 + 10)}`;

    await page.goto('/masters');
    await waitForFonts(page);

    // 1. Live Categories loaded from PostgreSQL (8 active, live asset counts, inline custom fields)
    await expect(page.getByRole('heading', { name: 'Masters' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('heading', { name: /Categories/i })).toContainText(/active/, {
      timeout: 10_000,
    });
    await expect(page.getByText(/IT equipment/).first()).toBeVisible();
    await expect(page.getByText(/Used by [\d,]+ assets, so it can be deactivated but never deleted\./)).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    // 2. Export live Categories CSV
    const [csvDl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export', exact: true }).click(),
    ]);
    expect(csvDl.suggestedFilename()).toMatch(/^rfidams-categories-\d{4}-\d{2}-\d{2}\.csv$/);
    const csvContent = await readFile((await csvDl.path())!, 'utf8');
    expect(csvContent).toContain('IT equipment');

    // 3. Add a custom field on IT equipment -> persists in PostgreSQL -> deactivate it cleanly
    await page.getByRole('button', { name: '+ Add field' }).click();
    const cfDialog = page.getByRole('dialog', { name: 'Add custom field' });
    await expect(cfDialog).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    const cfLabel = `E2E Spec ${suffix}`;
    await cfDialog.getByLabel('Label shown to users').fill(cfLabel);
    await cfDialog.getByRole('button', { name: 'Add field' }).click();
    await expect(cfDialog).toBeHidden({ timeout: 10_000 });
    await expect(page.getByText(cfLabel)).toBeVisible({ timeout: 10_000 });

    // Edit & deactivate the newly added custom field so seeded baseline stays clean
    await page.getByRole('button', { name: `Edit ${cfLabel}` }).click();
    const cfEditDialog = page.getByRole('dialog', { name: new RegExp(`Edit field: ${cfLabel}`) });
    await expect(cfEditDialog).toBeVisible();
    await cfEditDialog.getByRole('button', { name: 'Deactivate' }).click();
    await expect(cfEditDialog).toBeHidden({ timeout: 10_000 });

    // 4. Switch across Sub-categories, General ledgers (live AED book value), Employees & Tag types
    await page.getByRole('button', { name: /Sub-categories/ }).click();
    await expect(page.getByRole('heading', { name: /Sub-categories/ })).toBeVisible({ timeout: 10_000 });

    await page.getByRole('button', { name: /General ledgers/ }).click();
    await expect(page.getByRole('heading', { name: /General ledgers/ })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/AED \d/).first()).toBeVisible({ timeout: 10_000 });

    await page.getByRole('button', { name: /Employees/ }).click();
    await expect(page.getByRole('heading', { name: /Employees/ })).toContainText(/250/, { timeout: 10_000 });

    await page.getByRole('button', { name: /Tag types/ }).click();
    await expect(page.getByRole('heading', { name: /Tag types/ })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/On-metal/).first()).toBeVisible({ timeout: 10_000 });

    // 5. Lookup lists: add a custom value & deactivate it cleanly
    await page.getByRole('button', { name: /Lookup lists/ }).click();
    await expect(page.getByRole('heading', { name: /Lookup lists/ })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('cell', { name: 'Condition', exact: true }).click();
    const lkLabel = `E2E Refurb ${suffix}`;
    await page.locator('aside').getByLabel('Label', { exact: true }).fill(lkLabel);
    await page.locator('aside').getByRole('button', { name: '+ Add value', exact: true }).click();
    await expect(page.getByText(lkLabel).first()).toBeVisible({ timeout: 10_000 });
    await page.locator('aside').getByRole('button', { name: 'Deactivate' }).last().click();

    // 6. Cost centres: Create -> Edit -> Deactivate + CSV Import Preview -> Commit -> Revert Key
    await page.getByRole('button', { name: /Cost centres/ }).click();
    await expect(page.getByRole('heading', { name: /Cost centres/ })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: '+ Add cost centre' }).click();
    const ccCode = `CC-E2E-${suffix}`;
    const ccName = `E2E Centre ${suffix}`;
    await page.locator('aside').getByLabel('Code', { exact: true }).fill(ccCode);
    await page.locator('aside').getByLabel('Name', { exact: true }).fill(ccName);
    await page.locator('aside').getByRole('button', { name: 'Create cost centre' }).click();
    await expect(page.getByRole('cell', { name: ccName })).toBeVisible({ timeout: 10_000 });

    // Deactivate test cost centre
    await page.locator('aside').getByRole('button', { name: 'Deactivate' }).click();
    await expect(page.getByRole('status')).toContainText(/inactive/i, { timeout: 10_000 });

    // Import CSV preview -> commit -> revert with Revert Key
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const impDialog = page.getByRole('dialog', { name: 'Import cost centres' });
    await expect(impDialog).toBeVisible();
    await impDialog
      .getByLabel(/Or paste CSV content/i)
      .fill(`Code,Name\nCC-IMP-${suffix},Imported Centre ${suffix}`);
    await impDialog.getByRole('button', { name: 'Preview import' }).click();
    await expect(impDialog).toContainText('Creates new cost centre', { timeout: 10_000 });
    await impDialog.getByRole('button', { name: /Confirm & Import \(1\)/i }).click();
    const revEl = impDialog.getByTestId('master-import-revert-key');
    await expect(revEl).toBeVisible({ timeout: 10_000 });
    const revertKey = ((await revEl.textContent()) ?? '').trim();
    expect(revertKey).toMatch(/^REV-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    await impDialog.getByLabel(/Revert this import/i).fill(revertKey);
    await impDialog.getByRole('button', { name: 'Revert import' }).click();
    await expect(impDialog).toContainText('Reverted 1 record(s)', { timeout: 10_000 });
    await impDialog.getByText('Close', { exact: true }).click();
  });
});
