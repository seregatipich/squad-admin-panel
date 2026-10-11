import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright setup for the mocked specs in `e2e/mocked/`: no live panel, no
 * Postgres, no Redis. It starts `next dev` against a stub API
 * (`e2e/mocked/stub-api.mjs`) that answers only the server-side session
 * lookup; everything the browser requests is mocked per test with `page.route`.
 *
 * Run with `pnpm --filter @squad/web test:e2e:mocked`. The first page visit
 * compiles it on demand, hence the generous timeouts.
 */
const WEB_PORT = Number(process.env.MOCKED_WEB_PORT ?? 3107);
const API_PORT = Number(process.env.MOCKED_API_PORT ?? 4107);

export default defineConfig({
  testDir: './e2e/mocked',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node e2e/mocked/stub-api.mjs',
      url: `http://127.0.0.1:${API_PORT}/api/v1/setup/status`,
      env: { MOCKED_API_PORT: String(API_PORT) },
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'pnpm dev',
      url: `http://localhost:${WEB_PORT}/login`,
      env: {
        PORT: String(WEB_PORT),
        API_URL: `http://127.0.0.1:${API_PORT}`,
        NEXT_TELEMETRY_DISABLED: '1',
      },
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
