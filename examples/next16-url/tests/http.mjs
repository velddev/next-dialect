import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import vm from 'node:vm'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'
import { chunkPathsIn, runtimePartsIn } from '../../shared/client-runtime.mjs'
import { startServer } from '../../shared/servers.mjs'
import { root } from './app-root.mjs'

const distDir = path.join(root, '.next')
const staticDir = path.join(distDir, 'static')
const NEXT_BIN = createRequire(import.meta.url).resolve('next/dist/bin/next')
const { chunkId, matchesSegment, segmentTableUrls } = await import('next-dialect/url-locale')
const { TOKEN_RE } = createRequire(import.meta.url)(
  '../../../packages/next-dialect/src/compiler/tokens.cjs'
)

const VARIANTS = {
  bare: {},
  cookieEn: { cookie: 'DIALECT_LOCALE=en; NEXT_LOCALE=en' },
  cookieNl: { cookie: 'DIALECT_LOCALE=nl; NEXT_LOCALE=nl' },
  acceptEn: { 'accept-language': 'en-US,en;q=0.9' },
  acceptNl: { 'accept-language': 'nl-NL,nl;q=0.9' },
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const withoutChunkIds = (url) => url.split('#')[0]

function get(urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: 'localhost', port: server.port, path: withoutChunkIds(urlPath), headers: { 'accept-encoding': 'identity', ...headers } },
      (res) => {
        const parts = []
        res.on('data', (d) => parts.push(d))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }))
      }
    )
    req.on('error', reject)
    req.setTimeout(60_000, () => req.destroy(new Error('timeout ' + urlPath)))
  })
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    e.isDirectory() ? walk(p, out) : out.push(p)
  }
  return out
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

assert.ok(fs.existsSync(path.join(distDir, 'dialect-url-locale.json')), 'run npm run build first')
const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'dialect-url-locale.json'), 'utf8'))

const server = await startServer({
  name: 'next16-url next start',
  args: (port) => [NEXT_BIN, 'start', '-p', String(port)],
  cwd: root,
  env: { NODE_ENV: 'production', TZ: 'Pacific/Kiritimati' },
  readyPath: '/en',
})

try {
  console.log('url-locale mode on Next 16 (proxy.js + next-intl)')

  const jsFiles = walk(staticDir).filter((f) => f.endsWith('.js'))
  const rel = (f) => path.relative(staticDir, f).split(path.sep).join('/')
  const neutral = jsFiles.filter((f) => fs.readFileSync(f, 'utf8').includes('self.__DIALECT__.g('))
  const served = (r) => manifest.servedAs[r] || r
  const withStrings = Object.keys(manifest.chunks).filter((r) => manifest.chunks[r].some((k) => k !== '@locale'))
  const chunkWith = (key) => Object.keys(manifest.chunks).find((r) => manifest.chunks[r].includes(key))
  const groupOf = (segment) => Object.keys(manifest.groups).find((entry) => matchesSegment(entry, segment))
  const homeTables = (locale) => segmentTableUrls(manifest, locale, '[locale]/page')
  const lazyRel = chunkWith('lazy.title')
  const lazyTable = (locale) => manifest.chunkTables[locale][lazyRel]
  const tableBody = (url) => fs.readFileSync(path.join(staticDir, withoutChunkIds(url).replace('/_next/static/', '')), 'utf8')

  await test('no build artifact under static/ still carries a sentinel token', () => {
    for (const f of jsFiles) {
      TOKEN_RE.lastIndex = 0
      assert.ok(!TOKEN_RE.test(fs.readFileSync(f, 'utf8')), f)
    }
  })
  await test('string-bearing chunks are locale-neutral: lookups, no message text', () => {
    assert.ok(neutral.length >= 2, 'expected the page chunk and the lazy chunk')
    assert.deepEqual(neutral.map(rel).sort(), withStrings.map(served).sort())
    const all = neutral.map((f) => fs.readFileSync(f, 'utf8')).join('\n')
    for (const text of ['Hello, {name}!', 'Hallo, {name}!', 'Lazy geladen', 'Lazily loaded']) {
      assert.ok(!all.includes(text), text)
    }
  })
  await test('every page loads the URL-table runtime, and rich-text and ICU code only for messages that need it', async () => {
    const runtimeOf = async (url) =>
      runtimePartsIn(chunkPathsIn((await get(url)).body.toString()).map((chunk) => fs.readFileSync(path.join(distDir, chunk), 'utf8')).join('\n'))
    assert.deepEqual(await runtimeOf('/en/plain'), ['urlTables'])
    assert.deepEqual(await runtimeOf('/en/shop'), ['icu', 'urlTables'])
    assert.deepEqual(await runtimeOf('/en'), ['icu', 'rich', 'urlTables'])
  })
  await test('a page loads one copy of the URL-table runtime, from the layout', async () => {
    for (const url of ['/en', '/en/plain', '/en/shop']) {
      const chunks = chunkPathsIn((await get(url)).body.toString())
      const copies = chunks.filter((chunk) => runtimePartsIn(fs.readFileSync(path.join(distDir, chunk), 'utf8')).includes('urlTables'))
      assert.equal(copies.length, 1, `${url}: ${copies}`)
    }
  })
  await test('tables are per segment and per chunk, never a whole-catalog table', () => {
    assert.ok(groupOf('[locale]/page') && groupOf('[locale]/shop/page'))
    assert.ok(!Object.values(manifest.groups).flat().includes(lazyRel), 'lazy chunk is not in a segment table')
    const [home] = homeTables('nl')
    const body = tableBody(home)
    assert.ok(body.includes('"Hallo, {name}!"'))
    assert.ok(body.includes('"Pending"'))
    assert.ok(!body.includes('Lazy geladen'))
    assert.ok(!body.includes('Winkeltoonbank'))
    assert.ok(tableBody(lazyTable('nl')).includes('Lazy geladen'))
    assert.ok(!tableBody(lazyTable('nl')).includes('Hallo'))
  })

  await test('every chunk with strings has a table of its own hash, and the page tables point at the late ones', () => {
    const inSegmentTable = new Set(Object.keys(manifest.groups).filter((entry) => /\/(page|layout|template)$/.test(entry)).flatMap((entry) => manifest.groups[entry]))
    for (const locale of ['en', 'nl']) {
      const late = Object.keys(manifest.chunkTables[locale])
      for (const r of withStrings) assert.ok(inSegmentTable.has(r) || late.includes(r), `${r} is only in the fallback folder`)
      assert.ok(late.includes(lazyRel) && late.includes(chunkWith('notFound.retry')))
      for (const r of [lazyRel, chunkWith('notFound.retry')]) {
        const [home] = homeTables(locale)
        assert.ok(home.split('#')[1].split('-').includes(chunkId(r)), `${home} does not announce ${r}`)
        assert.ok(tableBody(home).includes(JSON.stringify([chunkId(r), '../' + path.basename(manifest.chunkTables[locale][r], '.js')])), r)
      }
    }
  })
  await test('a table is named by the hash of its content, and the same strings always give the same name', () => {
    const urls = ['en', 'nl'].flatMap((locale) => [...Object.values(manifest.tables[locale]), ...Object.values(manifest.chunkTables[locale])])
    const bodies = new Map(urls.map((url) => [withoutChunkIds(url), tableBody(url)]))
    assert.equal(new Set(bodies.values()).size, bodies.size)
    for (const url of bodies.keys()) assert.match(url, /\/dialect\/(en|nl)\.[0-9a-f]{12}\.js$/)
  })

  await test('rewritten chunks moved to versioned names; nothing references the tokenized names', () => {
    const renamed = Object.entries(manifest.servedAs)
    assert.ok(renamed.length >= 2)
    for (const [from, to] of renamed) {
      assert.notEqual(from, to)
      assert.ok(!fs.existsSync(path.join(staticDir, from)), from)
      assert.ok(fs.existsSync(path.join(staticDir, to)), to)
    }
  })

  const shipped = walk(distDir).filter(
    (f) => !f.startsWith(path.join(distDir, 'cache') + path.sep) &&
      f !== path.join(distDir, 'diagnostics', 'route-bundle-stats.json') &&
      f !== path.join(distDir, 'dialect-url-locale.json')
  )
  await test('no shipped file, prerendered ones included, names a tokenized chunk', () => {
    const tokenized = Object.keys(manifest.servedAs).flatMap((r) => [r, encodeURI(r)])
    for (const f of shipped) {
      const content = fs.readFileSync(f, 'utf8')
      for (const from of tokenized) assert.ok(!content.includes(from), `${f} names ${from}`)
    }
  })
  await test('server and client components prerender localized dates, numbers and links', () => {
    for (const [locale, month, number] of [['en', 'January', '1,234.5'], ['nl', 'januari', '1.234,5']]) {
      const html = fs.readFileSync(path.join(distDir, 'server/app', locale, 'locale.html'), 'utf8')
      const href = `/${locale}/plain?from=locale#top`
      assert.ok(html.includes(`<main lang="${locale}" data-href="${href}"><h1>${month}</h1>`))
      assert.ok(html.includes(` href="${href}"`))
      assert.ok(html.includes(`>${number}</a>`))
    }
  })

  await test('prerendered HTML and RSC payloads name existing files, and their own locale table', () => {
    const prerendered = shipped.filter((f) => /server[\\/]app[\\/].*\.(html|rsc)$/.test(f))
    for (const locale of ['en', 'nl']) {
      for (const ext of ['.html', '.rsc']) {
        const f = path.join(distDir, 'server', 'app', locale + ext)
        assert.ok(prerendered.includes(f), f)
        const content = fs.readFileSync(f, 'utf8')
        for (const url of homeTables(locale)) assert.ok(content.includes(url), `${f} lacks ${url}`)
      }
    }
    for (const f of prerendered) {
      for (const [, asset] of fs.readFileSync(f, 'utf8').matchAll(/\/_next\/static\/([^"'\\?\s]+\.(?:js|css))/g)) {
        assert.ok(fs.existsSync(path.join(staticDir, decodeURI(asset))), `${f} names missing ${asset}`)
      }
    }
  })

  await test('pages rendering the same client component each name their own existing page chunk', async () => {
    const pageChunks = ['shop', 'stand'].map((dir) =>
      Object.keys(manifest.servedAs).find((r) => r.startsWith(`chunks/app/[locale]/${dir}/page-`))
    )
    const webpack = jsFiles.some((f) => /^chunks\/webpack-/.test(rel(f)))
    if (webpack) {
      const [shopHash, standHash] = pageChunks.map((r) => r.match(/page-([0-9a-f]+)\.js$/)[1])
      assert.equal(shopHash, standHash, 'the two pages no longer cover a shared content hash')
    }
    for (const [i, dir] of ['shop', 'stand'].entries()) {
      const html = (await get('/nl/' + dir)).body.toString()
      if (webpack) assert.ok(html.includes(encodeURI(served(pageChunks[i]))), served(pageChunks[i]))
      const named = new Set([...html.matchAll(/\/?(static\/chunks\/[^"'\\?\s]+\.js)/g)].map((m) => m[1]))
      assert.ok(named.size > 0)
      for (const url of named) assert.equal((await get('/_next/' + url)).status, 200, url)
    }
  })
  await test('every chunk with lookups is valid JavaScript and names only the keys t.dynamic compares', () => {
    const keys = new Set(Object.values(manifest.chunks).flat().filter((key) => key !== '@locale' && !key.startsWith('errors.')))
    assert.ok(withStrings.some((r) => ['shop.title', 'shop.soldOut', 'nav.shop'].every((key) => manifest.chunks[r].includes(key))), 'the literals page compiled its messages')
    for (const f of neutral) {
      const code = fs.readFileSync(f, 'utf8')
      assert.doesNotThrow(() => new vm.Script(code, { filename: f }))
      assert.doesNotMatch(code, /[\w$]self\.__DIALECT__/, f)
      for (const key of keys) assert.ok(!code.includes(key), `${f} names ${key}`)
    }
  })
  await test('t.dynamic outside its prefix renders the key in server and client components alike', async () => {
    for (const locale of ['en', 'nl']) {
      const html = (await get(`/${locale}/literals`)).body.toString()
      for (const side of ['server', 'client']) {
        assert.ok(html.includes(`<p data-testid="outside-prefix-${side}">template.section</p>`), `${locale} ${side}`)
      }
    }
  })
  await test('messages joined to other text render in the server HTML of each locale', async () => {
    for (const [locale, title, link] of [['en', 'Shop', 'Visit the shop'], ['nl', 'Winkel', 'Naar de winkel']]) {
      const html = (await get(`/${locale}/literals`)).body.toString()
      assert.ok(html.includes(`title="${title} (1)"`))
      assert.match(html, new RegExp(`<a href="/${locale}/shop"[^>]*>${link}</a>`))
    }
  })

  await test('the server sends every rewritten chunk and table exactly as the build wrote it', async () => {
    const tables = walk(path.join(staticDir, 'dialect')).map(rel)
    assert.ok(tables.length > 0)
    for (const file of [...Object.values(manifest.servedAs), ...tables]) {
      const url = '/_next/static/' + encodeURI(file)
      const onDisk = fs.readFileSync(path.join(staticDir, file))
      const plain = await get(url)
      assert.equal(plain.status, 200, url)
      assert.ok(plain.body.equals(onDisk), url)
      const compressed = await get(url, { 'accept-encoding': 'gzip' })
      if (compressed.headers['content-encoding'] === 'gzip') {
        const expected = zlib.gzipSync(onDisk, { level: 9 }).length
        assert.ok(Math.abs(compressed.body.length - expected) <= Math.max(64, expected * 0.1), `${url} gzip ${compressed.body.length} vs ${expected}`)
      }
    }
  })

  const nlHtml = (await get('/nl')).body.toString()
  const enHtml = (await get('/en')).body.toString()
  const scripts = (html) => [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1])
  const chunkUrls = (html) => scripts(html).filter((u) => u.startsWith('/_next/static/chunks/'))
  const tableUrls = (html) => scripts(html).filter((u) => u.startsWith('/_next/static/dialect/'))

  await test('each locale page names only its own segment table; chunk URLs are shared by every locale', () => {
    assert.deepEqual(tableUrls(nlHtml), homeTables('nl'))
    assert.deepEqual(tableUrls(enHtml), homeTables('en'))
    assert.ok(!nlHtml.includes(lazyTable('nl')))
    assert.deepEqual(chunkUrls(nlHtml), chunkUrls(enHtml))
    assert.ok(nlHtml.includes('Lever elke taal als zijn eigen bundel'))
    assert.ok(nlHtml.includes('Hallo, Ada!'))
    for (const from of Object.keys(manifest.servedAs)) assert.ok(!nlHtml.includes(from), from)
  })

  const lazyChunk = '/_next/static/' + served(lazyRel)
  const pageChunk = '/_next/static/' + served(chunkWith('home.greeting'))
  const cacheable = [
    ['/nl', {}],
    ['/en', {}],
    ['/nl/shop', {}],
    ...homeTables('nl').map((u) => [u, {}]),
    ...homeTables('en').map((u) => [u, {}]),
    [lazyTable('nl'), {}],
    [lazyChunk, {}],
    ...chunkUrls(nlHtml).map((u) => [decodeURI(u), {}]),
  ]

  const { config } = JSON.parse(fs.readFileSync(path.join(distDir, 'required-server-files.json'), 'utf8'))
  await test('RSC cache busting follows the Next server configuration without a cookie', async () => {
    const rsc = await get('/nl', { rsc: '1' })
    assert.equal(rsc.headers['set-cookie'], undefined)
    if (config.experimental.validateRSCRequestHeaders === false) {
      assert.equal(rsc.status, 200)
      cacheable.push(['/nl', { rsc: '1' }])
    } else {
      assert.equal(rsc.status, 307)
      assert.match(rsc.headers.location, /^\/nl\?_rsc/)
      cacheable.push([rsc.headers.location, { rsc: '1' }])
    }
  })

  for (const [url, extra] of cacheable) {
    await test(`${url}${extra.rsc ? ' (RSC)' : ''}: same bytes for any cookie / Accept-Language, no Vary: Cookie`, async () => {
      const responses = []
      for (const headers of Object.values(VARIANTS)) responses.push(await get(url, { ...extra, ...headers }))
      for (const r of responses) {
        assert.equal(r.status, 200)
        if (extra.rsc) assert.match(r.headers['content-type'], /^text\/x-component\b/)
        assert.ok(!/cookie/i.test(r.headers.vary || ''), `vary: ${r.headers.vary}`)
        assert.equal(r.headers['set-cookie'], undefined)
        assert.ok(r.body.equals(responses[0].body), 'body differs between header variants')
      }
    })
  }

  await test('a force-dynamic page also keys on the URL alone: no cookie, no Vary: Cookie', async () => {
    for (const headers of Object.values(VARIANTS)) {
      const r = await get('/nl/dynamic', headers)
      assert.equal(r.status, 200)
      assert.ok(!/cookie/i.test(r.headers.vary || ''))
      assert.equal(r.headers['set-cookie'], undefined)
      assert.ok(r.body.toString().includes(segmentTableUrls(manifest, 'nl', '[locale]/dynamic/page')[0]))
      assert.ok(r.body.toString().includes('Per verzoek gerenderd'))
    }
  })

  await test('messages follow ICU quoting, and dates use the configured time zone, not the one of the server', async () => {
    for (const [locale, quoted, opens] of [
      ['en', 'It&#x27;s Ada&#x27;s {turn}', /Opens January 1, 2026 at 1:00\sAM/g],
      ['nl', 'Nu is &#x27;t Ada&#x27;s {beurt}', /Opent op 1 januari 2026 om 01:00/g],
    ]) {
      const prerendered = (await get(`/${locale}`)).body.toString()
      const perRequest = (await get(`/${locale}/dynamic`)).body.toString()
      assert.ok(prerendered.includes(quoted) && perRequest.includes(quoted), quoted)
      assert.ok(prerendered.match(opens), `${locale} prerendered`)
      assert.ok(perRequest.match(opens)?.length >= 2, `${locale} per request`)
    }
  })

  for (const url of ['/nl', homeTables('nl')[0], pageChunk]) {
    await test(`${url}: Next compresses it, and the decompressed bytes are the identity bytes`, async () => {
      const gz = await get(url, { 'accept-encoding': 'gzip' })
      const plain = await get(url)
      assert.equal(gz.headers['content-encoding'], 'gzip')
      assert.ok(gz.body.length < plain.body.length)
      assert.ok(zlib.gunzipSync(gz.body).equals(plain.body))
    })
  }

  await test('static chunks and tables are immutable', async () => {
    for (const url of [homeTables('nl')[0], lazyTable('nl'), lazyChunk]) {
      assert.match((await get(url)).headers['cache-control'], /immutable/)
    }
  })

  await test('templates render their own server text in the locale of the URL', async () => {
    for (const [locale, section, streamed] of [
      ['en', 'You are browsing in English', 'Loaded while you wait'],
      ['nl', 'Je bekijkt de site in het Nederlands', 'Geladen terwijl je wacht'],
    ]) {
      for (const page of ['', '/dynamic', '/browse', '/streamed']) {
        const { status, body } = await get(`/${locale}${page}`)
        assert.equal(status, 200)
        assert.ok(body.toString().includes(`<p data-testid="template">${section}</p>`), `${locale}${page}`)
        if (page === '/streamed') assert.ok(body.toString().includes(`<p data-testid="streamed-template">${streamed}</p>`))
      }
    }
  })

  const NOT_FOUND_TITLES = { en: 'Page not found', nl: 'Pagina niet gevonden' }
  const NOT_FOUND_BODIES = { en: 'There is nothing at this address.', nl: 'Op dit adres staat niets.' }
  const notFoundPaths = [
    ['/none.png', 'en', 'an unknown segment that skips the proxy'],
    ['/pictures/none.png', 'en', 'a deeper unknown segment under a catch-all'],
    ['/none.png/streamed', 'en', 'an unknown segment above a loading boundary'],
    ...['en', 'nl'].flatMap((locale) => [
      [`/${locale}/nope`, locale, 'an unmatched path'],
      [`/${locale}/gone`, locale, 'notFound() from a page'],
      [`/${locale}/gone/metadata`, locale, 'notFound() from generateMetadata'],
    ]),
  ]
  for (const [url, locale, reason] of notFoundPaths) {
    await test(`${url}: ${reason} keeps the ${locale} title, noindex and manifest`, async () => {
      for (const userAgent of ['Mozilla/5.0 Chrome/140', 'Googlebot']) {
        const { status, body } = await get(url, { 'user-agent': userAgent })
        const html = body.toString()
        const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
        if (!url.endsWith('/metadata')) {
          assert.equal(status, 404)
          assert.ok(html.includes(NOT_FOUND_BODIES[locale]))
        }
        assert.deepEqual(markup.match(/<title>[^<]*<\/title>/g), [`<title>${NOT_FOUND_TITLES[locale]} | next-dialect</title>`])
        assert.match(markup, /<meta name="robots" content="noindex"/)
        assert.match(markup, /<link rel="manifest" href="\/site\.webmanifest"/)
      }
    })
  }

  await test('composition: next-intl still runs and owns redirects; dialect adds no cookie', async () => {
    const page = await get('/nl')
    assert.equal(page.headers['content-language'], 'nl')
    const rootRes = await get('/', { 'accept-language': 'nl-NL,nl;q=0.9' })
    assert.equal(rootRes.status, 307)
    assert.match(rootRes.headers.location, /\/nl$/)
    assert.equal(rootRes.headers['set-cookie'], undefined)
    const unknown = await get('/xx')
    assert.equal(unknown.headers['content-language'], undefined)
  })
} finally {
  await server.stop()
}

const failed = results.filter(([, e]) => e)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
