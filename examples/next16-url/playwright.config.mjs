import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  fullyParallel: true,
  reporter: [['list']],
  webServer: {
    command: 'next start -p 4740',
    port: 4740,
    reuseExistingServer: true,
  },
})
