import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 240_000,
  expect: { timeout: 60_000 },
  fullyParallel: true,
  reporter: [['list']],
  globalSetup: './tests/e2e-server.mjs',
})
