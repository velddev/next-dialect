import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const babelrc = path.join(root, '.babelrc')
const NEXT_BIN = createRequire(path.join(root, 'package.json')).resolve('next/dist/bin/next')

fs.writeFileSync(babelrc, JSON.stringify({ presets: ['next/babel'], plugins: ['next-dialect/babel'] }))
try {
  const { status } = spawnSync(process.execPath, [NEXT_BIN, 'build', ...process.argv.slice(2)], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, EXAMPLE_COMPILER: 'babel' },
  })
  process.exitCode = status ?? 1
} finally {
  fs.rmSync(babelrc, { force: true })
}
