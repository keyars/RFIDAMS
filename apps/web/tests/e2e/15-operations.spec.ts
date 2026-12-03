import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test('Operations matches all 4 tabs, TR-121 detail, and all 3 modal windows', async ({
  page,
}, testInfo) => {
  await page.goto('/operations/transfers');
  await waitForFonts(page);

  await expect(page.getByRole('heading', { name: 'Transfers' })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '16-operations.png');
  }

  // New transfer window
  await page.getByRole('button', { name: '+ New transfer' }).click();
  await expect(page.getByRole('dialog', { name: 'New transfer request' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '16-operations--window-new-transfer.png');
  }
  await page.keyboard.press('Escape');

  // Transfer detail (TR-121)
  await page.getByRole('button', { name: 'TR-121' }).click();
  await expect(page.getByRole('heading', { name: /TR-121 · Dubai HQ → Abu Dhabi/ })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '16-operations--transfer-detail.png');
  }

  // Check-outs tab + Clearance window
  await page.getByRole('tab', { name: /Check-outs/ }).click();
  await expect(page.getByRole('heading', { name: 'Check-outs' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '16-operations--tab-check-outs.png');
  }
  await page.getByRole('button', { name: 'Employee clearance' }).click();
  await expect(page.getByRole('dialog', { name: 'Employee clearance' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '16-operations--window-clearance.png');
  }
  await page.keyboard.press('Escape');

  // Maintenance tab + Schedule window
  await page.getByRole('tab', { name: /Maintenance/ }).click();
  await expect(page.getByRole('heading', { name: 'Maintenance' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '16-operations--tab-maintenance.png');
  }
  await page.getByRole('button', { name: '+ New schedule' }).click();
  await expect(page.getByRole('dialog', { name: 'New maintenance schedule' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '16-operations--window-schedule.png');
  }
  await page.keyboard.press('Escape');

  // Disposals tab
  await page.getByRole('tab', { name: /Disposals/ }).click();
  await expect(page.getByRole('heading', { name: 'Disposals' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '16-operations--tab-disposals.png');
  }
});
