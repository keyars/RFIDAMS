import { execFileSync } from 'node:child_process';
import path from 'node:path';
import crypto from 'node:crypto';
import { expect, request as playwrightRequest, test, type Page } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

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

const API_DIR = path.resolve(process.cwd(), '../api');
const sim = (...args: string[]) => execFileSync('npm', ['run', '-s', 'sim:handheld', '--', ...args], { cwd: API_DIR, encoding: 'utf8' });
const open = async (page: Page, url: string) => {
  await page.goto(url);
  await waitForFonts(page);
};

test('Devices shows the live fleet, filters it and opens a handheld', async ({ page }) => {
  await open(page, '/devices/handhelds');
  await expect(page.getByRole('heading', { name: 'Handhelds', level: 1 })).toBeVisible();
  const summary = await (await page.request.get('/api/devices/summary')).json();
  await expect(page.getByRole('button', { name: new RegExp(`^Online ${summary.online}\\b`) })).toBeVisible();
  await expect(page.getByText(`of ${summary.total} handhelds`)).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  // A status card filters the table to the same count
  await page.getByRole('button', { name: new RegExp(`^Disabled ${summary.disabled}\\b`) }).click();
  await expect(page.getByRole('region', { name: 'Handhelds' }).locator('tbody tr')).toHaveCount(summary.disabled);
  await page.getByRole('button', { name: new RegExp(`^Disabled ${summary.disabled}\\b`) }).click();

  // The top bar branch is the filter
  const dubai = summary.branches.find((b: { name: string }) => b.name === 'Dubai HQ');
  const inDubai = await (await page.request.get(`/api/devices/summary?branchId=${dubai.id}`)).json();
  await page.getByRole('combobox', { name: 'Filter by branch' }).selectOption(dubai.id);
  await expect(page.getByRole('button', { name: /Dubai HQ/ })).toBeVisible();
  await expect(page.getByText(`of ${inDubai.total} handhelds`)).toBeVisible();
  await page.getByRole('combobox', { name: 'Filter by branch' }).selectOption('');

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^handhelds-.*\.csv$/);

  const first = page.getByRole('region', { name: 'Handhelds' }).locator('tbody tr a').first();
  const name = await first.innerText();
  await first.click();
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Remote settings' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recent activity on this handheld' })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);
});

test('enrols a handheld, changes it, wipes it with a second person', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'viewport-1480', 'changes data');
  test.setTimeout(120_000);
  const name = `CW-E2E-${Date.now() % 1_000_000}`;

  await open(page, '/devices/enrolment?modal=enrol');
  const enrol = page.getByRole('dialog', { name: 'Enrol a handheld' });
  await enrol.getByLabel('Branch').selectOption({ label: 'Dubai HQ' });
  await enrol.getByLabel('Device name').fill(name);
  await enrol.getByRole('button', { name: 'Create enrolment code' }).click();
  const code = (await enrol.getByTestId('enrol-code').innerText()).trim();
  await expect(enrol.getByRole('img', { name: /QR code/ })).toBeVisible();
  await assertNoSeriousA11yViolations(page);

  // The simulated handheld uses the code; the window notices and offers approval
  sim('enrol', code, '--serial', name.replace('CW-', 'SN'));
  await enrol.getByRole('button', { name: 'Approve handheld' }).click({ timeout: 15_000 });
  await expect(page.getByRole('status').filter({ hasText: `${name} is approved` })).toBeVisible();
  sim('signin');
  sim('heartbeat', '--battery', '64');

  await open(page, '/devices/handhelds');
  await page.getByRole('searchbox', { name: 'Search handhelds' }).fill(name);
  await page.getByRole('link', { name }).click();
  await expect(page.getByText('64%', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign user out' }).click();
  await expect(page.getByRole('button', { name: 'Sign user out' })).toBeHidden();

  await page.getByLabel('RFID read power').selectOption('26');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Applied at next sync')).toBeVisible();
  await expect(page.getByLabel('RFID read power')).toHaveValue('26');

  await page.getByRole('button', { name: 'Disable or wipe' }).click();
  const dialog = page.getByRole('dialog', { name: 'Disable or wipe handheld' });
  await assertNoSeriousA11yViolations(page);
  await dialog.getByRole('radio', { name: /Wipe app data/ }).check();
  await dialog.getByLabel(/Reason/).fill('End-to-end test');
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText(/Another person must approve it/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve wipe' })).toBeHidden();

  await page.getByRole('button', { name: 'Withdraw request' }).click();
  await expect(page.getByRole('button', { name: 'Enable' })).toBeVisible();

  // The Branch Manager asks, the Company Admin approves on screen, the handheld confirms
  const id = page.url().split('/').pop()!;
  const omar = await playwrightRequest.newContext({ baseURL: testInfo.project.use.baseURL, storageState: { cookies: [], origins: [] } });
  expect((await omar.post('/api/auth/login', { data: { email: 'omar.haddad@company.example', password: process.env.DEV_SEED_PASSWORD || 'Admin@RFID2026!' } })).ok()).toBeTruthy();
  expect((await omar.post('/api/auth/mfa/verify', { data: { code: totp('OMARHADDADDEV2FAOMARHADDADDEV2FA') } })).ok()).toBeTruthy();
  expect((await omar.post(`/api/devices/${id}/wipe-request`, { data: { reason: 'End-to-end test' } })).ok()).toBeTruthy();
  await omar.dispose();

  await page.reload();
  await page.getByRole('button', { name: 'Approve wipe' }).click();
  await expect(page.getByText(/erases its data the next time/)).toBeVisible();
  sim('heartbeat');
  sim('wipe');
  await page.reload();
  await expect(page.getByText('Removed', { exact: true })).toBeVisible();
});

test('shows enrolment codes and app releases; releases refuse a file that is not an APK', async ({ page }, testInfo) => {
  await open(page, '/devices/enrolment');
  await expect(page.getByRole('heading', { name: 'How enrolment works' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Enrolment codes' })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  await page.getByRole('tab', { name: 'App releases' }).click();
  await expect(page.getByText('Minimum allowed version:')).toBeVisible();
  const releases = await (await page.request.get('/api/devices/releases')).json();
  await expect(page.getByRole('heading', { name: `Version ${releases.releases[0].versionName}` })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);

  await page.getByRole('button', { name: 'Upload APK' }).click();
  const upload = page.getByRole('dialog', { name: 'Upload app release' });
  await expect(upload.getByRole('button', { name: 'Start rollout' })).toBeDisabled();
  if (testInfo.project.name === 'viewport-1480') {
    await upload.locator('input[type=file]').setInputFiles({ name: 'not-an-app.apk', mimeType: 'application/vnd.android.package-archive', buffer: Buffer.from('hello') });
    await expect(upload.getByRole('alert')).toBeVisible();
  }
  await assertNoSeriousA11yViolations(page);
});
