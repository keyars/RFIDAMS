import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test, expect, request as playwrightRequest, type APIRequestContext, type Page } from '@playwright/test';
import { assertNoHorizontalOverflow, assertNoSeriousA11yViolations, waitForFonts } from './helpers/screenshot';

/** Runs against live data: it creates its own asset, then receives, cancels and soft-deletes what it made. */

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

async function signIn(baseURL: string, email: string, secret: string): Promise<APIRequestContext> {
  const api = await playwrightRequest.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  expect((await api.post('/api/auth/login', { data: { email, password: process.env.DEV_SEED_PASSWORD || 'Admin@RFID2026!' } })).ok()).toBeTruthy();
  expect((await api.post('/api/auth/mfa/verify', { data: { code: totp(secret) } })).ok()).toBeTruthy();
  return api;
}
const asOmar = (baseURL: string) => signIn(baseURL, 'omar.haddad@company.example', 'OMARHADDADDEV2FAOMARHADDADDEV2FA');
const asLeena = (baseURL: string) => signIn(baseURL, 'leena.george@company.example', 'LEENAGEORGEDEV2FLEENAGEORGEDEV2F');

async function open(page: Page, tab: string, title: string) {
  await page.goto(`/operations/${tab}`);
  await waitForFonts(page);
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
}

async function check(page: Page) {
  await assertNoHorizontalOverflow(page);
  await assertNoSeriousA11yViolations(page);
}

async function ok<T = Record<string, unknown>>(res: Awaited<ReturnType<APIRequestContext['get']>>): Promise<T> {
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()) as T;
}

/** A Dubai HQ asset of our own, tagged on a Dubai handheld. */
async function throwAwayAsset(page: Page) {
  const lookups = await ok<any>(await page.request.get('/api/assets/lookups'));
  const branch = (code: string) => lookups.branches.find((b: { code: string }) => b.code === code);
  const dubai = branch('DXB');
  const room = lookups.locations.find((l: { branchId: string; path: string }) => l.branchId === dubai.id && l.path.includes('.'));
  const created = await ok<any>(
    await page.request.post('/api/assets', {
      data: { name: 'E2E operations asset', categoryId: lookups.categories[0].id, branchId: dubai.id, locationId: room.id, quantity: 1, cost: 100, status: 'in_use' },
    }),
  );
  const id = created.created[0].id as string;
  const { assetCode } = await ok<{ assetCode: string }>(await page.request.get(`/api/assets/${id}`));
  return { id, code: assetCode, dubai, abuDhabi: branch('AUH') };
}

/** A call made by a handheld: signed by the development simulator, which talks to the running API. */
function handheld(deviceId: string, path: string, body: unknown) {
  execFileSync('npm', ['run', '--silent', 'sim:handheld', '--', 'call', deviceId, path, JSON.stringify(body)], { cwd: fileURLToPath(new URL('../../../api', import.meta.url)), stdio: 'pipe' });
}

async function removeAsset(page: Page, id: string) {
  await page.request.post(`/api/assets/${id}/soft-delete`, { data: { reason: 'Browser test cleanup' } });
}

test('Each Operations tab shows live counts, its windows and its export', async ({ page }) => {
  await open(page, 'transfers', 'Transfers');
  const { counts } = await ok<any>(await page.request.get('/api/operations/summary'));
  for (const [name, n] of [['Transfers', counts.transfers], ['Check-outs', counts.checkouts], ['Maintenance', counts.maintenance], ['Disposals', counts.disposals]] as const) {
    await expect(page.getByRole('tab', { name: `${name} ${n.toLocaleString('en-US')}` })).toBeVisible();
  }
  await expect(page.getByRole('region', { name: 'Transfers' })).toBeVisible();
  await check(page);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export' }).click();
  expect((await download).suggestedFilename()).toMatch(/^transfers-.*\.csv$/);

  await page.getByRole('button', { name: '+ New transfer' }).click();
  await expect(page.getByRole('dialog', { name: 'New transfer request' }).getByRole('group', { name: 'Free assets' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Operations rules' }).click();
  const rules = page.getByRole('dialog', { name: 'Operations rules' });
  await expect(rules.getByLabel('Disposal approval, step 2')).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  await page.keyboard.press('Escape');

  await page.getByRole('tab', { name: /Check-outs/ }).click();
  await expect(page.getByRole('region', { name: 'Check-outs' })).toBeVisible();
  await check(page);
  await page.getByRole('button', { name: 'Employee clearance' }).click();
  await expect(page.getByRole('dialog', { name: 'Employee clearance' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  await page.keyboard.press('Escape');

  await page.getByRole('tab', { name: /Maintenance/ }).click();
  await expect(page.getByRole('region', { name: /Maintenance/ }).first()).toBeVisible();
  await check(page);
  await page.getByRole('button', { name: '+ New schedule' }).click();
  await expect(page.getByRole('dialog', { name: 'New maintenance schedule' })).toBeVisible();
  await assertNoSeriousA11yViolations(page);
  await page.keyboard.press('Escape');

  await page.getByRole('tab', { name: /Disposals/ }).click();
  await expect(page.getByRole('heading', { name: 'Rules' })).toBeVisible();
  await expect(page.getByText('Branch Manager, then Finance')).toBeVisible();
  await check(page);
  await page.getByRole('button', { name: '+ New disposal request' }).click();
  await expect(page.getByRole('dialog', { name: 'New disposal request' }).getByRole('button', { name: 'Send for approval' })).toBeDisabled();
  await assertNoSeriousA11yViolations(page);
});

test('A transfer goes from request to received', async ({ page, baseURL }) => {
  await open(page, 'transfers', 'Transfers');
  const a = await throwAwayAsset(page);
  const epc = `E2801160600C${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const { devices } = await ok<{ devices: Array<{ id: string; branchId: string }> }>(await page.request.get('/api/audits/lookups'));
  const deviceFor = (branchId: string) => devices.find((d) => d.branchId === branchId)!.id;
  const dubaiDevice = deviceFor(a.dubai.id);
  const abuDhabiDevice = deviceFor(a.abuDhabi.id);
  handheld(dubaiDevice, '/api/handheld/tags/bind', { assetId: a.id, epc, method: 'scan_to_bind' });

  await page.getByRole('button', { name: '+ New transfer' }).click();
  const dialog = page.getByRole('dialog', { name: 'New transfer request' });
  await dialog.getByRole('combobox', { name: /^From/ }).selectOption({ label: 'Dubai HQ' });
  await dialog.getByRole('combobox', { name: /^To/ }).selectOption(a.abuDhabi.id);
  await dialog.getByLabel('Search assets to add').fill(a.code);
  await dialog.getByRole('checkbox', { name: new RegExp(a.code) }).check();
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText(/TR-\d+ sent for approval\./)).toBeVisible();
  await expect(page.getByText('Waiting approval').first()).toBeVisible();
  const id = page.url().split('/').pop()!;
  await check(page);

  const omar = await asOmar(baseURL!);
  await ok(await omar.post(`/api/operations/transfers/${id}/decision`, { data: { decision: 'approved' } }));
  await omar.dispose();

  handheld(dubaiDevice, `/api/handheld/transfers/${id}/dispatch`, { epcs: [epc] });
  await page.reload();
  await expect(page.getByText('In transit').first()).toBeVisible();

  const target = await ok<any>(await page.request.get('/api/operations/options'));
  const toLocationId = target.locations.find((l: { branchId: string }) => l.branchId === a.abuDhabi.id).id;
  handheld(abuDhabiDevice, `/api/handheld/transfers/${id}/receive`, { epcs: [epc], toLocationId });
  await page.reload();
  await expect(page.getByText('Received').first()).toBeVisible();
  await check(page);
  await removeAsset(page, a.id);
});

test('A disposal needs the Branch Manager, then Finance', async ({ page, baseURL }) => {
  await open(page, 'disposals', 'Disposals');
  const a = await throwAwayAsset(page);

  await page.goto(`/assets/${a.id}`);
  await page.getByRole('button', { name: 'More ▾' }).click();
  await page.getByRole('menuitem', { name: 'Request disposal' }).click();
  const request = page.getByRole('dialog', { name: 'New disposal request' });
  await request.getByLabel('Method').selectOption('scrap');
  await request.getByRole('button', { name: 'Send for approval' }).click();
  const sent = page.getByText(/DS-\d+ sent for approval\./);
  await expect(sent).toBeVisible();
  const code = /DS-\d+/.exec(await sent.innerText())![0];

  await open(page, 'disposals', 'Disposals');
  await page.getByRole('button', { name: code }).click();
  const own = page.getByRole('dialog', { name: `Disposal ${code}` });
  await expect(own.getByText(/You made this request/)).toBeVisible();
  await expect(own.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await assertNoSeriousA11yViolations(page);
  await page.keyboard.press('Escape');

  const list = await ok<any>(await page.request.get(`/api/operations/disposals?q=${code}`));
  const id = list.rows[0].id as string;
  for (const sign of [asOmar, asLeena]) {
    const api = await sign(baseURL!);
    await ok(await api.post(`/api/operations/disposals/${id}/decision`, { data: { decision: 'approved' } }));
    await api.dispose();
  }

  await page.reload();
  await expect(page.getByRole('row').filter({ hasText: code })).toContainText('Approved');
  await page.getByRole('button', { name: code }).click();
  const approved = page.getByRole('dialog', { name: `Disposal ${code}` });
  await expect(approved.getByRole('button', { name: 'Mark disposed' })).toBeDisabled();
  await assertNoSeriousA11yViolations(page);
  await approved.getByLabel('Reason (needed to cancel)').fill('Browser test: cancelled');
  await approved.getByRole('button', { name: 'Cancel request' }).click();
  await expect(approved.getByText('Browser test: cancelled')).toBeVisible();
  await removeAsset(page, a.id);
});
