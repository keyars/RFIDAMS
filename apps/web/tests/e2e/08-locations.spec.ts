import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test.describe('08 · Locations', () => {
  test('matches default locations tree and all key windows including typed Move confirmation', async ({
    page,
  }, testInfo) => {
    await page.goto('/locations');
    await waitForFonts(page);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '09-locations.png');
    }

    // Add branch modal
    await page.getByRole('button', { name: '+ Add branch' }).click();
    await expect(page.getByRole('dialog', { name: 'Add branch' })).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '09-locations--window-add-branch.png');
    }
    await page.keyboard.press('Escape');

    // Level names modal
    await page.getByRole('button', { name: 'Level names' }).click();
    await expect(page.getByRole('dialog', { name: 'Location level names' })).toBeVisible();
    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '09-locations--window-level-names.png');
    }
    await page.keyboard.press('Escape');

    // Replace tag modal
    await page.getByRole('button', { name: 'Replace tag' }).click();
    await expect(page.getByRole('dialog', { name: 'Replace location tag' })).toBeVisible();
    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '09-locations--window-replace-tag.png');
    }
    await page.keyboard.press('Escape');

    // Move to… modal with typed code confirmation
    await page.getByRole('button', { name: 'Move to…' }).click();
    const moveDialog = page.getByRole('dialog', { name: 'Move Floor 3' });
    await expect(moveDialog).toBeVisible();
    const confirmBtn = moveDialog.getByRole('button', { name: 'Move with 54,612 assets' });
    await expect(confirmBtn).toBeDisabled();

    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '09-locations--window-move-to.png');
    }

    await moveDialog.getByLabel(/Type the location code/).fill('DXB-TA-F03');
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();
    await expect(moveDialog).toBeHidden();
  });
});
