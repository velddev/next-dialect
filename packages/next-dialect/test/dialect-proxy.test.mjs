import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { register } from 'node:module'
import { fileURLToPath } from 'node:url'
import { localeHref } from 'next-dialect'
import { withDialect } from '../src/config.mjs'
import { productionCompileHook } from '../src/production-compile.mjs'
import { scratchParent } from './scratch.mjs'

register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(s, c, n) { return n(s === 'next/server' ? 'next/server.js' : s, c) }`
    )
)

const { NextRequest, NextResponse } = await import('next/server')
const { default: createMiddleware } = await import('next-intl/middleware')
const { createUrlLocaleProxy } = await import('../src/url-proxy.mjs')
const { createDialectProxy } = await import('../src/next-proxy.mjs')

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
const SCRATCH = scratchParent()
const SECRET = 'outside-the-static-root'
const TOKEN = '\u0001plain\u0001'
const LOCALIZED = '/_next/static/chunks/localized.js'
const NAMED = '/_next/static/chunks/localized~nl.js'
const SHARED = '/_next/static/chunks/shared.js'

let dir

before(() => {
  fs.mkdirSync(SCRATCH, { recursive: true })
  dir = fs.mkdtempSync(path.join(SCRATCH, 'assets-'))
  const files = {
    'package.json': JSON.stringify({ name: 'fixture', description: SECRET + TOKEN }),
    '.env': SECRET + TOKEN,
    '.next/BUILD_ID': SECRET + TOKEN,
    '.next/static-sibling/file.js': SECRET + TOKEN,
    '.next/static/chunks/localized.js': `const s = "${TOKEN}"`,
    '.next/static/chunks/localized~locale.js': `const s = "${TOKEN}"`,
    '.next/static/chunks/shared.js': 'const shared = true',
  }
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
})
after(() => fs.rmSync(dir, { recursive: true, force: true }))

const proxyWith = (options = {}) =>
  createDialectProxy({
    locales: ['en', 'nl'],
    defaultLocale: 'en',
    messages: FIXTURES,
    staticDir: path.join(dir, '.next', 'static'),
    ...options,
  })

const request = (url, headers = {}) => new NextRequest(new URL(url, 'http://localhost:3000'), { headers })

for (const [mode, algorithm] of [['cookie', 'sha384'], ['url', 'sha256'], ['export', 'sha512']]) {
  test(`${mode} integrity follows rewritten runtime references and the bytes served to each locale`, async (t) => {
    const distDir = fs.mkdtempSync(path.join(SCRATCH, 'sri-'))
    t.after(() => fs.rmSync(distDir, { recursive: true, force: true }))
    const asset = 'static/chunks/515.6344d95d6f45f2b8.js'
    const runtime = 'static/chunks/webpack.js'
    const manifest = 'server/subresource-integrity-manifest'
    const partial = 'server/app/page/subresource-integrity-manifest.json'
    const hash = (bytes) => algorithm + '-' + createHash(algorithm).update(bytes).digest('base64')
    const chunk = `x("${TOKEN}","\\x01@locale\\x01")`
    const loader = 'u={515:"6344d95d6f45f2b8"}'
    const json = JSON.stringify({ [asset]: hash(chunk), [runtime]: hash(loader) })
    const read = (file) => fs.readFileSync(path.join(distDir, file), 'utf8')
    for (const [file, content] of Object.entries({
      [asset]: chunk,
      [runtime]: loader,
      [manifest + '.json']: json,
      [manifest + '.js']: 'self.__SUBRESOURCE_INTEGRITY_MANIFEST=' + JSON.stringify(json),
      [partial]: json,
    })) {
      fs.mkdirSync(path.dirname(path.join(distDir, file)), { recursive: true })
      fs.writeFileSync(path.join(distDir, file), content)
    }
    const compile = productionCompileHook({
      runtimeDistDir: distDir,
      staticExport: mode === 'export',
      localeSource: mode === 'cookie' ? 'cookie' : 'url',
      locales: ['en', 'nl'],
      defaultLocale: 'en',
      messages: FIXTURES,
    })
    await compile({ distDir })
    const hashes = JSON.parse(read(manifest + '.json'))
    assert.deepEqual(JSON.parse(read(partial)), hashes)
    assert.equal(read(manifest + '.js'), 'self.__SUBRESOURCE_INTEGRITY_MANIFEST=' + JSON.stringify(read(manifest + '.json')))
    assert.notEqual(read(runtime), loader)
    assert.equal(hashes[runtime], hash(read(runtime)))
    assert.ok(!Object.hasOwn(hashes, asset))
    if (mode !== 'cookie') {
      const renamed = Object.keys(hashes).find((key) => key.startsWith('static/chunks/515.'))
      assert.equal(hashes[renamed], hash(read(renamed)))
      return
    }
    const proxy = proxyWith({ staticDir: path.join(distDir, 'static') })
    const marked = asset.replace('.js', '~locale.js')
    for (const locale of ['en', 'nl']) {
      const named = marked.replace('~locale', '~' + locale)
      const bytes = await proxy(request('/_next/' + named)).arrayBuffer()
      assert.equal(hashes[named], hash(Buffer.from(bytes)))
      assert.ok(hashes[marked].split(' ').includes(hashes[named]))
    }
  })
}

const OUTSIDE = {
  'encoded slashes': '..%2f..%2fpackage.json',
  'uppercase encoded slashes': '..%2F..%2Fpackage.json',
  'encoded dots and slashes': '%2e%2e%2f%2e%2e%2f.env',
  'a dotted path below a real directory': 'chunks/..%2f..%2fBUILD_ID',
  'a sibling directory sharing the root name': '..%2fstatic-sibling%2ffile.js',
  'encoded backslashes': '..%5c..%5cpackage.json',
  'mixed backslashes and slashes': '..%5c..%2fpackage.json',
  'double-encoded slashes': '..%252f..%252fpackage.json',
  'double-encoded dots': '%252e%252e%252f%252e%252e%252fpackage.json',
  'a trailing null byte': '..%2f..%2fpackage.json%00',
  'a null byte before an allowed extension': '..%2f..%2fpackage.json%00.js',
  'a null byte inside the root': 'chunks/localized.js%00',
  'the root itself': 'chunks%2f..',
}

for (const [kind, suffix] of Object.entries(OUTSIDE)) {
  test(`an asset URL with ${kind} is left to Next, never read by the proxy`, () => {
    assert.equal(proxyWith()(request('/_next/static/' + suffix)), undefined)
  })
}

test('an undecodable asset URL answers 400', () => {
  for (const suffix of ['%', '%zz.js', '%c3%28']) {
    assert.equal(proxyWith()(request('/_next/static/' + suffix)).status, 400, suffix)
  }
})

const REDIRECTS = [
  ['always', '/%0d%0ax-injected:1', 307, '/en/%0d%0ax-injected:1'],
  ['always', '/%e4%b8%ad', 307, '/en/%e4%b8%ad'],
  ['always', '/about@team', 307, '/en/about@team'],
  ['always', '/%zz', 307, '/en/%zz'],
  ['as-needed', '/en/%0d%0ax-injected:1', 308, '/%0d%0ax-injected:1'],
  ['as-needed', '/en/%e4%b8%ad', 308, '/%e4%b8%ad'],
  ['as-needed', '/en/%5cexample.com', 308, '/%5cexample.com'],
  ['as-needed', '/en//example.com', 308, '/example.com'],
]

for (const [localePrefix, url, status, location] of REDIRECTS) {
  test(`${localePrefix}: ${url} redirects on the same origin to an encoded location`, () => {
    const response = proxyWith({ localePrefix })(request(url))
    assert.equal(response.status, status)
    assert.equal(response.headers.get('location'), 'http://localhost:3000' + location)
    assert.equal(response.headers.get('x-injected'), null)
  })
}

test('switching back to the default locale always reaches the proxy to reset the cookie', () => {
  const proxy = proxyWith({ localePrefix: 'as-needed' })
  const response = proxy(request('/en/news', { cookie: 'DIALECT_LOCALE=nl', 'sec-fetch-dest': 'document' }))
  assert.equal(response.status, 308)
  assert.equal(new URL(response.headers.get('location')).pathname, '/news')
  assert.equal(response.cookies.get('DIALECT_LOCALE').value, 'en')
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
})

test('a localized chunk follows the cookie and revalidates; a shared chunk is left to Next', async () => {
  const proxy = proxyWith()
  const first = proxy(request(LOCALIZED, { cookie: 'DIALECT_LOCALE=nl' }))
  assert.equal(await first.text(), 'const s = "Hallo wereld"')
  assert.equal(first.headers.get('cache-control'), 'private, no-cache')
  const etag = first.headers.get('etag')
  assert.equal(proxy(request(LOCALIZED, { cookie: 'DIALECT_LOCALE=nl', 'if-none-match': etag })).status, 304)
  assert.equal(proxy(request(LOCALIZED, { cookie: 'DIALECT_LOCALE=en', 'if-none-match': etag })).status, 200)
  assert.equal(proxy(request(SHARED, { cookie: 'DIALECT_LOCALE=nl' })), undefined)
})

test('detection.acceptLanguage in withDialect reaches the proxy, and its own option wins', () => {
  const landsOn = (proxy) => new URL(proxy(request('/', { 'accept-language': 'nl' })).headers.get('location')).pathname
  const configure = (detection) => withDialect({}, { locales: ['en', 'nl'], messages: FIXTURES, types: false, detection })
  configure({ acceptLanguage: false })
  assert.equal(landsOn(proxyWith()), '/en')
  assert.equal(landsOn(proxyWith({ acceptLanguage: true })), '/nl')
  configure({})
  assert.equal(landsOn(proxyWith()), '/nl')
  assert.equal(landsOn(proxyWith({ acceptLanguage: false })), '/en')
})

test('a chunk URL uses the proxy locales even when the cookie and environment disagree', async (t) => {
  const previous = process.env.DIALECT_LOCALES
  t.after(() => {
    if (previous === undefined) delete process.env.DIALECT_LOCALES
    else process.env.DIALECT_LOCALES = previous
  })
  process.env.DIALECT_LOCALES = 'en,xx'
  const ask = (url, headers) => proxyWith()(request(url, { cookie: 'DIALECT_LOCALE=en', ...headers }))
  const named = ask(NAMED)
  assert.equal(await named.text(), 'const s = "Hallo wereld"')
  assert.equal(named.headers.get('vary'), 'Accept-Encoding')
  assert.equal(ask(NAMED, { 'if-none-match': named.headers.get('etag') }).status, 304)
  assert.equal(await ask(NAMED.replace('~nl', '~locale')).text(), 'const s = "Hello world"')
  assert.equal(ask(NAMED.replace('~nl', '~xx')), undefined)
  assert.equal(ask(SHARED.replace('.js', '~nl.js')), undefined)
})

test('assets below a path assetPrefix are served like any other, never redirected to a locale', async () => {
  withDialect({ assetPrefix: '/cdn' }, { locales: ['en', 'nl'], messages: FIXTURES, types: false })
  try {
    const proxy = proxyWith()
    assert.equal(await proxy(request('/cdn' + NAMED)).text(), 'const s = "Hallo wereld"')
    assert.equal(proxy(request('/cdn' + SHARED)), undefined)
    assert.equal(proxy(request('/cdn/about')).status, 307)
  } finally {
    withDialect({}, { locales: ['en', 'nl'], messages: FIXTURES, types: false })
  }
})

const routing = { locales: ['en', 'nl', 'pt-BR'], defaultLocale: 'en' }
const origin = 'https://pages.example'
const urlProxy = createUrlLocaleProxy(routing)
const intlProxy = (options) => createMiddleware({ ...options, localeCookie: { name: 'DIALECT_LOCALE' } })
const target = (response) => response.headers.get('location') ?? response.headers.get('x-middleware-rewrite')

test('default locale links retain a page segment that would become a locale prefix', (t) => {
  const locales = Object.freeze(['en', 'nl', 'pt', 'pt-BR'])
  const proxy = createDialectProxy({ locales, localePrefix: 'as-needed' })
  const paths = process.env.DIALECT_PATH_LOCALES
  t.after(() => {
    if (paths === undefined) delete process.env.DIALECT_PATH_LOCALES
    else process.env.DIALECT_PATH_LOCALES = paths
  })
  process.env.DIALECT_PATH_LOCALES = locales.join(',')
  for (const segment of ['nl', 'en', 'pt', 'PT-br']) {
    const page = '/' + segment + '/café%2Ftea/?q=%26&q=+#top'
    const href = localeHref('/pt-BR' + page, 'en')
    assert.equal(href, '/en' + page)
    const req = new NextRequest(origin + '/store' + href, {
      nextConfig: { basePath: '/store', trailingSlash: true },
      headers: { cookie: 'DIALECT_LOCALE=nl' },
    })
    const response = proxy(req)
    assert.equal(response.status, 200)
    assert.equal(target(response), null)
    assert.equal(response.cookies.get('DIALECT_LOCALE').value, 'en')
  }
})

test('prefetching the explicit default stays on that page without changing the cookie', () => {
  const proxy = proxyWith({ localePrefix: 'as-needed' })
  for (const hint of [{ 'sec-fetch-dest': 'empty' }, { 'next-router-prefetch': '1' }, { purpose: 'prefetch' }, { 'sec-purpose': 'prefetch' }]) {
    const headers = { cookie: 'DIALECT_LOCALE=nl', rsc: '1', ...hint }
    const response = proxy(request('/en/news?_rsc=a&x=1', headers))
    assert.equal(response.headers.get('set-cookie'), null)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.equal(response.status, 200)
    assert.equal(target(response), null)
    const mixed = proxy(new NextRequest(origin + '/EN/news?_rsc=a&x=1', { headers }))
    assert.equal(target(mixed), new URL('/en/news?_rsc=a&x=1', origin).href)
    assert.equal(mixed.headers.get('set-cookie'), null)
    assert.equal(mixed.headers.get('cache-control'), 'private, no-store')
  }
})

for (const localePrefix of ['always', 'as-needed']) {
  const options = { ...routing, localePrefix }
  const proxy = createDialectProxy(options)
  const intl = intlProxy(options)

  for (const basePath of ['', '/store']) {
    for (const trailingSlash of [false, true]) {
      test(`${localePrefix} basePath="${basePath}" trailingSlash=${trailingSlash} preserves the address and composes with next-intl`, async (t) => {
        const previous = process.env._next_intl_trailing_slash
        process.env._next_intl_trailing_slash = String(trailingSlash)
        t.after(() => {
          if (previous === undefined) delete process.env._next_intl_trailing_slash
          else process.env._next_intl_trailing_slash = previous
        })
        const address = (path) => origin + basePath + path + (trailingSlash ? '/' : '') + '?q=%2B+x&q=%26'
        const root = new NextRequest(address(''), {
          nextConfig: { basePath, trailingSlash },
          headers: { cookie: 'DIALECT_LOCALE=nl', 'accept-language': 'en', 'x-forwarded-host': 'edge.example' },
        })
        assert.equal(target(proxy(root)), address('/nl'))
        assert.equal(target(intl(root)), address('/nl'))
        const page = '/english/caf%C3%A9%2Ftea'
        for (const locale of ['en', 'pt-BR']) {
          const req = new NextRequest(address(page), {
            nextConfig: { basePath, trailingSlash },
            headers: { 'accept-language': locale },
          })
          const rewrite = localePrefix === 'as-needed' && locale === 'en'
          const response = proxy(req)
          const upstream = intl(req)
          assert.equal(response.status, rewrite ? 200 : 307)
          assert.equal(response.status, upstream.status)
          assert.equal(target(response), address('/' + locale + page))
          assert.equal(target(response), target(upstream))
          assert.equal(response.headers.get('vary'), 'Cookie, Accept-Language')
          assert.equal(response.headers.get('cache-control'), 'private, no-cache')
          assert.equal(response.cookies.get('DIALECT_LOCALE').value, locale)
          const before = [...upstream.headers]
          assert.equal(await urlProxy(req, Promise.resolve(upstream)), upstream)
          assert.equal(upstream.headers.get('content-language'), rewrite ? locale : null)
          assert.deepEqual([...upstream.headers].filter(([key]) => key !== 'content-language'), before)
        }
      })
    }
  }

  test(`${localePrefix} detects language from valid preferences and cookies like next-intl`, () => {
    for (const [language, cookie, expected, intlExpected = expected] of [
      ['nl;q=0.1, en;q=0.8', '', 'en'],
      ['en;q=0.1, nl-BE;q=0.8', '', 'nl'],
      ['nl;q=0', '', 'en'],
      ['nl;q=0.5, en;q=0.5', '', 'nl'],
      ['nl;q=0, pt;q=0.5', '', 'pt-BR'],
      ['pt', '', 'pt-BR'],
      ['PT-br', '', 'pt-BR'],
      ['pt-PT', '', 'pt-BR'],
      ['nl;q=BAD', '', 'en'],
      ['nl;q=2', '', 'en', 'nl'],
      ['bad_tag, nl', '', 'nl', 'en'],
      ['*', '', 'en'],
      ['nl, *;q=0.1', '', 'nl', 'en'],
      ['en;q=0, *', '', 'nl', 'en'],
      ['nl', 'DIALECT_LOCALE=unknown', 'nl'],
      ['nl', 'DIALECT_LOCALE=en', 'en'],
      ['en', 'DIALECT_LOCALE=en; DIALECT_LOCALE=nl', 'nl'],
    ]) {
      const req = new NextRequest(origin + '/news', { headers: { 'accept-language': language, cookie } })
      const response = proxy(req)
      assert.equal(target(response), origin + '/' + expected + '/news', language)
      assert.equal(target(intl(req)), origin + '/' + intlExpected + '/news', language)
      assert.equal(urlProxy.localeOf(req), null)
    }
  })

  test(`${localePrefix} honors the first complete prefix on POST, HEAD and RSC requests`, () => {
    for (const [method, headers] of [['POST', {}], ['HEAD', {}], ['GET', { rsc: '1' }]]) {
      for (const prefix of ['EN', 'pt-br', 'nl']) {
        const locale = prefix === 'EN' ? 'en' : prefix === 'nl' ? 'nl' : 'pt-BR'
        const rest = '/news/caf%c3%a9%2Fx?a=%2F&b=+'
        const req = new NextRequest(origin + '/' + prefix + rest, {
          method, headers: { cookie: 'DIALECT_LOCALE=stale', ...headers },
        })
        const response = proxy(req)
        const strip = localePrefix === 'as-needed' && locale === 'en'
        assert.equal(response.status, strip ? 308 : prefix !== locale ? 307 : 200)
        assert.equal(target(response), strip ? origin + rest : prefix !== locale ? origin + '/' + locale + rest : null)
        assert.equal(response.cookies.get('DIALECT_LOCALE').value, locale)
        assert.equal(response.headers.get('vary'), null)
        assert.equal(response.headers.get('cache-control'), strip ? 'private, no-store' : null)
        assert.equal(urlProxy(req).headers.get('content-language'), locale)
        const upstream = intl(req)
        assert.equal(upstream.cookies.get('DIALECT_LOCALE').value, locale)
        assert.equal(upstream.status, strip || prefix !== locale ? 307 : 200)
      }
    }
  })

  test(`${localePrefix} prefetches do not change the current page language`, () => {
    for (const headers of [
      { 'sec-fetch-dest': 'empty' },
      { 'next-router-segment-prefetch': '/news', rsc: '1' },
      { purpose: 'prefetch' },
      { 'next-router-prefetch': '1' },
      { 'sec-purpose': 'prefetch' },
    ]) {
      const req = new NextRequest(origin + '/nl', { headers: { cookie: 'DIALECT_LOCALE=en', ...headers } })
      assert.equal(proxy(req).headers.get('set-cookie'), null)
      const negotiated = proxy(new NextRequest(origin + '/news', { headers }))
      assert.equal(negotiated.headers.get('set-cookie'), null)
      assert.equal(negotiated.headers.get('cache-control'), 'private, no-cache')
      assert.equal(negotiated.headers.get('vary'), 'Cookie, Accept-Language')
      assert.equal(intl(req).cookies.get('DIALECT_LOCALE').value, 'nl')
    }
  })

  test(`${localePrefix} preserves data requests and skips API and Next internals`, () => {
    const nextConfig = { basePath: '/store' }
    const req = new NextRequest(origin + '/store/_next/data/id/shop.json?a=1', { nextConfig })
    const response = proxy(req)
    assert.equal(target(response), origin + '/store/_next/data/id/en/shop.json?a=1')
    assert.equal(target(intl(req)), origin + '/store/en/shop?a=1')
    assert.equal(urlProxy(req, response).headers.get('content-language'), localePrefix === 'always' ? null : 'en')
    for (const path of ['/api', '/api/news', '/_next/webpack-hmr']) {
      const resource = new NextRequest(origin + '/store' + path, {
        nextConfig, method: path.startsWith('/api') ? 'POST' : 'GET',
      })
      assert.equal(proxy(resource), undefined)
      assert.equal(urlProxy.localeOf(resource), null)
      assert.ok(target(intl(resource)))
    }
  })

  test(`${localePrefix} localizes dotted paths that the app matcher sends through`, () => {
    for (const path of ['/docs/next.js', '/blog/node.js', '/apiary/v1.2', '/robots.txt', '/sitemap.xml', '/images/logo.svg']) {
      const req = new NextRequest(origin + path)
      assert.equal(target(proxy(req)), origin + '/en' + path)
      assert.equal(target(intl(req)), origin + '/en' + path)
    }
  })
}

test('URL rewrites take precedence under a base path and preserve the application response', async () => {
  const req = new NextRequest(origin + '/store/en', { nextConfig: { basePath: '/store' } })
  const response = NextResponse.rewrite(origin + '/store/pt-BR/cart', {
    headers: { vary: 'RSC', 'cache-control': 'private', 'x-app': 'yes' },
  })
  response.cookies.set('cart', 'abc')
  assert.equal(urlProxy.localeOf(req, response), 'pt-BR')
  assert.equal(urlProxy(req, response), response)
  assert.equal(response.headers.get('content-language'), 'pt-BR')
  assert.equal(response.headers.get('vary'), 'RSC')
  assert.equal(response.headers.get('cache-control'), 'private')
  assert.equal(response.headers.get('x-app'), 'yes')
  assert.equal(response.cookies.get('cart').value, 'abc')
  const custom = new Response('custom', { status: 403, headers: { 'content-language': 'nl' } })
  assert.equal(urlProxy(req, custom), custom)
  assert.equal(custom.headers.get('content-language'), 'nl')
  assert.equal(await custom.text(), 'custom')
})

test('disabling header detection varies negotiated responses only on the configured cookie', () => {
  const proxy = createDialectProxy({ ...routing, acceptLanguage: false, cookie: 'language' })
  for (const [cookie, locale] of [['', 'en'], ['language=pt-BR', 'pt-BR']]) {
    const req = new NextRequest(origin, { headers: { cookie, 'accept-language': 'nl' } })
    const response = proxy(req)
    assert.equal(target(response), origin + '/' + locale)
    assert.equal(response.headers.get('vary'), 'Cookie')
    assert.equal(response.cookies.get('language').value, locale)
  }
})

test('language negotiation uses likely scripts and regions like next-intl regardless of locale order', () => {
  for (const [language, other, expected] of [
    ['pt', 'pt-PT', 'pt-BR'],
    ['fr', 'fr-CA', 'fr-FR'],
    ['zh-HK', 'zh-CN', 'zh-TW'],
    ['zh-TW', 'zh', 'zh-Hant'],
    ['sr-Latn-RS', 'sr-Cyrl', 'sr-Latn'],
  ]) {
    for (const pair of [[other, expected], [expected, other]]) {
      const options = { locales: ['de', ...pair], defaultLocale: 'de', localePrefix: 'always' }
      const req = new NextRequest(origin + '/news', { headers: { 'accept-language': language } })
      const address = origin + '/' + expected + '/news'
      assert.equal(target(intlProxy(options)(req)), address, language)
      assert.equal(target(createDialectProxy(options)(req)), address, language)
    }
  }
})

test('URL proxy follows a next-intl never rewrite under the app base path', () => {
  const req = new NextRequest(origin + '/store/docs/next.js?x=1', {
    nextConfig: { basePath: '/store' },
    headers: { 'accept-language': 'nl' },
  })
  const upstream = intlProxy({ ...routing, localePrefix: 'never' })(req)
  assert.equal(target(upstream), origin + '/store/nl/docs/next.js?x=1')
  assert.equal(urlProxy(req, upstream), upstream)
  assert.equal(upstream.headers.get('content-language'), 'nl')
})

test('as-needed document switches reach the proxy again on Back', () => {
  const proxy = createDialectProxy({ ...routing, localePrefix: 'as-needed' })
  const visit = (locale, destination) => proxy(request('/nl/plain', {
    cookie: 'DIALECT_LOCALE=' + locale,
    'sec-fetch-dest': destination,
  }))
  const switched = visit('en', 'document')
  assert.equal(switched.headers.get('cache-control'), 'private, no-store')
  assert.equal(switched.cookies.get('DIALECT_LOCALE').value, 'nl')
  assert.equal(visit('nl', 'document').headers.get('cache-control'), null)
  assert.equal(visit('en', 'empty').headers.get('cache-control'), null)
})

test('a static prefixed page keeps its cache headers when the proxy remembers the locale', (t) => {
  const headers = { 'cache-control': 'public, s-maxage=3600', vary: 'RSC' }
  const page = NextResponse.next({ headers })
  t.mock.method(NextResponse, 'next', () => page)
  const response = createDialectProxy(routing)(new NextRequest(origin + '/nl/docs/next.js'))
  assert.equal(response, page)
  assert.equal(response.cookies.get('DIALECT_LOCALE').value, 'nl')
  assert.equal(response.headers.get('cache-control'), headers['cache-control'])
  assert.equal(response.headers.get('vary'), headers.vary)
})

test('negotiated redirects and rewrites append to existing Vary and require private caching', (t) => {
  for (const method of ['redirect', 'rewrite']) {
    const original = NextResponse[method]
    t.mock.method(NextResponse, method, (...args) => {
      const response = original(...args)
      response.headers.set('vary', 'RSC, Accept-Encoding')
      response.headers.set('cache-control', 'max-age=60')
      return response
    })
  }
  for (const localePrefix of ['always', 'as-needed']) {
    const response = createDialectProxy({ ...routing, localePrefix })(new NextRequest(origin + '/news'))
    assert.equal(response.headers.get('vary'), 'RSC, Accept-Encoding, Cookie, Accept-Language')
    assert.equal(response.headers.get('cache-control'), 'private, no-cache')
  }
})

test('the localized asset index includes regular files only', (t) => {
  const link = path.join(dir, '.next/static/chunks/linked.js')
  fs.symlinkSync(path.join(dir, 'package.json'), link)
  t.after(() => fs.unlinkSync(link))
  assert.equal(proxyWith()(request('/_next/static/chunks/linked.js')), undefined)
})

test('a shared cache keeps negotiated visits to the same URL separate', () => {
  for (const localePrefix of ['always', 'as-needed']) {
    const proxy = proxyWith({ localePrefix, acceptLanguage: true })
    const cache = new Map()
    const visit = (headers) => {
      const req = request('/about', headers)
      const response = cache.get(req.url) || proxy(req)
      if (!response.headers.get('cache-control')?.includes('private')) cache.set(req.url, response)
      return response.headers
    }
    const first = visit({ 'accept-language': 'en' })
    const second = visit({ 'accept-language': 'nl' })
    const third = visit({ cookie: 'DIALECT_LOCALE=en', 'accept-language': 'nl' })
    const destination = localePrefix === 'always' ? 'location' : 'x-middleware-rewrite'
    assert.equal(new URL(first.get(destination)).pathname, '/en/about')
    assert.equal(new URL(second.get('location')).pathname, '/nl/about')
    assert.equal(new URL(third.get(destination)).pathname, '/en/about')
    assert.equal(cache.size, 0)
  }
})

test('long asset names and validator lists preserve locale selection', () => {
  const proxy = proxyWith()
  const suffix = '~nl.j'.repeat(2048)
  assert.equal(proxy(request(LOCALIZED + suffix)), undefined)
  const cookie = 'DIALECT_LOCALE=nl'
  const etag = proxy(request(LOCALIZED, { cookie })).headers.get('etag')
  const validators = 'W/"other", '.repeat(512) + 'W/' + etag
  const response = proxy(request(LOCALIZED, { cookie, 'if-none-match': validators }))
  assert.equal(response.status, 304)
  assert.equal(response.headers.get('cache-control'), 'private, no-cache')
  assert.equal(response.headers.get('vary'), 'Accept-Encoding, Cookie')
  assert.equal(proxy(request(LOCALIZED, { 'if-none-match': validators })).status, 200)
})

test('only configured locales participate in negotiation', () => {
  const proxy = proxyWith()
  for (const name of ['__proto__', 'toString', 'constructor', 'x'.repeat(8192)]) {
    const headers = { cookie: 'DIALECT_LOCALE=' + name, 'accept-language': name + ',nl' }
    assert.equal(new URL(proxy(request('/about', headers)).headers.get('location')).pathname, '/nl/about')
  }
})

test('a cached asset name still requires a regular file on first render', (t) => {
  const file = path.join(dir, '.next/static/chunks/updated.js')
  fs.writeFileSync(file, TOKEN)
  t.after(() => fs.unlinkSync(file))
  const proxy = proxyWith()
  proxy(request(SHARED))
  fs.unlinkSync(file)
  fs.symlinkSync(path.join(dir, 'package.json'), file)
  assert.equal(proxy(request('/_next/static/chunks/updated.js')), undefined)
})

test('indexed directories stay under the static root', (t) => {
  const folder = path.join(dir, '.next/static/updated')
  fs.mkdirSync(folder)
  fs.writeFileSync(path.join(folder, 'file.js'), TOKEN)
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  const proxy = proxyWith()
  proxy(request(SHARED))
  fs.rmSync(folder, { recursive: true })
  fs.symlinkSync(path.join(dir, '.next/static-sibling'), folder, 'dir')
  assert.equal(proxy(request('/_next/static/updated/file.js')), undefined)
})
