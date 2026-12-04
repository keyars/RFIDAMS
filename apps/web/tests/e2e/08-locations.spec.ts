import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  waitForFonts,
} from './helpers/screenshot';

test.describe('08 · Live PostgreSQL Locations Hierarchy, CRUD, Move, Tag/ZPL & CSV Import', () => {
  test('loads live tree & KPIs, creates/edits/replaces tag/downloads ZPL/moves/deactivates room, tests Level names, Export CSV, Import+Revert, and View Assets deep-link', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const suffix = `${Date.now().toString().slice(-5)}${Math.floor(Math.random() * 90 + 10)}`;
    const roomCode = `DXB-E2E-${suffix}`;
    const roomName = `E2E Lab ${suffix}`;
    const roomNameEdited = `E2E Lab Updated ${suffix}`;

    await page.goto('/locations');
    await waitForFonts(page);

    // 1. Live PostgreSQL tree & default Floor 3 detail loaded
    await expect(page.getByRole('heading', { name: 'Locations' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/6 branches · \d+ locations/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('heading', { name: 'Floor 3', level: 2 })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText('DXB-TA-F03').first()).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    // 2. Export live Locations CSV
    const [csvDl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export CSV' }).click(),
    ]);
    expect(csvDl.suggestedFilename()).toMatch(/^rfidams-locations-\d{4}-\d{2}-\d{2}\.csv$/);
    const csvContent = await readFile((await csvDl.path())!, 'utf8');
    expect(csvContent).toContain('DXB-TA-F03');

    // 3. Level names modal opens with live DB counts & passes axe-core
    await page.getByRole('button', { name: 'Level names' }).click();
    const levelsDialog = page.getByRole('dialog', { name: 'Location level names' });
    await expect(levelsDialog).toBeVisible();
    await expect(levelsDialog.getByLabel('Level 1 name')).toHaveValue('Branch');
    await assertNoSeriousA11yViolations(page);
    await levelsDialog.getByRole('button', { name: 'Cancel' }).click();

    // 4. Add a new child room inside Floor 3 -> persisted in PostgreSQL
    await page.getByRole('button', { name: /\+ Add room/i }).click();
    const addDialog = page.getByRole('dialog', { name: /Add room in Floor 3/i });
    await expect(addDialog).toBeVisible();
    await addDialog.getByLabel(/Code/).fill(roomCode);
    await addDialog.getByLabel(/Name/).fill(roomName);
    await addDialog.getByRole('button', { name: /^Add room$/i }).click();
    await expect(addDialog).toBeHidden({ timeout: 10_000 });
    await expect(page.getByRole('heading', { name: roomName, level: 2 })).toBeVisible({
      timeout: 10_000,
    });

    // 5. Edit the room name -> persisted in PostgreSQL
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const editDialog = page.getByRole('dialog', { name: new RegExp(`Edit ${roomName}`) });
    await expect(editDialog).toBeVisible();
    await editDialog.getByLabel(/Name/).fill(roomNameEdited);
    await editDialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(editDialog).toBeHidden({ timeout: 10_000 });
    await expect(page.getByRole('heading', { name: roomNameEdited, level: 2 })).toBeVisible({
      timeout: 10_000,
    });

    // 6. Replace location tag & Download real Zebra ZPL label
    await page.getByRole('button', { name: 'Replace tag' }).click();
    const tagDialog = page.getByRole('dialog', { name: 'Replace location tag' });
    await expect(tagDialog).toBeVisible();
    await tagDialog.getByRole('button', { name: 'Replace tag' }).click();
    await expect(tagDialog).toBeHidden({ timeout: 10_000 });

    const [zplDl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download tag ZPL' }).click(),
    ]);
    expect(zplDl.suggestedFilename()).toBe(`LOC-${roomCode}.zpl`);
    const zplText = await readFile((await zplDl.path())!, 'utf8');
    expect(zplText).toContain('^XA');
    expect(zplText).toContain(roomCode);
    expect(zplText).toContain('^XZ');

    // 7. Move the room with typed code confirmation -> verify ltree move succeeded
    await page.getByRole('button', { name: 'Move to…' }).click();
    const moveDialog = page.getByRole('dialog', { name: new RegExp(`Move ${roomNameEdited}`) });
    await expect(moveDialog).toBeVisible();
    const confirmMoveBtn = moveDialog.getByRole('button', { name: /Move with 0 assets/i });
    await expect(confirmMoveBtn).toBeDisabled();
    await moveDialog.getByLabel(/Type the location code/).fill(roomCode);
    await expect(confirmMoveBtn).toBeEnabled();
    await confirmMoveBtn.click();
    await expect(moveDialog).toBeHidden({ timeout: 10_000 });
    await expect(page.getByRole('status')).toContainText(/Moved/i, { timeout: 10_000 });

    // 8. Deactivate empty test room via Edit modal (keeps active baseline clean)
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const editDialog2 = page.getByRole('dialog', { name: new RegExp(`Edit ${roomNameEdited}`) });
    await expect(editDialog2).toBeVisible();
    await editDialog2.getByRole('button', { name: 'Deactivate', exact: true }).click();
    await expect(editDialog2).toBeHidden({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Reactivate' })).toBeVisible({ timeout: 10_000 });

    // 9. Import locations CSV: dry-run preview -> commit -> revert with Revert Key
    await page.getByRole('button', { name: 'Import locations' }).click();
    const impDialog = page.getByRole('dialog', { name: 'Import locations (CSV)' });
    await expect(impDialog).toBeVisible();
    const importCode = `IMP-E2E-${suffix}`;
    await impDialog
      .getByLabel(/Or paste CSV content/i)
      .fill(
        `Code,Name,Type,Parent Code,Audit Frequency Days,Create Tag,Notes\n${importCode},Imported Room ${suffix},room,DXB-TA-F03,14,yes,E2E import`,
      );
    await impDialog.getByRole('button', { name: 'Preview import' }).click();
    await expect(impDialog).toContainText('1 valid', { timeout: 10_000 });
    await impDialog.getByRole('button', { name: /Confirm & Import \(1\)/i }).click();
    const revertKeyEl = impDialog.getByTestId('location-import-revert-key');
    await expect(revertKeyEl).toBeVisible({ timeout: 10_000 });
    const revertKey = ((await revertKeyEl.textContent()) ?? '').trim();
    expect(revertKey).toMatch(/^REV-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    await impDialog.getByLabel(/Revert this import/i).fill(revertKey);
    await impDialog.getByRole('button', { name: 'Revert import' }).click();
    await expect(impDialog).toContainText('Reverted 1 location(s)', { timeout: 10_000 });
    await impDialog.getByText('Close', { exact: true }).click();

    // 10. Navigate to Floor 3 and click "View assets" -> opens filtered live Assets Register
    await page.goto('/locations/DXB-TA-F03');
    await expect(page.getByRole('heading', { name: 'Floor 3', level: 2 })).toBeVisible({
      timeout: 10_000,
    });
    await page.getByRole('link', { name: 'View assets' }).click();
    await expect(page).toHaveURL(/\/assets\?departmentId=/);
    await expect(page.getByTestId('active-filter-pills')).toContainText('Department: Floor 3', {
      timeout: 10_000,
    });
  });
});
