import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire, register } from 'node:module'
import { fileURLToPath } from 'node:url'
import { scratchParent } from './scratch.mjs'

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
const { NextFetchEvent } = require_('next/dist/server/web/spec-extension/fetch-event.js')
const {
  ancestorEntries,
  buildLocaleTables,
  chunkEpilogue,
  chunkId,
  neutralChunkSource,
  readChunkImports,
  readSegmentChunks,
  segmentGroups,
  segmentLateChunks,
  segmentTableUrls,
  urlLocaleState,
  URL_LOCALE_MANIFEST,
} = await import('../src/url-locale.mjs')
const { emitUrlLocaleAssets, neutralizeChunk, versionedName } = await import('../src/url-locale-build.mjs')
const { measureTranslationBytes } = await import('../src/url-locale-measure.mjs')
const { installUrlTables } = await import('../src/runtime/url-tables.js')
const { holdTurbopackChunks, holdWebpackChunks } = await import('../src/runtime/chunk-tables.js')
const { createUrlLocaleProxy } = await import('../src/url-proxy.mjs')
const { createDialectProxy } = await import('../src/next-proxy.mjs')

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
const TOK = tokens.TOK
const SCRATCH = scratchParent()
const LOCALES = ['en', 'nl']

test('neutralizeChunk: lookups index the chunk table, @locale reads the document', () => {
  const rel = 'chunks/a.js'
  const { out } = neutralizeChunk(rel, `x("\\x01plain\\x01","\\x01@locale\\x01","\\x01hostile\\x01")`)
  const id = JSON.stringify(chunkId(rel))
  assert.equal(out, `x(self.__DIALECT__.g(${id},1),self.__DIALECT__.L(),self.__DIALECT__.g(${id},0))`)
  assert.match(chunkEpilogue(rel), new RegExp(`^\\n;\\(self.__DIALECT__=self.__DIALECT__\\|\\|\\[\\]\\).push\\(${id}\\);\\n$`))
})

class FakeScript {
  constructor(src) {
    this.src = src
    this.listeners = {}
  }
  get src() {
    return this.resolved
  }
  set src(url) {
    this.resolved = url.replace(/[^/]+\/\.\.\//g, '')
  }
  getAttribute(name) {
    return name === 'src' ? this.src : null
  }
  addEventListener(type, fn) {
    ;(this.listeners[type] = this.listeners[type] || []).push(fn)
  }
  fire(type) {
    const event = { type, target: this }
    this.onFire?.(event)
    for (const fn of this.listeners[type] || []) fn(event)
  }
}

const TABLE_LIMIT_MS = 120_000
const RETRY_PAUSE_MS = 5_000
const RUN_WITHIN_MS = 1_000

function clock() {
  let now = 0
  let nextId = 1
  const timers = new Map()
  return {
    setTimeout: (fn, ms = 0, ...args) => (timers.set(nextId, { fn: () => fn(...args), at: now + ms }), nextId++),
    clearTimeout: (id) => timers.delete(id),
    advance: (ms) => {
      now += ms
      for (const [id, { fn, at }] of timers) if (at <= now && timers.delete(id)) fn()
    },
    active: () => timers.size,
  }
}

function browser(lang, { listed = [], downloaded = {}, readyState = 'interactive' } = {}) {
  const appended = []
  const { advance, active, ...timerApi } = clock()
  const captured = {}
  const windowListeners = {}
  const listen = (registry) => (type, fn) => (registry[type] = registry[type] || []).push(fn)
  const attach = (script) => {
    script.onFire = (event) => (captured[event.type] || []).forEach((fn) => fn(event))
    head.push(script)
    return script
  }
  const head = []
  for (const src of listed) attach(new FakeScript(src))
  const document = {
    readyState,
    scripts: head,
    documentElement: { lang },
    addEventListener: listen(captured),
    head: { append: (script) => appended.push(attach(script)) },
    querySelector: (selector) => {
      const parts = [...selector.matchAll(/\*="([^"]*)"/g)].map(([, part]) => part)
      return head.find((script) => parts.every((part) => script.src.includes(part))) || null
    },
    createElement: () => new FakeScript(''),
  }
  const reported = []
  const ctx = {
    console: { error: (message) => reported.push(message) },
    ...timerApi,
    performance: { getEntriesByName: (src) => (src in downloaded ? [{ name: src, responseStatus: downloaded[src] }] : []) },
    document,
    addEventListener: listen(windowListeners),
  }
  ctx.self = ctx
  vm.createContext(ctx)
  let renderedTree
  ctx.currentTree = () => renderedTree
  const install = (locale, base) => vm.runInContext(`(${installUrlTables.toString()})(${JSON.stringify(locale)}, ${JSON.stringify(base)}, currentTree)`, ctx)
  const inTree = (locale, base, render) => {
    renderedTree = { locale, base }
    try {
      return render()
    } finally {
      renderedTree = undefined
    }
  }
  const switchLocale = (locale, base) => (install(locale, base).committed = { locale, base })
  const serve = (script, body) => {
    if (body) vm.runInContext(body, ctx)
    script.fire('load')
  }
  const finishPageLoad = () => {
    document.readyState = 'complete'
    ;(windowListeners.load || []).forEach((fn) => fn())
  }
  const preinit = (src) => attach(new FakeScript(src))
  return { ctx, appended, head, reported, inTree, switchLocale, install, serve, advance, active, finishPageLoad, preinit }
}

test('neutralized chunk + its table evaluate to exactly what substitution inlines', () => {
  const keys = ['plain', 'params', 'hostile', 'script', 'plural', 'select', 'ordinal', 'rich', 'onlyInEn']
  const rel = 'chunks/all.js'
  const chunk =
    'module.exports=[' +
    [...keys, tokens.LOCALE_KEY].map((k) => JSON.stringify(TOK(k))).join(',') +
    ']'
  const neutral = neutralizeChunk(rel, chunk)
  assert.deepEqual(neutral.errors, [])
  const built = buildLocaleTables({
    chunkKeys: { [rel]: [...neutral.keys] },
    messages: FIXTURES,
    locales: LOCALES,
    defaultLocale: 'en',
  })
  assert.deepEqual(built.errors, [])
  for (const locale of LOCALES) {
    const catalog = catalogs.loadResolved(FIXTURES, locale, 'en')
    const inlined = tokens.replaceTokens(chunk, { catalog, locale }).out
    const run = (code, table) => {
      const { ctx, install } = browser(locale)
      ctx.module = { exports: null }
      if (table) {
        install(locale, built.bases[locale])
        vm.runInContext(table, ctx)
      }
      vm.runInContext(code, ctx)
      return ctx.module.exports
    }
    const [, table] = built.files.find(([f]) => f.startsWith(`dialect/${locale}.`))
    const asJson = (v) => JSON.stringify(v)
    const viaTable = run(neutral.out + chunkEpilogue(rel), table)
    const viaInline = run(inlined)
    assert.equal(viaTable.length, viaInline.length)
    viaTable.forEach((v, i) => {
      const expected = typeof v === 'string' ? viaInline[i] : JSON.parse(viaInline[i])
      assert.equal(asJson(v), asJson(expected), `${locale} #${i}`)
    })
  }
})

test('tables: fallback folder hashed per locale, asset prefix applied, no raw "<"', () => {
  const chunkKeys = { 'chunks/a.js': ['script', 'plain'], 'chunks/b.js': ['params'] }
  const a = buildLocaleTables({ chunkKeys, messages: FIXTURES, locales: LOCALES, assetPrefix: '/base/' })
  const b = buildLocaleTables({
    chunkKeys: { 'chunks/b.js': ['params'], 'chunks/a.js': ['plain', 'script'] },
    messages: FIXTURES,
    locales: LOCALES,
    assetPrefix: '/base/',
  })
  assert.deepEqual(a.bases, b.bases)
  assert.match(a.bases.en, /^\/base\/_next\/static\/dialect\/en\.[0-9a-f]{12}\/$/)
  assert.notEqual(a.bases.en, a.bases.nl)
  assert.equal(a.files.length, 4)
  assert.ok(a.files.every(([, body]) => !body.includes('<') && body.startsWith('(self.__DIALECT__=')))
})

test('tables: the fallback folder only changes when the strings of a chunk change', () => {
  const build = (keys) =>
    buildLocaleTables({ chunkKeys: { 'chunks/a.js': keys }, messages: FIXTURES, locales: LOCALES }).bases
  assert.deepEqual(build(['plain']), build(['plain', '@locale']))
  assert.notDeepEqual(build(['plain']), build(['params']))
})

test('tables: an unknown key fails the build', () => {
  const { errors } = buildLocaleTables({
    chunkKeys: { 'chunks/a.js': ['nope', 'nada'] },
    messages: FIXTURES,
    locales: LOCALES,
  })
  assert.equal(errors.length, 4)
  assert.match(errors[0], /^en chunks\/a\.js: unknown message key "nada"/)
})

test('segment groups: a segment ships its own string chunks, minus what its layouts ship', () => {
  const segments = {
    '/[locale]/layout': ['chunks/main.js', 'chunks/nav.js'],
    '/[locale]/page': ['chunks/main.js', 'chunks/nav.js', 'chunks/home.js', 'chunks/plain.js'],
    '/[locale]/shop/page': ['chunks/main.js', 'chunks/nav.js', 'chunks/shop.js', 'chunks/home.js'],
    '/_not-found/page': ['chunks/main.js'],
  }
  const chunkKeys = {
    'chunks/nav.js': ['plain'],
    'chunks/home.js': ['params'],
    'chunks/shop.js': ['plural'],
    'chunks/plain.js': ['@locale'],
  }
  assert.deepEqual(ancestorEntries(Object.keys(segments), '/[locale]/shop/page'), ['/[locale]/layout'])
  const groups = segmentGroups(segments, chunkKeys)
  assert.deepEqual(groups, {
    '/[locale]/layout': ['chunks/nav.js'],
    '/[locale]/page': ['chunks/home.js'],
    '/[locale]/shop/page': ['chunks/home.js', 'chunks/shop.js'],
  })
  const state = buildLocaleTables({ chunkKeys, groups, messages: FIXTURES, locales: LOCALES })
  const [url, ...others] = segmentTableUrls(state, 'en', '[locale]/shop/page')
  assert.deepEqual(others, [])
  assert.match(url, /^\/_next\/static\/dialect\/en\.[0-9a-f]{12}\.js#/)
  assert.equal(url.split('#')[1], groups['/[locale]/shop/page'].map(chunkId).join('-'))
  assert.deepEqual(segmentTableUrls(state, 'fr', '[locale]/page'), [])
})

const LAYOUT = '/[locale]/layout'
const HOME_PAGE = '/[locale]/page'
const SHOP_PAGE = '/[locale]/shop/page'

test('late chunks: a segment points at what it can import and at its boundaries, minus what a layout table already points at', () => {
  const chunkKeys = Object.fromEntries(
    ['nav', 'home', 'shop', 'dialog', 'nested', 'menu', 'missing'].map((name) => [`${name}.js`, ['plain']])
  )
  const segments = {
    [LAYOUT]: ['nav.js'],
    [HOME_PAGE]: ['nav.js', 'home.js'],
    [SHOP_PAGE]: ['nav.js', 'shop.js'],
    '/[locale]/not-found': ['nav.js', 'missing.js'],
    '/[locale]/shop/error': ['nav.js', 'home.js'],
  }
  const imports = {
    'nav.js': ['menu.js'],
    'home.js': ['loader.js', 'menu.js', 'nav.js'],
    'loader.js': ['dialog.js'],
    'dialog.js': ['nested.js', 'home.js'],
  }
  const late = (keys) => segmentLateChunks(segments, imports, segmentGroups(segments, keys), keys)
  assert.deepEqual(late(chunkKeys), {
    [LAYOUT]: ['menu.js', 'missing.js'],
    [HOME_PAGE]: ['dialog.js', 'nested.js'],
    [SHOP_PAGE]: ['dialog.js', 'home.js', 'nested.js'],
  })
  const { 'nav.js': _, ...withoutLayoutStrings } = chunkKeys
  assert.deepEqual(late(withoutLayoutStrings)[HOME_PAGE], ['dialog.js', 'menu.js', 'missing.js', 'nested.js'])
  assert.equal(late(withoutLayoutStrings)[LAYOUT], undefined)
})

test('chunk imports are read from Turbopack paths and from webpack chunk ids', () => {
  const distDir = fakeBuild({
    'static/chunks/0page.js': 'e.v(t=>Promise.all(["static/chunks/0lazy.js","static/chunks/gone.js"].map(t=>e.l(t))))',
    'static/chunks/0lazy.js': 'x()',
    'static/chunks/app/page-1.js': '"use strict";(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([[7],{1:(e,t,s)=>{Promise.all([s.e(5e3),s.e(12)]).then(s.bind(s,3));s.e(99)}}])',
    'static/chunks/5000.2.js': '(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([[5e3],{}])',
    'static/chunks/panel.3.js': '(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([[12,13],{}])',
  })
  const imports = readChunkImports(distDir)
  assert.deepEqual(imports['chunks/0page.js'], ['chunks/0lazy.js'])
  assert.deepEqual(imports['chunks/app/page-1.js'], ['chunks/5000.2.js', 'chunks/panel.3.js'])
  assert.deepEqual(imports['chunks/0lazy.js'], [])
  fs.rmSync(distDir, { recursive: true })
})

function translatedApp() {
  const messages = { nav: 'Nav', home: 'Home', shop: 'Shop', dialog: 'Dialog', orphan: 'Orphan' }
  const dir = fakeBuild({ 'nl.json': '{}' })
  const chunkKeys = Object.fromEntries(Object.keys(messages).map((key) => [`${key}.js`, [key]]))
  const groups = { [LAYOUT]: ['nav.js'], [HOME_PAGE]: ['home.js'], [SHOP_PAGE]: ['shop.js'] }
  const late = { [HOME_PAGE]: ['dialog.js'] }
  const build = (changed = {}, options = {}) => {
    fs.writeFileSync(path.join(dir, 'en.json'), JSON.stringify({ ...messages, ...changed }))
    const built = buildLocaleTables({ chunkKeys, groups, late, messages: dir, locales: ['en'], ...options })
    assert.deepEqual(built.errors, [])
    return { ...built, urls: { ...built.tables.en, ...built.chunkTables.en } }
  }
  return { build, remove: () => fs.rmSync(dir, { recursive: true }) }
}

test('tables: changing one message changes only the URLs of the tables that hold it or point at it', () => {
  const { build, remove } = translatedApp()
  const before = build().urls
  const changedBy = (change) => {
    const after = build(change).urls
    return Object.keys(before).filter((name) => before[name] !== after[name]).sort()
  }
  assert.deepEqual(Object.keys(before).sort(), [LAYOUT, HOME_PAGE, SHOP_PAGE, 'dialog.js'].sort())
  assert.deepEqual(changedBy({}), [])
  assert.deepEqual(changedBy({ shop: 'Store' }), [SHOP_PAGE])
  assert.deepEqual(changedBy({ nav: 'Menu' }), [LAYOUT])
  assert.deepEqual(changedBy({ dialog: 'Popup' }), [HOME_PAGE, 'dialog.js'].sort())
  assert.deepEqual(changedBy({ orphan: 'Alone' }), [])
  assert.notEqual(build({ orphan: 'Alone' }).bases.en, build().bases.en)
  remove()
})

test('tables: another table format changes every URL although the strings are the same', () => {
  const { build, remove } = translatedApp()
  const [before, after] = [build(), build({}, { tableFormat: 'another' })]
  assert.deepEqual(after.entries, before.entries)
  for (const name of Object.keys(before.urls)) assert.notEqual(after.urls[name], before.urls[name], name)
  assert.notEqual(after.bases.en, before.bases.en)
  remove()
})

test('tables: every URL a table or the manifest names is a written file of bounded name length', () => {
  const { build, remove } = translatedApp()
  const { tables, chunkTables, bases, files } = build()
  const written = new Map(files)
  const fileOf = (url) => url.split('#')[0].replace('/_next/static/', '')
  for (const url of [...Object.values(tables.en), ...Object.values(chunkTables.en)]) assert.ok(written.has(fileOf(url)), url)
  const pointers = JSON.parse(written.get(fileOf(tables.en[HOME_PAGE])).match(/push\((.*)\);$/)[1]).filter(([, target]) => typeof target === 'string' && target.startsWith('../'))
  assert.deepEqual(pointers.map(([id]) => id), [chunkId('dialog.js')])
  assert.equal(path.posix.join(bases.en, pointers[0][1] + '.js'), chunkTables.en['dialog.js'])
  for (const name of written.keys()) assert.ok(path.posix.basename(name).length <= 32, name)
  remove()
})

function readError(ctx, code) {
  try {
    vm.runInContext(code, ctx)
  } catch (e) {
    return e
  }
  assert.fail('expected the read to throw')
}

const EN = '/_next/static/dialect/en.1/'
const NL = '/_next/static/dialect/nl.1/'
const localeOf = (base) => base.match(/\/dialect\/(\w+)\./)[1]
const table = (base, id, values) => `(self.__DIALECT__=self.__DIALECT__||[]).push([${JSON.stringify(localeOf(base))},[${JSON.stringify(id)},${JSON.stringify(values)}]])`
const listedTable = (...ids) => `/_next/static/dialect/nl.5e6.js#${ids.join('-')}`
const read = (ctx, id = 'abc') => vm.runInContext(`self.__DIALECT__.g(${JSON.stringify(id)},0)`, ctx)

test('runtime: a lookup before its table arrives is a loud error React can suspend on, then resolves', async () => {
  const { ctx, appended, install, serve } = browser('nl')
  vm.runInContext(`self.__DIALECT__=["abc"]`, ctx)
  install('nl', NL)
  assert.deepEqual(appended.map((s) => s.src), [NL + 'abc.js'])
  const early = readError(ctx, `self.__DIALECT__.g("abc",0)`)
  assert.equal(typeof early.then, 'function')
  assert.match(early.message, /still loading: call t\(\) while rendering/)
  assert.equal(String(early).startsWith('Error: [next-dialect]'), true)
  serve(appended[0], table(NL, 'abc', ['Hallo']))
  await early
  assert.equal(read(ctx), 'Hallo')
  assert.equal(vm.runInContext(`self.__DIALECT__.L()`, ctx), 'nl')
})

test('runtime: a lookup for a chunk nobody announced fetches its table instead of returning ""', () => {
  const { ctx, appended, install } = browser('en')
  install('en', EN)
  assert.equal(typeof readError(ctx, `self.__DIALECT__.g("def",3)`).then, 'function')
  assert.deepEqual(appended.map((s) => s.src), [EN + 'def.js'])
})

test('runtime: a same-document locale switch never shows the old locale, even when its responses arrive late', async () => {
  const { ctx, appended, install, switchLocale, serve } = browser('en')
  install('en', EN)
  vm.runInContext(`self.__DIALECT__.push("abc", "def")`, ctx)
  serve(appended[0], table(EN, 'abc', ['Hello']))
  assert.equal(read(ctx), 'Hello')

  switchLocale('nl', NL)
  const switching = readError(ctx, `self.__DIALECT__.g("abc",0)`)
  assert.equal(typeof switching.then, 'function', 'English table must not answer for Dutch')
  const nlScript = appended.find((s) => s.src === NL + 'abc.js')
  assert.ok(nlScript)

  serve(appended.find((s) => s.src === EN + 'def.js'), table(EN, 'def', ['Late English']))
  assert.equal(typeof readError(ctx, `self.__DIALECT__.g("def",0)`).then, 'function')
  serve(nlScript, table(NL, 'abc', ['Hallo']))
  await switching
  assert.equal(read(ctx), 'Hallo')
  vm.runInContext(table(EN, 'abc', ['Hello again']), ctx)
  assert.equal(read(ctx), 'Hallo')

  switchLocale('en', EN)
  assert.equal(read(ctx), 'Hello again')
  assert.equal(read(ctx, 'def'), 'Late English')
})

test('runtime: a preinit table that already 404ed before hydration falls back to the chunk table', async () => {
  const listed = listedTable('abc', 'def')
  const { ctx, appended, install, serve } = browser('nl', { listed: [listed], downloaded: { [listed]: 404 } })
  vm.runInContext(`self.__DIALECT__=["abc"]`, ctx)
  install('nl', NL)
  assert.deepEqual(appended.map((s) => s.src), [NL + 'abc.js'])
  const pending = readError(ctx, `self.__DIALECT__.g("abc",0)`)
  serve(appended[0], table(NL, 'abc', ['Hallo']))
  await pending
  assert.equal(read(ctx), 'Hallo')
})

const srcs = (scripts) => scripts.map((s) => s.src)
const announce = (ctx, ...ids) => vm.runInContext(`(self.__DIALECT__=self.__DIALECT__||[]).push(...${JSON.stringify(ids)})`, ctx)
const suspended = (ctx) => {
  const pending = readError(ctx, `self.__DIALECT__.g("abc",0)`)
  assert.equal(typeof pending.then, 'function', pending.message)
  return pending
}
const failure = (ctx) => {
  const error = readError(ctx, `self.__DIALECT__.g("abc",0)`)
  assert.equal(typeof error.then, 'function', 'a failed table keeps rendering suspended, so React keeps what is on screen')
  return error.message
}
const settlement = async (thenable) => {
  let settled = false
  thenable.then(() => (settled = true))
  await new Promise(setImmediate)
  return settled
}

test('runtime: a preinit table that errors is replaced by the chunk tables, once', () => {
  const { ctx, appended, head, install, finishPageLoad } = browser('nl', { listed: [listedTable('abc', 'def')] })
  announce(ctx, 'abc', 'def')
  install('nl', NL)
  assert.deepEqual(appended, [])
  head[0].fire('error')
  assert.deepEqual(srcs(appended), [NL + 'abc.js', NL + 'def.js'])
  finishPageLoad()
  assert.equal(appended.length, 2)
  appended[0].fire('error')
  assert.match(failure(ctx), /abc\.js failed to load/)
})

const pointAt = (id, target) => `(self.__DIALECT__=self.__DIALECT__||[]).push(["nl",["def",["Thuis"]],["${id}","../nl.${target}"]])`
const LATE = '/_next/static/dialect/nl.77.js'

test('runtime: a late chunk is fetched from the hashed address its segment table names, then once more', () => {
  const { ctx, appended, install, serve } = browser('nl', { readyState: 'complete' })
  vm.runInContext(pointAt('abc', '77'), ctx)
  install('nl', NL)
  announce(ctx, 'abc')
  assert.deepEqual(srcs(appended), [LATE])
  appended[0].fire('error')
  assert.deepEqual(srcs(appended), [LATE, LATE + '?1'])
  serve(appended[1], table(NL, 'abc', ['Hallo']))
  assert.equal(read(ctx), 'Hallo')
})

test('runtime: a late chunk that runs before its segment table waits for the hashed address instead of using the fallback', () => {
  const { ctx, appended, head, install, serve } = browser('nl', { listed: [listedTable('def', 'abc')] })
  announce(ctx, 'abc')
  install('nl', NL)
  assert.deepEqual(appended, [])
  serve(head[0], pointAt('abc', '77'))
  assert.deepEqual(srcs(appended), [LATE])
  serve(appended[0], table(NL, 'abc', ['Hallo']))
  assert.equal(read(ctx), 'Hallo')
})

test('runtime: a late chunk whose segment table is lost comes from the fallback folder', () => {
  const { ctx, appended, head, install } = browser('nl', { listed: [listedTable('def', 'abc')] })
  announce(ctx, 'abc')
  install('nl', NL)
  head[0].fire('error')
  assert.deepEqual(srcs(appended), [NL + 'abc.js'])
})

test('runtime: a table holding one chunk is fetched again from another address', () => {
  const { ctx, appended, head, reported, install, serve } = browser('nl', { listed: [listedTable('abc')] })
  announce(ctx, 'abc')
  install('nl', NL)
  head[0].fire('error')
  assert.deepEqual(srcs(appended), [NL + 'abc.js'])
  serve(appended[0], table(NL, 'abc', ['Hallo']))
  assert.equal(read(ctx), 'Hallo')
  assert.deepEqual(reported, [])
})

test('runtime: a failed table is reported once, fetched again only after a pause, and wakes every waiting render', async () => {
  const { ctx, appended, reported, install, serve, advance } = browser('nl', { readyState: 'complete' })
  install('nl', NL)
  const first = suspended(ctx)
  appended[0].fire('error')
  appended[1].fire('error')
  assert.deepEqual(reported, [`[next-dialect] messages for chunk abc: ${NL}abc.js?1 failed to load`])
  const failed = suspended(ctx)
  assert.equal(suspended(ctx), failed)
  assert.equal(appended.length, 2)
  assert.equal(await settlement(failed), false)
  advance(RETRY_PAUSE_MS)
  const again = suspended(ctx)
  assert.match(again.message, /still loading/)
  assert.deepEqual(srcs(appended), [NL + 'abc.js', NL + 'abc.js?1', NL + 'abc.js?2'])
  serve(appended[2], table(NL, 'abc', ['Hallo']))
  await Promise.all([first, failed, again])
  assert.equal(read(ctx), 'Hallo')
})

test('runtime: while another locale is being rendered, each tree reads its own table', () => {
  const { ctx, appended, install, inTree, switchLocale } = browser('en', { readyState: 'complete' })
  install('en', EN)
  vm.runInContext(table(EN, 'abc', ['Hello']), ctx)
  install('nl', NL)
  const locale = () => vm.runInContext('self.__DIALECT__.L()', ctx)
  assert.equal(read(ctx), 'Hello')
  assert.equal(inTree('en', EN, () => read(ctx)), 'Hello')
  inTree('nl', NL, () => suspended(ctx))
  assert.deepEqual(srcs(appended), [NL + 'abc.js'])
  vm.runInContext(table(NL, 'abc', ['Hallo']), ctx)
  assert.equal(inTree('nl', NL, () => read(ctx) + locale()), 'Hallonl')
  assert.equal(read(ctx) + locale(), 'Helloen')
  switchLocale('nl', NL)
  assert.equal(read(ctx) + locale(), 'Hallonl')
})

const microtasksDrained = () => new Promise(setImmediate)
const deferred = () => {
  let resolve
  const promise = new Promise((done) => (resolve = done))
  return { promise, resolve }
}
const chunkFile = (chunk) => 'static/chunks/' + chunk + '.js'
function announceChunk(ctx, chunk, ids) {
  ctx.document.currentScript = { src: 'https://localhost/_next/' + chunkFile(chunk) + '?v=1' }
  announce(ctx, ...ids)
  ctx.document.currentScript = null
}

const LAZY_IMPORTS = {
  webpack: ({ ctx }, tables, filename) => {
    const registered = {}
    const handlers = {
      jsonp: (chunk, loads) => {
        if (registered[chunk] === true) return
        loads.push((registered[chunk] ||= deferred()).promise)
      },
    }
    holdWebpackChunks(handlers, tables.announcedSettled, filename)
    return {
      load: (chunk) => {
        const loads = []
        for (const handler of Object.values(handlers)) handler(chunk, loads)
        return Promise.all(loads)
      },
      execute: (chunk, ids) => {
        registered[chunk].resolve()
        registered[chunk] = true
        announceChunk(ctx, chunk, ids)
      },
    }
  },
  Turbopack: ({ ctx }, tables, filename) => {
    const registered = {}
    const loaded = (chunk) => (registered[chunk] ||= deferred())
    const loader = { l: (path) => loaded(path).promise }
    holdTurbopackChunks(loader, tables.announcedSettled)
    return {
      load: (chunk) => loader.l(filename(chunk)),
      execute: (chunk, ids) => {
        loaded(filename(chunk)).resolve()
        announceChunk(ctx, chunk, ids)
      },
    }
  },
}

for (const [bundler, createLoader] of Object.entries(LAZY_IMPORTS)) {
  const open = (filename = chunkFile) => {
    const page = browser('nl', { readyState: 'complete' })
    return { page, loader: createLoader(page, page.install('nl', NL), filename) }
  }

  test(`${bundler}: encoded chunk paths with a deployment query wait on first and repeated imports`, async () => {
    const { page, loader } = open((chunk) => '/_next/' + encodeURI(chunkFile(chunk)) + '?dpl=build')
    const chunk = 'app/[locale]/lazy'
    const first = loader.load(chunk)
    loader.execute(chunk, ['abc'])
    assert.equal(await settlement(first), false)
    page.serve(page.appended[0], table(NL, 'abc', ['Hallo']))
    await first
    page.switchLocale('en', EN)
    const again = loader.load(chunk)
    assert.equal(await settlement(again), false)
    page.serve(page.appended[1], table(EN, 'abc', ['Hello']))
    await again
    assert.equal(read(page.ctx), 'Hello')
  })

  test(`${bundler}: a dynamic import resolves once the table of its chunk arrived, also when requested twice`, async () => {
    const { page, loader } = open()
    const first = loader.load('lazy')
    loader.execute('lazy', ['abc'])
    await microtasksDrained()
    const second = loader.load('lazy')
    assert.equal(await settlement(first), false)
    assert.equal(await settlement(second), false)
    page.serve(page.appended[0], table(NL, 'abc', ['Hallo']))
    await Promise.all([first, second])
    assert.equal(read(page.ctx), 'Hallo')
  })

  test(`${bundler}: a repeated import waits only for its own new language table`, async () => {
    const { page, loader } = open()
    for (const id of ['def', 'abc']) {
      const loaded = loader.load(id)
      loader.execute(id, [id])
      page.serve(page.appended.at(-1), table(NL, id, ['Hallo']))
      await loaded
    }
    page.switchLocale('en', EN)
    assert.equal(page.appended.length, 2)
    const again = loader.load('abc')
    assert.equal(await settlement(again), false)
    assert.deepEqual(srcs(page.appended.slice(2)), [EN + 'abc.js'])
    page.serve(page.appended[2], table(EN, 'abc', ['Hello']))
    await again
    assert.equal(read(page.ctx), 'Hello')
  })

  test(`${bundler}: a dynamic import does not wait for the slow table of another chunk`, async () => {
    const { loader } = open()
    const slow = loader.load('slow')
    const plain = loader.load('plain')
    loader.execute('slow', ['abc'])
    await microtasksDrained()
    loader.execute('plain', [])
    await plain
    assert.equal(await settlement(slow), false)
  })

  test(`${bundler}: a dynamic import resolves when its table failed, and t then says why`, async () => {
    const { page, loader } = open()
    const lazy = loader.load('lazy')
    loader.execute('lazy', ['abc'])
    await microtasksDrained()
    page.appended[0].fire('error')
    page.appended[1].fire('error')
    await lazy
    assert.match(failure(page.ctx), /failed to load/)
  })
}

test('webpack: a chunk that fails to load can be imported again', async () => {
  const handlers = {}
  let load = Promise.reject(new Error('offline'))
  holdWebpackChunks(handlers, async () => {}, chunkFile)
  const attempt = () => {
    const loads = [load]
    handlers.dialect('lazy', loads)
    return Promise.all(loads)
  }
  await assert.rejects(attempt(), /offline/)
  load = Promise.resolve()
  await attempt()
})

const SLOW_TABLES = {
  preloaded: () => {
    const page = browser('nl', { listed: [listedTable('abc', 'def')] })
    announce(page.ctx, 'abc')
    page.install('nl', NL)
    return { page, script: page.head[0], fetchedByRuntime: 0 }
  },
  'lazy chunk': () => {
    const page = browser('nl', { readyState: 'complete' })
    page.install('nl', NL)
    announce(page.ctx, 'abc')
    return { page, script: page.appended[0], fetchedByRuntime: 1 }
  },
  'preinit during navigation': () => {
    const page = browser('nl', { readyState: 'complete' })
    page.install('nl', NL)
    const script = page.preinit(listedTable('abc', 'def'))
    announce(page.ctx, 'abc')
    return { page, script, fetchedByRuntime: 0 }
  },
  'locale switch': () => {
    const page = browser('en', { readyState: 'complete' })
    page.install('en', EN)
    page.switchLocale('nl', NL)
    readError(page.ctx, `self.__DIALECT__.g("abc",0)`)
    return { page, script: page.appended[0], fetchedByRuntime: 1 }
  },
}

for (const [how, open] of Object.entries(SLOW_TABLES)) {
  test(`runtime: a slow table stays suspended and then renders, fetched once (${how})`, async () => {
    const { page, script, fetchedByRuntime } = open()
    const pending = suspended(page.ctx)
    page.advance(TABLE_LIMIT_MS - 1)
    assert.equal(suspended(page.ctx), pending)
    assert.equal(page.appended.length, fetchedByRuntime)
    page.serve(script, table(NL, 'abc', ['Hallo']))
    await pending
    assert.equal(read(page.ctx), 'Hallo')
    assert.equal(page.active(), 0)
    assert.equal(page.appended.length, fetchedByRuntime)
  })

  test(`runtime: a table that never answers ends in an error, and is used if it arrives after all (${how})`, async () => {
    const { page, script, fetchedByRuntime } = open()
    const pending = suspended(page.ctx)
    page.advance(TABLE_LIMIT_MS)
    assert.match(failure(page.ctx), /chunk abc: timed out/)
    assert.equal(page.reported.length, 1)
    assert.equal(page.appended.length, fetchedByRuntime)
    page.serve(script, table(NL, 'abc', ['Hallo']))
    await pending
    assert.equal(read(page.ctx), 'Hallo')
  })
}

test('runtime: a chunk table that errors and then arrives through another table is used', () => {
  const { ctx, appended, install } = browser('nl')
  install('nl', NL)
  announce(ctx, 'abc')
  appended[0].fire('error')
  appended[1].fire('error')
  assert.match(failure(ctx), /failed to load/)
  vm.runInContext(table(NL, 'abc', ['Hallo']), ctx)
  assert.equal(read(ctx), 'Hallo')
})

for (const event of ['load', 'error']) {
  test(`runtime: a preinit table whose ${event} fired after install but before its chunk ran is replaced at once`, () => {
    const { ctx, appended, install, preinit, active, serve } = browser('nl', { readyState: 'complete' })
    install('nl', NL)
    preinit(listedTable('abc', 'def')).fire(event)
    announce(ctx, 'abc')
    assert.deepEqual(srcs(appended), [NL + 'abc.js'])
    serve(appended[0], table(NL, 'abc', ['Hallo']))
    assert.equal(read(ctx), 'Hallo')
    assert.equal(active(), 0)
  })
}

test('runtime: a preinit table that is downloaded but has not run yet is waited for', async () => {
  const listed = listedTable('abc', 'def')
  const { ctx, appended, head, install, serve, advance, finishPageLoad } = browser('nl', {
    listed: [listed],
    downloaded: { [listed]: 200 },
  })
  announce(ctx, 'abc')
  install('nl', NL)
  const pending = readError(ctx, `self.__DIALECT__.g("abc",0)`)
  assert.deepEqual(appended, [])
  serve(head[0], table(NL, 'abc', ['Hallo']))
  await pending
  assert.equal(read(ctx), 'Hallo')
  advance(RUN_WITHIN_MS)
  advance(0)
  finishPageLoad()
  assert.deepEqual(appended, [])
})

for (const [lost, responseStatus] of [['ran without registering', 200], ['was lost to a network error', 0]]) {
  test(`runtime: a preinit table that ${lost} before install is replaced without waiting for the page to load`, async () => {
    const listed = listedTable('abc', 'def')
    const { ctx, appended, install, serve, advance, finishPageLoad } = browser('nl', {
      listed: [listed],
      downloaded: { [listed]: responseStatus },
    })
    announce(ctx, 'abc')
    install('nl', NL)
    assert.deepEqual(appended, [])
    advance(RUN_WITHIN_MS)
    advance(0)
    assert.deepEqual(srcs(appended), [NL + 'abc.js'])
    finishPageLoad()
    assert.equal(appended.length, 1)
    serve(appended[0], table(NL, 'abc', ['Hallo']))
    assert.equal(read(ctx), 'Hallo')
  })
}

test('runtime: a preinit table lost before install, with no timing entry, is replaced when the page finishes loading', () => {
  const { ctx, appended, install, finishPageLoad } = browser('nl', { listed: [listedTable('abc', 'def')] })
  announce(ctx, 'abc')
  install('nl', NL)
  assert.deepEqual(appended, [])
  finishPageLoad()
  assert.deepEqual(srcs(appended), [NL + 'abc.js'])

  const complete = browser('nl', { listed: [listedTable('abc', 'def')], readyState: 'complete' })
  announce(complete.ctx, 'abc')
  complete.install('nl', NL)
  assert.deepEqual(srcs(complete.appended), [NL + 'abc.js'])
})

test('runtime: a malformed table is reported instead of being waited for in silence', () => {
  const { ctx, appended, head, reported, install, serve } = browser('nl', { listed: [listedTable('abc')] })
  announce(ctx, 'abc')
  install('nl', NL)
  serve(head[0], 'void 0')
  assert.deepEqual(srcs(appended), [NL + 'abc.js'])
  serve(appended[0], 'void 0')
  assert.match(failure(ctx), /abc\.js registered no messages/)
  assert.equal(reported.length, 1)
  assert.equal(appended.length, 1)
})

test('a key that is ICU in only some locales gets the same table form and the ICU runtime in every locale', async () => {
  fs.mkdirSync(SCRATCH, { recursive: true })
  const messages = fs.mkdtempSync(path.join(SCRATCH, 'mixed-'))
  fs.writeFileSync(
    path.join(messages, 'en.json'),
    JSON.stringify({ mixed: 'You have {count} items', flipped: '{n, plural, one {# day} other {# days}}' })
  )
  fs.writeFileSync(
    path.join(messages, 'nl.json'),
    JSON.stringify({ mixed: '{count, plural, one {# ding} other {# dingen}}', flipped: 'Dagen: {n}' })
  )
  Object.assign(process.env, {
    DIALECT_MESSAGES: messages,
    DIALECT_DEFAULT: 'en',
    DIALECT_LOCALES: 'en,nl',
  })
  const babel = require_('next/dist/compiled/babel/core')
  const createDialectTransform = require_('../src/compiler/transform.cjs')
  const filename = path.join(messages, 'Widget.jsx')
  const compiled = babel.transformSync(
    `import { t } from 'next-dialect'\nexport function W() { return [t('mixed', { count: 1 }), t('flipped', { n: 2 })] }`,
    {
      filename,
      configFile: false,
      babelrc: false,
      parserOpts: { sourceType: 'module', plugins: ['jsx'] },
      plugins: [(api) => createDialectTransform(api, { isServer: false, isProduction: true, filename })],
    }
  ).code
  assert.equal(compiled.match(/__dialect_icu\(/g).length, 2, compiled)
  assert.ok(!compiled.includes('__dialect_fmt'), compiled)

  const { __icu } = await import('../src/runtime/format.js')
  const built = buildLocaleTables({
    chunkKeys: { 'chunks/w.js': ['flipped', 'mixed'] },
    messages,
    locales: LOCALES,
    defaultLocale: 'en',
  })
  assert.deepEqual(built.errors, [])
  const values = Object.fromEntries(
    LOCALES.map((locale) => [locale, JSON.parse(built.entries[locale]['chunks/w.js'])[1]])
  )
  for (const locale of LOCALES) assert.ok(values[locale].every(Array.isArray), `${locale}: ${JSON.stringify(values[locale])}`)
  assert.equal(__icu(values.en[1], { count: 1 }, 'en'), 'You have 1 items')
  assert.equal(__icu(values.nl[1], { count: 1 }, 'nl'), '1 ding')
  assert.equal(__icu(values.en[0], { n: 2 }, 'en'), '2 days')
  assert.equal(__icu(values.nl[0], { n: 2 }, 'nl'), 'Dagen: 2')
  fs.rmSync(messages, { recursive: true })
})

function fakeBuild(files) {
  fs.mkdirSync(SCRATCH, { recursive: true })
  const distDir = fs.mkdtempSync(path.join(SCRATCH, 'dist-'))
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(distDir, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  return distDir
}

const rscManifest = (entry, value) =>
  `globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST[${JSON.stringify(entry)}]=${JSON.stringify(value)}`

test('segment chunks come from Turbopack entryJSFiles and from webpack client-module chunk groups', () => {
  const page = 'static/chunks/app/%5Blocale%5D/page-c10ab252d53ca2da.js'
  const compat = 'static/chunks/app/%5Blocale%5D/compat/page-f45d6771a24d2afb.js'
  const webpack = fakeBuild({
    'server/app/[locale]/compat/page_client-reference-manifest.js': rscManifest('/[locale]/compat/page', {
      clientModules: {
        '/app/components/Demo.jsx': { chunks: ['980', 'static/chunks/980-94e8.js', '465', page] },
        '/app/components/Compat.jsx': { chunks: ['276', compat] },
        '/node_modules/next/client-page.js': { chunks: [] },
      },
    }),
  })
  assert.deepEqual(readSegmentChunks(webpack), {
    '/[locale]/page': ['chunks/980-94e8.js', 'chunks/app/[locale]/page-c10ab252d53ca2da.js'],
    '/[locale]/compat/page': ['chunks/app/[locale]/compat/page-f45d6771a24d2afb.js'],
  })
  const turbopack = fakeBuild({
    'server/app/[locale]/page_client-reference-manifest.js': rscManifest('/[locale]/page', {
      entryJSFiles: { '[project]/app/[locale]/page': ['static/chunks/0ab.js', '/_next/static/chunks/1cd.js'] },
    }),
  })
  assert.deepEqual(readSegmentChunks(turbopack), { '[project]/app/[locale]/page': ['chunks/0ab.js', 'chunks/1cd.js'] })
  fs.rmSync(webpack, { recursive: true })
  fs.rmSync(turbopack, { recursive: true })
})

test('segment chunks are found behind a deployment id and an asset prefix', () => {
  const page = 'static/chunks/app/%5Blocale%5D/page-c10ab252d53ca2da.js'
  for (const [before, after] of [
    ['', '?dpl=dep42'],
    ['/_next/', '?dpl=dep42'],
    ['/cdn/_next/', '?dpl=dep42'],
    ['https://assets.example/_next/', ''],
    ['https://assets.example/_next/', '?dpl=dep42'],
  ]) {
    const url = (file) => before + file + after
    const distDir = fakeBuild({
      'server/app/[locale]/page_client-reference-manifest.js': rscManifest('/[locale]/page', {
        clientModules: { '/app/Demo.jsx': { chunks: ['980', url('static/chunks/980-94e8.js'), '465', url(page)] } },
        entryJSFiles: { '[project]/app/[locale]/page': [url('static/chunks/0ab.js')] },
      }),
    })
    assert.deepEqual(readSegmentChunks(distDir), {
      '[project]/app/[locale]/page': ['chunks/0ab.js'],
      '/[locale]/page': ['chunks/980-94e8.js', 'chunks/app/[locale]/page-c10ab252d53ca2da.js'],
    }, url(page))
    fs.rmSync(distDir, { recursive: true })
  }
})

const settings = (distDir) => ({ distDir, messages: FIXTURES, locales: LOCALES, defaultLocale: 'en' })

test('emit: neutralizes, versions chunk names and their references, writes tables + manifest, idempotent', () => {
  const A = 'chunks/0aaaaaaaaaaa1.js'
  const B = 'chunks/980-94e866c009073027.js'
  const L = 'chunks/1llllllllllll.js'
  const sources = {
    [A]: `x("\\x01plain\\x01","\\x01@locale\\x01")`,
    [B]: `y("\\x01plural\\x01")`,
    [L]: `z("\\x01@locale\\x01")`,
  }
  const distDir = fakeBuild({
    ...Object.fromEntries(Object.entries(sources).map(([rel, src]) => ['static/' + rel, src])),
    'static/chunks/shared.js': 'load("static/chunks/0aaaaaaaaaaa1.js");map={980:"94e866c009073027"}',
    'server/app/[locale]/page.html': '<script src="/_next/static/chunks/980-94e866c009073027.js"></script>',
    'cache/turbopack/0aaaaaaaaaaa1': 'untouched 0aaaaaaaaaaa1',
    'server/app/[locale]/page_client-reference-manifest.js': rscManifest('/[locale]/page', {
      entryJSFiles: { '[project]/app/[locale]/page': ['static/chunks/shared.js', 'static/' + A, 'static/' + B, 'static/' + L] },
    }),
  })
  const before = urlLocaleState(settings(distDir))
  const report = emitUrlLocaleAssets(settings(distDir))
  assert.deepEqual(report.bases, before.bases)
  assert.equal(report.neutralized, 3)
  assert.equal(report.tables, 6)
  assert.deepEqual(Object.keys(before.tables.nl), ['[project]/app/[locale]/page'])
  const after = urlLocaleState(settings(distDir))
  assert.deepEqual(after, JSON.parse(fs.readFileSync(path.join(distDir, URL_LOCALE_MANIFEST), 'utf8')))
  assert.deepEqual(after.bases, before.bases)
  assert.deepEqual(after.tables, before.tables)
  assert.deepEqual(after.groups, { '[project]/app/[locale]/page': [A, B] })

  for (const [rel, src] of Object.entries(sources)) {
    const served = after.servedAs[rel]
    assert.notEqual(served, rel)
    assert.equal(served.length, rel.length)
    assert.ok(!fs.existsSync(path.join(distDir, 'static', rel)), rel)
    assert.equal(
      fs.readFileSync(path.join(distDir, 'static', served), 'utf8'),
      neutralChunkSource(rel, neutralizeChunk(rel, src))
    )
  }
  assert.match(after.servedAs[B], /^chunks\/980-[0-9a-f]{16}\.js$/)
  assert.match(after.servedAs[A], /^chunks\/[0-9a-z]{13}\.js$/)
  const read = (rel) => fs.readFileSync(path.join(distDir, rel), 'utf8')
  assert.equal(read('static/' + after.servedAs[A]).endsWith(chunkEpilogue(A)), true)
  assert.equal(read('static/' + after.servedAs[L]), neutralizeChunk(L, sources[L]).out, '@locale-only chunk asks for no table')
  assert.equal(read('static/' + after.servedAs[L]), 'z(self.__DIALECT__.L())')
  assert.ok(read('static/chunks/shared.js').includes(after.servedAs[A].slice('chunks/'.length)))
  assert.ok(read('static/chunks/shared.js').includes(after.servedAs[B].slice('chunks/980-'.length, -3)))
  assert.ok(read('server/app/[locale]/page.html').includes(after.servedAs[B]))
  assert.equal(read('cache/turbopack/0aaaaaaaaaaa1'), 'untouched 0aaaaaaaaaaa1')
  assert.deepEqual(Object.keys(readSegmentChunks(distDir)).length, 1)

  for (const url of segmentTableUrls(after, 'nl', '[locale]/page')) {
    assert.ok(fs.existsSync(path.join(distDir, url.split('#')[0].replace('/_next/', ''))), url)
  }
  assert.ok(!fs.readdirSync(path.join(distDir, after.bases.nl.replace('/_next/', ''))).includes(chunkId(L) + '.js'))

  const again = emitUrlLocaleAssets(settings(distDir))
  assert.deepEqual(again.bases, before.bases)
  assert.deepEqual(urlLocaleState(settings(distDir)), after)
  fs.rmSync(distDir, { recursive: true })
})

test('emit: a segment with many string chunks gets one table with a short file name', () => {
  const chunks = Array.from({ length: 40 }, (_, i) => `chunks/${String(i).padStart(4, '0')}abcdefghi.js`)
  const distDir = fakeBuild({
    ...Object.fromEntries(chunks.map((rel) => ['static/' + rel, 'x("\\x01plain\\x01")'])),
    'server/app/[locale]/page_client-reference-manifest.js': rscManifest('/[locale]/page', {
      entryJSFiles: { '[project]/app/[locale]/page': chunks.map((rel) => 'static/' + rel) },
    }),
  })
  emitUrlLocaleAssets(settings(distDir))
  const [url] = segmentTableUrls(urlLocaleState(settings(distDir)), 'nl', '[locale]/page')
  const file = path.join(distDir, url.split('#')[0].replace('/_next/', ''))
  assert.ok(path.basename(file).length <= 32, file)
  const body = fs.readFileSync(file, 'utf8')
  for (const rel of chunks) assert.ok(body.includes(chunkId(rel)), rel)
  fs.rmSync(distDir, { recursive: true })
})

test('emit: a lazy chunk keeps its hashed table when a built folder is processed again', () => {
  const [PAGE_CHUNK, LAZY_CHUNK] = ['chunks/0aaaaaaaaaaa1.js', 'chunks/0bbbbbbbbbbb1.js']
  const distDir = fakeBuild({
    ['static/' + PAGE_CHUNK]: `x("\\x01plain\\x01",()=>["static/${LAZY_CHUNK}"].map(load))`,
    ['static/' + LAZY_CHUNK]: `y("\\x01params\\x01")`,
    'server/app/[locale]/page_client-reference-manifest.js': rscManifest('/[locale]/page', {
      entryJSFiles: { '[project]/app/[locale]/page': ['static/' + PAGE_CHUNK] },
    }),
  })
  emitUrlLocaleAssets(settings(distDir))
  const first = urlLocaleState(settings(distDir))
  assert.deepEqual(Object.keys(first.chunkTables.nl), [LAZY_CHUNK])
  assert.ok(fs.existsSync(path.join(distDir, first.chunkTables.nl[LAZY_CHUNK].replace('/_next/', ''))))
  emitUrlLocaleAssets(settings(distDir))
  assert.deepEqual(urlLocaleState(settings(distDir)), first)
  fs.rmSync(distDir, { recursive: true })
})

const SHARED_HASH = '94e866c009073027'
const HOME = `chunks/app/[locale]/page-${SHARED_HASH}.js`
const FEED = `chunks/app/[locale]/feed/page-${SHARED_HASH}.js`
const LAZY = [`chunks/12.${SHARED_HASH}.js`, `chunks/panel.${SHARED_HASH}.js`]
const WEBPACK_RUNTIME = 'static/chunks/webpack-1111111111111111.js'
const encoded = (rel) => 'static/' + rel.replace('[locale]', '%5Blocale%5D')

function sharedHashBuild(extra = {}, query = '') {
  const chunk = (id) => `push([[${id}],{7:()=>x("\\x01plain\\x01")}])`
  return fakeBuild({
    ['static/' + HOME]: chunk(1),
    ['static/' + FEED]: chunk(2),
    ['static/' + LAZY[0]]: chunk(12),
    ['static/' + LAZY[1]]: chunk(34),
    [`static/chunks/56-${SHARED_HASH}.js`]: 'plain()',
    [`static/chunks/56-${SHARED_HASH}.js.map`]: '{}',
    [WEBPACK_RUNTIME]:
      `r.u=e=>56===e?"static/chunks/56-${SHARED_HASH}.js":"static/chunks/"+(({34:"panel"})[e]||e)+"."+({12:"${SHARED_HASH}",34:"${SHARED_HASH}"})[e]+".js"`,
    'server/app/en.html': `<script src="/_next/${encoded(HOME)}${query}"></script>`,
    'server/app/en/feed.rsc': `1:I[7,["2","${encoded(FEED)}${query}"],"default"]`,
    ...Object.fromEntries([['', HOME], ['/feed', FEED]].map(([dir, rel]) => [
      `server/app/[locale]${dir}/page_client-reference-manifest.js`,
      rscManifest(`/[locale]${dir}/page`, { clientModules: { '/Shelf.jsx': { chunks: ['1', encoded(rel) + query] } } }),
    ])),
    ...extra,
  })
}

for (const query of ['', '?dpl=dep42']) {
  test(`emit: chunks sharing a content hash are renamed together${query && ' with a deployment id'}`, () => {
    const distDir = sharedHashBuild({}, query)
    emitUrlLocaleAssets(settings(distDir))
    const { servedAs, groups } = urlLocaleState(settings(distDir))
    assert.deepEqual(groups, { '/[locale]/page': [HOME], '/[locale]/feed/page': [FEED] })
    const hashes = [HOME, FEED, ...LAZY].map((rel) => servedAs[rel].match(/([0-9a-f]{16})\.js$/)[1])
    const [hash] = hashes
    assert.deepEqual(hashes, [hash, hash, hash, hash])
    assert.notEqual(hash, SHARED_HASH)
    const read = (rel) => fs.readFileSync(path.join(distDir, rel), 'utf8')
    for (const rel of [HOME, FEED, ...LAZY]) assert.ok(read('static/' + servedAs[rel]).endsWith(chunkEpilogue(rel)))
    assert.equal(read(`static/chunks/56-${hash}.js`), 'plain()')
    assert.equal(read(`static/chunks/56-${hash}.js.map`), '{}')
    assert.ok(read('server/app/en.html').includes(encoded(servedAs[HOME]) + query))
    assert.ok(read('server/app/en/feed.rsc').includes(encoded(servedAs[FEED]) + query))
    assert.ok(read(WEBPACK_RUNTIME).includes(`{12:"${hash}",34:"${hash}"}`))
    fs.rmSync(distDir, { recursive: true })
  })
}

test('emit: a change in one of the chunks sharing a hash renames all of them', () => {
  const served = [`y("\\x01plain\\x01")`, `z("\\x01plain\\x01")`].map((source) => {
    const distDir = sharedHashBuild({ ['static/' + FEED]: source })
    emitUrlLocaleAssets(settings(distDir))
    const { servedAs } = urlLocaleState(settings(distDir))
    fs.rmSync(distDir, { recursive: true })
    return servedAs
  })
  assert.notEqual(served[0][HOME], served[1][HOME])
})

test('the byte estimate of a tokenized build predicts the chunks, segment tables and lazy tables that emit writes', async () => {
  const chunks = {
    'chunks/0aaaaaaaaaaa1.js': `x("\\x01plain\\x01","\\x01@locale\\x01")`,
    'chunks/0bbbbbbbbbbb1.js': `y("\\x01plural\\x01")`,
    'chunks/0bbbbbbbbbbb2.js': `x("\\x01@locale\\x01")`,
  }
  const lazy = { 'chunks/0ccccccccccc1.js': `z("\\x01plain\\x01")` }
  const distDir = fakeBuild({
    ...Object.fromEntries(Object.entries({ ...chunks, ...lazy }).map(([rel, source]) => ['static/' + rel, source])),
    'server/app/[locale]/page_client-reference-manifest.js': rscManifest('/[locale]/page', {
      entryJSFiles: { '[project]/app/[locale]/page': Object.keys(chunks).map((rel) => 'static/' + rel) },
    }),
  })
  const { files, lazyChunks, pages } = await measureTranslationBytes(settings(distDir))
  assert.deepEqual(Object.keys(lazyChunks), Object.keys(lazy))
  assert.equal(pages['[project]/app/[locale]/page'].en.localeOnlyChunks, 1)
  emitUrlLocaleAssets(settings(distDir))
  const { servedAs } = urlLocaleState(settings(distDir))
  const digest = (rel) => crypto.createHash('sha256').update(fs.readFileSync(path.join(distDir, 'static', rel))).digest('hex')
  assert.deepEqual(Object.keys(files.chunks).sort(), Object.keys({ ...chunks, ...lazy }))
  for (const [rel, { sha256 }] of Object.entries(files.chunks)) assert.equal(digest(servedAs[rel]), sha256, rel)
  assert.equal(Object.keys(files.tables).length, 2 * LOCALES.length)
  for (const [url, { sha256 }] of Object.entries(files.tables)) assert.equal(digest(url.replace('/_next/static/', '')), sha256, url)
  fs.rmSync(distDir, { recursive: true })
})

test('emit: a reference to a renamed chunk that does not exist fails the build', () => {
  const missing = encoded(HOME).replace('page-', 'gone/page-')
  for (const [file, content, reported] of [
    ['server/app/en/gone.html', `<script src="/_next/${missing}?dpl=dep42"></script>`, /en\/gone\.html: static\/chunks\/app\/%5Blocale%5D\/gone\/page-[0-9a-f]{16}\.js does not exist/],
    ['server/app/en/gone.rsc', `1:I[7,["2","${missing}"]]`, /en\/gone\.rsc: static\/chunks/],
    ['build-manifest.json', JSON.stringify({ files: [missing] }), /build-manifest\.json: static\/chunks/],
    ['static/chunks/main-2222222222222222.js', `({12:"${SHARED_HASH}",99:"${SHARED_HASH}"})[e]`, /main-2{16}\.js: chunk 99 with hash [0-9a-f]{16} does not exist/],
  ]) {
    const distDir = sharedHashBuild({ [file]: content })
    assert.throws(() => emitUrlLocaleAssets(settings(distDir)), (error) => {
      assert.match(error.message, /renamed chunks left dangling references/)
      assert.match(error.message, reported)
      assert.equal(error.message.split('\n').length, 2, error.message)
      return true
    })
    assert.ok(!fs.existsSync(path.join(distDir, URL_LOCALE_MANIFEST)))
    fs.rmSync(distDir, { recursive: true })
  }
})

test('emit: a lone lazy chunk whose hash webpack writes inline is renamed, and must exist', () => {
  const runtime = `r.u=e=>"static/chunks/"+e+".${SHARED_HASH}.js"`
  const lone = sharedHashBuild({ [WEBPACK_RUNTIME]: runtime })
  emitUrlLocaleAssets(settings(lone))
  const { servedAs } = urlLocaleState(settings(lone))
  assert.ok(fs.readFileSync(path.join(lone, WEBPACK_RUNTIME), 'utf8').includes(servedAs[LAZY[0]].slice('chunks/12'.length)))
  fs.rmSync(lone, { recursive: true })

  const chunk = 'chunks/0aaaaaaaaaaa1.js'
  const broken = fakeBuild({
    ['static/' + chunk]: `x("\\x01plain\\x01")`,
    [WEBPACK_RUNTIME]: `r.u=e=>"static/chunks/"+e+".0aaaaaaaaaaa1.js"`,
  })
  const rename = fs.renameSync
  fs.renameSync = (from, to) => rename(from, to.replace(/[^/]+$/, 'elsewhere.js'))
  try {
    assert.throws(() => emitUrlLocaleAssets(settings(broken)), /webpack-1{16}\.js: chunk name ending in \w{13}\.js does not exist/)
  } finally {
    fs.renameSync = rename
  }
  fs.rmSync(broken, { recursive: true })
})

test('emit: existing files count as shipped under any asset prefix, also in folders named static', () => {
  const nested = `chunks/app/static/page-${SHARED_HASH}.js`
  const distDir = sharedHashBuild({
    ['static/' + nested]: 'plain()',
    'server/app/static.html': [
      `https://assets.example/static/_next/static/${nested}?dpl=dep42`,
      `../../static/${nested}`,
      `/_next/static/${HOME}`,
    ].map((src) => `<script src="${src}"></script>`).join(''),
  })
  emitUrlLocaleAssets(settings(distDir))
  fs.rmSync(distDir, { recursive: true })
})

test('versionedName keeps the name shape and changes with content and rewrite version', () => {
  const a = versionedName('chunks/0aaaaaaaaaaa1.js', 'one')
  const b = versionedName('chunks/0aaaaaaaaaaa1.js', 'two')
  assert.equal(a.token, '0aaaaaaaaaaa1')
  assert.notEqual(a.rel, b.rel)
  assert.equal(versionedName('chunks/0aaaaaaaaaaa1.js', 'one').rel, a.rel)
  assert.equal(versionedName('chunks/a.js', 'one'), null)
})

test('emit: refuses tokens it cannot turn into lookups, names their source files and leaves the build untouched', () => {
  const chunk = 'tag`pre \\x01plain\\x01`;x("\\x01status.open\\x01");tag`\\x01status.open\\x01`;tag`\\x01gone\\x01`'
  const app = fakeBuild({
    'package.json': '{}',
    'package-lock.json': '{}',
    'components/Shelf.jsx': "import { t } from 'next-dialect'\n\nexport const shelf = () => tag`pre ${t('plain')}`\n",
    'components/Status.tsx': 'import { t } from "next-dialect"\nexport const status = (s) => tag`${t(`status.${s}`)}`\n',
    'components/Unrelated.jsx': "export const plain = 'plain'\n",
    'node_modules/lib/index.js': "import { t } from 'next-dialect'\nt('plain')\n",
    '.next/static/chunks/a.js': chunk,
    '.next/static/css/a.css': `a{content:"\\x01plain\\x01"}`,
  })
  const distDir = path.join(app, '.next')
  assert.throws(() => emitUrlLocaleAssets(settings(distDir)), ({ message }) => {
    assert.match(message, /chunks\/a\.js: token "plain" \(used in components\/Shelf\.jsx:3\) is part of a tagged template/)
    assert.match(message, /chunks\/a\.js: token "status\.open" \(used in components\/Status\.tsx:2\) is part of a tagged template/)
    assert.match(message, /chunks\/a\.js: token "gone" \(source file not found\)/)
    assert.match(message, /css\/a\.css: token "plain" \(used in components\/Shelf\.jsx:3\) is in CSS/)
    return true
  })
  assert.equal(fs.readFileSync(path.join(distDir, 'static/chunks/a.js'), 'utf8'), chunk)
  assert.ok(!fs.existsSync(path.join(distDir, URL_LOCALE_MANIFEST)))
  fs.rmSync(app, { recursive: true })
})

test('emit: sources are still named for a chunk that fails after chunks sharing a hash were renamed', () => {
  const page = (dir) => `.next/static/chunks/app/${dir}/page-${SHARED_HASH}.js`
  const app = fakeBuild({
    'package.json': '{}',
    'package-lock.json': '{}',
    'components/Shelf.jsx': "import { t } from 'next-dialect'\nexport const shelf = () => tag`${t('plain')}`\n",
    [page('shop')]: 'x("\\x01plain\\x01")',
    [page('stand')]: 'y("\\x01plain\\x01")',
  })
  const distDir = path.join(app, '.next')
  emitUrlLocaleAssets(settings(distDir))
  assert.ok(!fs.existsSync(path.join(app, page('shop'))))
  fs.writeFileSync(path.join(distDir, 'static/chunks/late.js'), 'tag`\\x01plain\\x01`')
  assert.throws(() => emitUrlLocaleAssets(settings(distDir)), /late\.js: token "plain" \(used in components\/Shelf\.jsx:2\) is part of a tagged template/)
  fs.rmSync(app, { recursive: true })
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

test('proxy: copies immutable fetch headers and keeps the response stream and middleware metadata', async () => {
  const dialect = createUrlLocaleProxy({ locales: LOCALES })
  const cookies = ['a=1; Path=/', 'b=2; HttpOnly']
  const server = createServer((request, response) => {
    response.writeHead(202, 'Queued', {
      'set-cookie': cookies,
      'x-middleware-rewrite': 'http://localhost/nl/about',
      'x-middleware-next': '1',
    })
    response.end('body')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const upstream = await fetch('http://127.0.0.1:' + server.address().port)
    const out = dialect(req('/about'), upstream)
    assert.equal(upstream.headers.get('content-language'), null)
    assert.equal(out.headers.get('content-language'), 'nl')
    assert.deepEqual(out.headers.getSetCookie(), cookies)
    assert.equal(out.headers.get('x-middleware-rewrite'), 'http://localhost/nl/about')
    assert.equal(out.headers.get('x-middleware-next'), '1')
    assert.equal(out.status, 202)
    assert.equal(out.statusText, 'Queued')
    assert.equal(out.body, upstream.body)
    assert.equal(await out.text(), 'body')
  } finally {
    server.close()
  }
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

test('proxy: the factory exported directly as a Next proxy ignores the NextFetchEvent Next passes second', async () => {
  for (const proxy of [createUrlLocaleProxy({ locales: LOCALES }), createDialectProxy({ locales: LOCALES, localeSource: 'url' })]) {
    const request = req('/nl/dynamic')
    const event = new NextFetchEvent({ request, page: '/proxy' })
    const res = await proxy(request, event)
    assert.ok(res instanceof Response)
    assert.equal(res.headers.get('x-middleware-next'), '1')
    assert.equal(res.headers.get('content-language'), 'nl')
    const root = await proxy(req('/'), new NextFetchEvent({ request: req('/'), page: '/proxy' }))
    assert.equal(root.headers.get('content-language'), null)
  }
  const later = await createUrlLocaleProxy({ locales: LOCALES })(req('/en'), Promise.resolve(undefined))
  assert.equal(later.headers.get('content-language'), 'en')
})

test('createDialectProxy({ localeSource: "url" }) is the URL-segment proxy', () => {
  const proxy = createDialectProxy({ locales: LOCALES, localeSource: 'url' })
  const root = proxy(req('/', { cookie: 'DIALECT_LOCALE=nl' }))
  assert.equal(root.headers.get('location'), null)
  assert.equal(root.headers.get('set-cookie'), null)
  assert.equal(proxy(req('/_next/static/chunks/a.js')).headers.get('content-language'), null)
})

test('configured locales survive table serialization as own properties', (t) => {
  const locales = ['__proto__', 'constructor', 'toString']
  const messages = fakeBuild(Object.fromEntries(locales.map((locale) => [locale + '.json', '{"title":"Title"}'])))
  t.after(() => fs.rmSync(messages, { recursive: true, force: true }))
  const built = buildLocaleTables({ messages, locales, chunkKeys: { 'page.js': ['title'] } })
  for (const table of [built.bases, built.entries, built.tables, built.chunkTables]) {
    assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(table))), locales)
  }
})

test('versionedName accepts both Turbopack hash formats and preserves webpack names with tildes', () => {
  for (const [prefix, hash] of [
    ['', '73f4ece36f61b1be'],
    ['', '2whg2n5r_t_s1'],
    ['', '3qfy96eoyh-ek'],
    ['turbopack-', '2u1d16houkiyo'],
    ['vendors~common-', '1234567890abcdef'],
    ['196.', '697c73d66107be7a'],
  ]) {
    const { token, next, rel } = versionedName(`chunks/${prefix}${hash}.js`, 'one')
    assert.equal(token, hash)
    assert.equal(rel, `chunks/${prefix}${next}.js`)
    assert.equal(next.length, hash.length)
  }
  for (const stem of ['dashboard', 'dashboardview', 'vendors~common', 'dashboard-12345678']) {
    assert.equal(versionedName(`chunks/${stem}.js`, 'one'), null)
  }
})
