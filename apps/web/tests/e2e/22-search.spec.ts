import { expect, test } from '@playwright/test';
import { assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

test.describe.serial('22 · Global search', () => {
  let asset = { id: '', code: '', name: '' };
  const box = (page: import('@playwright/test').Page) => page.getByTestId('global-search');

  test('typing shows grouped results, with the typed words marked', async ({ page }) => {
    await page.goto('/');
    await waitForFonts(page);
    const a = (await (await page.request.get('/api/assets?page=1&pageSize=3&view=all')).json()).items[0];
    asset = { id: a.id, code: a.assetCode, name: a.name };
    await box(page).fill(asset.code.slice(0, 6));
    await expect(page.getByTestId('search-panel')).toBeVisible();
    await expect(page.getByTestId('search-option').first()).toBeVisible();
    await expect(page.getByTestId('search-panel').getByRole('group', { name: 'Assets' })).toBeVisible();
    await expect(page.getByTestId('search-panel').locator('mark').first()).toBeVisible();
    await assertNoSeriousA11yViolations(page);
  });

  test('keyboard: arrows move, Enter opens, Escape closes', async ({ page }) => {
    await page.goto('/');
    await box(page).fill(asset.code.slice(0, 6));
    await expect(page.getByTestId('search-option').first()).toBeVisible();
    await box(page).press('ArrowDown');
    await expect(page.getByRole('option', { selected: true })).toHaveCount(1);
    await box(page).press('Enter');
    await expect(page).toHaveURL(/\/(assets|locations|users|devices|masters|operations|tags|missing|audits)\//);
    await page.goto('/');
    await box(page).fill('bed');
    await expect(page.getByTestId('search-panel')).toBeVisible();
    await box(page).press('Escape');
    await expect(page.getByTestId('search-panel')).toBeHidden();
  });

  test('a scan of an exact code opens that asset directly, even before the pause ends', async ({ page }) => {
    await page.goto('/');
    await box(page).fill(asset.code);
    await box(page).press('Enter');
    await expect(page).toHaveURL(new RegExp(`/assets/${asset.id}`));
  });

  test('a scanned label link opens the same asset', async ({ page }) => {
    const s = await (await page.request.get('/api/settings')).json();
    await page.goto('/');
    await box(page).fill(`http://localhost:5173/q/${s.company.code}/AST/${asset.code}`);
    await box(page).press('Enter');
    await expect(page).toHaveURL(new RegExp(`/assets/${asset.id}`));
  });

  test('"/" and Ctrl+K take the cursor to the box; the shortcuts are left alone inside other fields', async ({ page }) => {
    await page.goto('/assets');
    await expect(box(page)).toBeVisible();
    await expect(page.getByRole('searchbox', { name: 'Search assets' })).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('/');
    await expect(box(page)).toBeFocused();
    await page.getByRole('searchbox', { name: 'Search assets' }).click();
    await page.keyboard.type('a/b');
    await expect(page.getByRole('searchbox', { name: 'Search assets' })).toHaveValue('a/b');
    await page.keyboard.press('Control+k');
    await expect(box(page)).toBeFocused();
  });

  test('nothing found says so and offers a way on', async ({ page }) => {
    await page.goto('/');
    await box(page).fill('zzqqxxnothinghere');
    await expect(page.getByTestId('search-empty')).toContainText('Nothing found');
  });

  test('Shift+Enter opens the results page with tabs, paging and the query in the address', async ({ page }) => {
    await page.goto('/');
    await box(page).fill('a');
    await box(page).fill('as');
    await box(page).press('Shift+Enter');
    await expect(page).toHaveURL(/\/search\?q=as/);
    await expect(page.getByRole('tablist', { name: 'Result groups' })).toBeVisible();
    await page.getByRole('tab', { name: /^Assets/ }).click();
    await expect(page).toHaveURL(/type=assets/);
    await expect(page.getByRole('region', { name: 'Assets' }).locator('li').first()).toBeVisible();
    await page.reload();
    await expect(page.getByRole('region', { name: 'Assets' })).toBeVisible();
    await assertNoSeriousA11yViolations(page);
  });

  test('recent searches and opened items show when the box is empty, and can be cleared', async ({ page }) => {
    await page.goto('/');
    await box(page).focus();
    await expect(page.getByTestId('search-panel').getByText('Recent')).toBeVisible();
    await page.getByTestId('search-panel').getByRole('button', { name: 'Clear' }).click();
    await expect(page.getByTestId('search-panel').getByText('Recent')).toBeHidden();
  });

  test('a list page opens with the words from the top bar', async ({ page }) => {
    await page.goto('/masters/categories?q=zzz-no-such-category');
    await expect(page.getByRole('searchbox').first()).toHaveValue('zzz-no-such-category');
  });
});

test.describe('22 · Global search on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 } });
  test('the list fits the screen and nothing runs off the edge', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('global-search').fill('as');
    const panel = page.getByTestId('search-panel');
    await expect(panel).toBeVisible();
    const b = await panel.boundingBox();
    expect(b!.x).toBeGreaterThanOrEqual(0);
    expect(b!.x + b!.width).toBeLessThanOrEqual(390);
  });
});
