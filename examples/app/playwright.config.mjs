import { defineConfig } from '@playwright/test'
import { e2ePorts } from './tests/ports.mjs'

const { staticPort, ssrPort } = await e2ePorts()

// Assumes both flows are built (npm run build && npm run build:ssr).
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  fullyParallel: true,
  reporter: [['list']],
  webServer: [
    {
      command: 'node scripts/serve.mjs dist',
      port: Number(staticPort),
      env: { PORT: staticPort },
      reuseExistingServer: false,
    },
    {
      command: 'node ../../node_modules/next-dialect/bin/next-dialect.mjs start',
      port: Number(ssrPort),
      env: { PORT: ssrPort, DIALECT_SSR: '1' },
      reuseExistingServer: false,
    },
  ],
})
