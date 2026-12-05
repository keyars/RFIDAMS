import { test, expect } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

test.describe.serial('12 · Live Audits (Today, Plans, Calendar, To review, Full audit board)', () => {
  test('all tabs load live data with zero overflow and zero serious a11y issues', async ({ page }) => {
    await page.goto('/audits/today');
    await waitForFonts(page);
    await expect(page.getByRole('heading', { name: 'Audits', level: 1 })).toBeVisible();
    await expect(page.getByTestId('audit-kpis')).toContainText('Coverage · 30 days', { timeout: 15_000 });
    await expect(page.getByRole('heading', { name: /Today's tasks ·/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Active plans' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Active plans' })).toContainText('Daily cycle count');
    await expect(page.getByRole('heading', { name: 'Next 7 days' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    await page.getByRole('tab', { name: 'Plans' }).click();
    await expect(page.getByRole('region', { name: 'Audit plans' })).toContainText('AP-0001');
    await expect(page.getByRole('region', { name: 'Audit plans' })).not.toContainText('Blind');
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    await page.getByRole('tab', { name: 'Calendar' }).click();
    await expect(page.getByRole('region', { name: 'Audit calendar' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Tasks on selected day' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    await page.getByRole('tab', { name: /To review/ }).click();
    await expect(page.getByRole('heading', { name: /Waiting for approval · \d+/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /On hold on handhelds/ })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    await page.getByRole('tab', { name: 'Full audit board' }).click();
    await expect(page.getByText(/No full audit plan yet|locations approved/)).toBeVisible();
    await assertNoSeriousA11yViolations(page);
  });

  test('New audit plan window previews and creates a plan whose tasks appear; assign tasks window works', async ({ page }, testInfo) => {
    await page.goto('/audits/plans');
    await waitForFonts(page);
    await page.getByRole('button', { name: '+ New audit plan' }).click();
    const dlg = page.getByRole('dialog', { name: 'New audit plan' });
    await expect(dlg).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    await expect(dlg.getByText('Blind')).toHaveCount(0);

    if (testInfo.project.name !== 'viewport-1480') {
      await dlg.getByRole('button', { name: 'Cancel' }).click();
      return;
    }
    const name = `E2E spot ${Date.now()}`;
    await dlg.getByLabel('Plan name').fill(name);
    await dlg.getByRole('radio', { name: /Spot/ }).check();
    await dlg.getByLabel('Filter locations').fill('Finance');
    await dlg.locator('label', { hasText: 'Finance' }).first().getByRole('checkbox').check();
    await expect(dlg.getByRole('status', { name: 'Plan preview' })).toContainText('location', { timeout: 10_000 });
    await dlg.getByRole('button', { name: 'Create plan' }).click();
    await expect(page.getByRole('status').filter({ hasText: /Created AP-\d{4}/ })).toBeVisible({ timeout: 15_000 });
    const plans = page.getByRole('region', { name: 'Audit plans' });
    await expect(plans).toContainText(name);

    // End it again so it does not keep generating tasks
    await plans.getByRole('button', { name: `End ${name}` }).click();
    await page.getByRole('group', { name: `End ${name}` }).getByRole('textbox').fill('E2E cleanup');
    await page.getByRole('button', { name: 'End plan' }).click();
    await expect(page.getByRole('status').filter({ hasText: `Ended ${name}` })).toBeVisible();

    // Assign tasks window
    await page.getByRole('button', { name: 'Assign tasks' }).click();
    const asg = page.getByRole('dialog', { name: 'Assign tasks' });
    await expect(asg).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    await asg.getByRole('button', { name: 'Cancel' }).click();
  });
});

test('plan window shows real location totals; review plan filter and full audit board open', async ({ page }) => {
  await page.goto('/audits/plans');
  await waitForFonts(page);
  await page.getByRole('button', { name: '+ New audit plan' }).click();
  const dlg = page.getByRole('dialog', { name: 'New audit plan' });
  await expect(dlg.getByText(/All branches \([1-9][\d,]*\)/)).toBeVisible({ timeout: 15_000 });
  await dlg.getByRole('button', { name: 'Cancel' }).click();

  await page.goto('/audits/review');
  await expect(page.getByLabel('Filter by plan')).toBeVisible();

  await page.goto('/audits/board');
  const see = page.getByRole('button', { name: 'See locations' }).first();
  if (await see.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await see.click();
    await expect(page.getByRole('region', { name: / locations$/ })).toBeVisible();
    await assertNoSeriousA11yViolations(page);
  }
});
