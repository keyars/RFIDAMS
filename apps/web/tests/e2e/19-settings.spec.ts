import { expect, test, type Page } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

const run = Date.now().toString(36);
const nav = (page: Page, name: RegExp) => page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name });

test.describe.serial('19 · Settings on live data', () => {
  test('shows every section from the database with no sample data', async ({ page }) => {
    await page.goto('/settings/company');
    await waitForFonts(page);
    const live = await (await page.request.get('/api/settings')).json();
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 }).or(page.getByRole('heading', { name: 'Company', level: 1 }))).toBeVisible();
    await expect(page.getByLabel('Company name')).toHaveValue(live.company.name);
    await expect(page.getByLabel('Currency')).toBeDisabled(); // assets already have values
    await expect(page.getByText('Sample data')).toHaveCount(0);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    await nav(page, /Numbering/).click();
    await expect(page.getByRole('region', { name: 'Asset ID' })).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    await nav(page, /Audit rules/).click();
    await expect(page.getByLabel('Default audit frequency in days')).toHaveValue(String(live.audit.defaultFrequencyDays));
    await assertNoSeriousA11yViolations(page);
    await nav(page, /Security/).click();
    await expect(page.getByLabel('Minimum password length')).toHaveValue(String(live.security.web.passwordMinLength));
    await assertNoSeriousA11yViolations(page);
    await nav(page, /Notifications/).click();
    await expect(page.getByRole('group', { name: 'Missing' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Channel status' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send me a test' })).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    await nav(page, /Integrations/).click();
    await expect(page.getByRole('region', { name: 'API keys' })).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    await nav(page, /Data and backups/).click();
    await expect(page.getByRole('region', { name: 'Backups' })).toBeVisible();
    await assertNoSeriousA11yViolations(page);
  });

  test('saves an audit rule, warns about unsaved edits, discards, and writes history', async ({ page }) => {
    await page.goto('/settings/audit-rules');
    await waitForFonts(page);
    const field = page.getByLabel('Default audit frequency in days');
    const original = await field.inputValue();
    const changed = String(Number(original) === 41 ? 42 : 41);
    await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await field.fill(changed);
    await expect(page.getByText('You have unsaved changes.')).toBeVisible();
    await page.getByRole('button', { name: 'Discard' }).click();
    await expect(field).toHaveValue(original);

    await field.fill(changed);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Audit rules saved.')).toBeVisible();
    await expect(field).toHaveValue(changed);
    await expect(page.getByRole('region', { name: 'Recent changes' }).getByText(/Default audit frequency days/).first()).toBeVisible();
    await assertNoSeriousA11yViolations(page);

    // put it back
    await field.fill(original);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Audit rules saved.')).toBeVisible();
    await expect(field).toHaveValue(original);
  });

  test('numbering shows a live example and refuses a bad pattern', async ({ page }) => {
    await page.goto('/settings/numbering');
    await waitForFonts(page);
    const card = page.getByRole('region', { name: 'Issue' });
    const pattern = card.getByLabel('Issue pattern');
    const original = await pattern.inputValue();
    await pattern.fill('NOPE');
    await expect(card.getByText(/seq/).first()).toBeVisible();
    await expect(card.getByRole('button', { name: 'Save' })).toBeDisabled();
    await pattern.fill('ISS/{yyyy}/{seq:5}');
    await expect(card.getByText(/ISS\/\d{4}\/\d{5}/)).toBeVisible();
    await pattern.fill(original);
    await assertNoSeriousA11yViolations(page);
  });

  test('creates an API key shown once, then revokes it', async ({ page }) => {
    await page.goto('/settings/integrations');
    await waitForFonts(page);
    await page.getByRole('button', { name: '+ Create key' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create API key' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Create key' })).toBeDisabled();
    await assertNoSeriousA11yViolations(page);
    await dialog.getByLabel('Name').fill(`E2E key ${run}`);
    await dialog.getByRole('checkbox', { name: 'Read locations' }).check();
    await dialog.getByRole('button', { name: 'Create key' }).click();

    const shown = page.getByRole('dialog', { name: 'API key created' });
    await expect(shown).toBeVisible();
    const key = (await shown.locator('span', { hasText: /^rak_/ }).first().innerText()).trim();
    expect(key).toMatch(/^rak_[A-Za-z0-9_-]{30,}$/);
    await expect(shown.getByText(/shown once/i)).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    await shown.getByRole('button', { name: 'Done' }).click();

    const row = page.getByRole('row', { name: new RegExp(`E2E key ${run}`) });
    await expect(row).toBeVisible();
    await expect(row).toContainText(key.slice(0, 8));
    await expect(page.getByText(key)).toHaveCount(0); // never shown again

    const call = (k: string) => page.request.get('/api/v1/locations?pageSize=1', { headers: { authorization: `Bearer ${k}` } });
    expect((await call(key)).status()).toBe(200);
    page.once('dialog', (d) => void d.accept());
    await row.getByRole('button', { name: 'Revoke' }).click();
    await expect(row.getByText('Revoked')).toBeVisible();
    expect((await call(key)).status()).toBe(401);
  });

  test('adds a webhook (secret shown once), refuses a private address, removes it', async ({ page }) => {
    await page.goto('/settings/integrations');
    await waitForFonts(page);
    await page.getByRole('button', { name: '+ Add webhook' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add webhook' });
    await assertNoSeriousA11yViolations(page);
    await dialog.getByLabel('Address').fill('https://10.0.0.5/hook');
    await dialog.getByRole('checkbox', { name: /An asset is created/ }).check();
    await dialog.getByRole('button', { name: 'Add webhook' }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();

    await dialog.getByLabel('Address').fill(`https://203.0.113.77/e2e-${run}`);
    await dialog.getByRole('button', { name: 'Add webhook' }).click();
    const shown = page.getByRole('dialog', { name: 'Webhook added' });
    await expect(shown.getByText(/^whsec_/)).toBeVisible();
    await shown.getByRole('button', { name: 'Done' }).click();

    const row = page.getByRole('row', { name: new RegExp(`e2e-${run}`) });
    await expect(row).toBeVisible();
    await expect(page.getByText(/whsec_/)).toHaveCount(0);
    page.once('dialog', (d) => void d.accept());
    await row.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByRole('row', { name: new RegExp(`e2e-${run}`) })).toHaveCount(0);
  });

  test('data and backups: says honestly when no backup job exists, and builds an export', async ({ page }) => {
    await page.goto('/settings/data-and-backups');
    await waitForFonts(page);
    const info = await (await page.request.get('/api/settings/data')).json();
    if (!info.backup) await expect(page.getByText(/No backup job is configured/)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Restore' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);
    const recent = info.exports.some((e: { at: string }) => Date.now() - new Date(e.at).getTime() < 10 * 60_000);
    if (!recent) {
      await page.getByRole('button', { name: 'Make an export' }).click();
      await expect(page.getByRole('button', { name: 'Download' }).first()).toBeVisible({ timeout: 90_000 });
    }
  });
});
