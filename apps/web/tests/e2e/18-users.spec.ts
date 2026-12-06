import { expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

const run = Date.now().toString(36);

test.describe.serial('18 · Users & Roles on live data', () => {
  test('lists live users, filters them, opens a person, shows roles and the matrix', async ({ page }) => {
    await page.goto('/users');
    await waitForFonts(page);
    await expect(page.getByRole('heading', { name: 'Users', level: 1 })).toBeVisible();
    const summary = await (await page.request.get('/api/users/summary')).json();
    await expect(page.getByRole('button', { name: new RegExp(`^Active ${summary.active}\\b`) })).toBeVisible();
    await expect(page.getByText('Sample data')).toHaveCount(0);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    await page.getByRole('searchbox', { name: 'Search users' }).fill('omar');
    await expect(page.getByRole('link', { name: 'Omar Haddad' })).toBeVisible();
    await page.getByRole('link', { name: 'Omar Haddad' }).click();
    await expect(page.getByRole('heading', { name: 'Omar Haddad', level: 2 })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Sign-in and security' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Active sessions' })).toBeVisible();
    await assertNoSeriousA11yViolations(page);

    await page.goto('/roles');
    await expect(page.getByRole('link', { name: /Company Admin/ })).toBeVisible();
    await page.getByRole('button', { name: 'Who can do what' }).click();
    await expect(page.getByRole('region', { name: 'Who can do what' })).toBeVisible();
    await assertNoSeriousA11yViolations(page);

    await page.getByRole('button', { name: 'Roles', exact: true }).click();
    await page.getByRole('link', { name: /Company Admin/ }).click();
    await expect(page.getByText('Built-in roles cannot be changed')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
    await assertNoSeriousA11yViolations(page);
  });

  test('invites a person, shows the link once, and the link sets up the account', async ({ page, browser }) => {
    const email = `e2e.${run}@company.example`;
    await page.goto('/users');
    await waitForFonts(page);
    await page.getByRole('button', { name: '+ Invite a user' }).click();
    const dialog = page.getByRole('dialog', { name: 'Invite a user' });
    await expect(dialog).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    await dialog.getByLabel('Full name').fill(`E2E Person ${run}`);
    await dialog.getByLabel('Work email').fill(email);
    await dialog.getByRole('group', { name: /Branches/ }).getByRole('checkbox').first().check();
    await dialog.getByRole('button', { name: 'Make invite link' }).click();

    const secret = page.getByRole('dialog', { name: 'Invite ready' });
    await expect(secret).toBeVisible();
    const link = (await secret.locator('div[style*="monospace"] span').first().innerText()).trim();
    expect(link).toMatch(/\/invite\/[A-Za-z0-9_-]{20,}$/);
    await secret.getByRole('button', { name: 'Done' }).click();

    await page.getByRole('tab', { name: /Invites/ }).click();
    await expect(page.getByRole('cell', { name: new RegExp(email) })).toBeVisible();

    // The person opens the link signed out
    const ctx = await browser.newContext();
    const guest = await ctx.newPage();
    await guest.goto(new URL(link).pathname);
    await expect(guest.getByRole('heading', { name: new RegExp(`Welcome, E2E Person ${run}`) })).toBeVisible();
    await guest.locator('input[type=password]').first().fill('short');
    await guest.locator('input[type=password]').nth(1).fill('short');
    await guest.getByRole('button', { name: 'Create my account' }).click();
    await expect(guest.getByRole('alert')).toBeVisible();
    const pw = `Amber-Falcon-${run}-Ridge-5512`;
    await guest.locator('input[type=password]').first().fill(pw);
    await guest.locator('input[type=password]').nth(1).fill(pw);
    await guest.getByRole('button', { name: 'Create my account' }).click();
    await expect(guest.getByRole('heading', { name: 'You are all set' })).toBeVisible();
    await guest.goto(new URL(link).pathname);
    await expect(guest.getByRole('heading', { name: 'This invite cannot be used' })).toBeVisible();
    await ctx.close();

    // Tidy: the new person ends deactivated
    const found = await (await page.request.get(`/api/users?q=${encodeURIComponent(email)}`)).json();
    expect(found.total).toBe(1);
    const csrf = {};
    const out = await page.request.post(`/api/users/${found.rows[0].id}/deactivate`, { data: { reason: 'test cleanup' }, headers: csrf });
    expect(out.status()).toBe(200);
  });

  test('a bad reset link says so', async ({ page }) => {
    await page.goto('/reset/not-a-real-token');
    await expect(page.getByRole('heading', { name: 'This link cannot be used' })).toBeVisible();
  });
});
