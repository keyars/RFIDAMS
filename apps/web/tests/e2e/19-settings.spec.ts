import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test('Settings matches all 7 sections and both modal windows (Create API key 2-step, Add webhook)', async ({
  page,
}, testInfo) => {
  await page.goto('/settings/company');
  await waitForFonts(page);

  await expect(page.getByRole('heading', { name: 'Company', exact: true }).first()).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '20-settings.png');
  }

  // Numbering
  await page.getByRole('button', { name: /Numbering/ }).click();
  await expect(page.getByRole('heading', { name: 'Asset ID and tag numbering' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '20-settings--section-numbering.png');
  }

  // Audit rules
  await page.getByRole('button', { name: /Audit rules/ }).click();
  await expect(page.getByRole('heading', { name: 'Audit rules', exact: true }).first()).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '20-settings--section-audit-rules.png');
  }

  // Security
  await page.getByRole('button', { name: /Security/ }).click();
  await expect(page.getByRole('heading', { name: 'Web admin sign-in' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '20-settings--section-security.png');
  }

  // Notifications
  await page
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('button', { name: /Notifications/ })
    .click();
  await expect(page.getByRole('heading', { name: 'Notifications', exact: true }).first()).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '20-settings--section-notifications.png');
  }

  // Integrations + Create key (step 1 & step 2 shown-once) + Add webhook
  await page.getByRole('button', { name: /Integrations/ }).click();
  await expect(page.getByRole('heading', { name: 'API keys' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '20-settings--section-integrations.png');
  }

  await page.getByRole('button', { name: '+ Create key' }).click();
  await expect(page.getByRole('dialog', { name: 'Create API key' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '20-settings--window-create-key.png');
  }
  // Advance to step 2: key shown once
  await page.getByRole('button', { name: 'Create key', exact: true }).click();
  await expect(page.getByText("Copy this key now. It won't be shown again.")).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();

  await page.getByRole('button', { name: '+ Add webhook' }).click();
  await expect(page.getByRole('dialog', { name: 'Add webhook' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '20-settings--window-add-webhook.png');
  }
  await page.keyboard.press('Escape');

  // Data and backups
  await page.getByRole('button', { name: /Data and backups/ }).click();
  await expect(page.getByRole('heading', { name: 'Backups', exact: true })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '20-settings--section-data-and-backups.png');
  }
});
