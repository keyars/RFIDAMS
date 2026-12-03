import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  assertNoSeriousA11yViolations,
  expectDesignMatch,
  waitForFonts,
} from './helpers/screenshot';

test.describe('05 · Asset record', () => {
  test('matches default overview, all 7 tabs, More menu, and Report tag damaged window', async ({
    page,
  }, testInfo) => {
    await page.goto('/assets/AST-000412/overview');
    await waitForFonts(page);
    await assertNoHorizontalOverflow(page);
    await assertNoSeriousA11yViolations(page);

    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '06-asset-detail.png');
    }

    // Tabs
    const tabMap: Array<[string, string]> = [
      ['Financial', '06-asset-detail--tab-financial.png'],
      ['Tags', '06-asset-detail--tab-tags.png'],
      ['Timeline', '06-asset-detail--tab-timeline.png'],
      ['Documents (3)', '06-asset-detail--tab-documents-3.png'],
      ['Maintenance', '06-asset-detail--tab-maintenance.png'],
      ['Audits (14)', '06-asset-detail--tab-audits-14.png'],
    ];

    for (const [label, shot] of tabMap) {
      await page.getByRole('tab', { name: label }).click();
      await assertNoSeriousA11yViolations(page);
      if (testInfo.project.name === 'design-parity') {
        await expectDesignMatch(page, shot);
      }
    }

    // Back to Overview + More menu + Report tag damaged window
    await page.getByRole('tab', { name: 'Overview' }).click();
    await page.getByRole('button', { name: 'More ▾' }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '06-asset-detail--more-menu.png');
    }

    await page.getByRole('menuitem', { name: 'Report tag damaged' }).click();
    const dialog = page.getByRole('dialog', { name: 'Report tag damaged' });
    await expect(dialog).toBeVisible();
    await assertNoSeriousA11yViolations(page);
    if (testInfo.project.name === 'design-parity') {
      await expectDesignMatch(page, '06-asset-detail--window-report-tag-damaged.png');
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
});
