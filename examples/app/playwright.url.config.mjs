import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e-url',
  timeout: 30_000,
  fullyParallel: true,
  reporter: [['list']],
  webServer: {
    command: 'node ../../node_modules/next/dist/bin/next start -p 4730',
    port: 4730,
    env: { DIALECT_SSR: '1', DIALECT_URL: '1' },
    reuseExistingServer: true,
  },
})
