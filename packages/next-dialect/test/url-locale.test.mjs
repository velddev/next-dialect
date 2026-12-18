import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire, register } from 'node:module'
import { fileURLToPath } from 'node:url'

register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(s, c, n) { return n(s === 'next/server' ? 'next/server.js' : s, c) }`
    )
)

const require_ = createRequire(import.meta.url)
const tokens = require_('../src/compiler/tokens.cjs')
const catalogs = require_('../src/compiler/catalog.cjs')
const { NextRequest, NextResponse } = await import('next/server')
const { tableLookup, buildTables, resolveTableSources, TABLE_GLOBAL } = await import(
  '../src/url-locale.mjs'
)
const { emitUrlLocaleAssets } = await import('../src/url-locale-build.mjs')
const { createUrlLocaleProxy } = await import('../src/url-proxy.mjs')
const { createDialectProxy } = await import('../src/next-proxy.mjs')

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
const TOK = tokens.TOK
const SCRATCH = path.join(os.homedir(), '.cache', 'next-dialect-tests')
const LOCALES = ['en', 'nl']

const lookup = (key) => `L[${JSON.stringify(key)}]`

test('neutralize: a whole token literal becomes a table lookup, whatever the quote', () => {
  const src = [
    `a("\\x01plain\\x01")`,
    `b('\\u0001params\\u0001')`,
    'c(`\u0001plural\u0001`)',
    `d("\\x01@locale\\x01")`,
  ].join(';')
  const { out, keys, errors } = tokens.neutralizeTokens(src, lookup)
  assert.equal(out, 'a(L["plain"]);b(L["params"]);c(L["plural"]);d(L["@locale"])')
  assert.deepEqual([...keys].sort(), ['@locale', 'params', 'plain', 'plural'])
  assert.deepEqual(errors, [])
})

test('neutralize: a token inside a larger literal is reported, not rewritten', () => {
  const src = `a="pre \\x01plain\\x01";b="say \\"\\x01params\\x01"`
  const { out, keys, errors } = tokens.neutralizeTokens(src, lookup)
  assert.equal(out, src)
  assert.equal(keys.size, 0)
  assert.equal(errors.length, 2)
  assert.match(errors[0], /"plain" is part of a larger literal/)
})

test('neutralized chunk + table evaluates to exactly what substitution inlines', () => {
  const keys = ['plain', 'params', 'hostile', 'script', 'plural', 'select', 'ordinal', 'rich', 'onlyInEn']
  const chunk =
    'module.exports=[' +
    keys.map((k) => JSON.stringify(TOK(k))).join(',') +
    ',' +
    JSON.stringify(TOK(tokens.LOCALE_KEY)) +
    ']'
  const { out: neutral } = tokens.neutralizeTokens(chunk, tableLookup)
  const { files } = buildTables({
    keys: [...keys, tokens.LOCALE_KEY],
    messages: FIXTURES,
    locales: LOCALES,
    defaultLocale: 'en',
  })
  for (const [i, locale] of LOCALES.entries()) {
    const catalog = catalogs.loadResolved(FIXTURES, locale, 'en')
    const substituted = tokens.replaceTokens(chunk, { catalog, locale }).out
    const run = (code, table) => {
      const ctx = { module: { exports: null }, self: {} }
      ctx.self = ctx
      vm.createContext(ctx)
      if (table) vm.runInContext(table, ctx)
      vm.runInContext(code, ctx)
      return JSON.stringify(ctx.module.exports)
    }
    assert.equal(run(neutral, files[i][1]), run(substituted))
  }
})

test('tables: content-hashed per locale, asset prefix applied, no raw "<"', () => {
  const a = buildTables({ keys: ['script', 'plain'], messages: FIXTURES, locales: LOCALES, assetPrefix: '/base/' })
  const b = buildTables({ keys: ['plain', 'script'], messages: FIXTURES, locales: LOCALES, assetPrefix: '/base/' })
  assert.deepEqual(a.tables, b.tables)
  assert.match(a.tables.en, /^\/base\/_next\/static\/dialect\/en\.[0-9a-f]{16}\.js$/)
  assert.notEqual(a.tables.en, a.tables.nl)
  assert.ok(a.files.every(([, body]) => !body.includes('<') && body.startsWith(`self.${TABLE_GLOBAL}=`)))
})

test('tables: an unknown key fails the build', () => {
  const { errors } = buildTables({ keys: ['nope'], messages: FIXTURES, locales: LOCALES })
  assert.deepEqual(errors, ['en: unknown message key "nope"', 'nl: unknown message key "nope"'])
})

function fakeBuild(files) {
  fs.mkdirSync(SCRATCH, { recursive: true })
  const distDir = fs.mkdtempSync(path.join(SCRATCH, 'dist-'))
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(distDir, 'static', rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  return distDir
}

const settings = (distDir) => ({ distDir, messages: FIXTURES, locales: LOCALES, defaultLocale: 'en' })

test('emit: neutralizes in place, writes tables + manifest, matches render-time sources', () => {
  const distDir = fakeBuild({
    'chunks/a.js': `x("\\x01plain\\x01","\\x01@locale\\x01")`,
    'chunks/b.js': `y("\\x01plural\\x01")`,
    'chunks/shared.js': 'z()',
  })
  const before = resolveTableSources(settings(distDir))
  const report = emitUrlLocaleAssets(settings(distDir))
  assert.deepEqual(report.tables, before)
  assert.equal(report.neutralized, 2)
  assert.equal(report.keys, 3)
  const a = fs.readFileSync(path.join(distDir, 'static/chunks/a.js'), 'utf8')
  assert.equal(a, `x(self.${TABLE_GLOBAL}["plain"],self.${TABLE_GLOBAL}["@locale"])`)
  assert.equal(fs.readFileSync(path.join(distDir, 'static/chunks/shared.js'), 'utf8'), 'z()')
  for (const src of Object.values(report.tables)) {
    assert.ok(fs.existsSync(path.join(distDir, src.replace('/_next/', ''))))
  }
  assert.deepEqual(resolveTableSources(settings(distDir)), before)
  assert.deepEqual(emitUrlLocaleAssets(settings(distDir)).tables, before)
  fs.rmSync(distDir, { recursive: true })
})

test('emit: refuses tokens it cannot turn into lookups and leaves the build untouched', () => {
  const chunk = `x("pre \\x01plain\\x01")`
  const distDir = fakeBuild({ 'chunks/a.js': chunk, 'css/a.css': `a{content:"\\x01plain\\x01"}` })
  assert.throws(() => emitUrlLocaleAssets(settings(distDir)), /larger literal[\s\S]*CSS/)
  assert.equal(fs.readFileSync(path.join(distDir, 'static/chunks/a.js'), 'utf8'), chunk)
  assert.ok(!fs.existsSync(path.join(distDir, 'dialect-url-locale.json')))
  fs.rmSync(distDir, { recursive: true })
})

const req = (url, headers = {}) =>
  new NextRequest(new URL(url, 'http://localhost:3000'), { headers: new Headers(headers) })

const snapshot = (res) => ({
  status: res.status,
  headers: [...res.headers.entries()].sort(),
})

test('proxy: locale comes from the URL segment only', () => {
  const dialect = createUrlLocaleProxy({ locales: LOCALES })
  const plain = dialect(req('/nl/dynamic'))
  const noisy = dialect(
    req('/nl/dynamic', { cookie: 'DIALECT_LOCALE=en; NEXT_LOCALE=en', 'accept-language': 'en-US,en' })
  )
  assert.equal(plain.headers.get('content-language'), 'nl')
  assert.deepEqual(snapshot(noisy), snapshot(plain))
  assert.equal(plain.headers.get('x-middleware-next'), '1')
  assert.equal(plain.headers.get('set-cookie'), null)
  assert.equal(plain.headers.get('vary'), null)
})

test('proxy: never redirects or negotiates on its own', () => {
  const dialect = createUrlLocaleProxy({ locales: LOCALES })
  const root = dialect(req('/', { 'accept-language': 'nl' }))
  assert.equal(root.headers.get('location'), null)
  assert.equal(root.headers.get('content-language'), null)
  assert.equal(root.headers.get('set-cookie'), null)
})

test('proxy: composes with an upstream middleware, keeping its response', async () => {
  const dialect = createUrlLocaleProxy({ locales: LOCALES })
  const upstream = NextResponse.next()
  upstream.headers.set('x-upstream', '1')
  const out = dialect(req('/en'), upstream)
  assert.equal(out, upstream)
  assert.equal(out.headers.get('x-upstream'), '1')
  assert.equal(out.headers.get('content-language'), 'en')

  const redirect = NextResponse.redirect(new URL('http://localhost:3000/nl'))
  assert.equal(dialect(req('/'), redirect), redirect)
  assert.equal(redirect.headers.get('content-language'), null)

  const rewrite = NextResponse.rewrite(new URL('http://localhost:3000/nl/about'))
  assert.equal(dialect(req('/about'), rewrite).headers.get('content-language'), 'nl')

  const later = await dialect(req('/nl'), Promise.resolve(NextResponse.next()))
  assert.equal(later.headers.get('content-language'), 'nl')
})

test('createDialectProxy({ localeSource: "url" }) is the URL-segment proxy', () => {
  const proxy = createDialectProxy({ locales: LOCALES, localeSource: 'url' })
  const root = proxy(req('/', { cookie: 'DIALECT_LOCALE=nl' }))
  assert.equal(root.headers.get('location'), null)
  assert.equal(root.headers.get('set-cookie'), null)
  assert.equal(proxy(req('/_next/static/chunks/a.js')).headers.get('content-language'), null)
})
