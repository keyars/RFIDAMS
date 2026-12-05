import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  waitForFonts,
} from './helpers/screenshot';

test.describe.serial('03 · Live PostgreSQL Dashboard & Customize widgets', () => {
  test('renders live DB KPIs, branch filtering, GL widget persistence, export, and passes axe-core', async ({
    page,
  }, testInfo) => {
    await page.goto('/');
    await waitForFonts(page);

    // 1. Live PostgreSQL metrics loaded (no mock data!)
    await expect(page.getByText('LIVE DB')).toBeVisible();
    // Expected figures come from the same API the page reads, so added data does not break the test
    const all = await (await page.request.get('/api/dashboard?branch=all')).json();
    const dubai = await (await page.request.get('/api/dashboard?branch=DXB')).json();
    await expect(page.getByText(all.kpis[0].value, { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(all.kpis[1].value, { exact: true }).first()).toBeVisible();
    await expect(page.getByText(all.missingTotal.toLocaleString('en-US')).first()).toBeVisible();
    await expect(page.getByText(/handhelds? scanning now/)).toBeVisible();

    // Zero horizontal overflow & zero serious/critical axe-core violations
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    // 2. Branch switcher filters live PostgreSQL data dynamically (All branches -> Dubai HQ)
    await page.getByRole('button', { name: /All branches/ }).click();
    await page.getByRole('menuitem', { name: /Dubai HQ/ }).click();
    await expect(page.getByText(dubai.kpis[0].value, { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: /Dubai HQ/ })).toBeVisible();

    // Switch back to All branches
    await page.getByRole('button', { name: /Dubai HQ/ }).click();
    await page.getByRole('menuitem', { name: /All branches/ }).click();
    await expect(page.getByText(all.kpis[0].value, { exact: true })).toBeVisible();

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
      const recentSwitch = drawer.getByRole('switch', { name: 'Show Recent activity' });
      if ((await recentSwitch.getAttribute('aria-checked')) === 'true') {
        await recentSwitch.click();
      }
      await drawer.getByRole('button', { name: 'Save layout' }).click();
      await expect(drawer).toBeHidden();

      // Verify Value by GL account widget displays live DB GL book values
      await expect(page.getByRole('heading', { name: 'Value by GL account' })).toBeVisible();
      await expect(page.getByText('1520 · IT Hardware')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Recent activity' })).toBeHidden();

      // Reload browser -> layout restored from PostgreSQL app.dashboard_layouts!
      await page.reload();
      await waitForFonts(page);
      await expect(page.getByRole('heading', { name: 'Value by GL account' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Recent activity' })).toBeHidden();

      // Reset to default so subsequent runs start clean
      await page.getByRole('button', { name: 'Customize widgets' }).click();
      const drawer2 = page.getByRole('dialog', { name: 'Customize widgets' });
      await drawer2.getByRole('button', { name: 'Reset to default' }).click();
      await expect(drawer2).toBeHidden();
      await expect(page.getByRole('heading', { name: 'Recent activity' })).toBeVisible();
    } else {
      await drawer.getByRole('button', { name: 'Cancel' }).click();
      await expect(drawer).toBeHidden();
    }

    // 4. Live Export PDF modal -> real binary PDF download for All branches AND Selected branches
    await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
    const exportDialog = page.getByRole('dialog', { name: 'Export Dashboard PDF' });
    await expect(exportDialog).toBeVisible();
    await assertNoSeriousA11yViolations(page);

    const [allDownload] = await Promise.all([
      page.waitForEvent('download'),
      exportDialog.getByRole('button', { name: 'Download PDF' }).click(),
    ]);
    expect(allDownload.suggestedFilename()).toMatch(/^rfidams-dashboard-all-branches-\d{4}-\d{2}-\d{2}\.pdf$/);
    const allPath = await allDownload.path();
    expect(allPath).toBeTruthy();
    const allBytes = await readFile(allPath!);
    expect(allBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(allBytes.length).toBeGreaterThan(4000);
    await expect(page.getByRole('status')).toContainText('Dashboard PDF downloaded (All Branches');

    // Now test Selected branches (Dubai HQ + Abu Dhabi)
    await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
    const exportDialog2 = page.getByRole('dialog', { name: 'Export Dashboard PDF' });
    await expect(exportDialog2).toBeVisible();
    await exportDialog2.getByRole('radio', { name: /Selected branches/i }).check();
    await exportDialog2.getByRole('button', { name: 'Clear' }).click();
    await exportDialog2.getByRole('checkbox', { name: 'Dubai HQ' }).check();
    await exportDialog2.getByRole('checkbox', { name: 'Abu Dhabi' }).check();
    const [selDownload] = await Promise.all([
      page.waitForEvent('download'),
      exportDialog2.getByRole('button', { name: 'Download PDF' }).click(),
    ]);
    expect(selDownload.suggestedFilename()).toMatch(/^rfidams-dashboard-2-branches-\d{4}-\d{2}-\d{2}\.pdf$/);
    const selPath = await selDownload.path();
    expect(selPath).toBeTruthy();
    const selBytes = await readFile(selPath!);
    expect(selBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(selBytes.length).toBeGreaterThan(4000);
    await expect(page.getByRole('status')).toContainText('Dashboard PDF downloaded');
  });

  test('renders 6 KPI cards & 6 Quick Actions in single rows and resets scrollY to 0 on every navigation', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForFonts(page);
    await expect(page.getByTestId('dashboard-kpi-grid')).toBeVisible();
    await expect(page.getByTestId('dashboard-quick-actions-grid')).toBeVisible();

    // 1. All 6 KPI Data Cards sit in ONE single row, and all 6 Quick Actions sit in ONE single row
    const kpiTops = await page
      .getByTestId('dashboard-kpi-grid')
      .locator('> *')
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    expect(kpiTops).toHaveLength(6);
    expect(new Set(kpiTops).size).toBe(1);

    const quickTops = await page
      .getByTestId('dashboard-quick-actions-grid')
      .locator('> a')
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    expect(quickTops).toHaveLength(6);
    expect(new Set(quickTops).size).toBe(1);

    // 2. Clicking ANY Quick Action after scrolling down opens destination page freshly at scrollY = 0
    const quickChecks: Array<{ name: string; urlPattern: RegExp; expectedHeading: RegExp }> = [
      { name: 'Add asset', urlPattern: /\/assets\/new$/, expectedHeading: /Add asset/i },
      { name: 'Import assets', urlPattern: /\/assets\/import$/, expectedHeading: /Import assets/i },
      { name: 'Download ZPL tags', urlPattern: /\/tags\/print$/, expectedHeading: /Print tags/i },
      { name: 'Plan an audit', urlPattern: /\/audits\/plans\?modal=new-plan/, expectedHeading: /New audit plan/i },
      { name: 'New watchlist', urlPattern: /\/missing\/watchlists\?modal=new-watchlist/, expectedHeading: /New watchlist/i },
      { name: 'Enrol handheld', urlPattern: /\/devices\/enrolment\?modal=enrol/, expectedHeading: /Enrol a handheld/i },
    ];

    for (const qc of quickChecks) {
      await page.goto('/');
      await waitForFonts(page);
      await page.evaluate(() => window.scrollTo(0, 650));
      await page.getByTestId('dashboard-quick-actions-grid').getByRole('link', { name: qc.name }).click();
      await expect(page).toHaveURL(qc.urlPattern);
      const scrollY = await page.evaluate(() => window.scrollY);
      expect(scrollY).toBe(0);
      await expect(page.getByRole('heading', { name: qc.expectedHeading }).first()).toBeVisible();
    }

    // 3. Clicking Sidebar links while scrolled down also opens destination freshly at scrollY = 0
    await page.goto('/');
    await waitForFonts(page);
    await page.evaluate(() => window.scrollTo(0, 650));
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Assets' }).click();
    await expect(page).toHaveURL(/\/assets$/);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('every Dashboard card and item drills into the right filtered list (incl. "Other" category)', async ({
    page,
  }) => {
    // KPI card -> Missing assets view
    await page.goto('/');
    await waitForFonts(page);
    await page.getByTestId('dashboard-kpi-grid').getByRole('link', { name: /Missing assets/ }).click();
    await expect(page).toHaveURL(/\/assets\?view=missing/);
    await expect(page.getByRole('tab', { name: /Missing/ })).toHaveAttribute('aria-selected', 'true');

    // Tagging donut legend -> No label
    await page.goto('/');
    await waitForFonts(page);
    await page.getByRole('link', { name: /No label/ }).first().click();
    await expect(page).toHaveURL(/\/assets\?tagState=not_tagged/);

    // Assets by category -> "Other" -> Assets filtered by the grouped categories
    await page.goto('/');
    await waitForFonts(page);
    await page.getByRole('link', { name: /^Other\b/ }).first().click();
    await expect(page).toHaveURL(/\/assets\?categoryIds=.+&categoryLabel=Other/);
    await expect(page.getByText(/Categories/).first()).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Filter by category' })).toContainText(/Category: Other/);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    // "Other includes" chip -> single category
    await page.goto('/');
    await waitForFonts(page);
    const chip = page.getByTestId('dashboard-other-breakdown').getByRole('link').first();
    await chip.click();
    await expect(page).toHaveURL(/\/assets\?categoryId=/);

    // "Missing assets by age" bar -> Assets Missing tab filtered to that age bucket
    const { aging } = await (await page.request.get('/api/dashboard')).json();
    const bar = aging.find((a: { name: string }) => a.name === '31–90 days') as { name: string; value: string };
    await page.goto('/');
    await waitForFonts(page);
    await page.getByRole('link', { name: new RegExp(`${bar.name}\\s*${bar.value}`) }).click();
    await expect(page).toHaveURL(/\/assets\?view=missing&missingAge=31-90/);
    await expect(page.getByText(new RegExp(`${bar.name} \\(${bar.value}\\)`))).toBeVisible();
  });
});
