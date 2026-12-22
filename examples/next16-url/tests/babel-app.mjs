import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { exampleRoot } from './app-root.mjs'

const EXAMPLE_APP = path.join('..', '.next16-url-babel')
const COMPILER_DEPENDENT_TESTS = 'switching.locales.by.URL|client-side.navigation|ICU.plural|force-dynamic|a.passed.t|not-found.page|templates.keep'
const app = path.join(exampleRoot, EXAMPLE_APP)
const require_ = createRequire(path.join(exampleRoot, 'package.json'))
const NEXT_BIN = require_.resolve('next/dist/bin/next')
const PLAYWRIGHT_BIN = require_.resolve('@playwright/test/cli')

function run(args, cwd, env = {}) {
  const { status } = spawnSync(process.execPath, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, EXAMPLE_APP, EXAMPLE_COMPILER: 'babel', ...env },
  })
  if (status !== 0) process.exit(status ?? 1)
}

fs.rmSync(app, { recursive: true, force: true })
for (const source of ['app', 'components', 'proxy.js', 'next.config.ts']) {
  fs.cpSync(path.join(exampleRoot, source), path.join(app, source), { recursive: true })
}
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
fs.writeFileSync(path.join(app, '.babelrc'), JSON.stringify({ presets: ['next/babel'], plugins: ['next-dialect/babel'] }))

for (const STANDALONE of ['', '1']) run([NEXT_BIN, 'build', ...process.argv.slice(2)], app, { STANDALONE })
run([path.join('tests', 'http.mjs')], exampleRoot)
run([PLAYWRIGHT_BIN, 'test', '--grep', COMPILER_DEPENDENT_TESTS], exampleRoot)
