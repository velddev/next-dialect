import path from 'node:path'
import { createRequire } from 'node:module'
import { startServer } from '../../shared/servers.mjs'
import { moveStandalone, startStandalone } from '../../shared/standalone.mjs'
import { root } from './app-root.mjs'

const NEXT_BIN = createRequire(import.meta.url).resolve('next/dist/bin/next')

export default async function startE2eServers() {
  const standalone = moveStandalone(root)
  const [server, standaloneServer] = await Promise.all([
    startServer({
      name: 'e2e next16-url next start',
      args: (port) => [NEXT_BIN, 'start', '-p', String(port)],
      cwd: root,
      env: { NODE_ENV: 'production', TZ: 'Pacific/Kiritimati' },
      readyPath: '/en',
    }),
    startStandalone({ name: 'e2e next16-url standalone', standalone, readyPath: '/en' }),
  ])
  process.env.E2E_PORT = String(server.port)
  process.env.E2E_STANDALONE_PORT = String(standaloneServer.port)
  return async () => {
    await Promise.all([server.stop(), standaloneServer.stop()])
    standalone.remove()
  }
}
