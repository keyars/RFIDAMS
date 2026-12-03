import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test('Tags & Printing matches Print tags, Print batches, batch detail, and Tag types views', async ({
  page,
}, testInfo) => {
  await page.goto('/tags/print');
  await waitForFonts(page);

  await expect(page.getByRole('heading', { name: 'Print tags' })).toBeVisible();
  await expect(page.getByText(/Applied labels are confirmed on the handheld, never here/)).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '11-tags-print.png');
  }

  // Print batches tab
  await page.getByRole('tab', { name: 'Print batches' }).click();
  await expect(page.getByRole('heading', { name: 'Print batches' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '11-tags-print--tab-print-batches.png');
  }

  // Batch detail (PB-2041)
  await page.getByRole('button', { name: 'PB-2041' }).click();
  await expect(page.getByRole('heading', { name: 'PB-2041', exact: true })).toBeVisible();
  await assertNoSeriousA11yViolations(page);

  // Tag types tab
  await page.getByRole('tab', { name: 'Tag types' }).click();
  await expect(page.getByRole('heading', { name: 'Tag types' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '11-tags-print--tab-tag-types.png');
  }
});
