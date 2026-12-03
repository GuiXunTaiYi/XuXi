import { defineConfig, devices } from '@playwright/test';

/**
 * Smoke tests against the production build at the 390×844 design viewport.
 * Uses Playwright's bundled Chromium (`npx playwright install chromium`), or a
 * system browser via PLAYWRIGHT_CHROMIUM_PATH (e.g. /usr/bin/chromium).
 */
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;
const PORT = 4174;

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: true,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 390, height: 844 },
    locale: 'zh-CN',
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [
    { name: 'mobile-light', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, colorScheme: 'light' } },
    { name: 'mobile-dark', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' } },
  ],
  webServer: {
    command: `pnpm exec vite build && pnpm exec vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
