import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LOCALE_FOLDERS = path.join(HERE, 'fixtures', 'locale-folders')
const APP = path.join(HERE, 'fixtures', 'app')
const WRAPPER = path.join(APP, 'lib', 'translations.ts')

process.env.DIALECT_MESSAGES = LOCALE_FOLDERS
process.env.DIALECT_MESSAGES_PATTERN = '{locale}/messages.json'
process.env.DIALECT_DEFAULT = 'en'
process.env.DIALECT_LOCALES = 'en,nl'
process.env.DIALECT_INTL_SOURCES = JSON.stringify(['next-intl', 'next-intl/server', '@/i18n', WRAPPER])

const require_ = createRequire(import.meta.url)
const babel = require_('next/dist/compiled/babel/core')
const createDialectTransform = require_('../src/compiler/transform.cjs')
const catalogs = require_('../src/compiler/catalog.cjs')
const tokens = require_('../src/compiler/tokens.cjs')
const { TOK, RAW_TOK, LOCALE_TOK } = tokens

const q = (s) => '"' + s + '"'
const FILE = path.join(APP, 'components', 'Widget.tsx')

function compile(code, { isServer = false, isProduction = true, filename = FILE } = {}) {
  return babel.transformSync(code, {
    filename,
    configFile: false,
    babelrc: false,
    parserOpts: { sourceType: 'module', plugins: ['jsx', 'typescript'] },
    generatorOpts: { jsescOption: { minimal: true } },
    plugins: [(api) => createDialectTransform(api, { isServer, isProduction, filename })],
  }).code
}

const hook = (body, { source = 'next-intl', ns = '"home"', imp = 'useTranslations' } = {}) =>
  `import { ${imp} } from '${source}'\nexport async function C({ s, n, ok }) {\n  const t = ${
    imp === 'getTranslations' ? 'await ' : ''
  }${imp}(${ns})\n  return ${body}\n}`

const literalOf = (code) => {
  const m = code.match(/return ([\s\S]*?);\n\}/)
  return m[1]
}

const nl = catalogs.loadResolved(LOCALE_FOLDERS, 'nl', 'en')
const substitute = (code, catalog = nl, locale = 'nl') =>
  tokens.replaceTokens(code, { catalog, locale })

test('locale-folder layout: locales are listed from <locale>/messages.json folders', () => {
  assert.deepEqual(catalogs.listLocales(LOCALE_FOLDERS).sort(), ['en', 'nl'])
  assert.equal(
    catalogs.localeFile(LOCALE_FOLDERS, 'nl'),
    path.join(LOCALE_FOLDERS, 'nl', 'messages.json')
  )
})

test('locale-folder layout: default-locale fallback is merged per key', () => {
  assert.equal(nl['home.title'], 'Welkom')
  assert.equal(nl['home.onlyEn'], 'English only')
  assert.equal(nl['home.status.closed'], 'Closed')
  assert.deepEqual(catalogs.missingKeys(LOCALE_FOLDERS, 'nl', 'en'), ['home.onlyEn', 'home.status.closed'])
})

test('locale-folder layout: a pattern without {locale} is rejected', () => {
  assert.throws(() => catalogs.messagesPattern('messages.json'), /must contain \{locale\}/)
})

test('t(key) on a static message compiles to a namespaced token literal', () => {
  const out = compile(hook('t("title")'))
  assert.equal(literalOf(out), q(TOK('home.title')))
  assert.ok(!out.includes('next-intl'), 'the next-intl import must be dropped')
  assert.ok(!out.includes('useTranslations'))
})

test('t(key, params) picks __fmt for simple params and __icu for plurals', () => {
  const fmt = compile(hook('t("greeting", { name: s })'))
  assert.match(fmt, /import \{ __fmt as __dialect_fmt \} from "next-dialect\/format"/)
  assert.equal(literalOf(fmt), `__dialect_fmt(${q(TOK('home.greeting'))}, {\n    name: s\n  })`)
  const icu = compile(hook('t("items", { count: n })'))
  assert.ok(literalOf(icu).startsWith(`__dialect_icu(${q(TOK('home.items'))}`))
  assert.ok(literalOf(icu).endsWith(`${q(LOCALE_TOK)})`))
})

test('t.rich compiles to __icuRich with the tag callbacks', () => {
  const out = compile(hook('t.rich("terms", { name: s, link: (c) => <a>{c}</a> })'))
  assert.match(out, /from "next-dialect\/rich"/)
  assert.ok(literalOf(out).startsWith(`__dialect_rich(${q(TOK('home.terms'))}, {`))
})

test('t on a message with rich tags is a compile error pointing at t.rich', () => {
  assert.throws(() => compile(hook('t("terms", { name: s })')), /\[next-dialect\].*"home.terms" contains rich-text tags; call t.rich/)
})

test('t.raw returns the raw text, per locale, for leaves, objects and arrays', () => {
  const leaf = compile(hook('t.raw("quoted")'))
  assert.equal(literalOf(leaf), q(RAW_TOK('home.quoted')))
  assert.equal(eval(substitute(literalOf(leaf), catalogs.loadResolved(LOCALE_FOLDERS, 'en', 'en'), 'en').out), "It''s {name}")

  const tree = compile(hook('t.raw("status")'))
  const nlTree = substitute(`(${literalOf(tree)})`)
  assert.deepEqual(nlTree.errors, [])
  assert.deepEqual(eval(nlTree.out), { active: 'Actief', closed: 'Closed' })

  const list = compile(hook('t.raw("list")'))
  assert.deepEqual(eval(substitute(literalOf(list)).out), ['een', 'twee'])
})

test('t.has is a build-time constant, bounded for dynamic keys', () => {
  assert.equal(literalOf(compile(hook('t.has("title")'))), 'true')
  assert.equal(literalOf(compile(hook('t.has("status")'))), 'true')
  assert.equal(literalOf(compile(hook('t.has("missing")'))), 'false')
  const dyn = literalOf(compile(hook('t.has(`status.${s}`)')))
  const has = (s) => eval(dyn)
  assert.equal(has('active'), true)
  assert.equal(has('closed'), true)
  assert.equal(has('toString'), false)
  assert.equal(has('nope'), false)
})

test('dynamic keys are bounded by the namespace plus the template prefix', () => {
  const out = literalOf(compile(hook('t(`status.${s}`)')))
  const lookup = eval(`(s) => (${out})`)
  assert.equal(lookup('active'), TOK('home.status.active'))
  assert.equal(lookup('closed'), TOK('home.status.closed'))
  assert.ok(!out.includes(TOK('home.title')), 'only the bounded keys may land in the chunk')

  const byNamespace = literalOf(compile(hook('t(s)', { ns: '"home.status"' })))
  assert.equal(eval(`((s) => (${byNamespace}))`)('active'), TOK('home.status.active'))
})

test('unbounded dynamic keys are compile errors', () => {
  assert.throws(() => compile(hook('t(s)', { ns: '' })), /\[next-dialect\] t\(\) needs a statically bounded key/)
  assert.throws(() => compile(hook('t(`${s}`)', { ns: '' })), /\[next-dialect\] t\(\): template keys need a static prefix/)
  assert.throws(() => compile(hook('t(`${s}.${n}`)')), /exactly one \$\{\.\.\.\} segment/)
  assert.throws(() => compile(hook('t(`nothing.${s}`)')), /No message keys match the pattern "home.nothing.\*"/)
})

test('unknown keys stay compile errors, including through t.raw', () => {
  assert.throws(() => compile(hook('t("missing")')), /\[next-dialect\] Unknown message key "home.missing"/)
  assert.throws(() => compile(hook('t.raw("missing")')), /Unknown message key "home.missing"/)
  assert.throws(() => compile(hook('t.rich("title")', { ns: '"other"' })), /Unknown message key "other.title"/)
})

test('a conditional key compiles each branch on its own', () => {
  const out = literalOf(compile(hook('t(ok ? "home.title" : "top", { name: s })', { ns: '' })))
  assert.equal(out, `ok ? ${q(TOK('home.title'))} : ${q(TOK('top'))}`)
})

test('useTranslations() without a namespace uses root keys', () => {
  assert.equal(literalOf(compile(hook('t("top")', { ns: '' }))), q(TOK('top')))
})

test('await getTranslations(ns) and getTranslations({ locale, namespace })', () => {
  const plain = compile(hook('t("title")', { imp: 'getTranslations', source: 'next-intl/server' }))
  assert.equal(literalOf(plain), q(TOK('home.title')))
  const opts = compile(
    hook('t("title")', {
      imp: 'getTranslations',
      source: 'next-intl/server',
      ns: '{ locale: s, namespace: "home" }',
    })
  )
  assert.equal(literalOf(opts), q(TOK('home.title')))
})

test('server layer: calls stay runtime lookups on dialect t, bound to the locale', () => {
  const out = compile(
    hook('[t("title"), t.rich("terms", { link: (c) => c }), t(`status.${s}`)]'),
    { isServer: true }
  )
  assert.match(out, /import \{ t as _dialect_t \} from "next-dialect"/)
  assert.match(out, /_dialect_t\("home\.title"\)/)
  assert.match(out, /_dialect_t\.rich\("home\.terms", \{/)
  assert.match(out, /_dialect_t\(`home\.status\.\$\{s\}`\)/)
  assert.ok(!out.includes('\u0001'), 'server output carries no tokens')
})

test('server layer: getTranslations({ locale }) binds the request locale', () => {
  const out = compile(
    hook('t("title")', {
      imp: 'getTranslations',
      source: 'next-intl/server',
      ns: '{ locale: s, namespace: "home" }',
    }),
    { isServer: true }
  )
  assert.match(out, /import \{ bind as _dialect_bind \} from "next-dialect\/internal"/)
  assert.match(out, /_dialect_bind\(s\);\n\s+return _dialect_t\("home\.title"\)/)
})

test('server layer: t.raw selects a per-locale value with the request locale', () => {
  const out = literalOf(compile(hook('t.raw("status")'), { isServer: true }))
  const pick = (locale) => eval(`(${out.replace(/_dialect_t\.locale/, JSON.stringify(locale))})`)
  assert.deepEqual(pick('nl'), { active: 'Actief', closed: 'Closed' })
  assert.deepEqual(pick('en'), { active: 'Active', closed: 'Closed' })
})

test('dev client build: runtime lookups with namespaced keys, no tokens', () => {
  const out = compile(hook('t("greeting", { name: s })'), { isProduction: false })
  assert.match(literalOf(out), /^_dialect_t\("home\.greeting", \{/)
})

test('hooks re-exported by a configured wrapper module compile the same way', () => {
  const alias = compile(hook('t("title")', { source: '@/i18n' }))
  assert.equal(literalOf(alias), q(TOK('home.title')))
  const relative = compile(hook('t("title")', { source: '../lib/translations' }))
  assert.equal(literalOf(relative), q(TOK('home.title')))
  assert.ok(!relative.includes('translations'))
  const own = compile(hook('t("title")', { source: 'next-dialect/intl' }))
  assert.equal(literalOf(own), q(TOK('home.title')))
})

test('hooks from modules that are not configured are left alone', () => {
  const out = compile(hook('t("title")', { source: '../lib/other' }))
  assert.match(out, /useTranslations\("home"\)/)
  assert.match(out, /return t\("title"\)/)
})

test('other imports from next-intl survive', () => {
  const out = compile(
    `import { useTranslations, useLocale } from 'next-intl'\nexport function C() { const t = useTranslations('home'); return [t('title'), useLocale()] }`
  )
  assert.match(out, /import \{ useLocale \} from 'next-intl'/)
})

test('nested translator calls inside a conditional key are all compiled', () => {
  const out = compile(hook('t.rich(ok ? "terms" : "terms", { name: t("title") })'))
  assert.ok(!/\bt\(/.test(literalOf(out)), literalOf(out))
  assert.equal(out.split(TOK('home.title')).length - 1, 2)
})

test('forms without a compiled equivalent are compile errors', () => {
  const cases = [
    [hook('t.markup("terms", { link: (c) => c })'), /t\.markup returns strings/],
    [hook('t.formatThing("title")'), /t\.formatThing cannot be compiled/],
    [hook('format(t)'), /can only be called directly/],
    [hook('t("items", { count: n }, { number: {} })'), /per-call formats/],
    [hook('t.raw("title", { x: 1 })'), /t\.raw takes only a key/],
    [hook('t("title")', { ns: 'ns' }), /useTranslations: the namespace must be a string literal/],
    [
      hook('t("title")', { imp: 'getTranslations', ns: '{ namespace: "home", formats: {} }' }),
      /only \{ locale, namespace \} options/,
    ],
    [
      `import { useTranslations } from 'next-intl'\nexport function C() { let t = useTranslations('home'); t = null; return t('title') }`,
      /is reassigned/,
    ],
    [
      `import { useTranslations } from 'next-intl'\nconst hooks = [useTranslations]`,
      /useTranslations can only be called as const t = useTranslations\(namespace\)/,
    ],
    [
      `import { getTranslations } from 'next-intl/server'\nexport async function C() { const p = getTranslations('home') }`,
      /getTranslations must be awaited directly/,
    ],
    [
      `import { useTranslations } from 'next-intl'\nexport function C() { return useTranslations('home')('title') }`,
      /Assign the translator to a variable/,
    ],
  ]
  for (const [code, re] of cases) {
    assert.throws(() => compile(code), (err) => re.test(err.message) && err.message.includes('[next-dialect]'), code)
  }
})

test('raw tokens substitute raw text and report unknown keys', () => {
  const { out, errors } = tokens.replaceTokens(`"${RAW_TOK('home.items')}"`, { catalog: nl, locale: 'nl' })
  assert.equal(eval(out), '{count, plural, one {# ding} other {# dingen}}')
  assert.deepEqual(errors, [])
  const bad = tokens.replaceTokens(RAW_TOK('home.nope'), { catalog: nl, locale: 'nl' })
  assert.deepEqual(bad.errors, ['unknown message key "home.nope"'])
})

test('mayNeedTransform lets files that only use the hooks through', () => {
  assert.equal(createDialectTransform.mayNeedTransform("import { useTranslations } from '@/i18n'", FILE), true)
  assert.equal(createDialectTransform.mayNeedTransform('export const x = 1', FILE), false)
})
