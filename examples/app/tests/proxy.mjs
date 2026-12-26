// next-dialect/proxy: the Next Proxy handler for server deployments. Driven
// against the real SSR build, so what is asserted here is the actual emitted
// chunks, not a fixture.
//
// Requires the SSR build to exist (npm run build:ssr); `npm test` does that.
//
// The live HTTP equivalents of these assertions live in run.mjs. This layer is deliberately in-process: it is the only way to
// exercise the handler without a Next 16 runtime, and it keeps the branchy
// negotiation logic honest without booting anything.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { register } from 'node:module'
import { fileURLToPath } from 'node:url'

register(new URL('./next-server-hook.mjs', import.meta.url))

const { localeHref } = await import('next-dialect')
const { NextRequest } = await import('next/server')
const { createDialectProxy } = await import('next-dialect/proxy')
const { TOKEN_RE } = (await import('node:module')).createRequire(import.meta.url)(
  '../../../packages/next-dialect/src/compiler/tokens.cjs'
)

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const staticDir = path.join(root, '.next', 'static')
process.env.DIALECT_SSR = '1'
await import('../next.config.mjs')
const settings = {
  locales: process.env.DIALECT_LOCALES.split(','),
  defaultLocale: process.env.DIALECT_DEFAULT,
  messages: process.env.DIALECT_MESSAGES,
  staticDir,
}

const req = (url, { cookie, acceptLanguage, gzip, ifNoneMatch } = {}) => {
  const headers = new Headers()
  if (ifNoneMatch) headers.set('if-none-match', ifNoneMatch)
  if (cookie) headers.set('cookie', cookie)
  if (acceptLanguage) headers.set('accept-language', acceptLanguage)
  if (gzip) headers.set('accept-encoding', 'gzip, deflate, br')
  return new NextRequest(new URL(url, 'http://localhost:3000'), { headers })
}

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push([name, null])
    console.log('  ok  ' + name)
  } catch (e) {
    results.push([name, e])
    console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n')[0])
  }
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    e.isDirectory() ? walk(p, out) : out.push(p)
  }
  return out
}

const hasKey = (file, key) => {
  const content = fs.readFileSync(file, 'utf8')
  TOKEN_RE.lastIndex = 0
  return [...content.matchAll(TOKEN_RE)].some((m) => m[1] === key)
}

const jsFiles = walk(staticDir).filter((f) => f.endsWith('.js'))
// home.greeting rather than home.title: title is rendered by a server
// component, so it is never inlined into a client chunk in the SSR flow.
const localized = jsFiles.find((f) => hasKey(f, 'home.greeting'))
const shared = jsFiles.find((f) => {
  TOKEN_RE.lastIndex = 0
  return !TOKEN_RE.test(fs.readFileSync(f, 'utf8'))
})
assert.ok(localized, 'no client chunk carries home.greeting — is the SSR build present?')
assert.ok(shared, 'no message-free chunk found')

const rel = (f) => path.relative(staticDir, f).split(path.sep).join('/')
const proxy = createDialectProxy(settings)
const asset = (file, opts) => proxy(req('/_next/static/' + rel(file), opts))

console.log('next-dialect/proxy')

// ---- localized chunks ------------------------------------------------------
const en = await asset(localized, { cookie: 'DIALECT_LOCALE=en' })
const nl = await asset(localized, { cookie: 'DIALECT_LOCALE=nl' })
const bare = await asset(localized)
const [enBody, nlBody, bareBody] = [await en.text(), await nl.text(), await bare.text()]

await test('a message-bearing chunk is served by the proxy', () =>
  assert.ok(en instanceof Response))
await test('the cookie selects the locale', () => {
  assert.ok(enBody.includes('Hello, {name}!'))
  assert.ok(nlBody.includes('Hallo, {name}!'))
  assert.notEqual(enBody, nlBody)
})
await test('a key missing from nl carries the en string, resolved at build time', () =>
  assert.ok(nlBody.includes('Pending')))
await test('no sentinel token survives substitution', () => {
  TOKEN_RE.lastIndex = 0
  assert.ok(!TOKEN_RE.test(nlBody))
})
await test('no cookie falls back to the default locale', () => assert.equal(bareBody, enBody))
await test('a message-free chunk is passed through to Next', async () =>
  assert.equal(await asset(shared, { cookie: 'DIALECT_LOCALE=nl' }), undefined))
await test('localized chunks vary on Cookie, since the URL has no locale', () =>
  assert.match(nl.headers.get('vary'), /Cookie/i))
await test('localized chunks revalidate, so a browser memory cache that ignores Vary cannot replay another locale', () => {
  assert.equal(nl.headers.get('cache-control'), 'private, no-cache')
  assert.match(nl.headers.get('etag'), /^"nl-/)
  assert.match(en.headers.get('etag'), /^"en-/)
})
await test('a revalidation with the same locale is a 304; after a locale switch it is the new body', async () => {
  const same = await asset(localized, { cookie: 'DIALECT_LOCALE=nl', ifNoneMatch: nl.headers.get('etag') })
  assert.equal(same.status, 304)
  const switched = await asset(localized, { cookie: 'DIALECT_LOCALE=nl', ifNoneMatch: en.headers.get('etag') })
  assert.equal(switched.status, 200)
  assert.equal(await switched.text(), nlBody)
})
await test('content-type follows the extension', () =>
  assert.match(nl.headers.get('content-type'), /javascript/))

const gz = await asset(localized, { cookie: 'DIALECT_LOCALE=nl', gzip: true })
await test('compression is left to Next: the body is never pre-encoded', async () => {
  assert.equal(gz.headers.get('content-encoding'), null)
  assert.equal(await gz.text(), nlBody)
})

await test('an undecodable asset URL is a 400, not an exception', async () => {
  const r = await proxy(req('/_next/static/%zz.js'))
  assert.equal(r.status, 400)
})
await test('asset URLs that leave the static root are never read by the proxy', async () => {
  for (const url of ['..%2fBUILD_ID', '..%2f..%2fpackage.json', '..%5cBUILD_ID', '..%252fBUILD_ID', '..%2fBUILD_ID%00']) {
    assert.equal(await proxy(req('/_next/static/' + url)), undefined, url)
  }
})

// ---- negotiation, localePrefix: always -------------------------------------
const rootReq = await proxy(req('/'))
await test('/ redirects to the negotiated locale and remembers it', () => {
  assert.equal(rootReq.status, 307)
  assert.match(rootReq.headers.get('location'), /\/en$/)
  assert.match(rootReq.headers.get('set-cookie'), /DIALECT_LOCALE=en/)
})
await test('Accept-Language is honoured', async () => {
  const r = await proxy(req('/', { acceptLanguage: 'nl-NL,nl;q=0.9,en;q=0.8' }))
  assert.match(r.headers.get('location'), /\/nl$/)
})
await test('a sticky cookie beats Accept-Language', async () => {
  const r = await proxy(req('/', { cookie: 'DIALECT_LOCALE=nl', acceptLanguage: 'en-US,en' }))
  assert.match(r.headers.get('location'), /\/nl$/)
})
await test('the query string survives the redirect', async () => {
  const r = await proxy(req('/?q=1'))
  assert.match(r.headers.get('location'), /q=1/)
})
await test('a prefixed URL resets the cookie, so its chunks match the page', async () => {
  const r = await proxy(req('/nl/dynamic', { cookie: 'DIALECT_LOCALE=en' }))
  assert.match(r.headers.get('set-cookie'), /DIALECT_LOCALE=nl/)
})

// ---- negotiation, localePrefix: as-needed ----------------------------------
const asNeeded = createDialectProxy({ ...settings, localePrefix: 'as-needed' })
await test('as-needed: the default locale is rewritten, not redirected', async () => {
  const r = await asNeeded(req('/'))
  assert.equal(r.status, 200)
  assert.match(r.headers.get('x-middleware-rewrite'), /\/en$/)
})
await test('a mixed-case prefix is replaced before switching to the default', async () => {
  const previous = process.env.DIALECT_PATH_LOCALES
  try {
    process.env.DIALECT_PATH_LOCALES = settings.locales.join(',')
    const href = localeHref('/NL//dynamic', 'en')
    assert.equal(href, '/en/dynamic')
    const r = await asNeeded(req(href))
    assert.equal(new URL(r.headers.get('location')).pathname, '/dynamic')
  } finally {
    if (previous === undefined) delete process.env.DIALECT_PATH_LOCALES
    else process.env.DIALECT_PATH_LOCALES = previous
  }
})
await test('as-needed: the prefixed default locale redirects to the canonical URL', async () => {
  const r = await asNeeded(req('/en/dynamic'))
  assert.equal(r.status, 308)
  assert.match(r.headers.get('location'), /\/dynamic$/)
  const nested = await asNeeded(req('/en/nl/dynamic', { cookie: 'DIALECT_LOCALE=nl' }))
  assert.equal(nested.status, 200)
  assert.match(nested.headers.get('set-cookie'), /DIALECT_LOCALE=en/)
})
await test('a segment prefetch leaves the Dutch cookie alone', async () => {
  const request = req('/en/dynamic?_rsc=abc', { cookie: 'DIALECT_LOCALE=nl' })
  request.headers.set('next-router-segment-prefetch', '/dynamic')
  request.headers.set('rsc', '1')
  const response = await asNeeded(request)
  assert.equal(response.headers.get('set-cookie'), null)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  request.nextUrl.pathname = '/EN/dynamic'
  const mixed = await asNeeded(request)
  assert.match(mixed.headers.get('x-middleware-rewrite'), /\/en\/dynamic\?_rsc=abc$/)
})
await test('as-needed: a non-default locale keeps its prefix', async () => {
  const request = req('/nl/plain', { cookie: 'DIALECT_LOCALE=en' })
  request.headers.set('sec-fetch-dest', 'document')
  const switched = await asNeeded(request)
  assert.equal(switched.headers.get('cache-control'), 'private, no-store')
  const r = await asNeeded(req('/nl/dynamic'))
  assert.equal(r.headers.get('location'), null)
})

const measure = await import('../../../packages/next-dialect/src/url-locale-measure.mjs')
await test('estimated url mode costs cookie mode at most its runtime plus per-table, per-lookup, lazy-chunk and runtime budgets', async () => {
  const bytes = await measure.measureTranslationBytes({ ...settings, distDir: path.join(root, '.next') })
  const pages = Object.entries(bytes.pages).filter(([, byLocale]) => byLocale.en.lookups)
  assert.ok(pages.length >= 2, 'expected string-bearing pages in the build')
  for (const [page, byLocale] of pages) {
    for (const [locale, m] of Object.entries(byLocale)) {
      console.log(
        `       ${page} ${locale}: cookie ${m.cookie.raw}/${m.cookie.gzip} B, url ~${m.url.raw}/~${m.url.gzip} B ` +
          `(raw/gzip, url estimated, ${m.tables} table, ${m.lookups} lookups, +${measure.urlModeOverhead(m, bytes.runtime)} B gzip over runtime)`
      )
      assert.ok(m.tables <= 1, `${page} loads ${m.tables} tables`)
    }
  }
  for (const [locale, t] of Object.entries(bytes.total)) {
    console.log(`       total ${locale}: cookie ${t.cookie.raw}/${t.cookie.gzip} B, url ~${t.url.raw}/~${t.url.gzip} B (estimated)`)
  }
  console.log(`       (${bytes.estimate})`)
  assert.ok(Object.keys(bytes.lazyChunks).length >= 1, 'expected a lazy string chunk to budget')
  assert.deepEqual(measure.overBudget(bytes), [])
})

const failed = results.filter(([, e]) => e)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
