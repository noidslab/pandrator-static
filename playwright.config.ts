import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests run against the PRODUCTION static build served by the
 * API-less static server. They never start the Python backend (M01.7).
 */
const port = Number(process.env.PANDRATOR_TEST_PORT ?? 4173);

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure'
  },
  webServer: {
    command: `node scripts/serve-static.mjs dist --port ${port} --cross-origin-isolated`,
    port,
    reuseExistingServer: !process.env['CI']
  },
  projects: [{ name: 'chromium' }]
});
