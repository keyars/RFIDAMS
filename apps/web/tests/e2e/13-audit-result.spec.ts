import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test('Audit result matches default view, switches exception tabs, and enforces reject comment', async ({
  page,
}, testInfo) => {
  await page.goto('/audits/sessions/AUD-2041');
  await waitForFonts(page);

  await expect(page.getByRole('heading', { name: 'Floor 2 · Finance' })).toBeVisible();
  await expect(page.getByText('99.7%')).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '14-audit-result.png');
  }

  // Reject without comment must show error
  await page.getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByRole('alert')).toContainText('comment is required');

  // Switch tabs
  await page.getByRole('tab', { name: 'Misplaced 9' }).click();
  await expect(page.getByText('Expected location')).toBeVisible();
  await assertNoSeriousA11yViolations(page);

  await page.getByRole('tab', { name: 'Unknown tags 4' }).click();
  await expect(page.getByText('E28011606000020799100041')).toBeVisible();
  await assertNoSeriousA11yViolations(page);

  await page.getByRole('tab', { name: 'Found 1,188' }).click();
  await expect(page.getByText('AST-000427')).toBeVisible();
  await assertNoSeriousA11yViolations(page);
});
