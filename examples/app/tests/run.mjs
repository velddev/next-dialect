// Permutation test suite for next-static-intl. Requires both builds to
// exist (npm run build && npm run build:ssr); `npm test` does that.
// Covers: per-locale strings, per-bundle isolation (incl. lazy chunks),
// compile-time fallback, no-catalog guarantee, token leaks, SSR per-request
// rendering, ISR revalidation, and locale redirects (Accept-Language +
// sticky cookie) under `next start`.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { chunkPathsIn, runtimePartsIn } from '../../shared/client-runtime.mjs'
import { startServer } from '../../shared/servers.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require_ = createRequire(path.join(root, 'package.json'))
const NEXT_BIN = require_.resolve('next/dist/bin/next')
const COMPILER = path.join(root, '..', '..', 'packages', 'next-dialect', 'src', 'compiler')
const TOKEN_LEAK = /|\\u0001|\\x01/

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function get(url, opts = {}) {
  const res = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(60_000),
    ...opts,
  })
  return { status: res.status, headers: res.headers, body: await res.text() }
}

function getRawPath(base, rawPath) {
  const { hostname, port } = new URL(base)
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname, port, path: rawPath, agent: false }, (res) => {
      const parts = []
      res.on('data', (d) => parts.push(d))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.setTimeout(20_000, () => req.destroy(new Error('timeout ' + rawPath)))
  })
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    e.isDirectory() ? walk(p, out) : out.push(p)
  }
  return out
}

const read = (file) => fs.readFileSync(file, 'utf8')
const scriptsIn = (dir) => walk(path.join(root, dir)).filter((file) => file.endsWith('.js'))

function onlyScript(files, needle) {
  const hits = files.filter((file) => read(file).includes(needle))
  assert.equal(hits.length, 1, `${hits.length} scripts contain "${needle}"`)
  return hits[0]
}

const TABLES = path.join('out', '_next', 'static', 'dialect')
const HASHED_TABLE = /^([a-z]+)\.[0-9a-f]{12}\.js$/
const FALLBACK_COPY = /^([a-z]+)\.[0-9a-f]{12}\/([0-9a-f]{10})\.js$/
const tableFiles = (locale, shape) => scriptsIn(TABLES).filter((file) =>
  path.relative(path.join(root, TABLES), file).split(path.sep).join('/').match(shape)?.[1] === locale)
const chunksIn = (table) => [...read(table).matchAll(/\["([0-9a-f]{10})",\[/g)].map(([, id]) => id).sort()
const tableWith = (locale, needle) => onlyScript(tableFiles(locale, HASHED_TABLE), needle)
const sameChunks = (locale, table) => tableFiles(locale, HASHED_TABLE).find((file) => chunksIn(file).join() === chunksIn(table).join())

const rootMainFiles = JSON.parse(
  fs.readFileSync(path.join(root, '.next', 'build-manifest.json'), 'utf8')
).rootMainFiles.map((f) => '/_next/' + f)
const isFrameworkChunk = (url) => rootMainFiles.some((f) => url.endsWith(f))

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

// ---- start servers -------------------------------------------------------
const ssrStart = { args: () => [NEXT_BIN, 'start', '-p', '0'], cwd: root }
const servers = await Promise.all([
  startServer({ name: 'static', args: () => ['../shared/static-server.mjs', 'out'], cwd: root, readyPath: '/en' }),
  startServer({ ...ssrStart, name: 'ssr', env: { NODE_ENV: 'production', DIALECT_SSR: '1', TZ: 'Pacific/Kiritimati' }, readyPath: '/en' }),
  startServer({
    ...ssrStart,
    name: 'ssr as-needed',
    env: { NODE_ENV: 'production', DIALECT_SSR: '1', DIALECT_PREFIX_OVERRIDE: 'as-needed' },
    readyPath: '/nl',
  }),
])
const [STATIC, SSR, SSR_AN] = servers.map((s) => s.url)
const ssrLog = () => servers[1].log

const redirectPath = (base, res) => new URL(res.headers.get('location'), base).pathname

// ---- artifact-level: per-chunk tables ------------------------------------
console.log('\nartifacts (static out/)')

await test('each locale has its own table for the strings of a page chunk', () => {
  const en = tableWith('en', 'Cycle status')
  const nl = tableWith('nl', 'Wissel status')
  assert.ok(chunksIn(en).length > 0, 'the page table holds no chunk')
  assert.deepEqual(chunksIn(en), chunksIn(nl), 'the locales localize different chunks')
  assert.ok(!read(en).includes('Wissel status') && !read(nl).includes('Cycle status'), 'locales bled across tables')
})

await test('every chunk of a hashed table has a fallback copy with the same strings', () => {
  for (const locale of ['en', 'nl']) {
    const tables = tableFiles(locale, HASHED_TABLE)
    const copies = tableFiles(locale, FALLBACK_COPY)
    assert.ok(tables.length > 0, `no hashed table for ${locale}`)
    assert.deepEqual(copies.map((file) => path.basename(file, '.js')).sort(), [...new Set(tables.flatMap(chunksIn))].sort())
    for (const copy of copies) {
      const strings = read(copy).match(/\["[0-9a-f]{10}",\[.*\]\]/s)[0].slice(0, -1)
      assert.ok(tables.some((table) => read(table).includes(strings)), `${copy} differs from the hashed tables`)
    }
  }
})

await test('the build generated message declarations from the default-locale catalog', () => {
  const typegen = require_(path.join(COMPILER, 'types.cjs'))
  const { loadResolved } = require_(path.join(COMPILER, 'catalog.cjs'))
  const { messages, messagesPattern } = dialectSettings(false)
  const generated = read(path.join(root, typegen.DEFAULT_OUTPUT))
  assert.equal(generated, typegen.renderDeclarations(loadResolved(messages, 'en', 'en', messagesPattern)))
  assert.ok(generated.includes('"cart.items": { params: { "count": number }; tags: never };'))
  assert.ok(generated.includes('"legal.terms": { params: { "name": string | number }; tags: "link" | "em" };'))
})

await test('compile-time fallback: the nl table carries the default-locale string', () => {
  assert.ok(read(tableWith('nl', 'Wissel status')).includes('Pending'), 'missing baked-in en fallback for status.pending')
})

await test('lazy chunk isolation: lazy strings only in the table of the lazy chunk', () => {
  const lazy = tableWith('en', 'Lazily loaded')
  assert.notEqual(lazy, tableWith('en', 'Cycle status'), 'lazy strings landed in the page table')
  assert.ok(read(sameChunks('nl', lazy)).includes('Lazy geladen'), 'nl lazy table not localized')
})

await test('complex ICU messages are stored as ASTs in the table of the using chunk', () => {
  const en = tableWith('en', 'Nobody is coming')
  assert.ok(read(en).includes('st place'), 'ordinal branches missing')
  assert.ok(read(en).includes('guests'), 'offset plural branches missing')
  const nl = read(sameChunks('nl', en))
  assert.ok(nl.includes('Er komt niemand'), 'nl offset plural missing')
  assert.ok(nl.includes('don'), 'hostile-chars fallback string missing from the nl table')
})

await test('t.dynamic inlines only its bounded namespace, not the catalog', () => {
  const src = read(tableWith('en', 'The request timed out.'))
  // errors.* is present (the declared bound) ...
  assert.ok(src.includes('You do not have access to that.'), 'bounded namespace missing')
  // ... while unrelated namespaces are not dragged in by t.dynamic.
  assert.ok(!src.includes('Revalidated every 5 seconds'), 't.dynamic pulled in unrelated keys')
})

await test('rich messages are stored as ASTs with their tag nodes', () => {
  const en = tableWith('en', 'privacy notice')
  assert.match(read(en), /\\?"type\\?":8/, 'no tag node in the rich AST')
  assert.ok(read(sameChunks('nl', en)).includes('privacyverklaring'), 'nl rich message missing')
})

const COMPILED_TOKEN = /(?:\\u0001|\\x01|\u0001)[@A-Za-z0-9_.$-]+(?:\\u0001|\\x01|\u0001)/

await test('bundler split: browser chunks carry tokens, server chunks carry text', () => {
  const client = scriptsIn('.next/static/chunks')
  const tokenized = client.filter((f) => COMPILED_TOKEN.test(read(f)))
  assert.ok(tokenized.length > 0, 'no browser chunk carries a compile-time token')
  if (client.some((file) => path.basename(file).startsWith('webpack-'))) {
    const lazy = tokenized.find((file) => read(file).includes('lazy.title'))
    assert.ok(lazy, 'no webpack chunk carries the lazy title')
    assert.match(path.basename(lazy), /^vendors~common[.-][0-9a-f]{16}~locale\.js$/)
  }
  for (const f of client) {
    assert.ok(!read(f).includes('Cycle status'), `message text in browser chunk ${f}`)
  }
  for (const f of scriptsIn('.next/server')) {
    assert.ok(!COMPILED_TOKEN.test(read(f)), `token in server output ${f}`)
  }
})

await test('no global catalog: server-only strings absent from all client JS', () => {
  for (const f of scriptsIn('out/_next')) {
    const src = read(f)
    assert.ok(!src.includes('compiled to constants') && !src.includes('naar constanten'),
      `server-only string leaked into ${f}`)
  }
})

await test('no token leaks anywhere in out', () => {
  for (const f of walk(path.join(root, 'out'))) {
    if (!/\.(js|html|txt|css)$/.test(f)) continue
    assert.ok(!TOKEN_LEAK.test(read(f)), `token survived in ${f}`)
  }
})

const LOCALE_IN_URL = /~(?:en|nl)(?=\.js)/
const forAnyLocale = (chunk) => chunk.replace(LOCALE_IN_URL, '~locale')

const runtimeOfPage = (html, assetsDir) =>
  runtimePartsIn(chunkPathsIn(read(path.join(root, html))).map((chunk) => read(path.join(root, assetsDir, forAnyLocale(chunk)))).join('\n'))

await test('server and client components prerender localized dates, numbers and links', () => {
  for (const [locale, month, number] of [['en', 'January', '1,234.5'], ['nl', 'januari', '1.234,5']]) {
    const html = read(path.join(root, '.next/server/app', locale, 'locale.html'))
    const href = `/${locale}/plain?from=locale#top`
    assert.ok(html.includes(`<main lang="${locale}" data-href="${href}"><h1>${month}</h1>`))
    assert.ok(html.includes(` href="${href}"`))
    assert.ok(html.includes(`>${number}</a>`))
  }
})

await test('a page loads rich-text and ICU code only when one of its messages needs it', () => {
  assert.deepEqual(runtimeOfPage('.next/server/app/en/plain.html', '.next'), [])
  assert.deepEqual(runtimeOfPage('.next/server/app/en.html', '.next'), ['icu', 'rich'])
  assert.deepEqual(runtimeOfPage('out/en/plain.html', 'out/_next'), ['urlTables'])
  assert.deepEqual(runtimeOfPage('out/en.html', 'out/_next'), ['icu', 'rich', 'urlTables'])
})

await test('cookie-mode builds ship no URL-table runtime in any client file', () => {
  const clientRuntime = (dir) => runtimePartsIn(scriptsIn(dir).map(read).join('\n'))
  assert.ok(clientRuntime('out/_next').includes('urlTables'))
  for (const dir of ['.next/static', '.next-standalone/static']) assert.ok(!clientRuntime(dir).includes('urlTables'), dir)
})

// ---- static server -------------------------------------------------------
console.log('\nstatic server (plain files from out/)')

await test('pages render locale strings', async () => {
  const en = await get(STATIC + '/en')
  const nl = await get(STATIC + '/nl')
  assert.match(nl.body, /data-testid="greeting">Hallo, Ada!<\/p>/)
  assert.ok(en.body.includes('Ship every locale'))
  assert.ok(nl.body.includes('Lever elke taal'))
  assert.ok(!TOKEN_LEAK.test(en.body) && !TOKEN_LEAK.test(nl.body))
})

// ---- localePrefix: 'as-needed' -------------------------------------------
console.log("\nlocalePrefix 'as-needed' (ssr)")

await test('as-needed: default locale serves at canonical un-prefixed URLs', async () => {
  const home = await get(SSR_AN + '/')
  assert.equal(home.status, 200)
  assert.ok(home.body.includes('Ship every locale'))
  const dynamic = await get(SSR_AN + '/dynamic')
  assert.equal(dynamic.status, 200)
  assert.ok(dynamic.body.includes('Rendered per request'))
})

await test('as-needed: prefixed default-locale URLs canonicalize away', async () => {
  for (const [prefixed, canonical] of [['/en', '/'], ['/en/dynamic', '/dynamic']]) {
    const res = await get(SSR_AN + prefixed)
    assert.equal(res.status, 308)
    assert.equal(redirectPath(SSR_AN, res), canonical)
  }
})

await test('as-needed: non-default locales stay prefixed; negotiation still redirects', async () => {
  const nl = await get(SSR_AN + '/nl')
  assert.equal(nl.status, 200)
  assert.ok(nl.body.includes('Lever elke taal'))
  const negotiated = await get(SSR_AN + '/', { headers: { 'accept-language': 'nl' } })
  assert.equal(redirectPath(SSR_AN, negotiated), '/nl')
})

// ---- SSR server ----------------------------------------------------------
console.log('\nssr server (next start)')

await test('force-dynamic page renders per request', async () => {
  const a = await get(SSR + '/nl/dynamic')
  await sleep(1100)
  const b = await get(SSR + '/nl/dynamic')
  const stamp = (r) => /gerenderd om ([0-9T:.Z-]+)/.exec(r.body)?.[1]
  assert.ok(stamp(a), 'no dutch render timestamp found')
  assert.notEqual(stamp(a), stamp(b), 'timestamps identical — page is not dynamic')
  assert.ok(!TOKEN_LEAK.test(a.body))
})

const CHUNK_URL = /\/_next\/static\/chunks\/[^"\\]+\.js/g
const chunkUrls = (html) => [...new Set(html.match(CHUNK_URL))].sort()
const chunkFor = (url, locale) => get(SSR + url, { headers: { cookie: `DIALECT_LOCALE=${locale}` } })

async function localizedChunk() {
  const { body } = await get(SSR + '/nl')
  for (const url of chunkUrls(body)) if ((await chunkFor(url, 'nl')).body.includes('Wissel status')) return url
  assert.fail('no chunk of /nl carries its strings')
}

await test('locales share every chunk URL except those of chunks with messages, which name the locale of the page', async () => {
  const [en, nl] = await Promise.all(['/en', '/nl'].map(async (page) => chunkUrls((await get(SSR + page)).body)))
  assert.deepEqual(nl.map(forAnyLocale), en.map(forAnyLocale))
  const ownTo = (urls, others) => urls.filter((url) => !others.includes(url))
  assert.ok(ownTo(nl, en).length > 0)
  assert.ok(ownTo(nl, en).every((url) => url.includes('~nl.js')), ownTo(nl, en).join())
  assert.ok(ownTo(en, nl).every((url) => url.includes('~en.js')), ownTo(en, nl).join())
  assert.ok(nl.some(isFrameworkChunk), 'framework chunks lost their shared URL')
})

await test('proxy: a localized chunk URL without a locale resolves via cookie and revalidates per locale', async () => {
  const url = forAnyLocale(await localizedChunk())
  const nl = await chunkFor(url, 'nl')
  const en = await chunkFor(url, 'en')
  assert.equal(nl.status, 200)
  assert.ok(en.body.includes('Cycle status'), 'en chunk not localized')
  assert.ok(!nl.body.includes('Cycle status') && !en.body.includes('Wissel status'), 'locales bled across proxy responses')
  assert.match(nl.headers.get('vary') || '', /Cookie/)
  assert.equal(nl.headers.get('cache-control'), 'private, no-cache')
  const etag = nl.headers.get('etag')
  assert.match(etag || '', /^"nl-/)
  const revalidated = await get(SSR + url, { headers: { cookie: 'DIALECT_LOCALE=nl', 'if-none-match': etag } })
  assert.equal(revalidated.status, 304)
  const switched = await get(SSR + url, { headers: { cookie: 'DIALECT_LOCALE=en', 'if-none-match': etag } })
  assert.equal(switched.status, 200)
  assert.ok(switched.body.includes('Cycle status'))
})

await test('proxy: a shared chunk is passed through to Next, the same for every locale', async () => {
  const { body } = await get(SSR + '/nl')
  const shared = chunkUrls(body).find(isFrameworkChunk)
  const [en, nl] = await Promise.all(['en', 'nl'].map((locale) => chunkFor(shared, locale)))
  assert.equal(nl.status, 200)
  assert.equal(nl.body, en.body)
  assert.ok(!/cookie/i.test(nl.headers.get('vary') || ''))
  assert.match(nl.headers.get('cache-control') || '', /immutable/)
})

function dialectSettings(ssr) {
  const script =
    "await import('./next.config.mjs'); const { DIALECT_MESSAGES, DIALECT_MESSAGES_PATTERN } = process.env;" +
    'console.log(JSON.stringify({ messages: DIALECT_MESSAGES, messagesPattern: DIALECT_MESSAGES_PATTERN }))'
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    env: { ...process.env, DIALECT_SSR: ssr ? '1' : '' },
    encoding: 'utf8',
  })
  return JSON.parse(run.stdout.trim().split('\n').pop())
}

await test('catalog layouts: static reads <locale>/messages.json, SSR reads flat <locale>.json, both fall back per key', async () => {
  assert.deepEqual(dialectSettings(false), { messages: path.join(root, 'messages'), messagesPattern: '{locale}/messages.json' })
  assert.deepEqual(dialectSettings(true), { messages: path.join(root, '.dialect', 'flat-messages'), messagesPattern: '{locale}.json' })
  for (const locale of ['en', 'nl']) {
    const folder = path.join(root, 'messages', locale, 'messages.json')
    const flat = path.join(root, '.dialect', 'flat-messages', locale + '.json')
    assert.ok(fs.lstatSync(folder).isFile() && fs.lstatSync(flat).isFile())
    assert.equal(fs.readFileSync(flat, 'utf8'), fs.readFileSync(folder, 'utf8'), `${locale}: flat catalog is not the folder catalog`)
  }
  const nl = JSON.parse(fs.readFileSync(path.join(root, 'messages', 'nl', 'messages.json'), 'utf8'))
  assert.equal(nl.complex?.escapes, undefined, 'fixture key must stay missing from nl')
  for (const base of [STATIC, SSR]) {
    const page = await get(base + '/nl')
    assert.match(page.body, /data-testid="greeting">Hallo, /, base)
    assert.match(page.body, /data-testid="escapes">He said: &quot;don&#x27;t/, base)
  }
})

await test('rich text and dynamic keys render server-side', async () => {
  const nl = await get(SSR + '/nl')
  assert.match(nl.body, /Lees de <a href="\/terms">voorwaarden<\/a> en de <em>/)
  assert.match(nl.body, /data-testid="dynamic">Het verzoek duurde te lang\./)
  const en = await get(SSR + '/en')
  assert.match(en.body, /Read the <a href="\/terms">terms<\/a> and <em>privacy notice<\/em>/)
})

const MISSING_REPORT = /MISSING_MESSAGE.*"errors\.unlisted"/

await test('a passed t and a missing dynamic key render server-side; the missing key is logged once', async () => {
  for (let i = 0; i < 3; i++) {
    const { body } = await get(SSR + '/nl/dynamic')
    assert.match(body, /data-testid="passed-t">Het verzoek duurde te lang\./)
    assert.match(body, /data-testid="missing-key">errors\.unlisted</)
  }
  assert.equal(ssrLog().filter((line) => MISSING_REPORT.test(line)).length, 1)
})

await test('browser chunks carry no missing-key report', () => {
  for (const dir of ['out/_next', '.next/static']) {
    for (const f of scriptsIn(dir)) {
      assert.ok(!read(f).includes('MISSING_MESSAGE'), f)
    }
  }
})

await test('ICU quoting and the configured time zone hold in the static export and per request', async () => {
  for (const url of [STATIC + '/en', SSR + '/en/dynamic']) {
    const { body } = await get(url)
    assert.ok(body.includes('It&#x27;s Ada&#x27;s {turn}'), url)
    assert.match(body, /Opens January 1, 2026 at 1:00\sAM/, url)
  }
})

await test('ISR: revalidate=5 caches then regenerates', async () => {
  const stamp = async () => /at ([0-9T:.Z-]+)</.exec((await get(SSR + '/en/revalidate')).body)?.[1]

  // Two requests inside one 5s window must return the same render. A loaded
  // runner can put them either side of the window instead, which is the cache
  // expiring on schedule rather than failing — so only assert equality when the
  // pair demonstrably fits inside a window, and try again when it does not.
  // Asserting on wall-clock luck is what made this flaky in CI.
  const WINDOW_MS = 5000
  let baseline = null
  let prev = await stamp()
  assert.ok(prev, 'no ISR timestamp found')
  for (let i = 0; i < 30 && baseline === null; i++) {
    await sleep(100)
    const next = await stamp()
    if (next && next === prev) baseline = next
    prev = next
  }
  assert.ok(baseline, 'ISR never served the same render twice — the page is not being cached at all')

  // Inside the window the entry must hold. Skip the check if settling ate the
  // window, rather than assert on where the clock happened to land.
  const again = await stamp()
  if (Date.now() < Date.parse(baseline) + WINDOW_MS - 1500) {
    assert.equal(again, baseline, 'ISR page changed inside its revalidate window')
  }

  await sleep(WINDOW_MS + 1000)
  await stamp() // first hit after expiry serves stale, triggers regeneration
  let page
  do {
    await sleep(500)
    page = await get(SSR + '/en/revalidate')
  } while (page.headers.get('x-nextjs-cache') === 'STALE' && page.body.includes(baseline))
  assert.ok(!page.body.includes(baseline), 'ISR page never regenerated')
})

await test('redirect: negotiation + path preserved + sticky cookie', async () => {
  const nl = await get(SSR + '/dynamic', { headers: { 'accept-language': 'nl' } })
  assert.equal(redirectPath(SSR, nl), '/nl/dynamic')
  const page = await get(SSR + '/nl/dynamic')
  assert.match(page.headers.get('set-cookie') || '', /DIALECT_LOCALE=nl/)
  const back = await get(SSR + '/', {
    headers: { cookie: 'DIALECT_LOCALE=nl', 'accept-language': 'en' },
  })
  assert.equal(redirectPath(SSR, back), '/nl')
})

await test('proxy: asset URLs never leave .next/static', async () => {
  for (const [target, file] of [['BUILD_ID', '.next/BUILD_ID'], ['..%2fpackage.json', 'package.json']]) {
    const outside = read(path.join(root, file)).trim()
    for (const up of ['..%2f', '%2e%2e%2f', '..%5c', '..%252f']) {
      for (const prefix of ['/_next/static/', '/en/_next/static/']) {
        const res = await getRawPath(SSR, prefix + up + target)
        assert.notEqual(res.body.trim(), outside, `${prefix}${up}${target} was served`)
        assert.ok(res.status >= 400 && res.status < 500, `${prefix}${up}${target} answered ${res.status}`)
      }
    }
  }
})

await test('malformed URLs never fail the server, and both SSR servers keep running', async () => {
  for (const base of [SSR, SSR_AN]) {
    for (const rawPath of ['/%', '/en/_next/static/%zz.js', '//']) {
      const { status } = await getRawPath(base, rawPath)
      assert.ok(status >= 300 && status < 500, `${rawPath} answered ${status}`)
    }
    assert.equal((await get(base + '/nl')).status, 200)
  }
})

// ---- report --------------------------------------------------------------
await Promise.all(servers.map((s) => s.stop()))
const failed = results.filter(([, e]) => e)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length) {
  for (const [name, e] of failed) console.error(`\nFAIL ${name}\n${e.stack}`)
  process.exit(1)
}
