import path from 'node:path'
import { createRequire } from 'node:module'
import { startServer } from '../../shared/servers.mjs'
import { root } from './app-root.mjs'

const NEXT_BIN = createRequire(import.meta.url).resolve('next/dist/bin/next')

export default async function startE2eServer() {
  const server = await startServer({
    name: 'e2e next16-url next start',
    args: (port) => [NEXT_BIN, 'start', '-p', String(port)],
    cwd: root,
    env: { NODE_ENV: 'production' },
    readyPath: '/en',
  })
  process.env.E2E_PORT = String(server.port)
  return () => server.stop()
}
