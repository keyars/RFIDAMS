import { expect, test } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

test.describe.serial('20 · Activity log on live data', () => {
  test('lists real entries with live counts, no sample data, and passes the basics', async ({ page }) => {
    await page.goto('/activity');
    await waitForFonts(page);
    await expect(page.getByRole('heading', { name: 'Activity log', level: 1 })).toBeVisible();
    await expect(page.getByText('Sample data')).toHaveCount(0);
    const api = await (await page.request.get('/api/activity?limit=50&period=30d')).json();
    expect(api.items.length).toBeGreaterThan(0);
    const table = page.getByRole('region', { name: 'Activity entries' });
    await expect(table.getByRole('row')).toHaveCount(51);
    await expect(table.getByRole('button', { name: new RegExp(`\\(EV-${api.items[0].id}\\)`) })).toBeVisible();
    await expect(page.getByRole('tab', { name: new RegExp(`All activity.*${api.counts.all.toLocaleString('en-US')}`) })).toBeVisible();
    await expect(page.getByRole('button', { name: /Log checked · no gaps or edits/ })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);
  });

  test('tabs follow the server and the filters narrow the list', async ({ page }) => {
    await page.goto('/activity');
    await waitForFonts(page);
    const sec = await (await page.request.get('/api/activity?tab=sec&limit=50&period=30d')).json();
    await page.getByRole('tab', { name: /Security/ }).click();
    const table = page.getByRole('region', { name: 'Activity entries' });
    await expect(table.getByRole('button', { name: new RegExp(`\\(EV-${sec.items[0].id}\\)`) })).toBeVisible();
    await page.getByRole('tab', { name: /All activity/ }).click();

    await page.getByRole('searchbox', { name: 'Search activity' }).fill('Signed in');
    await expect(table.getByRole('button', { name: /Signed in/ }).first()).toBeVisible();
    for (const b of await table.getByRole('button', { name: /EV-/ }).all()) await expect(b).toContainText(/Signed in/i);
    await page.getByRole('searchbox', { name: 'Search activity' }).fill('zzzz-nothing-matches-this');
    await expect(page.getByText('No activity matches.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(table).toBeVisible();

    await page.getByLabel('Module').selectOption('settings');
    await expect(page).toHaveURL(/module=settings/);
    await expect.poll(async () => table.getByRole('row').count()).toBeGreaterThan(1);
    await assertNoSeriousA11yViolations(page);
  });

  test('an entry opens with its details, and its record link works', async ({ page }) => {
    const asset = await (await page.request.get('/api/activity?module=assets&limit=50&period=all')).json();
    const row = asset.items.find((r: { record: { link: string | null } | null }) => r.record?.link?.startsWith('/assets'));
    test.skip(!row, 'no linked asset entry yet');
    await page.goto('/activity?module=assets&period=all');
    await waitForFonts(page);
    await page.getByRole('region', { name: 'Activity entries' }).getByRole('button', { name: new RegExp(`\\(EV-${row.id}\\)`) }).click();
    const panel = page.locator('aside');
    await expect(panel.getByRole('heading', { name: row.label })).toBeVisible();
    await expect(panel.getByText(`EV-${row.id}`)).toBeVisible();
    await expect(panel.getByText(/Entries cannot be edited or deleted/)).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    await panel.getByRole('link', { name: /^Open asset/ }).click();
    await expect(page).toHaveURL(new RegExp(row.record.link));
  });

  test('the integrity window shows the checks', async ({ page }) => {
    await page.goto('/activity');
    await waitForFonts(page);
    await page.getByRole('button', { name: /Log checked · no gaps or edits/ }).click();
    const dlg = page.getByRole('dialog', { name: 'Log integrity' });
    await expect(dlg.getByText('Recent checks')).toBeVisible();
    await expect(dlg.getByRole('button', { name: 'Check now' })).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    await page.keyboard.press('Escape');
    await expect(dlg).toBeHidden();
  });

  test('an export is made, can be downloaded, and is itself in the log', async ({ page }) => {
    await page.goto('/activity');
    await waitForFonts(page);
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const dlg = page.getByRole('dialog', { name: 'Export activity log' });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(/Exporting the log is itself logged/)).toBeVisible();
    await dlg.getByLabel('Period').selectOption('7d');
    await dlg.getByLabel('JSON with chain proof').check();
    await assertNoSeriousA11yViolations(page);
    const before = await dlg.getByRole('button', { name: 'Download' }).count();
    await dlg.getByRole('button', { name: 'Start export' }).click();
    // The newest export is the first row; wait until it has finished
    await expect(dlg.getByText('Preparing…')).toHaveCount(0, { timeout: 30_000 });
    await expect(dlg.getByRole('row')).toHaveCount(Math.min(5, before + 1) + 1, { timeout: 30_000 });
    const download = dlg.getByRole('button', { name: 'Download' }).first();
    await expect(download).toBeVisible({ timeout: 30_000 });
    const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
    expect(file.suggestedFilename()).toMatch(/^activity-log-.*\.json$/);
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('searchbox', { name: 'Search activity' }).fill('export of');
    await expect(page.getByRole('region', { name: 'Activity entries' }).getByText(/Requested JSON export of/).first()).toBeVisible();
  });
});
