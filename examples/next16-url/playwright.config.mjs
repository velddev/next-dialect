import { defineConfig } from '@playwright/test'
import { runPorts } from './tests/ports.mjs'

const { SERVER } = await runPorts(['SERVER'])

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  reporter: [['list']],
  webServer: {
    command: `next start -p ${SERVER}`,
    port: SERVER,
    reuseExistingServer: false,
  },
})
