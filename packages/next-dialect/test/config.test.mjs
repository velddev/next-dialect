import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { scratchParent } from './scratch.mjs'
import { withDialect, TURBOPACK_GLOB, turbopackRules } from '../src/config.mjs'

const require_ = createRequire(import.meta.url)
const { PLUGIN_MISSING } = require_('../src/compiler/babel-stamp.cjs')
const PLUGIN_GUARD = ` require(${JSON.stringify(PLUGIN_MISSING)})\n`
const LOADER = require_.resolve('../src/loader.cjs')
const SCRATCH = scratchParent()
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
const { compilerFingerprint } = require_('../src/compiler/fingerprint.cjs')
const dialect = { locales: ['en', 'nl'], messages: FIXTURES, types: false }
const LOADER_OPTIONS = {
  messages: '../test/fixtures',
  messagesPattern: '{locale}.json',
  locales: ['en', 'nl'],
  defaultLocale: 'en',
  localeParam: 'locale',
  compilerFingerprint: compilerFingerprint(),
}

test('turbopack: one rule per bundle, browser = client, everything else = server', () => {
  const rules = withDialect({}, dialect).turbopack.rules[TURBOPACK_GLOB]
  assert.deepEqual(rules, turbopackRules(LOADER_OPTIONS))
  const [client, server] = rules
  assert.deepEqual(client.loaders, [{ loader: LOADER, options: { ...LOADER_OPTIONS, target: 'client' } }])
  assert.deepEqual(server.loaders, [{ loader: LOADER, options: { ...LOADER_OPTIONS, target: 'server' } }])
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
  assert.deepEqual(cfg.turbopack.rules[TURBOPACK_GLOB], [...turbopackRules(LOADER_OPTIONS), userSameGlob])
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
  for (const file of ['loader.cjs', 'babel-plugin.cjs']) assert.ok(compilerFiles.includes(file), file)
  for (const name of ['transform', 'translator-refs', 'static-params', 'token-literals', 'babel', 'babel-stamp', 'icu', 'tokens', 'catalog']) {
    assert.ok(compilerFiles.includes(path.join('compiler', `${name}.cjs`)), name)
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

test('loader: the compiler fingerprint never reaches the emitted output', async () => {
  for (const target of ['client', 'server']) {
    const compiled = (compilerFingerprint) =>
      runLoader({ getOptions: () => ({ ...LOADER_OPTIONS, compilerFingerprint, target }) }, CLIENT_SOURCE)
    assert.deepEqual(await compiled('other'), await compiled(LOADER_OPTIONS.compilerFingerprint))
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
  assert.deepEqual(turbopackLoaderOptions(cfg), [{ ...tracked, target: 'client' }, { ...tracked, target: 'server' }])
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

test('the wrapped config holds only keys Next validates', () => {
  const cfg = withDialect({ output: 'export' }, dialect)
  assert.deepEqual(Object.getOwnPropertySymbols(cfg), [])
  assert.deepEqual(Object.keys(cfg).sort(), ['compiler', 'output', 'transpilePackages', 'turbopack', 'webpack'])
  assert.equal(process.env.DIALECT_MESSAGES, FIXTURES)
  assert.equal(process.env.DIALECT_LOCALES, 'en,nl')
})

test('compiled settings: the server bundle gets every published setting, with no path of the build machine', () => {
  const custom = { localeParam: 'lang', localePrefix: 'as-needed', localeSource: 'url', detection: { cookie: 'LANG' } }
  const { defineServer } = withDialect({ distDir: 'build', assetPrefix: '/cdn' }, { ...dialect, ...custom }).compiler
  const published = Object.keys(process.env).filter((name) => name.startsWith('DIALECT_'))
  assert.deepEqual(Object.keys(defineServer).sort(), published.map((name) => `process.env.${name}`).sort())
  const paths = ['DIALECT_MESSAGES', 'DIALECT_DIST_DIR']
  for (const name of published) {
    const value = defineServer[`process.env.${name}`]
    assert.ok(!path.isAbsolute(value) || name === 'DIALECT_ASSET_PREFIX', `${name}=${value}`)
    assert.equal(paths.includes(name) ? path.resolve(value) : value, process.env[name], name)
  }
})

test('the URL-table runtime is compiled into URL-mode and static-export bundles only', () => {
  const compiledFor = (nextConfig, custom) => withDialect(nextConfig, { ...dialect, ...custom }).compiler.define['process.env.DIALECT_URL_TABLES']
  assert.equal(compiledFor({}, {}), '')
  assert.equal(compiledFor({}, { localeSource: 'url' }), '1')
  assert.equal(compiledFor({ output: 'export' }, {}), '1')
})

test('client defines are strings, the only values every supported Next version accepts', () => {
  const { define } = withDialect({}, dialect).compiler
  for (const [name, value] of Object.entries(define)) assert.equal(typeof value, 'string', name)
})

test('compiled settings: a catalog above the app stays relative to it, and defines of the app are kept', () => {
  const cwd = process.cwd()
  try {
    process.chdir(path.join(FIXTURES, 'locale-folders'))
    const { defineServer } = withDialect({ compiler: { defineServer: { __BUILD__: 'x' } } }, { ...dialect, messages: '..' }).compiler
    assert.equal(defineServer['process.env.DIALECT_MESSAGES'], '..')
    assert.equal(defineServer['process.env.DIALECT_DIST_DIR'], '.next')
    assert.equal(defineServer.__BUILD__, 'x')
  } finally {
    process.chdir(cwd)
  }
})

function loadCompiledIntoServer(file, defineServer) {
  let source = fs.readFileSync(file, 'utf8')
  for (const [expression, value] of Object.entries(defineServer)) source = source.replaceAll(expression, JSON.stringify(value))
  const compiled = { exports: {} }
  new Function('module', 'exports', 'require', source)(compiled, compiled.exports, createRequire(file))
  return compiled.exports
}

test('compiled settings: a server without dialect variables formats dates in the configured time zone', async () => {
  const { __icu } = await import('../src/runtime/format.js')
  const opened = Date.UTC(2026, 0, 1, 10, 30)
  const icu = require_.resolve('../src/compiler/icu.cjs')
  const published = Object.keys(process.env).filter((name) => name.startsWith('DIALECT_'))
  const environment = Object.fromEntries(published.map((name) => [name, process.env[name]]))
  try {
    for (const [timeZone, shown] of [['Pacific/Kiritimati', 'January 2, 2026'], ['Pacific/Pago_Pago', 'December 31, 2025']]) {
      const { defineServer } = withDialect({ output: 'standalone' }, { ...dialect, timeZone }).compiler
      for (const name of Object.keys(process.env)) if (name.startsWith('DIALECT_')) delete process.env[name]
      const { ast } = loadCompiledIntoServer(icu, defineServer).analyze('{at, date, long}', 'en')
      assert.equal(__icu(ast, { at: opened }, 'en'), shown)
    }
  } finally {
    Object.assign(process.env, environment)
  }
})

test('compiled settings: every setting the segment runtime reads is replaced, so a 404 needs no environment', () => {
  const { defineServer } = withDialect({ output: 'standalone' }, dialect).compiler
  for (const file of ['t.server.js', 'internal.server.js', 'static-params.js']) {
    let source = fs.readFileSync(new URL(`../src/runtime/${file}`, import.meta.url), 'utf8')
    for (const [expression, value] of Object.entries(defineServer)) source = source.replaceAll(expression, JSON.stringify(value))
    const reads = source.match(/process\.env\b(\.\w+)?/g) || []
    assert.deepEqual(reads.filter((read) => !['process.env.NODE_ENV', 'process.env.NEXT_PHASE'].includes(read)), [], file)
  }
})

function runLoader(context, source, inputMap) {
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
        async: () => (err, code, map) => (err ? reject(err) : resolve({ code, map, dependencies })),
        ...context,
      },
      source,
      inputMap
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

test('loader: computed browser imports cannot bypass compilation by splitting the package name', async () => {
  process.env.NODE_ENV = 'production'
  const context = { getOptions: () => ({ ...LOADER_OPTIONS, target: 'client' }) }
  for (const load of ["require('next-' + 'dialect')", "import(`next-${part}`)", "require(name)"]) {
    const source = `const part = 'dialect', name = 'next-' + part; const { t } = await ${load}`
    await assert.rejects(runLoader(context, source), /Use a static import/)
  }
  const other = "const name = 'other'; const data = await import(name)"
  const { code, dependencies } = await runLoader(context, other)
  assert.equal(code, other)
  assert.deepEqual(dependencies, [])
})

test('loader: unrelated computed loads preserve incompatible syntax and input maps', async () => {
  process.env.NODE_ENV = 'production'
  const context = {
    resourcePath: '/app/widget.cjs',
    sourceMap: true,
    getOptions: () => ({ ...LOADER_OPTIONS, target: 'client' }),
  }
  for (const [source, input] of [
    ['if (enabled) return require(name)', undefined],
    ['module.exports = require(name)', 'opaque map'],
  ]) {
    const { code, map, dependencies } = await runLoader(context, source, input)
    assert.equal(code, source)
    assert.equal(map, input)
    assert.deepEqual(dependencies, [])
  }
})

for (const target of ['client', 'server']) {
  test(`loader: a ${target} call maps through formatting and an earlier transform`, async () => {
    const { SourceMap } = await import('node:module')
    process.env.NODE_ENV = 'production'
    const context = { sourceMap: true, getOptions: () => ({ ...dialect, defaultLocale: 'en', localeParam: 'locale', target }) }
    const source = CLIENT_SOURCE.replace("t('plain')", "[\n  t('plain')\n]")
    const input = { version: 3, sources: ['Widget.tsx'], names: [], mappings: 'AAAA;AACA;AACA;AACA;AAKA' }
    for (const [prior, expectedLine] of [[undefined, 5], ['', 5], [input, 9]]) {
      const { code, map } = await runLoader(context, source, prior)
      const lines = code.split('\n')
      const line = lines.findIndex((text) => text.includes('plain'))
      const entry = new SourceMap(map).findEntry(line, lines[line].indexOf('plain'))
      assert.equal(entry.originalLine + 1, expectedLine)
    }
  })
}

test('loader: turbopack server option leaves t() for the server runtime', async () => {
  const { code } = await runLoader({ getOptions: () => ({ target: 'server' }) }, CLIENT_SOURCE)
  assert.match(code, /t\('plain'\)/)
})

test('loader: server components outside route entries preserve Babel output without building scopes', async (t) => {
  const getOptions = () => ({ ...LOADER_OPTIONS, target: 'server' })
  const babel = require_('next/dist/compiled/babel/core')
  const expected = babel.transformSync(CLIENT_SOURCE, {
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ['typescript', 'jsx'] },
  })
  const crawl = t.mock.method(require_('next/dist/compiled/babel/traverse').Scope.prototype, 'crawl')
  const { code, dependencies } = await inNodeEnv('production', () => runLoader({ getOptions, rootContext: FIXTURES }, CLIENT_SOURCE))
  assert.equal(code, expected.code)
  assert.equal(crawl.mock.callCount(), 0)
  assert.deepEqual(dependencies, ['en', 'nl'].map((locale) => path.join(FIXTURES, locale + '.json')))
})

test('loader: client modules share a single read of each locale including the default', async (t) => {
  fs.mkdirSync(SCRATCH, { recursive: true })
  const messages = fs.mkdtempSync(path.join(SCRATCH, 'catalog-'))
  t.after(() => fs.rmSync(messages, { recursive: true, force: true }))
  const locales = ['en', 'nl', 'de']
  const files = locales.map((locale) => path.join(messages, locale + '.json'))
  fs.writeFileSync(files[0], '{"plain":"Plain"}')
  fs.writeFileSync(files[1], '{}')
  fs.writeFileSync(files[2], '{"plain":"Hallo {name}"}')
  const read = t.mock.method(fs, 'readFileSync')
  const getOptions = () => ({ ...LOADER_OPTIONS, messages, locales, target: 'client' })
  await inNodeEnv('production', async () => {
    for (const name of ['One', 'Two']) {
      const resourcePath = path.join(messages, name + '.tsx')
      const source = CLIENT_SOURCE.replace("t('plain')", "t('plain', { name: 'Sam' })")
      const { code } = await runLoader({ getOptions, resourcePath, rootContext: messages }, source)
      assert.match(code, /__fmt/)
    }
  })
  assert.deepEqual(read.mock.calls.map((call) => call.arguments[0]).filter((file) => files.includes(file)), files)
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

const segmentEntry = async (name, source) =>
  (await runLoader({ resourcePath: `/repo/app/[locale]/${name}.jsx`, getOptions: () => ({ ...LOADER_OPTIONS, target: 'server' }) }, source)).code

test('loader: only a page turns an unknown locale into a 404, so layouts can still render the not-found page', async () => {
  const component = 'export default function Entry() {\n  return null\n}\n'
  assert.match(await segmentEntry('page', component), /\.bindPage\(/)
  assert.match(await segmentEntry('layout', component), /\.bind\(/)
})

test('loader: every way to export generateMetadata binds the locale first', async () => {
  const component = 'export default function Entry() { return null }\n'
  const forms = {
    function: 'export async function generateMetadata() { return {} }\n',
    constant: 'export const generateMetadata = () => ({}), revalidate = 60\n',
    renamed: 'const build = () => ({})\nexport { build as generateMetadata }\n',
    reexported: "export { build as generateMetadata, revalidate } from './metadata'\n",
    viewport: 'export function generateViewport() { return {} }\n',
  }
  for (const name of ['layout', 'page', 'not-found']) {
    for (const [form, source] of Object.entries(forms)) {
      const code = await segmentEntry(name, source + component)
      const exported = form === 'viewport' ? 'generateViewport' : 'generateMetadata'
      assert.match(code, name === 'page' ? /\.bindPageMetadata\(\w+, "locale"\)/ : /\.bindMetadata\(\w+, "locale"\)/, `${name} ${form}`)
      assert.equal(code.match(new RegExp(`export \\{ \\w+ as ${exported} \\}`, 'g')).length, 1, `${name} ${form}`)
      assert.doesNotMatch(code, new RegExp(`export (async )?(function|const) ${exported}`))
      if (code.includes('revalidate')) assert.match(code, /export \{ revalidate \}/)
    }
  }
})

test('loader: a template waits for the locale instead of reading params, and a client template is left alone', async () => {
  const component = 'export default function Entry() {\n  return null\n}\n'
  const template = await segmentEntry('template', component)
  assert.match(template, /await _dialect\.boundLocale\(\)/)
  assert.doesNotMatch(template, /props\.params/)
  const client = "'use client'\n" + component
  assert.doesNotMatch(await segmentEntry('template', client), /DialectLocaleEntry|next-dialect\/internal/)
})

for (const [name, binder] of [['layout', 'bindMetadata'], ['page', 'bindPageMetadata']]) test(`loader: every server ${name} binds the locale in its metadata, without hiding metadata it already has`, async () => {
  const component = 'export default function Entry() { return null }\n'
  const bindings = (code) => code.split(`.${binder}(`).length - 1
  for (const [source, bound] of [
    ['', '() => ({})'],
    ["export const metadata = { title: 'Fixed' }\n", '() => metadata'],
    ["export { seo as metadata } from './seo'\n", '() => _metadata'],
    ['export const generateMetadata = () => ({})\n', 'generateMetadata'],
  ]) {
    const code = await segmentEntry(name, source + component)
    assert.ok(code.includes(`.${binder}(${bound}, "locale")`), code)
    assert.equal(bindings(code), 1)
    assert.match(code, /export \{ \w+ as generateMetadata \}/)
    assert.doesNotMatch(code, /export const metadata|as metadata \}/)
  }
  assert.equal(bindings(await segmentEntry(name, "export * from './seo'\n" + component)), 0)
  assert.equal(bindings(await segmentEntry(name, "'use client'\n" + component)), 0)
})

test("loader: a 'use cache' page binds the locale in its metadata too", async () => {
  const page = await segmentEntry('page', "'use cache'\nexport default async function Page() { return null }\n")
  assert.match(page, /^'use cache';?\n/)
  assert.match(page, /\.bindPageMetadata\(\(\) => \(\{\}\), "locale"\)/)
})

test('loader: a not-found component is left alone, since Next gives it no params', async () => {
  const source = "'use client'\nexport default function NotFound() { return null }\n"
  assert.equal(await segmentEntry('not-found', source), source)
  assert.doesNotMatch(await segmentEntry('not-found', 'export const generateMetadata = () => ({})\n' + source), /DialectLocaleEntry/)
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

test('babel front-end on turbopack: t passed as a value and an alias of t compile per bundle', async () => {
  const [client, server] = turbopackLoaderOptions(withDialect({}, { ...dialect, compiler: 'babel' }))
  const widget = `'use client'
import { t } from 'next-dialect'
const label = (translate) => translate('plain')
const alias = t
export const Widget = () => [label(t), alias('plain'), alias.locale]
`
  await inNodeEnv('production', async () => {
    const transform = turbopackBabel()
    const compile = async (options, source, resourcePath) =>
      transform((await runLoader({ resourcePath, getOptions: () => options }, source)).code, resourcePath)
    const browser = await compile(client, widget, '/repo/components/Widget.jsx')
    assert.equal((browser.match(/\\x01plain\\x01/g) || []).length, 2, browser)
    assert.match(browser, /@locale/)
    assert.doesNotMatch(browser, /label\(t\)|alias|translate\('plain'\)|is missing from the plugins/)
    const ssr = await compile(server, widget, '/repo/components/Widget.jsx')
    assert.match(ssr, /label\(t\), alias\('plain'\), alias\.locale/)
    const leaked = "'use client'\nimport { t } from 'next-dialect'\nimport { label } from './label'\nexport const L = () => label(t)\n"
    await assert.rejects(compile(client, leaked, '/repo/components/Leaked.jsx'), /`t` is used as a value on line 4/)
    const metadata = "import { t } from 'next-dialect'\nconst titled = (translate) => ({ title: translate('plain') })\nexport const generateMetadata = () => titled(t)\n"
    for (const name of ['layout', 'page', 'not-found']) {
      const entry = await compile(server, metadata + 'export default function Entry() { return null }\n', `/repo/app/[locale]/${name}.jsx`)
      assert.match(entry, /titled\(t\)/)
      assert.match(entry, /\.bind(Page)?Metadata\(generateMetadata, "locale"\)/)
      assert.doesNotMatch(entry, /is missing from the plugins/)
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

test('timeZone: a zone Intl does not know fails the config, a known one reaches the compiler', () => {
  for (const timeZone of ['Mars/Olympus', '', null, 60]) {
    assert.throws(() => withDialect({}, { ...dialect, timeZone }), /timeZone must be an IANA time zone/, String(timeZone))
  }
  withDialect({}, { ...dialect, timeZone: 'Asia/Tokyo' })
  assert.equal(process.env.DIALECT_TIME_ZONE, 'Asia/Tokyo')
  withDialect({}, dialect)
  assert.equal(process.env.DIALECT_TIME_ZONE, '')
})

test('loader: replacing a catalog with the same modification time refreshes dev entries', async (t) => {
  fs.mkdirSync(SCRATCH, { recursive: true })
  const messages = fs.mkdtempSync(path.join(SCRATCH, 'replacement-'))
  t.after(() => fs.rmSync(messages, { recursive: true, force: true }))
  const context = { ...LAYOUT, getOptions: () => ({ ...LOADER_OPTIONS, messages }) }
  const compile = () => inNodeEnv('development', () => runLoader(context, LAYOUT_SOURCE))
  const file = path.join(messages, 'nl.json')
  fs.writeFileSync(file, '{"title":"Dag"}')
  fs.utimesSync(file, 1, 1)
  const before = await compile()
  fs.writeFileSync(file + '.new', '{"title":"Hoi"}')
  fs.utimesSync(file + '.new', 1, 1)
  fs.renameSync(file + '.new', file)
  const after = await compile()
  assert.notEqual(after.code, before.code)
})
