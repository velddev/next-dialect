import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { withDialect, DIALECT_CONFIG, TURBOPACK_GLOB, turbopackRules } from '../src/config.mjs'

const require_ = createRequire(import.meta.url)
const LOADER = require_.resolve('../src/loader.cjs')
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
const dialect = { locales: ['en', 'nl'], messages: FIXTURES, types: false }

test('turbopack: one rule per bundle, browser = client, everything else = server', () => {
  const rules = withDialect({}, dialect).turbopack.rules[TURBOPACK_GLOB]
  assert.deepEqual(rules, turbopackRules())
  const [client, server] = rules
  assert.deepEqual(client.loaders, [{ loader: LOADER, options: { target: 'client' } }])
  assert.deepEqual(server.loaders, [{ loader: LOADER, options: { target: 'server' } }])
  assert.equal(client.condition.all[1], 'browser')
  assert.deepEqual(server.condition.all[1], { not: 'browser' })
})

test('turbopack: node_modules and foreign code are excluded from both rules', () => {
  for (const { condition } of turbopackRules()) {
    const appSource = condition.all[0].all
    assert.deepEqual(appSource[0], { not: 'foreign' })
    assert.ok(appSource[1].not.path.test('/repo/node_modules/lib/index.js'))
    assert.ok(!appSource[1].not.path.test('/repo/app/[locale]/page.tsx'))
  }
})

test('turbopack: glob covers every extension the webpack rule does', () => {
  for (const ext of ['js', 'jsx', 'mjs', 'ts', 'tsx', 'mts']) {
    assert.ok(TURBOPACK_GLOB.includes(ext), ext)
    assert.ok(/\.(m?[jt]sx?)$/.test('file.' + ext), ext)
  }
})

test('turbopack: user config is merged, not replaced', () => {
  const svg = { loaders: ['@svgr/webpack'], as: '*.js' }
  const userSameGlob = { loaders: ['user-loader'] }
  const cfg = withDialect(
    {
      turbopack: {
        resolveAlias: { foo: './bar' },
        rules: { '*.svg': svg, [TURBOPACK_GLOB]: userSameGlob },
      },
    },
    dialect
  )
  assert.deepEqual(cfg.turbopack.resolveAlias, { foo: './bar' })
  assert.equal(cfg.turbopack.rules['*.svg'], svg)
  assert.deepEqual(cfg.turbopack.rules[TURBOPACK_GLOB], [...turbopackRules(), userSameGlob])
})

test('webpack: the pre-loader is still pushed and the user hook still runs', () => {
  let userRan = false
  const cfg = withDialect(
    {
      webpack: (config) => {
        userRan = true
        return config
      },
    },
    dialect
  )
  const config = cfg.webpack({ module: { rules: [] } }, {})
  assert.ok(userRan)
  assert.deepEqual(config.module.rules, [
    { test: /\.(m?[jt]sx?)$/, exclude: /node_modules/, enforce: 'pre', use: [{ loader: LOADER }] },
  ])
})

test('babel compiler front-end registers no bundler rules', () => {
  const cfg = withDialect({}, { ...dialect, compiler: 'babel' })
  assert.equal(cfg.turbopack, undefined)
  assert.equal(cfg.webpack, undefined)
})

test('dialect settings ride on a symbol, invisible to Next config validation', () => {
  const cfg = withDialect({ output: 'export' }, dialect)
  assert.deepEqual(cfg[DIALECT_CONFIG].locales, ['en', 'nl'])
  assert.deepEqual(Object.keys(cfg).sort(), ['output', 'transpilePackages', 'turbopack', 'webpack'])
  assert.equal(process.env.DIALECT_MESSAGES, FIXTURES)
})

test('dialect settings survive a plugin that spreads the config', () => {
  const withPlugin = (config) => ({ ...config, env: { PLUGIN: '1' } })
  assert.deepEqual(withPlugin(withDialect({}, dialect))[DIALECT_CONFIG].locales, ['en', 'nl'])
})

test('CLI finds the dialect settings through a spreading plugin wrapper', () => {
  const cwd = path.join(FIXTURES, 'wrapped-config')
  const cli = fileURLToPath(new URL('../bin/next-dialect.mjs', import.meta.url))
  const run = spawnSync(process.execPath, [cli, 'not-a-command'], { cwd, encoding: 'utf8' })
  assert.doesNotMatch(run.stderr, /must use withDialect/)
  assert.match(run.stderr, /usage: next-dialect <build\|start\|types>/)
  assert.equal(run.status, 1)
})

function runLoader(context, source) {
  const dialectLoader = require_('../src/loader.cjs')
  const dependencies = []
  return new Promise((resolve, reject) => {
    dialectLoader.call(
      {
        resourcePath: '/app/components/Widget.tsx',
        addDependency: (f) => dependencies.push(f),
        async: () => (err, code) => (err ? reject(err) : resolve({ code, dependencies })),
        ...context,
      },
      source
    )
  })
}

const CLIENT_SOURCE = "'use client'\nimport { t } from 'next-dialect'\nconst n: number = 1\nexport const L = () => t('plain')\n"

test('loader: turbopack options pick the client bundle and keep TS syntax for SWC', async () => {
  process.env.NODE_ENV = 'production'
  const { code, dependencies } = await runLoader({ getOptions: () => ({ target: 'client' }) }, CLIENT_SOURCE)
  assert.match(code, /\\u0001plain\\u0001|\u0001plain\u0001/)
  assert.match(code, /const n: number = 1/)
  assert.deepEqual(dependencies, [path.join(FIXTURES, 'en.json'), path.join(FIXTURES, 'nl.json')])
})

test('loader: turbopack server option leaves t() for the server runtime', async () => {
  const { code } = await runLoader({ getOptions: () => ({ target: 'server' }) }, CLIENT_SOURCE)
  assert.match(code, /t\('plain'\)/)
})

test('loader: without options the webpack layer decides', async () => {
  const browser = await runLoader({ getOptions: () => ({}), _module: { layer: 'app-pages-browser' } }, CLIENT_SOURCE)
  assert.doesNotMatch(browser.code, /t\('plain'\)/)
  const ssr = await runLoader({ getOptions: () => ({}), _module: { layer: 'ssr' } }, CLIENT_SOURCE)
  assert.match(ssr.code, /t\('plain'\)/)
})

const LAYOUT = {
  resourcePath: '/repo/app/[locale]/layout.jsx',
  getOptions: () => ({ target: 'server' }),
}
const LAYOUT_SOURCE = 'export default function Layout({ children }) {\n  return children\n}\n'
const STAMP = /"next-dialect catalogs [^"]+"/

async function inNodeEnv(value, fn) {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = value
  try {
    return await fn()
  } finally {
    process.env.NODE_ENV = previous
  }
}

test('loader: dev segment entries carry a catalog stamp that changes with any locale catalog', async () => {
  const nl = path.join(FIXTURES, 'nl.json')
  const { atime, mtime } = fs.statSync(nl)
  try {
    const before = await inNodeEnv('development', () => runLoader(LAYOUT, LAYOUT_SOURCE))
    assert.match(before.code, STAMP)
    fs.utimesSync(nl, atime, new Date(mtime.getTime() + 60_000))
    const after = await inNodeEnv('development', () => runLoader(LAYOUT, LAYOUT_SOURCE))
    assert.match(after.code, STAMP)
    assert.notEqual(after.code.match(STAMP)[0], before.code.match(STAMP)[0])
  } finally {
    fs.utimesSync(nl, atime, mtime)
  }
})

test('loader: no catalog stamp in production or outside server segment entries', async () => {
  const prod = await inNodeEnv('production', () => runLoader(LAYOUT, LAYOUT_SOURCE))
  assert.doesNotMatch(prod.code, STAMP)
  const client = await inNodeEnv('development', () =>
    runLoader({ ...LAYOUT, getOptions: () => ({ target: 'client' }) }, LAYOUT_SOURCE)
  )
  assert.doesNotMatch(client.code, STAMP)
  const component = await inNodeEnv('development', () =>
    runLoader({ ...LAYOUT, resourcePath: '/repo/components/Widget.jsx' }, CLIENT_SOURCE.replace(': number', ''))
  )
  assert.doesNotMatch(component.code, STAMP)
})
