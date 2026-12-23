import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer } from '../../shared/servers.mjs'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const SITES = [
  { name: 'default', folder: 'out', mount: '', portVariable: 'E2E_DEFAULT_PORT' },
  { name: 'basePath and distDir', folder: 'dist', mount: '/docs', portVariable: 'E2E_PREFIXED_PORT' },
]

export const serveSite = ({ name, folder, mount }) =>
  startServer({
    name: `static files, ${name}`,
    args: () => ['../shared/static-server.mjs', folder, mount],
    cwd: root,
    readyPath: mount + '/en',
  })
