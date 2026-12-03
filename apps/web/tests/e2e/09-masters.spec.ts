import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test('Masters matches Categories default view, Add field & Import windows, and switches master lists', async ({
  page,
}, testInfo) => {
  await page.goto('/masters');
  await waitForFonts(page);

  await expect(page.getByRole('heading', { name: 'Masters' })).toBeVisible();
  await expect(page.getByText('Used by 386,200 assets, so it can be deactivated but never deleted.')).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '10-masters.png');
  }

  // Add custom field window
  await page.getByRole('button', { name: '+ Add field' }).click();
  await expect(page.getByRole('dialog', { name: 'Add custom field' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '10-masters--window-add-field.png');
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Import window
  await page.getByRole('button', { name: 'Import' }).click();
  await expect(page.getByRole('dialog', { name: 'Import categories' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '10-masters--window-import.png');
  }
  await page.keyboard.press('Escape');

  // Switch to another master list (Sub-categories & General ledgers)
  await page.getByRole('button', { name: /Sub-categories/ }).click();
  await expect(page.getByRole('heading', { name: /Sub-categories/ })).toBeVisible();
  await page.getByRole('button', { name: /General ledgers/ }).click();
  await expect(page.getByText('AED 412.6M')).toBeVisible();
});
