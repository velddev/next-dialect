import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer } from '../../shared/servers.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLI = path.join(root, '..', '..', 'node_modules', 'next-dialect', 'bin', 'next-dialect.mjs')

export default async function startE2eServers() {
  const [staticServer, ssrServer] = await Promise.all([
    startServer({ name: 'e2e static', args: () => ['scripts/serve.mjs', 'dist'], cwd: root, readyPath: '/en/' }),
    startServer({
      name: 'e2e ssr',
      args: () => [CLI, 'start'],
      cwd: root,
      env: { DIALECT_SSR: '1' },
      readyPath: '/en/',
    }),
  ])
  process.env.E2E_STATIC_PORT = String(staticServer.port)
  process.env.E2E_SSR_PORT = String(ssrServer.port)
  return async () => {
    await Promise.all([staticServer.stop(), ssrServer.stop()])
  }
}
