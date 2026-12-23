import { defineConfig } from '@playwright/test';

// Screen tests: the real UI in a real browser, at the size of the app's window.
// Run them with `npm run test:screens`. They use the Google Chrome that is
// already installed, so Playwright's own browsers need not be downloaded.

// Not Vite's usual 1420, so the tests also run while the app is open in development.
const PORT = 1421;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: process.env['CI'] !== undefined,
  // A test that only passes the second time hides a bug: no retries.
  retries: 0,
  workers: 4,
  reporter: 'list',
  timeout: 30_000,
  expect: { timeout: 7_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    channel: 'chrome',
    // As in src-tauri/tauri.conf.json.
    viewport: { width: 480, height: 220 },
    actionTimeout: 7_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
  },
});
