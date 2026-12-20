import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000',
    trace: 'on-first-retry',
  },
  webServer: [
    {
      command: 'pnpm --filter @producttruth/api start',
      cwd: '../..',
      port: 4000,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        PERSISTENCE_MODE: 'local-memory',
        QUEUE_MODE: 'in-memory',
        SCRAPING_PROVIDER: 'fixture',
        AI_PROVIDER: 'mock',
        AGENT_ENABLED: 'true',
        MEMORY_ENABLED: 'true',
        MEMORY_USER_PROFILE_ENABLED: 'true',
        MEMORY_WRITE_APPROVAL: 'false',
        API_PORT: '4000',
      },
    },
    {
      command: 'pnpm --filter @producttruth/web start',
      cwd: '../..',
      port: 3000,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        NEXT_PUBLIC_API_URL: 'http://localhost:4000/api/v1',
        API_INTERNAL_URL: 'http://127.0.0.1:4000',
      },
    },
  ],
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(process.env.CI ? {} : { channel: 'msedge' }),
      },
    },
  ],
});
