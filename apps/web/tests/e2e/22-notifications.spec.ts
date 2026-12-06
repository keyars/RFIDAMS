import { expect, test, type Page } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

const clearTests = async (page: Page) => {
  const list = await (await page.request.get('/api/notifications?pageSize=50&area=settings')).json();
  for (const n of list.items.filter((i: { title: string }) => i.title === 'Test notification')) await page.request.post(`/api/notifications/${n.id}/clear`, { data: {} });
};

test.describe.serial('22 · Notifications on live data', () => {
  test.beforeEach(async ({ page }) => { await clearTests(page); });
  test.afterAll(async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: 'tests/e2e/.auth/admin.json' }).catch(() => null);
    if (ctx) { const page = await ctx.newPage(); await clearTests(page); await ctx.close(); }
  });

  test('the bell shows the real count and opens the linked page, marking it read', async ({ page }) => {
    await page.goto('/dashboard');
    await waitForFonts(page);
    await page.request.post('/api/settings/notifications/test', { data: {} });
    await page.request.post('/api/settings/notifications/test', { data: {} });
    await page.reload();
    const summary = await (await page.request.get('/api/notifications/summary')).json();
    const bell = page.getByRole('button', { name: new RegExp(`^Notifications, ${summary.unread > 99 ? '99\\+' : summary.unread} unread`) });
    await expect(bell).toBeVisible();
    await bell.click();
    const pop = page.getByRole('dialog', { name: 'Notifications' });
    await expect(pop.getByRole('button', { name: /Test notification/ }).first()).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    await pop.getByRole('button', { name: /Test notification/ }).first().click();
    await expect(page).toHaveURL(/\/settings\/notifications/);
    const after = await (await page.request.get('/api/notifications/summary')).json();
    expect(after.unread).toBe(summary.unread - 1);
  });

  test('the page lists, filters, marks read and unread, clears, and shows no sample data', async ({ page }) => {
    await page.request.post('/api/settings/notifications/test', { data: {} });
    await page.goto('/notifications');
    await waitForFonts(page);
    await expect(page.getByRole('heading', { name: 'Notifications', level: 1 })).toBeVisible();
    await expect(page.getByText('Sample data')).toHaveCount(0);
    await page.getByRole('button', { name: /^Settings/ }).click();
    const list = page.getByRole('region', { name: 'Notifications list' });
    const row = list.getByRole('listitem').filter({ hasText: 'Test notification' }).first();
    await expect(row).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    await row.getByRole('button', { name: 'Mark read' }).click();
    await expect(row.getByRole('button', { name: 'Mark unread' })).toBeVisible();
    await row.getByRole('button', { name: 'Mark unread' }).click();
    await expect(row.getByRole('button', { name: 'Mark read' })).toBeVisible();
    await page.getByRole('tab', { name: /Unread/ }).click();
    await expect(page.getByRole('region', { name: 'Notifications list' }).getByText('Test notification').first()).toBeVisible();
    await page.getByRole('tab', { name: 'All', exact: true }).click();
    await page.getByRole('button', { name: /^Settings/ }).click();
    await row.getByRole('button', { name: 'Clear: Test notification' }).click();
    await expect(list.getByRole('listitem').filter({ hasText: 'Test notification' })).toHaveCount(0);
  });

  test('personal choices save, and a required alert cannot be switched off in the app', async ({ page }) => {
    await page.goto('/notifications?tab=choices');
    await waitForFonts(page);
    const choices = page.getByRole('region', { name: 'My choices' });
    await expect(choices).toBeVisible();
    const required = choices.getByRole('checkbox', { name: 'A write-off waits for approval: in the app' });
    await expect(required).toBeDisabled();
    await expect(required).toBeChecked();
    await assertNoSeriousA11yViolations(page);

    const box = choices.getByRole('checkbox', { name: 'A report you asked for is ready: in the app' });
    const was = await box.isChecked();
    await expect(page.getByRole('button', { name: 'Save my choices' })).toBeDisabled();
    await box.setChecked(!was);
    await page.getByRole('button', { name: 'Save my choices' }).click();
    await expect(page.getByText('Your choices are saved.')).toBeVisible();
    await expect(box).toBeChecked({ checked: !was });
    await box.setChecked(was);
    await page.getByRole('button', { name: 'Save my choices' }).click();
    await expect(page.getByText('Your choices are saved.')).toBeVisible();
    await expect(box).toBeChecked({ checked: was });
  });

  test('Settings › Notifications says honestly what email can do, and sends a test to the bell', async ({ page }) => {
    await page.goto('/settings/notifications');
    await waitForFonts(page);
    const status = page.getByRole('group', { name: 'Channel status' });
    await expect(status.getByText(/Working\. Shown in the bell/)).toBeVisible();
    const info = await (await page.request.get('/api/settings/notifications')).json();
    if (!info.health.email.configured) await expect(status.getByText(/Not set up: no mail server/)).toBeVisible();
    await page.getByRole('button', { name: 'Send me a test' }).click();
    await expect(page.getByText(/A test notification was added to your bell/)).toBeVisible();
    await assertNoSeriousA11yViolations(page);
  });
});
