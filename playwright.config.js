import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests', timeout: 30_000,
  use: { baseURL: 'http://127.0.0.1:4173', channel: process.env.CI ? undefined : 'chrome', viewport: { width: 1440, height: 900 } },
  webServer: { command: 'node scripts/serve.mjs', port: 4173, reuseExistingServer: true },
  reporter: 'line',
});
