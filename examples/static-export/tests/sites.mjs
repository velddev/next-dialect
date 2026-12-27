import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer } from '../../shared/servers.mjs'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const SITES = [
  { name: 'default', folder: 'out', mount: '', portVariable: 'E2E_DEFAULT_PORT', notFoundLookup: 'nearest-404' },
  { name: 'basePath and distDir', folder: 'dist', mount: '/docs', portVariable: 'E2E_PREFIXED_PORT', notFoundLookup: 'nearest-404' },
]

export const ROOT_404_SITES = [
  { ...SITES[0], name: 'default, root 404.html only', portVariable: 'E2E_DEFAULT_ROOT_404_PORT', notFoundLookup: 'root-404' },
  { ...SITES[1], name: 'basePath and distDir, root 404.html only', portVariable: 'E2E_PREFIXED_ROOT_404_PORT', notFoundLookup: 'root-404' },
]

export const TRAILING_SLASH_SITE = {
  name: 'trailingSlash',
  folder: 'trailing-slash/out',
  mount: '',
  portVariable: 'E2E_TRAILING_SLASH_PORT',
  notFoundLookup: 'nearest-404',
}

export const serveSite = ({ name, folder, mount, notFoundLookup }) =>
  startServer({
    name: `static files, ${name}`,
    args: () => ['../shared/static-server.mjs', folder, mount, notFoundLookup],
    cwd: root,
    readyPath: mount + '/en',
  })
