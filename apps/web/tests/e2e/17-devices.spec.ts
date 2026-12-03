import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test('Devices matches Handhelds, CW-C72-014 detail, Enrolment, App releases, and all 3 modals', async ({
  page,
}, testInfo) => {
  await page.goto('/devices/handhelds');
  await waitForFonts(page);

  await expect(page.getByRole('heading', { name: 'Handhelds' })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '18-devices.png');
  }

  // Enrol handheld window
  await page.getByRole('button', { name: '+ Enrol handheld' }).click();
  await expect(page.getByRole('dialog', { name: 'Enrol a handheld' })).toBeVisible();
  await expect(page.getByText('K7Q-49M')).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '18-devices--window-enrol-handheld.png');
  }
  await page.keyboard.press('Escape');

  // Upload APK window
  await page.getByRole('button', { name: 'Upload APK' }).click();
  await expect(page.getByRole('dialog', { name: 'Upload app release' })).toBeVisible();
  await expect(page.getByText(/Signature matches the release key/)).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '18-devices--window-upload-apk.png');
  }
  await page.keyboard.press('Escape');

  // Handheld detail (CW-C72-014) + Disable or wipe window
  await page.getByRole('button', { name: /CW-C72-014/ }).click();
  await expect(page.getByRole('heading', { name: 'CW-C72-014' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '18-devices--handheld-detail.png');
  }

  await page.getByRole('button', { name: 'Disable or wipe' }).click();
  await expect(page.getByRole('dialog', { name: 'Disable or wipe handheld' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '18-devices--window-disable-or-wipe.png');
  }
  await page.keyboard.press('Escape');

  // Enrolment tab
  await page.getByRole('tab', { name: 'Enrolment' }).click();
  await expect(page.getByRole('heading', { name: 'How enrolment works' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '18-devices--tab-enrolment.png');
  }

  // App releases tab
  await page.getByRole('tab', { name: 'App releases' }).click();
  await expect(page.getByText(/Minimum allowed version:/)).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  if (testInfo.project.name === 'design-parity') {
    await expectDesignMatch(page, '18-devices--tab-app-releases.png');
  }
});
