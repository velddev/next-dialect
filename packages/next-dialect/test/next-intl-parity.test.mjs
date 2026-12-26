import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTranslator } from 'next-intl'
import { scratchParent } from './scratch.mjs'
import { buildLocaleTables } from '../src/url-locale.mjs'
import { neutralizeChunk } from '../src/url-locale-build.mjs'
import { __fmt, __icu, __lookup } from '../src/runtime/format.js'
import { __icuRich } from '../src/runtime/rich.js'
import { __setClientState } from '../src/runtime/client-state.js'
import { t as runtimeT } from '../src/runtime/t.client.js'
import { __compiled } from '../src/runtime/t.server.js'

const require_ = createRequire(import.meta.url)
const babel = require_('next/dist/compiled/babel/core')
const createDialectTransform = require_('../src/compiler/transform.cjs')
const { replaceTokens } = require_('../src/compiler/tokens.cjs')

const SCRATCH = scratchParent()
const LOCALES = ['en', 'nl', 'de', 'ar', 'ja', 'pl', 'ru', 'cy']
const NEW_YEAR_UTC = 1767225600000
const VALUES = {
  name: 'Ada',
  n: 1,
  count: 3,
  big: 1234567.891,
  ratio: 0.256,
  tier: 'pro',
  day: NEW_YEAR_UTC,
  empty: null,
  off: false,
  on: true,
  zero: 0,
  padded: '01',
  timestamp: String(NEW_YEAR_UTC),
  large: 9007199254740993n,
  negative: -1.5,
  user_name: 'ada',
  prénom: 'Zoë',
  0: 'zero',
}
const TAGS = {
  b: (chunks) => createElement('b', null, chunks),
  i: (chunks) => createElement('i', null, chunks),
  join: (chunks) => chunks.join('|'),
  pass: (chunks) => chunks,
}

const DATE_STYLES = ['', ', short', ', medium', ', long', ', full', ', ::yyyyMMMdd', ', ::EEEEdMMMM', ', ::jmm', ', ::Hmm']

const WITH_VALUES = [
  "It''s {name} time",
  "It's {name} time",
  "''{name}''",
  "'''{name}'''",
  "'''' {name}",
  "'{name}' is {name}",
  "'{'{name}'}'",
  "'{literal}' {name}",
  "Quoted '{braces and ''apostrophes''}' then {name}",
  "Unclosed '{quote {name}",
  "'<'b> {name}",
  'a < {n}',
  'Hello { name }',
  'Hello {\n  name\t}',
  '{name}{name}{ n }',
  '{user_name} {prénom} {0}',
  '[{empty}]',
  '[{off}][{zero}]',
  '{on}',
  '{tier, select, pro {[{off}]} other {}}',
  '{off, plural, =0 {exact} other {#}}',
  '{count, plural, =0 {{missing}} other {#}}',
  '{empty, plural, =0 {exact} other {#}}',
  '{padded, selectordinal, offset:1 =1 {exact} other {#}}',
  '{zero, plural, offset:1 =0 {exact #} other {#}}',
  '{negative, plural, one {one #} few {few #} many {many #} other {other #}}',
  "{count, plural, offset:1 other {# {tier, select, pro {# {n, selectordinal, one {#st} other {#}}} other {}} '#' #}}",
  '{large, number, ::scale/2}',
  '{timestamp, date, short} {timestamp, time, ::HHmmssz}',
  "$& $1 {name} \\ \" ` '</script>'",
  "C''est tout",
  "{n, plural, one {It''s # '{'thing'}' for { name }} other {They''re # things}}",
  "{count, plural, one {It''s one} other {They''re { count } '#' # '{things}' for { name }}}",
  '{count, plural, offset:1 =0 {none} =3 {exactly {name}} other {#}}',
  '{ n , selectordinal , one {#st} two {#nd} few {#rd} other {#th} }',
  "{tier, select, pro {It''s { name }''s '{'plan'}'} other {none}}",
  '{tier, select, pro {{count, plural, one {#} other {# items on {day, date, medium}}}} other {}}',
  '{big, number} {big, number, integer} {ratio, number, percent}',
  '{ratio, number, ::percent scale/100} {big, number, ::currency/EUR} {big, number, ::compact-short} {ratio, number, ::.00}',
  ...DATE_STYLES.map((style) => `On {day, date${style}} for {name}`),
  ...DATE_STYLES.map((style) => `At { day , time${style} }`),
]

const WITHOUT_VALUES = [
  'Plain text',
  "It's plain",
  "It''s plain",
  "'''' ''twice''",
  "Use '{name}' here",
  "Use '{two words}' here",
  "'<'b>",
  'a < b',
  '',
]

const RICH = [
  '[]',
  '["text"]',
  '{on}',
  '[{on}][{off}]',
  '<b>{on} {off} {zero}</b>',
  '{tier, select, pro {<b>{name}</b>} other {<unused>{missing}</unused>}}',
  '<join>one</join><join>Hello <pass>{name}</pass>!</join>',
  '<b>שלום\u00a0<i>{name}</i> 👋</b>\n<b>مرحبا</b>',
  '{count, plural, offset:1 other {<b># <i>{n, plural, other {#}}</i> #</b>}}',
  "It''s <b>{ name }</b>",
  "<b>It''s '{'{name}'}'</b> and <i>{count, plural, one {#} other {# ''more''}}</i>",
  '{tier, select, pro {<b>{day, date, long}</b>} other {none}}',
  "<b>nested <i>{name}</i></b> '<b>'",
  "It''s {name}, '{name}'",
  "''{name}''",
]

const CATALOG = { values: WITH_VALUES, bare: WITHOUT_VALUES, rich: RICH }
const keyed = (list) => Object.fromEntries(list.map((message, i) => ['k' + i, message]))
const messages = Object.fromEntries(Object.entries(CATALOG).map(([group, list]) => [group, keyed(list)]))

const TRANSLATOR_VALUES = `
const alias = t
const passedBare = (translate, key) => translate(key)
const passed = (translate, key, params) => translate(key, params)
const passedRich = (translate, key, params) => translate.rich(key, params)
`
const PASSED_HELPER = { bare: 'passedBare', values: 'passed', rich: 'passedRich' }

const CALLS = Object.entries(CATALOG).flatMap(([group, list]) =>
  list.flatMap((message, i) => {
    const key = `${group}.k${i}`
    const args = group === 'bare' ? '' : ', values'
    const literal = `t${group === 'rich' ? '.rich' : ''}('${key}'${args})`
    const template = `t${group === 'rich' ? '.rich' : ''}(\`${group}.k\${${i}}\`${args})`
    const dynamic = group === 'rich' ? [] : [`t.dynamic('${key}'${args || ', undefined'}, '${group}.')`]
    const aliased = literal.replace(/^t/, 'alias')
    const passed = `${PASSED_HELPER[group]}(t, '${key}'${args})`
    return [literal, template, aliased, passed, ...dynamic].map((call) => ({ call, key, group, message }))
  })
)

const html = (value) => renderToStaticMarkup(createElement('p', null, value))
const evaluate = (calls, scope) =>
  new Function(...Object.keys(scope), `${TRANSLATOR_VALUES}return [${calls.join(',\n')}].map((run) => run())`)(...Object.values(scope))
const asThunks = CALLS.map(({ call }) => `() => ${call}`)

function compileClient(directory) {
  const filename = path.join(directory, 'Widget.jsx')
  const { code } = babel.transformSync(`import { t } from 'next-dialect'${TRANSLATOR_VALUES}export const all = [${asThunks.join(',\n')}]`, {
    filename,
    configFile: false,
    babelrc: false,
    parserOpts: { sourceType: 'module' },
    plugins: [(api) => createDialectTransform(api, { isServer: false, isProduction: true, filename })],
  })
  return code.replace(/^import .*$/gm, '').replace('export const all =', 'return')
}

function runCompiled(code, values, locale, self) {
  const scope = { self, values, __dialect_fmt: __fmt, __dialect_icu: __icu, __dialect_lookup: __lookup, __dialect_rich: __icuRich }
  assert.doesNotMatch(code, /\b_?t\(|\b_?t\./, locale)
  return new Function(...Object.keys(scope), code)(...Object.values(scope)).map((run) => run())
}

function runFromTables(code, values, locale, directory) {
  const rel = 'chunks/widget.js'
  const { out, keys, errors } = neutralizeChunk(rel, code)
  assert.deepEqual(errors, [])
  const built = buildLocaleTables({ chunkKeys: { [rel]: [...keys] }, messages: directory, locales: LOCALES, defaultLocale: 'en' })
  assert.deepEqual(built.errors, [])
  const [, table] = JSON.parse(built.entries[locale][rel])
  return runCompiled(out, values, locale, { __DIALECT__: { g: (id, i) => table[i], L: () => locale } })
}

function nextIntlResults(locale, timeZone, values) {
  let rendering
  const translate = createTranslator({
    locale,
    messages,
    timeZone,
    onError(error) {
      throw new Error(`next-intl rejects ${rendering}`, { cause: error })
    },
  })
  return CALLS.map(({ key, group, message }) => {
    rendering = message
    if (group === 'bare') return translate(key)
    return group === 'rich' ? translate.rich(key, values) : translate(key, values)
  })
}

for (const [timeZone, mode] of [
  ['America/Los_Angeles', 'development'],
  ['Pacific/Kiritimati', 'development'],
  ['Pacific/Kiritimati', 'production'],
]) {
  test(`every message renders what next-intl renders, in the browser and on the server (${timeZone}, ${mode})`, async (t) => {
    fs.mkdirSync(SCRATCH, { recursive: true })
    const directory = fs.mkdtempSync(path.join(SCRATCH, 'parity-'))
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
    t.mock.method(console, 'warn', () => {})
    for (const locale of LOCALES) fs.writeFileSync(path.join(directory, `${locale}.json`), JSON.stringify(messages))
    Object.assign(process.env, {
      DIALECT_MESSAGES: directory,
      DIALECT_DEFAULT: 'en',
      DIALECT_LOCALES: LOCALES.join(),
      DIALECT_TIME_ZONE: timeZone,
      NODE_ENV: mode,
    })
    globalThis.window = {}
    t.after(() => delete globalThis.window)

    const code = compileClient(directory)
    const values = { ...VALUES, ...TAGS }
    for (const locale of LOCALES) {
      const catalog = Object.fromEntries(
        Object.entries(messages).flatMap(([group, list]) => Object.entries(list).map(([k, message]) => [`${group}.${k}`, message]))
      )
      const substituted = replaceTokens(code, { catalog, locale })
      assert.deepEqual(substituted.errors, [])
      __setClientState(locale, __compiled(locale))
      const rendered = {
        inlined: runCompiled(substituted.out, values, locale),
        tables: runFromTables(code, values, locale, directory),
        server: evaluate(asThunks, { t: runtimeT, values }),
      }
      const expected = nextIntlResults(locale, timeZone, values)
      for (const [side, results] of Object.entries(rendered)) {
        CALLS.forEach(({ call, message }, i) => {
          assert.equal(html(results[i]), html(expected[i]), `${locale} ${side} ${call}: ${message}`)
        })
      }
    }
  })
}

test('a message with parameters in one locale only keeps its quoting in the others', () => {
  const { analyze } = require_('../src/compiler/icu.cjs')
  const shown = (message) => {
    const { kind, ast, text } = analyze(message, 'en')
    return __icu(kind === 'icu' ? JSON.stringify(ast) : text, { name: 'Ada' }, 'en')
  }
  for (const message of ["Use '{name}'", "C''est tout", "'{two words}'"]) {
    const expected = createTranslator({ locale: 'en', messages: { message } })('message', { name: 'Ada' })
    assert.equal(shown(message), expected, message)
  }
})

test('missing arguments keep the simple placeholder or omit the ICU argument', () => {
  const { analyze } = require_('../src/compiler/icu.cjs')
  const messages = { simple: 'Hi {name}', nested: '{n, plural, other {Hi {name}}}' }
  const errors = []
  const t = createTranslator({ locale: 'en', messages, onError: (error) => errors.push(error.code) })
  const values = { n: 2 }
  assert.equal(t('simple', values), 'simple')
  assert.equal(t('nested', values), 'nested')
  assert.deepEqual(errors, ['FORMATTING_ERROR', 'FORMATTING_ERROR'])
  assert.equal(__fmt(messages.simple, values), 'Hi {name}')
  assert.equal(html(__icuRich(messages.simple, values, 'en')), html('Hi {name}'))
  const { ast } = analyze(messages.nested, 'en')
  for (const entry of [ast, JSON.stringify(ast)]) {
    assert.equal(__icu(entry, values, 'en'), 'Hi ')
    assert.equal(html(__icuRich(entry, values, 'en')), html('Hi '))
  }
})

test('a true value in surrounding text requires rich translation in next-intl', () => {
  const messages = { flag: '[{on}]' }
  const errors = []
  const t = createTranslator({ locale: 'en', messages, onError: (error) => errors.push(error.code) })
  assert.equal(t('flag', VALUES), 'flag')
  assert.deepEqual(errors, ['INVALID_MESSAGE'])
  assert.equal(__fmt(messages.flag, VALUES), '[true]')
})

test('both formatters reject a fractional scale for a BigInt', () => {
  const { analyze } = require_('../src/compiler/icu.cjs')
  const messages = { scale: '{large, number, ::scale/0.1}' }
  const t = createTranslator({ locale: 'en', messages, onError(error) { throw error } })
  assert.throws(() => t('scale', VALUES), /fractional scale/)
  assert.throws(() => __icu(analyze(messages.scale, 'en').ast, VALUES, 'en'), /BigInt/)
})

test('messages rejected by next-intl name the file, key and ICU problem before build', (t) => {
  const { assertNoBrokenMessages } = require_('../src/compiler/broken-messages.cjs')
  fs.mkdirSync(SCRATCH, { recursive: true })
  const messages = fs.mkdtempSync(path.join(SCRATCH, 'skeleton-'))
  t.after(() => fs.rmSync(messages, { recursive: true, force: true }))
  const catalog = {
    width: '{n, number, ::integer-width/+000}',
    quote: "{n, plural, other {'#}}",
    tag: '<b>hi {name}',
  }
  const translate = createTranslator({ locale: 'en', messages: catalog, onError(error) { throw error } })
  for (const key of Object.keys(catalog)) {
    assert.throws(() => translate.rich(key, { ...VALUES, ...TAGS }), { code: 'INVALID_MESSAGE' })
  }
  fs.writeFileSync(path.join(messages, 'en.json'), JSON.stringify(catalog))
  assert.throws(() => assertNoBrokenMessages({ messages, locales: ['en'] }), (error) => {
    assert.match(error.message, /en\.json \(en\) "width": .*exact integer digits/)
    assert.match(error.message, /en\.json \(en\) "quote": .*no matching "}" at character 19/)
    assert.match(error.message, /en\.json \(en\) "tag": a tag is never closed at character 1/)
    return true
  })
})
