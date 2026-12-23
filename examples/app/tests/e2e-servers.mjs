import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { startServer } from '../../shared/servers.mjs'
import { moveStandalone, startStandalone } from '../../shared/standalone.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NEXT_BIN = createRequire(path.join(root, 'package.json')).resolve('next/dist/bin/next')

export default async function startE2eServers() {
  const standalone = moveStandalone(root)
  const [staticServer, ssrServer, standaloneServer] = await Promise.all([
    startServer({ name: 'e2e static', args: () => ['../shared/static-server.mjs', 'out'], cwd: root, readyPath: '/en' }),
    startServer({
      name: 'e2e next start + createDialectProxy',
      args: (port) => [NEXT_BIN, 'start', '-p', String(port)],
      cwd: root,
      env: { NODE_ENV: 'production', DIALECT_SSR: '1', TZ: 'Pacific/Kiritimati' },
      readyPath: '/en',
    }),
    startStandalone({ name: 'e2e standalone + createDialectProxy', standalone, readyPath: '/en' }),
  ])
  process.env.E2E_STATIC_PORT = String(staticServer.port)
  process.env.E2E_SSR_PORT = String(ssrServer.port)
  process.env.E2E_STANDALONE_PORT = String(standaloneServer.port)
  return async () => {
    await Promise.all([staticServer.stop(), ssrServer.stop(), standaloneServer.stop()])
    standalone.remove()
  }
}
