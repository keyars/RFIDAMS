import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test('Audits matches all 5 tabs and both modal windows (New audit plan, Assign tasks)', async ({
  page,
}, testInfo) => {
  await page.goto('/audits/today');
  await waitForFonts(page);

  await expect(page.getByRole('heading', { name: 'Audits' })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '13-audits.png');
  }

  // Plans tab
  await page.getByRole('tab', { name: 'Plans' }).click();
  await expect(page.getByRole('button', { name: 'Daily cycle count' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '13-audits--tab-plans.png');
  }

  // Calendar tab
  await page.getByRole('tab', { name: 'Calendar' }).click();
  await expect(page.getByRole('heading', { name: 'December 2026' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '13-audits--tab-calendar.png');
  }

  // To review tab
  await page.getByRole('tab', { name: /To review/ }).click();
  await expect(page.getByText('Floor 2 · Finance')).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '13-audits--tab-to-review.png');
  }

  // Full audit board tab
  await page.getByRole('tab', { name: 'Full audit board' }).click();
  await expect(page.getByText('Year-end full audit 2026')).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '13-audits--tab-full-audit-board.png');
  }

  // Return to Today tab for modal screenshots
  await page.getByRole('tab', { name: 'Today' }).click();

  // New audit plan window
  await page.getByRole('button', { name: '+ New audit plan' }).click();
  await expect(page.getByRole('dialog', { name: 'New audit plan' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '13-audits--window-new-audit-plan.png');
  }
  await page.keyboard.press('Escape');

  // Assign tasks window
  await page.getByRole('button', { name: 'Assign tasks' }).click();
  await expect(page.getByRole('dialog', { name: 'Assign tasks' })).toBeVisible();
  await expect(page.getByText(/approvers can't review their own counts/)).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '13-audits--window-assign-tasks.png');
  }
  await page.keyboard.press('Escape');
});
