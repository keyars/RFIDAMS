import crypto from 'node:crypto';
import { test, expect, request as playwrightRequest, type Page } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

/** Runs against live data: it creates what it needs and stops, cancels or rejects it again. */

function totp(secret: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of secret) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = crypto.createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function open(page: Page, url: string) {
  await page.goto(url);
  await waitForFonts(page);
  await expect(page.getByRole('heading', { name: 'Missing assets' })).toBeVisible();
}

const workbenchRows = (page: Page) => page.getByRole('region', { name: 'Missing assets' }).locator('tbody tr');

/** Dubai HQ rows with nothing pending, so Omar (its Branch Manager) is the first approver. */
async function selectFreshDubaiRow(page: Page): Promise<string> {
  await expect(workbenchRows(page).first()).toBeVisible();
  const filtered = page.waitForResponse((r) => r.url().includes('/api/missing/cases?') && r.url().includes('branchId=') && r.url().includes('sort=days_desc'));
  await page.getByLabel('Sort').selectOption('days_desc');
  await page.getByLabel('Filter by branch').selectOption({ label: 'Dubai HQ' });
  await filtered;
  const row = workbenchRows(page).filter({ hasText: 'Investigating' }).first();
  const box = row.getByRole('checkbox');
  const code = (await box.getAttribute('aria-label'))!.replace('Select ', '');
  await box.check();
  await expect(page.getByText('1 selected')).toBeVisible();
  return code;
}

test('Missing workbench shows live counts, filters by age and exports', async ({ page }) => {
  await open(page, '/missing/workbench');
  await expect(page.getByText(/assets are marked Recovered automatically when any handheld reads them/)).toBeVisible();
  await expect(workbenchRows(page).first()).toBeVisible();

  const summary = await (await page.request.get('/api/missing/summary')).json();
  const total = summary.kpis.missingNow.toLocaleString('en-US');
  await expect(page.getByRole('button', { name: `All · ${total}` })).toBeVisible();
  await expect(page.getByRole('navigation').getByText(total, { exact: true })).toBeVisible();

  const bucket = summary.ages[summary.ages.length - 1];
  await page.getByRole('button', { name: new RegExp(`^${bucket.label} ·`) }).click();
  await expect(page.getByText(new RegExp(`of ${bucket.count.toLocaleString('en-US')} ·`))).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);
});

test('A watchlist can be created from a selection and stopped', async ({ page }) => {
  await open(page, '/missing/workbench');
  await selectFreshDubaiRow(page);
  const name = `E2E watch ${Date.now()}`;
  await page.getByRole('button', { name: 'Add to watchlist' }).click();
  const dialog = page.getByRole('dialog', { name: 'New watchlist' });
  await dialog.getByLabel('Name').fill(name);
  await expect(dialog.getByText(/1 asset\(s\) now/)).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  await dialog.getByRole('button', { name: 'Create and push to handhelds' }).click();
  await expect(page.getByText(`Watchlist "${name}" created`, { exact: false })).toBeVisible();

  await page.getByRole('tab', { name: /Watchlists/ }).click();
  // The tab counts every watchlist against the open cases, so it can take a few seconds on a large register
  await expect(page.getByRole('region', { name })).toContainText('Active', { timeout: 20_000 });
  await assertNoSeriousA11yViolations(page);
  await page.getByRole('button', { name: `Stop watching ${name}` }).click();
  await expect(page.getByRole('region', { name })).toContainText('Stopped', { timeout: 20_000 });
});

test('A write-off request is sent, seen by its approver and rejected back to the workbench', async ({ page, baseURL }) => {
  await open(page, '/missing/workbench');
  const assetCode = await selectFreshDubaiRow(page);
  await page.getByRole('button', { name: 'Request write-off' }).click();
  const dialog = page.getByRole('dialog', { name: 'Request write-off' });
  await expect(dialog.getByText('Book value to write off')).toBeVisible();
  await expect(dialog.getByText('Finance', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Send for approval' })).toBeDisabled();
  await dialog.getByLabel(/Reason/).selectOption({ index: 1 });
  await assertNoSeriousA11yViolations(page);
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  const sent = page.getByText(/WO-\d+ sent for approval\./);
  await expect(sent).toBeVisible();
  const code = /WO-\d+/.exec(await sent.innerText())![0];
  await expect(workbenchRows(page).filter({ hasText: assetCode })).toContainText('Write-off requested');

  // The requester cannot approve their own request
  await page.getByRole('tab', { name: /Write-offs/ }).click();
  await page.getByRole('button', { name: `Open ${code}` }).click();
  const own = page.getByRole('dialog', { name: code });
  await expect(own.getByText(/You made this request/)).toBeVisible();
  await expect(own.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await assertNoSeriousA11yViolations(page);
  await page.keyboard.press('Escape');

  // The Branch Manager rejects it
  const api = await playwrightRequest.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const login = await api.post('/api/auth/login', { data: { email: 'omar.haddad@company.example', password: process.env.DEV_SEED_PASSWORD || 'Admin@RFID2026!' } });
  expect(login.ok()).toBeTruthy();
  expect((await api.post('/api/auth/mfa/verify', { data: { code: totp('OMARHADDADDEV2FAOMARHADDADDEV2FA') } })).ok()).toBeTruthy();
  const list = await (await api.get('/api/missing/writeoffs')).json();
  const mine = list.items.find((w: { code: string }) => w.code === code);
  expect(mine.canDecide).toBe(true);
  expect((await api.post(`/api/missing/writeoffs/${mine.id}/decision`, { data: { decision: 'rejected', comment: 'E2E: keep looking.' } })).ok()).toBeTruthy();
  await api.dispose();

  await page.reload();
  await expect(page.getByRole('row').filter({ hasText: code })).toContainText('Rejected');
});

test('Action windows, other tabs and the dashboard deep link work', async ({ page }) => {
  await open(page, '/missing/workbench');
  await selectFreshDubaiRow(page);

  await page.getByRole('button', { name: 'Re-audit location' }).click();
  await expect(page.getByRole('dialog', { name: 'Re-audit location' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Mark recovered' }).click();
  const recover = page.getByRole('dialog', { name: 'Mark recovered' });
  await expect(recover.getByRole('button', { name: 'Mark recovered' })).toBeDisabled();
  await assertNoSeriousA11yViolations(page);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Set reason' }).click();
  await expect(page.getByRole('dialog', { name: 'Set missing reason' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Missing rules' }).click();
  const rules = page.getByRole('dialog', { name: 'Missing rules' });
  await expect(rules.getByLabel('Approval step 1')).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  await page.keyboard.press('Escape');

  await page.getByRole('tab', { name: /Recovered/ }).click();
  await expect(page.getByRole('region', { name: 'Recovered assets' })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  await open(page, '/missing/watchlists?modal=new-watchlist');
  await expect(page.getByRole('dialog', { name: 'New watchlist' })).toBeVisible();
});
