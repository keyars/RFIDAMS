import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

/** Runs against live data: figures are read from the same API the page uses, and saved views it makes are removed. */

async function check(page: Page) {
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);
}

async function open(page: Page, path: string, title: string) {
  await page.goto(path);
  await waitForFonts(page);
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
}

test('The catalogue lists every report and search narrows it', async ({ page }) => {
  await open(page, '/reports', 'Reports');
  const catalogue = await (await page.request.get('/api/reports')).json();
  const reports = catalogue.groups.flatMap((g: { reports: Array<{ title: string }> }) => g.reports);
  expect(reports).toHaveLength(28);
  for (const r of reports) await expect(page.getByRole('button', { name: r.title, exact: false }).first()).toBeVisible();
  await check(page);

  await page.getByRole('searchbox', { name: 'Find a report' }).fill('warranty');
  await expect(page.getByRole('button', { name: /Warranty and certificate expiry/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Asset register/ })).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Find a report' }).fill('no such report');
  await expect(page.getByText('No reports match your search.')).toBeVisible();
});

test('A graph report shows live figures, exports, prints and opens its windows', async ({ page }) => {
  await open(page, '/reports', 'Reports');
  await page.getByRole('button', { name: /Audit coverage and accuracy by branch/ }).click();
  await expect(page.getByRole('heading', { name: 'Audit coverage and accuracy by branch', level: 1 })).toBeVisible();
  const summary = await (await page.request.get('/api/reports/audit_coverage_by_branch/summary')).json();
  await expect(page.getByRole('img', { name: new RegExp(summary.charts[0].title) })).toBeVisible();
  await expect(page.getByRole('region', { name: summary.tables[0].title }).getByRole('row')).toHaveCount(summary.tables[0].rows.length + 2);
  await check(page);

  await page.getByRole('button', { name: 'Schedule email' }).click();
  const schedule = page.getByRole('dialog', { name: 'Schedule email' });
  await expect(schedule.getByText(/the file is never attached/)).toBeVisible();
  await expect(schedule.getByRole('button', { name: 'Save schedule' })).toBeDisabled();
  await assertNoSeriousA11yViolations(page);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export report' });
  await expect(dialog.getByText(/Cells starting with = \+ - @ are made safe/)).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  await dialog.getByRole('radio', { name: 'PDF' }).check();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Start export' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.pdf$/);
  expect((await readFile((await file.path())!)).subarray(0, 5).toString('ascii')).toBe('%PDF-');

  const href = await page.getByRole('link', { name: 'Print', exact: true }).getAttribute('href');
  await page.addInitScript(() => {
    window.print = () => document.body.setAttribute('data-printed', 'yes');
  });
  await page.goto(href!);
  await expect(page.locator('body[data-printed="yes"]')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByRole('heading', { name: /Audit coverage and accuracy/, level: 1 })).toBeVisible();
});

test('A list report pages and sorts on the server', async ({ page }) => {
  await open(page, '/reports/asset_register', 'Asset register');
  const rows = page.getByRole('region', { name: 'Assets' }).locator('tbody tr');
  await expect(rows.first()).toBeVisible();
  const first = await rows.count();
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect.poll(() => rows.count()).toBeGreaterThan(first);
  const header = page.getByRole('columnheader', { name: 'Name' });
  await header.getByRole('button').click();
  await expect(header).toHaveAttribute('aria-sort', 'ascending');
  await check(page);
});

test('A detail report asks for a record first', async ({ page }) => {
  await open(page, '/reports/asset_history', 'Asset history');
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toHaveCount(0);
  const results = page.getByRole('group', { name: 'Asset results' }).getByRole('button');
  const label = await results.first().innerText();
  await results.first().click();
  await expect(page.getByRole('heading', { name: label, level: 2 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeVisible();
  await check(page);
});

test('A saved view can be reopened and removed, and exports are listed', async ({ page }) => {
  const name = `E2E view ${Date.now()}`;
  await open(page, '/reports/missing_assets_aging', 'Missing assets with aging');
  await page.getByRole('button', { name: 'Save view' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save view' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('button', { name: 'Save view' }).click();
  await expect(page.getByText(`Saved "${name}".`)).toBeVisible();

  await page.getByRole('tab', { name: 'Saved and scheduled' }).click();
  await expect(page.getByRole('heading', { name: 'Saved and scheduled' })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toContainText('Not scheduled');
  await check(page);
  await row.getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { name: 'Missing assets with aging', level: 1 })).toBeVisible();

  await page.getByRole('tab', { name: 'Saved and scheduled' }).click();
  await row.getByRole('button', { name: `Delete ${name}` }).click();
  await row.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(row).toHaveCount(0);

  await page.getByRole('tab', { name: 'Exports' }).click();
  await expect(page.getByRole('heading', { name: 'Exports' })).toBeVisible();
  await expect(page.getByText(/Exports are kept for 7 days/)).toBeVisible();
  await check(page);
});
