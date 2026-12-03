import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  waitForFonts,
} from './helpers/screenshot';

test.describe('03 · Live PostgreSQL Dashboard & Customize widgets', () => {
  test('renders live DB KPIs, branch filtering, GL widget persistence, export, and passes axe-core', async ({
    page,
  }, testInfo) => {
    await page.goto('/');
    await waitForFonts(page);

    // 1. Live PostgreSQL metrics loaded (no mock data!)
    await expect(page.getByText('LIVE DB')).toBeVisible();
    await expect(page.getByText('105,018', { exact: true })).toBeVisible();
    await expect(page.getByText('85%', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('1,269').first()).toBeVisible();

    // Live scan sessions & sidebar telemetry from Postgres
    await expect(page.getByText('Dubai HQ · IT Store')).toBeVisible();
    await expect(page.getByText('3 handhelds scanning now')).toBeVisible();

    // Zero horizontal overflow & zero serious/critical axe-core violations
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    // 2. Branch switcher filters live PostgreSQL data dynamically (All branches -> Dubai HQ)
    await page.getByRole('button', { name: /All branches/ }).click();
    await page.getByRole('menuitem', { name: /Dubai HQ/ }).click();
    await expect(page.getByText('38,369', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Dubai HQ/ })).toBeVisible();

    // Switch back to All branches
    await page.getByRole('button', { name: /Dubai HQ/ }).click();
    await page.getByRole('menuitem', { name: /All branches/ }).click();
    await expect(page.getByText('105,018', { exact: true })).toBeVisible();

    // 3. Customize widgets drawer persists layout to app.dashboard_layouts in Postgres
    //    (run mutation only on viewport-1480 so parallel projects never race on Sara's layout row)
    await page.getByRole('button', { name: 'Customize widgets' }).click();
    const drawer = page.getByRole('dialog', { name: 'Customize widgets' });
    await expect(drawer).toBeVisible();
    await assertNoSeriousA11yViolations(page);

    if (testInfo.project.name === 'viewport-1480') {
      const glSwitch = drawer.getByRole('switch', { name: 'Show Value by GL account' });
      if ((await glSwitch.getAttribute('aria-checked')) !== 'true') {
        await glSwitch.click();
      }
      const quickSwitch = drawer.getByRole('switch', { name: 'Show Quick actions' });
      if ((await quickSwitch.getAttribute('aria-checked')) === 'true') {
        await quickSwitch.click();
      }
      await drawer.getByRole('button', { name: 'Save layout' }).click();
      await expect(drawer).toBeHidden();

      // Verify Value by GL account widget displays live DB GL book values
      await expect(page.getByRole('heading', { name: 'Value by GL account' })).toBeVisible();
      await expect(page.getByText('1520 · IT Hardware')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Quick actions' })).toBeHidden();

      // Reload browser -> layout restored from PostgreSQL app.dashboard_layouts!
      await page.reload();
      await waitForFonts(page);
      await expect(page.getByRole('heading', { name: 'Value by GL account' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Quick actions' })).toBeHidden();

      // Reset to default so subsequent runs start clean
      await page.getByRole('button', { name: 'Customize widgets' }).click();
      const drawer2 = page.getByRole('dialog', { name: 'Customize widgets' });
      await drawer2.getByRole('button', { name: 'Reset to default' }).click();
      await expect(drawer2).toBeHidden();
      await expect(page.getByRole('heading', { name: 'Quick actions' })).toBeVisible();
    } else {
      await drawer.getByRole('button', { name: 'Cancel' }).click();
      await expect(drawer).toBeHidden();
    }

    // 4. Live Export writes to app.exports + app.activity_log
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Dashboard PDF export queued');
  });
});
