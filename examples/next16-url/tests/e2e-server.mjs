import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { startServer } from '../../shared/servers.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NEXT_BIN = createRequire(path.join(root, 'package.json')).resolve('next/dist/bin/next')

export default async function startE2eServer() {
  const server = await startServer({
    name: 'e2e next16-url next start',
    args: (port) => [NEXT_BIN, 'start', '-p', String(port)],
    cwd: root,
    env: { NODE_ENV: 'production', TZ: 'Pacific/Kiritimati' },
    readyPath: '/en',
  })
  process.env.E2E_PORT = String(server.port)
  return () => server.stop()
}
