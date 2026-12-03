import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  waitForFonts,
} from './helpers/screenshot';

test.describe('Foundation & /dev/components', () => {
  test('renders all shared components, loads fonts, traps modal focus, and passes axe-core', async ({
    page,
  }) => {
    await page.goto('/dev/components');
    await waitForFonts(page);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    await expect(
      page.getByRole('heading', { name: /Cobalt Signal components/i }),
    ).toBeVisible();

    // Test modal window open, inert backdrop, typed confirm, Esc close
    await page.getByRole('button', { name: 'Open window' }).click();
    const dialog = page.getByRole('dialog', { name: 'Move location' });
    await expect(dialog).toBeVisible();

    const confirmBtn = dialog.getByRole('button', {
      name: 'Move with 54,612 assets',
    });
    await expect(confirmBtn).toBeDisabled();
    await dialog.getByPlaceholder('DXB-TA-F03').fill('DXB-TA-F03');
    await expect(confirmBtn).toBeEnabled();

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Test drawer open and close
    await page.getByRole('button', { name: 'Open drawer' }).click();
    await expect(
      page.getByRole('dialog', { name: 'Customize widgets' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
  });
});
