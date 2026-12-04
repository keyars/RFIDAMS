import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  waitForFonts,
} from './helpers/screenshot';

test.describe('06 · Live Add, Edit, Soft Delete & Recover Asset', () => {
  test('creates dynamic asset, edits it, soft deletes it, verifies Deleted tab, and recovers it', async ({
    page,
  }, testInfo) => {
    // Run DB write lifecycle on viewport-1480 so parallel workers don't collide on asset count
    await page.goto('/assets/new');
    await waitForFonts(page);
    await expect(page.getByRole('heading', { name: 'Add asset' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    if (testInfo.project.name !== 'viewport-1480') {
      return;
    }

    const code = `AST-E2E-${Date.now().toString().slice(-6)}`;
    await page.getByLabel('Asset name *').fill('E2E Rugged Handheld Dock');
    await page.getByLabel(/Asset code/i).fill(code);
    await page.getByLabel('Serial number').fill(`SN-${code}`);
    await page.getByRole('button', { name: 'Save asset' }).first().click();

    // Lands on live Asset Detail page
    await expect(page.getByRole('heading', { name: new RegExp(code) })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('heading', { name: /E2E Rugged Handheld Dock/ })).toBeVisible();

    // Edit the asset
    await page.getByRole('link', { name: 'Edit asset' }).click();
    await expect(page.getByRole('heading', { name: new RegExp(`Edit asset ${code}`) })).toBeVisible();
    await page.getByLabel('Asset name *').fill('E2E Rugged Handheld Dock v2');
    await page.getByRole('button', { name: 'Save changes' }).first().click();
    await expect(page.getByRole('heading', { name: /E2E Rugged Handheld Dock v2/ })).toBeVisible({ timeout: 10_000 });

    // Verify Timeline displays exact Edited field-level diff (Old -> New) and Added entry!
    await page.getByRole('tab', { name: /Timeline/i }).click();
    await expect(page.getByText('Edited', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Asset name:').first()).toBeVisible();
    await expect(page.getByText('E2E Rugged Handheld Dock', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('E2E Rugged Handheld Dock v2', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Added', { exact: true }).first()).toBeVisible();

    // Soft Delete from Detail page
    await page.getByRole('button', { name: 'Soft delete' }).click();
    const delDialog = page.getByRole('dialog', { name: new RegExp(`Soft delete ${code}`) });
    await expect(delDialog).toBeVisible();
    await delDialog.getByLabel('Reason for deleting').fill('E2E soft-delete test');
    await delDialog.getByRole('button', { name: 'Confirm soft delete' }).click();
    await expect(page.getByRole('alert')).toContainText('Soft deleted');

    // Verify it appears in Assets -> Deleted tab and recover it from there!
    await page.goto('/assets?view=deleted');
    await waitForFonts(page);
    await page.getByRole('searchbox', { name: 'Search assets' }).fill(code);
    await expect(page.getByRole('link', { name: code })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Recover', exact: true }).first().click();
    await expect(page.getByRole('status')).toContainText(`Recovered ${code}`);

    // Clean up test asset back to soft-deleted so active count stays clean (or keep test deterministic)
    await page.goto(`/assets/${code}`);
    await page.getByRole('button', { name: 'Soft delete' }).click();
    const del2 = page.getByRole('dialog');
    await del2.getByLabel('Reason for deleting').fill('Cleanup after E2E verification');
    await del2.getByRole('button', { name: 'Confirm soft delete' }).click();
    await expect(page.getByRole('alert')).toContainText('Soft deleted');
  });
});
