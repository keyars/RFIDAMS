import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test('Missing assets matches all 4 tabs and both modal windows (New watchlist, Request write-off)', async ({
  page,
}, testInfo) => {
  await page.goto('/missing/workbench');
  await waitForFonts(page);

  await expect(page.getByRole('heading', { name: 'Missing assets' })).toBeVisible();
  await expect(page.getByText(/assets are marked Recovered automatically when any handheld reads them/)).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '15-missing.png');
  }

  // Watchlists tab
  await page.getByRole('tab', { name: /Watchlists/ }).click();
  await expect(page.getByText('High-value missing (over AED 5,000)')).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '15-missing--tab-watchlists.png');
  }

  // Recovered tab
  await page.getByRole('tab', { name: /Recovered/ }).click();
  await expect(page.getByText('AST-118440')).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '15-missing--tab-recovered.png');
  }

  // Write-offs tab
  await page.getByRole('tab', { name: /Write-offs/ }).click();
  await expect(page.getByText('WO-0031')).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '15-missing--tab-write-offs.png');
  }

  // Return to Workbench for modal windows
  await page.getByRole('tab', { name: /Workbench/ }).click();

  // New watchlist window
  await page.getByRole('button', { name: '+ New watchlist' }).click();
  await expect(page.getByRole('dialog', { name: 'New watchlist' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '15-missing--window-new-watchlist.png');
  }
  await page.keyboard.press('Escape');

  // Request write-off window
  await page.getByRole('button', { name: 'Request write-off' }).click();
  await expect(page.getByRole('dialog', { name: 'Request write-off' })).toBeVisible();
  await expect(page.getByText('AED 8,320.00')).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '15-missing--window-request-write-off.png');
  }
  await page.keyboard.press('Escape');
});
