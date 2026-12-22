import assert from 'node:assert/strict'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { root } from './sites.mjs'

const NEXT_BIN = createRequire(path.join(root, 'package.json')).resolve('next/dist/bin/next')

const build = spawnSync(process.execPath, [NEXT_BIN, 'build', ...process.argv.slice(2)], {
  cwd: root,
  env: { ...process.env, EXPORT_ROUTE_LOCALES: 'en', EXPORT_DIST_DIR: 'dist/missing-locale' },
  encoding: 'utf8',
})
const output = build.stdout + build.stderr
assert.notEqual(build.status, 0, output)
assert.match(output, /\[next-dialect\] output: 'export' needs a page for every locale[^\n]* leaves out nl\./)
console.log('  ok  next build fails and names the locale that has no pages')
