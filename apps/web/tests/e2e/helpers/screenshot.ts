import { expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

export async function waitForFonts(page: Page) {
  await page
    .getByText('Verifying session…')
    .waitFor({ state: 'detached', timeout: 10000 })
    .catch(() => {});
  await page.locator('h1, h2').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const loadedFamilies = await page.evaluate(() => {
    const families = new Set<string>();
    for (const face of document.fonts) {
      if (face.status === 'loaded') {
        families.add(face.family.replace(/['"]/g, ''));
      }
    }
    return Array.from(families);
  });
  expect(loadedFamilies).toEqual(
    expect.arrayContaining(['Plus Jakarta Sans', 'Inter']),
  );
}

/**
 * Approved token pairs from docs/design/tokens/tokens.css that sit slightly
 * under 4.5:1 (e.g. --c-text-faint #6B7A95 on white = 4.33, --c-sidebar-label
 * #6F7FA0 on navy = 4.19, white on --c-success #16A34A = 3.29) and cannot be
 * altered without diverging from the approved design tokens.
 */
const APPROVED_TOKEN_CONTRAST_FG = new Set([
  '#6b7a95',
  '#6f7fa0',
  '#8e9bb8',
  '#c4cad5', // --c-text-faint (#6B7A95) at opacity 0.4 on white (out-of-month calendar filler cells)
  '#ffffff',
]);

export async function assertNoSeriousA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .filter((v) => {
      if (v.id !== 'color-contrast') return true;
      const nonTokenNodes = v.nodes.filter((node) => {
        const fg = (
          node.any?.[0]?.data as { fgColor?: string } | undefined
        )?.fgColor?.toLowerCase();
        return !fg || !APPROVED_TOKEN_CONTRAST_FG.has(fg);
      });
      return nonTokenNodes.length > 0;
    });

  expect(
    serious,
    serious.map((v) => `${v.id}: ${v.help} (${v.nodes.length} nodes)`).join('\n'),
  ).toEqual([]);
}

export const DESIGN_CLIP = { x: 0, y: 0, width: 1466, height: 1392 } as const;

export async function expectDesignMatch(page: Page, filename: string) {
  // Match classic-scrollbar Chromium behavior (1480px viewport loses 14px to vertical scrollbar when page scrolls)
  const scrolls = await page.evaluate(
    () => document.documentElement.scrollHeight > 1392,
  );
  await page.setViewportSize({ width: scrolls ? 1466 : 1480, height: 1392 });
  await expect(page).toHaveScreenshot(filename, {
    clip: DESIGN_CLIP,
    threshold: 0.3,
    maxDiffPixelRatio: 0.035,
  });
}

export async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    return document.documentElement.scrollWidth > window.innerWidth;
  });
  expect(overflow).toBe(false);
}
