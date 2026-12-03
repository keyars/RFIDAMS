import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test('Activity log matches All activity, Security, Data changes tabs, and Export window', async ({
  page,
}, testInfo) => {
  await page.goto('/activity');
  await waitForFonts(page);

  await expect(page.getByRole('heading', { name: 'Activity log' })).toBeVisible();
  await expect(page.getByText('Log checked · no gaps or edits')).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '21-activity.png');
  }

  // Security tab
  await page.getByRole('tab', { name: /Security/ }).click();
  await expect(page.getByText('Event EV-918199')).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '21-activity--tab-security-214.png');
  }

  // Data changes tab
  await page.getByRole('tab', { name: /Data changes/ }).click();
  await expect(page.getByText('Event EV-918204')).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '21-activity--tab-data-changes-6-932.png');
  }

  // Return to All activity + Export window
  await page.getByRole('tab', { name: /All activity/ }).click();
  await page.getByRole('button', { name: 'Export' }).click();
  await expect(page.getByRole('dialog', { name: 'Export activity log' })).toBeVisible();
  await expect(page.getByText(/Exporting the log is itself logged/)).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '21-activity--window-export.png');
  }
  await page.keyboard.press('Escape');
});
