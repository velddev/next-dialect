import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { createTranslator } from '../src/testing/translator.js'
import * as format from '../src/runtime/format.js'
import { scratchParent } from './scratch.mjs'

const require_ = createRequire(import.meta.url)
const babel = require_('next/dist/compiled/babel/core')
const createDialectTransform = require_('../src/compiler/transform.cjs')
const tokens = require_('../src/compiler/tokens.cjs')
const { loadResolved } = require_('../src/compiler/catalog.cjs')
const { __icuRich } = await import('../src/runtime/rich.js')

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURES = path.join(HERE, 'fixtures', 'locale-folders')
const SETTINGS = {
  messages: FIXTURES,
  messagesPattern: '{locale}/messages.json',
  locales: ['en', 'nl'],
  defaultLocale: 'en',
  localeParam: 'locale',
}
const IMPORT = "import { t } from 'next-dialect'\n"

function compile(source, { isServer = false, isProduction = true, filename = '/repo/components/Shelf.tsx', settings = SETTINGS } = {}) {
  return babel.transformSync(source, {
    filename,
    configFile: false,
    babelrc: false,
    parserOpts: { sourceType: 'module', plugins: ['typescript', 'jsx'] },
    plugins: [(api) => createDialectTransform(api, { isServer, isProduction, settings, filename })],
  }).code
}

function run(source, locale = 'nl', settings = SETTINGS) {
  const compiled = compile(source, { settings })
  assert.doesNotMatch(compiled, /\b_?t\d*\(/, compiled)
  const catalog = loadResolved(settings.messages, locale, 'en', settings.messagesPattern)
  const { out, errors } = tokens.replaceTokens(compiled, { catalog, locale })
  assert.deepEqual(errors, [])
  const plain = babel.transformSync(out.replace(/^import .*$/gm, '').replace('export const out', 'globalThis.out'), {
    filename: '/repo/a.tsx',
    configFile: false,
    babelrc: false,
    presets: [[require_.resolve('next/dist/compiled/babel/preset-typescript'), {}]],
  }).code
  const context = vm.createContext({
    __dialect_fmt: format.__fmt,
    __dialect_icu: format.__icu,
    __dialect_lookup: format.__lookup,
    __dialect_rich: __icuRich,
    useMemo: (compute, deps) => [compute(), deps.length],
  })
  vm.runInContext(plain, context)
  return JSON.parse(JSON.stringify(context.out))
}

test('literal templates and TypeScript assertions keep the same key', () => {
  assert.deepEqual(run(IMPORT + "export const out = [t(`home.title`), t('home.title' as const satisfies string)]"), [
    'Welkom',
    'Welkom',
  ])
})

test('plain messages still evaluate params once, after the key', () => {
  const source = "let i = 0; export const out = [t(`home.status.${++i === 1 ? 'active' : 'closed'}`, { n: ++i }), i]"
  assert.deepEqual(run(IMPORT + source, 'en'), ['Active', 2])
})

test('production client builds reject runtime prefixes instead of inlining the catalog', () => {
  for (const [setup, prefix] of [
    ['', "(++i, 'home.')"],
    ['', 'undefined'],
    ['', '`${area}.status.`'],
    ["let area = 'home.'", 'area'],
    ["import area from './area'", 'area'],
    ["const area = getArea()", 'area'],
    ["const { area } = 'home.'", 'area'],
    ["const area = 'home.'; function render(area) { return t.dynamic(key, {}, area) }", "'home.'"],
  ]) {
    const source = IMPORT + setup + '\nexport const out = t.dynamic(key, {}, ' + prefix + ')'
    assert.throws(() => compile(source), /t.dynamic needs a string literal.*Omit the prefix to inline the whole catalog/)
    assert.doesNotThrow(() => compile(source, { isProduction: false }))
    assert.doesNotThrow(() => compile(source, { isServer: true }))
  }
})

test('a local binding cannot intercept an imported formatter', () => {
  const code = compile(IMPORT + "function f(__dialect_fmt) { return t('home.greeting', { name: 'Sam' }) }")
  assert.doesNotMatch(code, /return __dialect_fmt\(/)
  assert.match(code, /__fmt as (\w+)[^]*return \1\(/)
})

test('missing keys, extra arguments and spreads cannot leave or distort translator calls', () => {
  for (const call of ["t()", "t.rich()", "t.dynamic()", "t('home.title', {}, f())", "t(...args)", "t.rich('home.terms', ...args)"]) {
    assert.throws(() => compile(IMPORT + call), /expects a key and optional params/)
  }
})

test('browser code must import the translator statically', () => {
  assert.throws(() => compile("import d = require('next-dialect'); d.t('home.title')"), /Use a static import/)
  for (const load of ["require('next-dialect')", "require?.(`next-dialect`)", "await import('next-dialect' as const)"]) {
    assert.throws(() => compile(`const { t } = ${load}; t('home.title')`), /Use a static import/)
  }
  assert.match(compile("function f(require) { return require('next-dialect') }"), /return require/)
})

const COMPILED = {
  'a const alias': ["const translate = t\nexport const out = translate('home.title')", 'Welkom'],
  'an alias of an alias, cast': [
    "const a = t as any\nconst b = a!\nexport const out = b('home.title')",
    'Welkom',
  ],
  'an alias that shadows the import': [
    "const outer = t\nexport const out = (() => { const t = outer; return t('home.title') })()",
    'Welkom',
  ],
  'the locale and a dynamic key of an alias': [
    "const a = t\nexport const out = [a.locale, a.dynamic('home.title'), a.dynamic('home.gone')]",
    ['nl', 'Welkom', 'home.gone'],
  ],
  'a namespace import': [
    "import * as dialect from 'next-dialect'\nexport const out = [dialect.t('home.title'), dialect.t.locale]",
    ['Welkom', 'nl'],
  ],
  'a helper that calls the t it is given': [
    "const label = (translate) => translate('home.title')\nexport const out = label(t)",
    'Welkom',
  ],
  'a helper whose parameter shadows the import': [
    "function label(t: Translate) { return t('home.title') }\nexport const out = label(t)",
    'Welkom',
  ],
  'a helper that hands t to another helper and to itself': [
    "function inner(n, tr) { return n ? inner(n - 1, tr) : tr('home.title') }\nconst outer = (tr) => inner(2, tr)\nexport const out = outer(t)",
    'Welkom',
  ],
  'a helper called with literal keys': [
    "const label = (translate, key) => translate(key)\nexport const out = [label(t, 'home.title'), label(t, 'home.onlyEn')]",
    ['Welkom', 'English only'],
  ],
  'a helper with assertions on its key and literal argument': [
    "const label = (key: string) => t(key as any)\nexport const out = label('home.title' as const)",
    'Welkom',
  ],
  'a helper that closes over t, called with literal keys': [
    "const label = (key) => t(key)\nexport const out = [label('home.title'), label('home.onlyEn')]",
    ['Welkom', 'English only'],
  ],
  't in a hook dependency list': [
    "export const out = useMemo(() => t('home.title'), [t, 1])",
    ['Welkom', 1],
  ],
  'the locale by destructuring and by string': [
    "const { locale } = t\nexport const out = [locale, t['locale'], t?.locale]",
    ['nl', 'nl', 'nl'],
  ],
}

for (const [name, [source, expected]] of Object.entries(COMPILED)) {
  test(`compiled for the browser: ${name}`, () => {
    assert.deepEqual(run((source.startsWith('import') ? '' : IMPORT) + source), expected)
  })
}

test('a helper called with literal keys inlines only those messages', () => {
  const code = compile(IMPORT + "const label = (key) => t(key)\nexport const out = [label('home.title')]")
  assert.deepEqual([...code.matchAll(tokens.TOKEN_RE)].map((m) => m[1]), ['home.title'])
})

test('a helper called with an unknown literal key is the usual unknown-key error', () => {
  assert.throws(
    () => compile(IMPORT + "const label = (key) => t(key)\nlabel('home.gone')"),
    /Unknown message key "home\.gone"/
  )
})

const REJECTED = {
  'an argument to an imported function': "import { label } from './label'\nexport const out = label(t)",
  'a component prop': 'export const Out = () => <Label translate={t} />',
  'an object property': 'export const out = { t }',
  'a return value': 'export const useT = () => t',
  'an exported alias': "export const translate = t\ntranslate('home.title')",
  'an exported helper': "export const label = (tr) => tr('home.title')\nlabel(t)",
  'a helper that is also used as a value': "const label = (tr) => tr('home.title')\nlabel(t)\nregister(label)",
  'a helper that also gets another translator': "const label = (tr) => tr('home.title')\nlabel(t)\nlabel(fake)",
  'a helper that reassigns its parameter': "const label = (tr) => { tr = fake; return tr('home.title') }\nlabel(t)",
  'a helper that stores the t it is given': 'const label = (tr) => { store.t = tr }\nlabel(t)',
  'a reassigned alias': "let translate = t\ntranslate = fake\ntranslate('home.title')",
  'a method as a value': 'export const out = keys.map(t.rich)',
  'a destructured method': "const { rich } = t\nrich('home.title')",
  'a method next-dialect does not have': "export const out = t.has('home.title')",
  'the namespace': "import * as dialect from 'next-dialect'\nregister(dialect)",
  'an unknown namespace property': "import * as dialect from 'next-dialect'\nexport const out = dialect[name]('home.title')",
  'an array for a custom hook that may read it': "useTranslator('home', [t])",
}

for (const [name, source] of Object.entries(REJECTED)) {
  test(`rejected for the browser: ${name}`, () => {
    assert.throws(
      () => compile((source.includes("from 'next-dialect'") ? '' : IMPORT) + source),
      (error) => {
        assert.match(error.message, /^\/repo\/components\/Shelf\.tsx: \[next-dialect\] `t` is used as a value on line \d+/)
        assert.match(error.message, /label\(t\('your\.key'\)\)/)
        return true
      }
    )
  })
}

test('the error names the line that passes t', () => {
  assert.throws(() => compile(IMPORT + "import { label } from './label'\n\nexport const out = label(t)"), /on line 4,/)
})

const REEXPORTS = {
  'a named re-export': "export { t } from 'next-dialect'",
  'a renamed re-export': "export { t as translate } from 'next-dialect'",
  'a quoted re-export': "export { 't' as translate } from 'next-dialect'",
  'a default re-export': "export { t as default } from 'next-dialect'",
  'a star re-export': "export * from 'next-dialect'",
  'a namespace re-export': "export * as dialect from 'next-dialect'",
  'a re-export through a local import': "import { t } from 'next-dialect'\nexport { t, t as translate }",
  'a local default re-export': "import { t as tr } from 'next-dialect'\nexport default tr",
  'a local namespace re-export': "import * as dialect from 'next-dialect'\nexport { dialect }",
  'a default namespace member': "import * as dialect from 'next-dialect'\nexport default dialect.t",
}

for (const [name, source] of Object.entries(REEXPORTS)) {
  test(`rejected only for the production browser: ${name}`, () => {
    assert.throws(() => compile(source), /Shelf\.tsx: \[next-dialect\].*re-export.*import \{ t \} from 'next-dialect'/)
    assert.doesNotThrow(() => compile(source, { isServer: true }))
    assert.doesNotThrow(() => compile(source, { isProduction: false }))
  })
}

for (const source of [
  "module.exports = require('next-dialect')",
  "const { t } = await import('next-dialect')",
  "import dialect = require('next-dialect')",
]) {
  test(`unsupported browser import names the fix: ${source}`, () => {
    assert.throws(() => compile(source), /Shelf\.tsx: .*import \{ t \} from 'next-dialect'/)
    assert.doesNotThrow(() => compile(source, { isServer: true }))
    assert.doesNotThrow(() => compile(source, { isProduction: false }))
  })
}

test('a quoted import compiles like a named import', () => {
  assert.equal(run("import { 't' as translate } from 'next-dialect'\nexport const out = translate('home.title')"), 'Welkom')
})

function catalogSettings(t, catalog) {
  fs.mkdirSync(scratchParent(), { recursive: true })
  const messages = fs.mkdtempSync(path.join(scratchParent(), 'keys-'))
  t.after(() => fs.rmSync(messages, { recursive: true, force: true }))
  fs.writeFileSync(path.join(messages, 'en.json'), JSON.stringify(catalog))
  return { ...SETTINGS, locales: ['en'], messages, messagesPattern: '{locale}.json' }
}

test('unusual keys work in direct, template, dynamic, rich and local helper calls', (t) => {
  const settings = catalogSettings(t, { 'menu / café: 梨': 'Dessert', 'menu / __proto__': 'Special' })
  const source = IMPORT + [
    "const item = 'café: 梨'",
    "const key = 'menu / ' + item",
    "const label = k => t(k)",
    "export const out = [t('menu / café: 梨'), t(`menu / ${item}`), t.dynamic(key),",
    "  t.dynamic(key, undefined, 'menu / '), t.rich('menu / café: 梨').props.children, label('menu / café: 梨'),",
    "  t(`menu / ${'__proto__'}`)]",
  ].join('\n')
  assert.deepEqual(run(source, 'en', settings), [...Array(6).fill('Dessert'), 'Special'])
})

test('the testing compiler reads the same unusual key as production', (t) => {
  const { compileForTests } = require_('../src/testing/compile.cjs')
  const settings = catalogSettings(t, { 'menu / café: 梨': 'Dessert' })
  const { code } = compileForTests(IMPORT + "export const out = t('menu / café: 梨')", '/repo/Test.jsx', settings)
  assert.match(code, /_message\("menu \/ café: 梨"\)/)
})

test('literal templates and an empty interpolation can name the same message', (t) => {
  const settings = catalogSettings(t, { 'menu / ': 'Menu', 'menu / café': 'Cafe' })
  const source = IMPORT + "export const out = [t(`menu / `), t(`menu / ${''}`)]"
  assert.deepEqual(run(source, 'en', settings), ['Menu', 'Menu'])
})

for (const key of ['@locale', 'a\x01b']) {
  test(`reserved key ${JSON.stringify(key)} fails at the call that would emit it`, (t) => {
    const settings = catalogSettings(t, { [key]: 'Reserved' })
    for (const call of [`t(${JSON.stringify(key)})`, 't.dynamic(key)']) {
      assert.throws(() => compile(IMPORT + call, { settings }), (error) => {
        assert.match(error.message, /Shelf\.tsx: .*Reserved message key .*Rename/)
        assert.ok(error.message.includes(JSON.stringify(key)))
        return true
      })
    }
  })
}

const UNTOUCHED = {
  'a shadowed require': "const read = require => require('next-dialect')",
  'other exports': "export { other as t } from 'next-dialect'\nexport * from './other'",
  'type-only re-exports': "export type { t } from 'next-dialect'\nexport { type t as T } from 'next-dialect'",
  'a local type-only re-export': "import { t } from 'next-dialect'\nexport type { t }",
  'type-only uses': [
    "import type { t as T } from 'next-dialect'",
    "import { t, type Translate } from 'next-dialect'",
    'export type A = typeof t',
    'export type B = typeof T',
    'export type C = typeof t.rich',
    'export const label = (tr: typeof t, other: Translate) => [tr, other]',
  ].join('\n'),
}

for (const [name, source] of Object.entries(UNTOUCHED)) {
  test(`still allowed in the browser: ${name}`, () => {
    assert.doesNotThrow(() => compile(source))
  })
}

test('t.rich, t.dynamic and t.locale still compile', () => {
  const code = compile(IMPORT + "export const out = [t.rich('home.title'), t.dynamic(key, undefined, 'home.'), t.locale]")
  assert.match(code, /__dialect_rich\(/)
  assert.match(code, /__dialect_icu\(/)
  assert.doesNotMatch(code, /\bt\./)
})

test('passing t is left alone on the server and in development', () => {
  const source = IMPORT + "import { label } from './label'\nexport const out = label(t)"
  for (const options of [{ isServer: true }, { isProduction: false }]) {
    assert.match(compile(source, options), /label\(t\)/)
  }
})

test('a missing dynamic key compiles to the key path the server renders', () => {
  const source = (key) => `${IMPORT}const kind = ${JSON.stringify(key)}\nexport const out = t(\`home.\${kind}\`)`
  assert.equal(run(source('title')), 'Welkom')
  for (const key of ['unlisted', 'toString', '__proto__']) assert.equal(run(source(key)), `home.${key}`)
  assert.equal(run(`${IMPORT}const s = 'gone'\nexport const out = t(\`home.status.\${s}\`)`), 'home.status.gone')
})

const { __setClientState } = await import('../src/runtime/client-state.js')
const CLIENT_RUNTIME = pathToFileURL(path.join(HERE, '..', 'src', 'runtime', 't.client.js')).href

async function browserRuntime(t, nodeEnv) {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = nodeEnv
  globalThis.window = globalThis
  delete globalThis.__DIALECT_MISSING__
  t.after(() => {
    delete globalThis.window
    if (previous === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous
  })
  const logged = t.mock.method(console, 'error', () => {})
  const runtime = await import(`${CLIENT_RUNTIME}?env=${nodeEnv}`)
  __setClientState('en', { 'home.title': 'Welcome', 'other.key': 'Other' })
  return { translate: runtime.t, lines: () => logged.mock.calls.map((call) => call.arguments.join(' ')) }
}

test('development browser: a missing key renders the key and is reported once per key', async (t) => {
  const { translate, lines } = await browserRuntime(t, 'development')
  for (let i = 0; i < 2; i++) {
    assert.equal(translate('home.title'), 'Welcome')
    assert.equal(translate('home.gone'), 'home.gone')
    assert.equal(translate.rich('home.gone'), 'home.gone')
    assert.equal(translate.dynamic('home.other'), 'home.other')
  }
  assert.equal(lines().length, 2)
  assert.match(lines()[0], /MISSING_MESSAGE.*"home\.gone".*"en"/)
})

test('development browser: t.dynamic shows and reports keys named like built-in object properties as missing', async (t) => {
  const { translate, lines } = await browserRuntime(t, 'development')
  const keys = ['constructor', 'toString', '__proto__']
  for (const key of keys) {
    for (const params of [undefined, { n: 1 }]) assert.equal(translate.dynamic(key, params), key)
  }
  assert.equal(lines().length, keys.length)
  keys.forEach((key, i) => assert.ok(lines()[i].includes(`MISSING_MESSAGE: no message for key "${key}"`)))
})

test('t.dynamic outside its prefix renders the key, as the compiled browser code does', async (t) => {
  const { translate } = await browserRuntime(t, 'development')
  assert.equal(translate.dynamic('other.key', undefined, 'other.'), 'Other')
  assert.equal(translate.dynamic('other.key', undefined, 'home.'), 'other.key')
})

test('t.dynamic only emits keys under a readable prefix', () => {
  for (const prefix of ["'home.status.'", '`home.status.`', 'area', 'status', "'home.status.' as const"]) {
    const source = IMPORT + "const area = 'home.status.' as const\nconst status = `home.status.` as const\n" +
      'export const out = ["home.status.closed", "home.title"].map(key => t.dynamic(key, undefined, ' + prefix + '))'
    const code = compile(source)
    assert.doesNotMatch(code, /home\.greeting/)
    assert.deepEqual(run(source), ['Closed', 'home.title'], prefix)
  }
  assert.equal(run(IMPORT + "export const out = t.dynamic('home.title', {})"), 'Welkom')
})

test('compiled t.dynamic and mixed template keys show text that reads as a JSON array as written', (t) => {
  const messages = fs.mkdtempSync(path.join(scratchParent(), 'json-text-'))
  t.after(() => fs.rmSync(messages, { recursive: true, force: true }))
  const catalog = { list: { none: '[]', pair: '[1, 2]', some: '{n, plural, one {# item} other {# items}}' } }
  for (const locale of SETTINGS.locales) {
    fs.mkdirSync(path.join(messages, locale))
    fs.writeFileSync(path.join(messages, locale, 'messages.json'), JSON.stringify(catalog))
  }
  const shown = (call) =>
    run(`${IMPORT}export const out = ['none', 'pair', 'some'].map((name) => ${call})`, 'en', { ...SETTINGS, messages })
  for (const call of ['t.dynamic(`list.${name}`, { n: 2 })', 't(`list.${name}`, { n: 2 })']) {
    assert.deepEqual(shown(call), ['[]', '[1, 2]', '2 items'], call)
  }
})

test('production browser: an uncompiled translator without a catalog cannot render raw keys', async (t) => {
  const { translate } = await browserRuntime(t, 'production')
  __setClientState('en', null)
  for (const call of [translate, translate.rich, translate.dynamic]) {
    assert.throws(() => call('home.title'), /Uncompiled browser translation.*static import/)
  }
})

test('production browser: nothing is logged', async (t) => {
  const { translate, lines } = await browserRuntime(t, 'production')
  assert.equal(translate('home.gone'), 'home.gone')
  assert.deepEqual(lines(), [])
})

test('the number of reported keys is bounded', (t) => {
  delete globalThis.__DIALECT_MISSING__
  const logged = t.mock.method(console, 'error', () => {})
  for (let i = 0; i < 1500; i++) format.reportMissingKey(`user.${i}`, 'en')
  assert.equal(logged.mock.callCount(), 1000)
  delete globalThis.__DIALECT_MISSING__
})

const METADATA_ENTRY = `import { t } from 'next-dialect'
const titled = (translate: typeof t) => ({ title: translate('home.title') })
FORM
export default function Entry() { return <h1>{t('home.title')}</h1> }
`
const METADATA_FORMS = {
  moved: "export async function generateMetadata() { return { ...titled(t), description: t('home.title') } }",
  renamed: "const build = () => ({ ...titled(t), description: t('home.title') })\nexport { build as generateMetadata }",
}

for (const [form, source] of Object.entries(METADATA_FORMS)) {
  test(`t called and passed as a value inside a ${form} generateMetadata compiles, wrapped on the server`, () => {
    const entry = METADATA_ENTRY.replace('FORM', source)
    for (const name of ['layout', 'page', 'not-found']) {
      const filename = `/repo/app/[locale]/${name}.tsx`
      const server = compile(entry, { isServer: true, filename })
      assert.match(server, /titled\(t\)/)
      assert.match(server, /description: t\('home\.title'\)/)
      assert.match(server, /\.bind(Page)?Metadata\(\w+, "locale"\)/)
      const wrappedThenCompiled = compile(server, { filename })
      assert.match(wrappedThenCompiled, /\.bind(Page)?Metadata\(\w+, "locale"\)/)
      assert.doesNotMatch(wrappedThenCompiled, /titled\(t\)|\bt\('home/)
    }
  })
}

test('production browser on webpack: the missing-key report is an unused export, which minifying drops', async (t) => {
  const { default: loadWebpack } = await import('next/dist/compiled/webpack/bundle5.js')
  const { webpack } = loadWebpack()
  const out = fs.mkdtempSync(path.join(scratchParent(), 'webpack-client-'))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  const browserEntry = `import { t } from ${JSON.stringify(fileURLToPath(CLIENT_RUNTIME))}\nglobalThis.translate = t`
  const stats = await new Promise((resolve, reject) =>
    webpack(
      {
        mode: 'production',
        entry: 'data:text/javascript,' + encodeURIComponent(browserEntry),
        externals: { react: 'var React' },
        optimization: { minimize: false, concatenateModules: false },
        output: { path: out },
        plugins: [new webpack.DefinePlugin({ 'typeof window': JSON.stringify('object') })],
      },
      (error, result) => (error ? reject(error) : resolve(result))
    )
  )
  const { errors, modules, moduleGraph } = stats.compilation
  assert.deepEqual(errors, [])
  const runtime = [...modules].find(({ resource }) => resource?.endsWith('format.js'))
  const usedExports = [...moduleGraph.getUsedExports(runtime, 'main')]
  assert.ok(usedExports.includes('__icu'))
  assert.ok(!usedExports.includes('reportMissingKey'))
})

test('unknown literal keys use the same diagnostic for built-in names', () => {
  for (const key of ['constructor', 'toString', '__proto__']) {
    assert.throws(() => compile(IMPORT + `t('${key}')`), /Unknown message key/)
  }
})

for (const [form, source, reference] of [
  ['default from another module', "export { default, generateStaticParams, generateMetadata } from './shared'", /default as (_default\w*)/],
  ['named from another module', "export { Layout as default, generateStaticParams, generateMetadata } from './shared'", /Layout as (_default\w*)/],
  ['local', "export { Layout as default }\nconst Layout = () => null\nexport { generateStaticParams, generateMetadata } from './shared'", /const (Layout) =/],
]) {
  for (const [entry, bind] of [['layout', 'bind'], ['page', 'bindPage'], ['template', 'boundLocale']]) {
    test(`server ${entry} binds a default exported by specifier: ${form}`, () => {
      const options = { isServer: true, filename: `/repo/app/[locale]/${entry}.tsx` }
      const code = compile(source, options)
      assert.match(code, /export default async function DialectLocaleEntry/)
      assert.ok(code.includes('.' + bind + '('))
      assert.match(code, reference)
      assert.ok(code.includes('.el(' + code.match(reference)[1] + ','))
      assert.equal(code.includes('next-dialect/provider'), entry === 'layout')
      assert.match(code, /\.staticParams\(/)
      assert.match(code, entry === 'page' ? /\.bindPageMetadata\(/ : /\.bindMetadata\(/)
    })
  }
}

test('type-only default and static params specifiers are preserved', () => {
  const options = { isServer: true, filename: '/repo/app/[locale]/layout.tsx' }
  for (const source of ["export type { Layout as default } from './shared'", "export { type Layout as default } from './shared'"]) {
    const code = compile(source, options)
    assert.match(code, /Layout as default/)
    assert.doesNotMatch(code, /DialectLocaleEntry|next-dialect\/provider/)
  }
  const type = compile('export default interface Layout {}', options)
  assert.match(type, /export default interface Layout/)
  assert.doesNotMatch(type, /DialectLocaleEntry|next-dialect\/provider/)
  const code = compile("export { default, type generateStaticParams, type metadata } from './shared'", options)
  assert.match(code, /DialectLocaleEntry/)
  assert.match(code, /type generateStaticParams, type metadata/)
  assert.doesNotMatch(code, /\.staticParams\(/)
})

test('a client page with a re-export gets the same page binding as a declared default', () => {
  const options = { isServer: true, filename: '/repo/app/[locale]/page.tsx' }
  for (const source of ["export default function Page() { return null }", "export { default } from './page-content'"]) {
    const code = compile("'use client'\n" + source, options)
    assert.match(code, /^'use client'/)
    assert.match(code, /\.bindPage\(/)
    assert.doesNotMatch(code, /next-dialect\/provider|generateMetadata/)
  }
})

test('a local default remains visible inside the wrapper even when named props', () => {
  const code = compile('const props = () => null; export { props as default }', {
    isServer: true,
    filename: '/repo/app/[locale]/page.tsx',
  })
  assert.match(code, /\.el\(props, _props\)/)
})
