import { defineConfig } from '@playwright/test'
import { runPorts } from './tests/ports.mjs'

const ports = await runPorts(['STATIC', 'SSR', 'NEXT_PROXY'])

// Assumes both flows are built (npm run build && npm run build:ssr).
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  reporter: [['list']],
  webServer: [
    {
      command: 'node scripts/serve.mjs dist',
      port: ports.STATIC,
      env: { PORT: String(ports.STATIC) },
      reuseExistingServer: false,
    },
    {
      command: 'node ../../node_modules/next-dialect/bin/next-dialect.mjs start',
      port: ports.SSR,
      env: { PORT: String(ports.SSR), DIALECT_SSR: '1' },
      reuseExistingServer: false,
    },
    {
      command: `node ../../node_modules/next/dist/bin/next start -p ${ports.NEXT_PROXY}`,
      port: ports.NEXT_PROXY,
      env: { DIALECT_SSR: '1', DIALECT_NEXT_PROXY: '1' },
      reuseExistingServer: false,
    },
  ],
})
