import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test('Reports matches catalogue, viewer, saved & scheduled, exports, and both modal windows', async ({
  page,
}, testInfo) => {
  await page.goto('/reports');
  await waitForFonts(page);

  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '17-reports.png');
  }

  // Open report viewer
  await page.getByRole('button', { name: /Audit coverage and accuracy by branch/ }).click();
  await expect(page.getByRole('heading', { name: 'Audit coverage and accuracy', exact: true })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '17-reports--report-viewer.png');
  }

  // Schedule email window
  await page.getByRole('button', { name: 'Schedule email' }).click();
  await expect(page.getByRole('dialog', { name: 'Schedule email' })).toBeVisible();
  await expect(page.getByText(/the file is never attached/)).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '17-reports--window-schedule-email.png');
  }
  await page.keyboard.press('Escape');

  // Export window
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Export report' })).toBeVisible();
  await expect(page.getByText(/Cells starting with = \+ - @ are made safe/)).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '17-reports--window-export.png');
  }
  await page.keyboard.press('Escape');

  // Saved and scheduled tab
  await page.getByRole('tab', { name: 'Saved and scheduled' }).click();
  await expect(page.getByRole('heading', { name: 'Saved and scheduled' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '17-reports--tab-saved-and-scheduled.png');
  }

  // Exports tab
  await page.getByRole('tab', { name: 'Exports' }).click();
  await expect(page.getByRole('heading', { name: 'Exports' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '17-reports--tab-exports.png');
  }
});
