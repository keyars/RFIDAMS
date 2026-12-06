import { expect, test } from '@playwright/test';
import { assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

test.describe.serial('21 · Public links, QR codes and the asset label', () => {
  let company = '';
  let asset = { id: '', code: '' };

  test('settings: public links can be switched on and off, with an example link', async ({ page }) => {
    await page.goto('/settings/public-links');
    await waitForFonts(page);
    const s = await (await page.request.get('/api/settings')).json();
    company = s.company.code;
    const a = (await (await page.request.get('/api/assets?page=1&pageSize=3&view=all')).json()).items[0];
    asset = { id: a.id, code: a.assetCode };
    const toggle = page.getByLabel('Labels hold a public web link');
    await expect(toggle).toBeChecked();
    await expect(page.getByTestId('public-link-example')).toContainText(`/q/${company}/AST/`);
    await page.getByLabel('Public address').fill('not a url');
    await expect(page.getByText(/Enter an address such as/)).toBeVisible();
    await page.getByLabel('Public address').fill('');
    await assertNoSeriousA11yViolations(page);
  });

  test('anyone can open the asset and location pages without signing in', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    await page.goto(`/q/${company}/AST/${asset.code}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByTestId('public-status')).toBeVisible();
    await expect(page.getByText('Cost', { exact: false })).toHaveCount(0);
    await expect(page.getByRole('link', { name: /sign in to open the full record/ })).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    await page.goto(`/q/${company}/AST/nothing-here-123`);
    await expect(page.getByRole('heading', { name: 'This page is not available' })).toBeVisible();
    await ctx.close();
  });

  test('the asset RFID Tag tab shows the label in a chosen format, prints and downloads ZPL', async ({ page }) => {
    await page.goto(`/assets/${asset.id}/tags`);
    await waitForFonts(page);
    const card = page.getByTestId('asset-label-card');
    await expect(card).toBeVisible();
    await expect(card.getByTestId('label-preview')).toBeVisible();
    await expect(card.getByText(new RegExp(`/q/${company}/AST/`))).toBeVisible();
    const options = await card.getByLabel('Tag format').locator('option').count();
    expect(options).toBeGreaterThan(0);
    // Print opens the browser's print window: stub it so the test can see it was asked for
    await page.evaluate(() => {
      const proto = HTMLIFrameElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'contentWindow')!;
      (window as any).__printed = 0;
      Object.defineProperty(proto, 'contentWindow', { get() { const w = desc.get!.call(this); if (w && !w.__stub) { w.__stub = true; w.print = () => { (window as any).__printed += 1; w.onafterprint?.(); }; } return w; } });
    });
    await card.getByRole('button', { name: 'Print label' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__printed)).toBe(1);
    await expect(page.getByText(/The print window was opened/)).toBeVisible();
    const zpl = card.getByRole('button', { name: 'Download ZPL' });
    if (await zpl.isEnabled()) {
      const [file] = await Promise.all([page.waitForEvent('download'), zpl.click()]);
      expect(file.suggestedFilename()).toBe(`${asset.code}.zpl`);
    }
    await assertNoSeriousA11yViolations(page);
  });

  test('switching public links off closes the page for everyone', async ({ page, browser }) => {
    const cur = (await (await page.request.get('/api/settings')).json()).publicLinks;
    const off = await page.request.put('/api/settings/public-links', { data: { ...cur, enabled: false } });
    expect(off.ok()).toBeTruthy();
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const anon = await ctx.newPage();
    await anon.goto(`/q/${company}/AST/${asset.code}`);
    await expect(anon.getByRole('heading', { name: 'This page is not available' })).toBeVisible();
    await ctx.close();
    await page.goto(`/assets/${asset.id}/tags`);
    await expect(page.getByTestId('asset-label-card').getByText(/Public links are off/)).toBeVisible();
    const now = (await (await page.request.get('/api/settings')).json()).publicLinks;
    await page.request.put('/api/settings/public-links', { data: { ...now, enabled: true } });
  });
});
