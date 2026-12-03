import { defineConfig, devices } from '@playwright/test';

const authStorageState = 'playwright/.auth/admin.json';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  },
  expect: {
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.01,
      animations: 'disabled',
    },
  },
  projects: [
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
    },
    {
      name: 'design-parity',
      dependencies: ['setup'],
      testIgnore: /auth\.setup\.ts/,
      snapshotPathTemplate: '{testDir}/../../../../docs/design/screenshots/{arg}{ext}',
      use: {
        ...devices['Desktop Chrome'],
        storageState: authStorageState,
        viewport: { width: 1480, height: 1392 },
        deviceScaleFactor: 1,
        launchOptions: {
          args: ['--disable-features=OverlayScrollbar'],
        },
      },
    },
    {
      name: 'viewport-1480',
      dependencies: ['setup'],
      testIgnore: /auth\.setup\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        storageState: authStorageState,
        viewport: { width: 1480, height: 1500 },
        deviceScaleFactor: 1,
      },
    },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
    timeout: 60000,
  },
});
