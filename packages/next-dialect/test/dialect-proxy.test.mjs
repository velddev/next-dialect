import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { register } from 'node:module'
import { fileURLToPath } from 'node:url'
import { withDialect } from '../src/config.mjs'
import { productionCompileHook } from '../src/production-compile.mjs'
import { scratchParent } from './scratch.mjs'

register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(s, c, n) { return n(s === 'next/server' ? 'next/server.js' : s, c) }`
    )
)

const { NextRequest } = await import('next/server')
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
  const response = proxy(request('/en/news', { cookie: 'DIALECT_LOCALE=nl' }))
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

test('a chunk URL that names a locale is served in it whatever the cookie says; an unknown name is left to Next', async () => {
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
