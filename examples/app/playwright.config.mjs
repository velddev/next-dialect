import { defineConfig } from '@playwright/test'

// Assumes both flows are built (npm run build && npm run build:ssr).
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 240_000,
  expect: { timeout: 60_000 },
  fullyParallel: true,
  workers: 2,
  reporter: [['list']],
  globalSetup: './tests/e2e-servers.mjs',
})
