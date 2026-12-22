import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { withDialect, DIALECT_CONFIG, TURBOPACK_GLOB, turbopackRules } from '../src/config.mjs'

const require_ = createRequire(import.meta.url)
const { PLUGIN_MISSING } = require_('../src/compiler/babel-stamp.cjs')
const PLUGIN_GUARD = ` require(${JSON.stringify(PLUGIN_MISSING)})\n`
const LOADER = require_.resolve('../src/loader.cjs')
const SCRATCH = path.join(os.homedir(), '.cache', 'next-dialect-tests')
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
const { compilerFingerprint } = require_('../src/compiler/fingerprint.cjs')
const dialect = { locales: ['en', 'nl'], messages: FIXTURES, types: false }
const LOADER_OPTIONS = {
  messages: '../test/fixtures',
  messagesPattern: '{locale}.json',
  locales: ['en', 'nl'],
  defaultLocale: 'en',
  localeParam: 'locale',
}
const TURBOPACK_OPTIONS = { ...LOADER_OPTIONS, compilerFingerprint: compilerFingerprint() }

test('turbopack: one rule per bundle, browser = client, everything else = server', () => {
  const rules = withDialect({}, dialect).turbopack.rules[TURBOPACK_GLOB]
  assert.deepEqual(rules, turbopackRules(TURBOPACK_OPTIONS))
  const [client, server] = rules
  assert.deepEqual(client.loaders, [{ loader: LOADER, options: { ...TURBOPACK_OPTIONS, target: 'client' } }])
  assert.deepEqual(server.loaders, [{ loader: LOADER, options: { ...TURBOPACK_OPTIONS, target: 'server' } }])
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
  assert.deepEqual(cfg.turbopack.rules[TURBOPACK_GLOB], [...turbopackRules(TURBOPACK_OPTIONS), userSameGlob])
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
    {
      test: /\.(m?[jt]sx?)$/,
      exclude: /node_modules/,
      enforce: 'pre',
      use: [{ loader: LOADER, options: JSON.stringify(LOADER_OPTIONS) }],
    },
  ])
})

const webpackLoaderOptions = (cfg) => cfg.webpack({ module: { rules: [] } }, {}).module.rules[0].use[0].options
const turbopackLoaderOptions = (cfg) => cfg.turbopack.rules[TURBOPACK_GLOB].map((rule) => rule.loaders[0].options)
const cacheKeys = (settings) => {
  const cfg = withDialect({}, { ...dialect, ...settings })
  return { webpack: webpackLoaderOptions(cfg), turbopack: JSON.stringify(turbopackLoaderOptions(cfg)) }
}

test('cache key: every setting the compiler reads changes the loader options of both bundlers', () => {
  const base = cacheKeys({})
  assert.equal(typeof base.webpack, 'string', 'webpack keys modules on string options, not on option objects')
  const compiled = {
    messages: path.join(FIXTURES, 'elsewhere'),
    messagesPattern: '{locale}/messages.json',
    locales: ['en', 'nl', 'de'],
    defaultLocale: 'nl',
    localeParam: 'lang',
  }
  for (const [name, value] of Object.entries(compiled)) {
    const changed = cacheKeys({ [name]: value })
    assert.notEqual(changed.webpack, base.webpack, name)
    assert.notEqual(changed.turbopack, base.turbopack, name)
  }
})

test('cache key: settings the compiler never reads, and an unchanged config, keep the cache', () => {
  const base = cacheKeys({})
  const runtimeOnly = { localeSource: 'url', localePrefix: 'as-needed', detection: { cookie: 'LANG' } }
  assert.deepEqual(cacheKeys({}), base)
  for (const [name, value] of Object.entries(runtimeOnly)) assert.deepEqual(cacheKeys({ [name]: value }), base, name)
})

test('cache key: holds no absolute path and tells apart one relative path seen from two folders', () => {
  assert.ok(!cacheKeys({}).webpack.includes(path.dirname(LOADER)))
  const cwd = process.cwd()
  try {
    process.chdir(FIXTURES)
    const fromFixtures = cacheKeys({ messages: '.' })
    assert.deepEqual(fromFixtures, cacheKeys({}))
    process.chdir('..')
    assert.notDeepEqual(cacheKeys({ messages: '.' }), fromFixtures)
  } finally {
    process.chdir(cwd)
  }
})

function copyPackageSource(dir) {
  const copy = path.join(dir, 'src')
  fs.cpSync(path.dirname(LOADER), copy, { recursive: true })
  return copy
}

test('compiler fingerprint: follows the contents of every compiler file, not their folder, times or creation order', (t) => {
  fs.mkdirSync(SCRATCH, { recursive: true })
  const scratch = fs.mkdtempSync(path.join(SCRATCH, 'fingerprint-'))
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }))
  const copy = copyPackageSource(scratch)
  const original = compilerFingerprint()
  const compilerFiles = fs.readdirSync(copy, { recursive: true }).filter((file) => file.endsWith('.cjs'))
  for (const file of ['loader.cjs', 'babel-plugin.cjs', path.join('compiler', 'transform.cjs')]) {
    assert.ok(compilerFiles.includes(file), file)
  }
  assert.match(original, /^[0-9a-f]{16}$/)
  assert.equal(compilerFingerprint({ sourceDir: copy }), original)
  for (const file of [...compilerFiles].reverse()) {
    const target = path.join(copy, file)
    const content = fs.readFileSync(target)
    fs.appendFileSync(target, '\n')
    assert.notEqual(compilerFingerprint({ sourceDir: copy }), original, file)
    fs.rmSync(target)
    fs.writeFileSync(target, content)
    fs.utimesSync(target, 0, 0)
    assert.equal(compilerFingerprint({ sourceDir: copy }), original, file)
  }
  fs.renameSync(path.join(copy, 'compiler', 'icu.cjs'), path.join(copy, 'compiler', 'renamed.cjs'))
  assert.notEqual(compilerFingerprint({ sourceDir: copy }), original)
})

test('compiler fingerprint: changes with the version of the message parser', () => {
  const { version } = require_('@formatjs/icu-messageformat-parser/package.json')
  assert.equal(compilerFingerprint({ parserVersion: version }), compilerFingerprint())
  assert.notEqual(compilerFingerprint({ parserVersion: version + '-other' }), compilerFingerprint())
})

test('compiler fingerprint: joins the webpack cache version, not the module requests that name chunks', () => {
  const cfg = withDialect({}, dialect)
  const webpackCache = (cache) => cfg.webpack({ module: { rules: [] }, cache }, {}).cache
  const versioned = webpackCache({ type: 'filesystem', version: 'next' })
  assert.deepEqual(versioned, { type: 'filesystem', version: `next|next-dialect ${compilerFingerprint()}` })
  for (const unversioned of [false, undefined, { type: 'memory' }]) assert.deepEqual(webpackCache(unversioned), unversioned)
  assert.ok(!webpackLoaderOptions(cfg).includes(compilerFingerprint()))
})

test('loader: the compiler fingerprint never reaches the emitted output', async () => {
  for (const target of ['client', 'server']) {
    const compiled = (compilerFingerprint) =>
      runLoader({ getOptions: () => ({ ...LOADER_OPTIONS, compilerFingerprint, target }) }, CLIENT_SOURCE)
    assert.deepEqual(await compiled('other'), await compiled(TURBOPACK_OPTIONS.compilerFingerprint))
  }
})

test('turbopackRules without arguments leaves the settings to the environment', () => {
  assert.deepEqual(
    turbopackRules().map((rule) => rule.loaders[0].options),
    [{ target: 'client' }, { target: 'server' }]
  )
})

test('babel compiler front-end: both bundlers track its settings and catalogs, and leave the source to Babel', async () => {
  const cfg = withDialect({}, { ...dialect, compiler: 'babel' })
  const tracked = { ...LOADER_OPTIONS, trackOnly: true }
  assert.deepEqual(JSON.parse(webpackLoaderOptions(cfg)), tracked)
  const trackedByTurbopack = { ...TURBOPACK_OPTIONS, trackOnly: true }
  assert.deepEqual(turbopackLoaderOptions(cfg), [
    { ...trackedByTurbopack, target: 'client' },
    { ...trackedByTurbopack, target: 'server' },
  ])
  const compiled = async (options) => {
    const { code, dependencies } = await runLoader({ getOptions: () => options }, CLIENT_SOURCE)
    assert.ok(code.startsWith(CLIENT_SOURCE))
    assert.ok(code.endsWith(PLUGIN_GUARD))
    assert.match(code.slice(CLIENT_SOURCE.length, -PLUGIN_GUARD.length), /^\n\/\* next-dialect [0-9a-f]{16} \*\/$/)
    return { code, dependencies }
  }
  const { code, dependencies } = await compiled(tracked)
  for (const target of ['client', 'server']) {
    const stamped = await runLoader({ getOptions: () => ({ ...tracked, target }) }, CLIENT_SOURCE)
    assert.ok(stamped.code.endsWith(PLUGIN_GUARD))
    const stamp = stamped.code.slice(CLIENT_SOURCE.length, -PLUGIN_GUARD.length)
    assert.match(stamp, new RegExp(`^\\n/\\* next-dialect ${target} [0-9a-f]{16} \\*/$`))
  }
  assert.deepEqual(dependencies, [path.join(FIXTURES, 'en.json'), path.join(FIXTURES, 'nl.json')])
  assert.equal((await compiled(tracked)).code, code)
  for (const change of [{ compilerFingerprint: 'other' }, { localeParam: 'lang' }, { locales: ['en'] }, { messagesPattern: 'locale-folders/{locale}/messages.json' }]) {
    assert.notEqual((await compiled({ ...tracked, ...change })).code, code)
  }
})

test('dialect settings ride on a symbol, invisible to Next config validation', () => {
  const cfg = withDialect({ output: 'export' }, dialect)
  assert.deepEqual(cfg[DIALECT_CONFIG].locales, ['en', 'nl'])
  assert.deepEqual(Object.keys(cfg).sort(), ['compiler', 'output', 'transpilePackages', 'turbopack', 'webpack'])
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
  assert.match(run.stderr, /^usage: next-dialect </)
  assert.equal(run.status, 1)
})

function runLoader(context, source) {
  const dialectLoader = require_('../src/loader.cjs')
  const dependencies = []
  return new Promise((resolve, reject) => {
    dialectLoader.call(
      {
        resourcePath: '/app/components/Widget.tsx',
        rootContext: '/app',
        getResolve: () => async (_, file) => {
          if (!fs.existsSync(file)) throw new Error('unresolvable')
          return file
        },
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

test('loader: its options win over the environment, for the catalog, the locales and the segment', async () => {
  withDialect({}, dialect)
  const options = {
    messages: '../test/fixtures/locale-folders',
    messagesPattern: '{locale}/messages.json',
    locales: ['nl'],
    defaultLocale: 'nl',
    localeParam: 'lang',
  }
  const folders = path.join(FIXTURES, 'locale-folders')
  const source = CLIENT_SOURCE.replace("'plain'", "'home.title'")
  const client = await runLoader({ getOptions: () => ({ ...options, target: 'client' }) }, source)
  assert.deepEqual(client.dependencies, [path.join(folders, 'nl', 'messages.json')])
  assert.doesNotMatch(client.code, /t\('home/)
  await assert.rejects(runLoader({ getOptions: () => ({ target: 'client' }) }, source), /Unknown message key "home\.title"/)

  const page = 'export default function Page() {\n  return null\n}\n'
  const entry = (param) =>
    runLoader({ resourcePath: `/repo/app/[${param}]/page.jsx`, getOptions: () => ({ ...options, target: 'server' }) }, page)
  assert.match((await entry('lang')).code, /DialectLocaleEntry[\s\S]*\["lang"\]/)
  assert.equal((await entry('locale')).code, page)
})

const OUTSIDE_APP = '/app'
async function runTracked(rootContext, overrides, source) {
  const registered = []
  const context = {
    rootContext,
    addDependency: (file) => registered.push(file),
    getOptions: () => ({ ...LOADER_OPTIONS, ...overrides }),
  }
  const error = await runLoader(context, source).then(() => null, (err) => err)
  return { registered, error }
}

test('loader: a missing catalog is a loader error, and is registered only where Turbopack can track it', async () => {
  const missing = { messages: '../test/fixtures/nowhere', target: 'client' }
  const outside = await runTracked(OUTSIDE_APP, missing, CLIENT_SOURCE)
  assert.match(outside.error.message, /ENOENT.*nowhere/)
  assert.deepEqual(outside.registered, [])
  const inside = await runTracked(FIXTURES, missing, CLIENT_SOURCE)
  assert.match(inside.error.message, /ENOENT.*nowhere/)
  assert.equal(inside.registered.length, 2)
})

test('loader: server code compiles while a non-default catalog is missing, inside and outside the app', async () => {
  for (const rootContext of [OUTSIDE_APP, FIXTURES]) {
    const { error } = await runTracked(rootContext, { locales: ['en', 'xx'], target: 'server' }, CLIENT_SOURCE)
    assert.equal(error, null)
  }
})

test('loader: an existing catalog outside the Turbopack root names the setting to change', async () => {
  const getResolve = () => () => Promise.reject(new Error('unresolvable'))
  const getOptions = () => ({ ...LOADER_OPTIONS, target: 'client' })
  await assert.rejects(runLoader({ getResolve, getOptions }, CLIENT_SOURCE), /en\.json lies outside the Turbopack root[\s\S]*turbopack\.root/)
})

test('loader: invalid settings reach the bundler as an error', async () => {
  const getOptions = () => ({ ...LOADER_OPTIONS, messagesPattern: 'messages.json' })
  await assert.rejects(runLoader({ getOptions }, CLIENT_SOURCE), /must contain \{locale\}/)
})

test('babel front-end: still compiles from the environment', () => {
  withDialect({}, { ...dialect, compiler: 'babel' })
  const babel = require_('next/dist/compiled/babel/core')
  const caller = { name: 'next-test', isServer: false }
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  try {
    const source = "import { t } from 'next-dialect'\nexport const L = () => t('plain')\n"
    const plugins = [require_.resolve('../src/babel-plugin.cjs')]
    const { code } = babel.transformSync(source, { plugins, caller, configFile: false, babelrc: false, filename: '/repo/a.js' })
    assert.doesNotMatch(code, /t\('plain'\)/)
    assert.match(code, /plain/)
  } finally {
    process.env.NODE_ENV = previous
  }
})

function turbopackBabel() {
  const babel = require_('next/dist/compiled/babel/core')
  const sharedByEveryFile = babel.loadOptions({
    plugins: [require_.resolve('../src/babel-plugin.cjs')],
    caller: { name: 'next-babel-turbo-loader', transformMode: 'standalone', isServer: undefined },
    parserOpts: { plugins: ['jsx', 'typescript'] },
    configFile: false,
    babelrc: false,
    filename: 'basename.jsx',
  })
  return (code, filename) => babel.transformSync(code, { ...sharedByEveryFile, filename }).code
}

test('babel front-end on turbopack: one shared plugin compiles each module for the bundle its loader stamped', async () => {
  const cfg = withDialect({}, { ...dialect, compiler: 'babel' })
  const [client, server] = turbopackLoaderOptions(cfg)
  const transform = turbopackBabel()
  await inNodeEnv('production', async () => {
    const compile = async (options, source, resourcePath) =>
      transform((await runLoader({ resourcePath, getOptions: () => options }, source)).code, resourcePath)
    const widget = '/repo/components/Widget.tsx'
    const page = '/repo/app/[locale]/page.tsx'
    const commonJs = await compile(server, "module.exports = require('next-dialect')", '/repo/lib/reexport.js')
    assert.match(commonJs, /^module\.exports = require\('next-dialect'\);\s*\/\* next-dialect server/)
    const pageSource = "import { t } from 'next-dialect'\nexport default function Page() {\n  return t('plain')\n}\n"
    for (let round = 0; round < 2; round++) {
      assert.match(await compile(server, CLIENT_SOURCE, widget), /t\('plain'\)/)
      assert.doesNotMatch(await compile(client, CLIENT_SOURCE, widget), /t\('plain'\)/)
      const entry = await compile(server, pageSource, page)
      assert.match(entry, /DialectLocaleEntry/)
      assert.doesNotMatch(entry, /is missing from the plugins/)
      assert.match(entry, /t\('plain'\)/)
    }
  })
})

test('babel front-end on webpack: the missing-plugin guard leaves no trace in the output for either target', async () => {
  const cfg = withDialect({}, { ...dialect, compiler: 'babel' })
  const babel = require_('next/dist/compiled/babel/core')
  const getOptions = () => JSON.parse(webpackLoaderOptions(cfg))
  const unterminated = "import { t } from 'next-dialect'\nexport const L = () => t('plain')"
  await inNodeEnv('production', async () => {
    const compile = (code, isServer) => {
      const result = babel.transformSync(code, {
        plugins: [require_.resolve('../src/babel-plugin.cjs')],
        caller: { name: 'next-babel-turbo-loader', transformMode: 'default', isServer },
        parserOpts: { plugins: ['jsx', 'typescript'] },
        configFile: false,
        babelrc: false,
        filename: '/repo/components/Widget.tsx',
        sourceMaps: true,
      })
      return { code: result.code, mappings: result.map.mappings }
    }
    for (const source of [CLIENT_SOURCE, unterminated]) {
      const { code } = await runLoader({ getOptions }, source)
      const unguarded = code.replace(PLUGIN_GUARD, '\n')
      assert.notEqual(unguarded, code)
      for (const isServer of [true, false]) {
        const compiled = compile(code, isServer)
        assert.deepEqual(compiled, compile(unguarded, isServer))
        assert.equal(/t\('plain'\)/.test(compiled.code), isServer)
      }
    }
  })
})

test('babel front-end on turbopack: an unstamped module that uses dialect is an error naming the setting', () => {
  withDialect({}, dialect)
  const transform = turbopackBabel()
  const namesSetting = /cannot tell whether Turbopack[\s\S]*Set `compiler: 'babel'` in withDialect/
  assert.throws(() => transform(CLIENT_SOURCE, '/repo/components/Widget.tsx'), namesSetting)
  assert.throws(() => transform(LAYOUT_SOURCE, LAYOUT.resourcePath), namesSetting)
  const unrelated = "import { withDialect } from 'next-dialect/config';\nexport const other = withDialect;"
  assert.equal(transform(unrelated, '/repo/lib/other.js'), unrelated)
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
