import { defineConfig } from '@playwright/test'

// Assumes both flows are built (npm run build && npm run build:ssr).
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  fullyParallel: true,
  reporter: [['list']],
  globalSetup: './tests/e2e-servers.mjs',
})
