import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test('ZPL templates matches editor view, New template window, and rejects forbidden commands', async ({
  page,
}, testInfo) => {
  await page.goto('/tags/templates');
  await waitForFonts(page);

  await expect(page.getByRole('heading', { name: /On-metal 50 × 20 mm/ })).toBeVisible();
  await expect(page.getByText('5 of 5 passed')).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '12-tags-templates.png');
  }

  // New template window
  await page.getByRole('button', { name: '+ New template' }).click();
  await expect(page.getByRole('dialog', { name: 'New ZPL template' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '12-tags-templates--window-new-template.png');
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Verify forbidden ZPL command rejection (^JU)
  await page.getByText('^XA').click();
  const textarea = page.getByLabel('ZPL template source');
  await textarea.fill('^XA\n^JUS\n^FO30,30^A0N,28,28^FH_^FD{{asset_name}}^FS\n^XZ');
  await expect(page.getByText('3 of 5 passed')).toBeVisible();
  await page.getByRole('button', { name: 'Save as v4' }).click();
  await expect(page.getByRole('alert')).toContainText('^JU');
});
