import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scratchParent } from '../../packages/next-dialect/test/scratch.mjs'
import { startServer } from './servers.mjs'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const BIND_FREE_PORT = new URL('./bind-free-port.mjs', import.meta.url).href
const SCRATCH = scratchParent()
const DIST_DIR = '.next-standalone'

export function moveStandalone(appDir) {
  fs.mkdirSync(SCRATCH, { recursive: true })
  const moved = fs.mkdtempSync(path.join(SCRATCH, 'standalone-'))
  fs.cpSync(path.join(appDir, DIST_DIR, 'standalone'), moved, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE })
  const app = path.join(moved, path.relative(repoRoot, appDir))
  return {
    app,
    distDir: path.join(app, DIST_DIR),
    remove: () => fs.rmSync(moved, { recursive: true, force: true }),
  }
}

export async function startStandalone({ name, standalone, readyPath }) {
  const inherited = Object.keys(process.env).filter((key) => key.startsWith('DIALECT_'))
  assert.deepEqual(inherited, [], 'the standalone server must run without dialect settings in its environment')
  return startServer({
    name,
    args: () => ['--import', BIND_FREE_PORT, 'server.js'],
    cwd: standalone.app,
    env: { HOSTNAME: '0.0.0.0', TZ: 'Pacific/Kiritimati' },
    readyPath,
  })
}
