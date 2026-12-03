import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test('Users & Roles matches Users, Ravi Menon detail, Roles matrix, Role editor, Invites, and 3 modals', async ({
  page,
}, testInfo) => {
  await page.goto('/users');
  await waitForFonts(page);

  await expect(page.getByRole('heading', { name: 'Users', exact: true })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '19-users.png');
  }

  // Invite user window
  await page.getByRole('button', { name: '+ Invite user' }).click();
  await expect(page.getByRole('dialog', { name: 'Invite a user' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '19-users--window-invite-user.png');
  }
  await page.keyboard.press('Escape');

  // Ravi Menon user detail + Reset & Deactivate windows
  await page.getByRole('button', { name: /Ravi Menon/ }).click();
  await expect(page.getByRole('heading', { name: 'Ravi Menon', exact: true }).first()).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '19-users--user-detail.png');
  }

  await page.getByRole('button', { name: 'Reset two-step or PIN' }).click();
  await expect(page.getByRole('dialog', { name: 'Reset sign-in' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '19-users--window-reset-two-step-or-pin.png');
  }
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Deactivate' }).click();
  await expect(page.getByRole('dialog', { name: 'Deactivate Ravi Menon?' })).toBeVisible();
  await expect(page.getByText(/Ravi still holds 3 checked-out assets/)).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '19-users--window-deactivate.png');
  }
  await page.keyboard.press('Escape');

  // Roles and permissions tab
  await page.getByRole('tab', { name: 'Roles and permissions' }).click();
  await expect(page.getByRole('heading', { name: 'Who can do what' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '19-users--tab-roles-and-permissions.png');
  }

  // Role editor
  await page.getByRole('button', { name: /Regional Auditor/ }).click();
  await expect(page.getByRole('heading', { name: 'Edit role · Regional Auditor' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '19-users--role-editor.png');
  }

  // Invites tab
  await page.getByRole('tab', { name: 'Invites' }).click();
  await expect(page.getByRole('heading', { name: 'Invites' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '19-users--tab-invites.png');
  }
});
