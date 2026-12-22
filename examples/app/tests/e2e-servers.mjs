import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { startServer } from '../../shared/servers.mjs'
import { moveStandalone, startStandalone } from '../../shared/standalone.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NEXT_BIN = createRequire(path.join(root, 'package.json')).resolve('next/dist/bin/next')
const CLI = path.join(root, '..', '..', 'node_modules', 'next-dialect', 'bin', 'next-dialect.mjs')

export default async function startE2eServers() {
  const standalone = moveStandalone(root)
  const [staticServer, ssrServer, nextProxyServer, standaloneServer] = await Promise.all([
    startServer({ name: 'e2e static', args: () => ['scripts/serve.mjs', 'dist'], cwd: root, readyPath: '/en/' }),
    startServer({
      name: 'e2e ssr',
      args: () => [CLI, 'start'],
      cwd: root,
      env: { DIALECT_SSR: '1', TZ: 'Pacific/Kiritimati' },
      readyPath: '/en/',
    }),
    startServer({
      name: 'e2e next start + createDialectProxy',
      args: (port) => [NEXT_BIN, 'start', '-p', String(port)],
      cwd: root,
      env: { NODE_ENV: 'production', DIALECT_SSR: '1', DIALECT_NEXT_PROXY: '1' },
      readyPath: '/en',
    }),
    startStandalone({ name: 'e2e standalone + createDialectProxy', standalone, readyPath: '/en' }),
  ])
  process.env.E2E_STATIC_PORT = String(staticServer.port)
  process.env.E2E_SSR_PORT = String(ssrServer.port)
  process.env.E2E_NEXT_PROXY_PORT = String(nextProxyServer.port)
  process.env.E2E_STANDALONE_PORT = String(standaloneServer.port)
  return async () => {
    await Promise.all([staticServer.stop(), ssrServer.stop(), nextProxyServer.stop(), standaloneServer.stop()])
    standalone.remove()
  }
}
