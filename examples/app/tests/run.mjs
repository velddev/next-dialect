// Permutation test suite for next-static-intl. Requires both builds to
// exist (npm run build && npm run build:ssr); `npm test` does that.
// Covers: per-locale constant inlining, per-bundle isolation (incl. lazy
// chunks), compile-time fallback, no-catalog guarantee, token leaks,
// SSR per-request rendering, ISR revalidation, and locale redirects
// (Accept-Language + sticky cookie) on both servers.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { startServer } from '../../shared/servers.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLI = path.join(root, '..', '..', 'node_modules', 'next-dialect', 'bin', 'next-dialect.mjs')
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

function findChunk(dir, needle) {
  const hits = walk(dir).filter(
    (f) => f.endsWith('.js') && fs.readFileSync(f, 'utf8').includes(needle)
  )
  assert.ok(hits.length > 0, `no chunk in ${dir} contains "${needle}"`)
  return hits
}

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
const staticServe = () => ['scripts/serve.mjs', 'dist']
const ssrStart = () => [CLI, 'start']
const servers = await Promise.all([
  startServer({ name: 'static', args: staticServe, cwd: root, readyPath: '/en/' }),
  startServer({ name: 'ssr', args: ssrStart, cwd: root, env: { DIALECT_SSR: '1', TZ: 'Pacific/Kiritimati' }, readyPath: '/en/' }),
  startServer({
    name: 'static as-needed',
    args: staticServe,
    cwd: root,
    env: { DIALECT_PREFIX: 'as-needed' },
    readyPath: '/nl/',
  }),
  startServer({
    name: 'ssr as-needed',
    args: ssrStart,
    cwd: root,
    env: { DIALECT_SSR: '1', DIALECT_PREFIX_OVERRIDE: 'as-needed' },
    readyPath: '/nl/',
  }),
])
const [STATIC, SSR, STATIC_AN, SSR_AN] = servers.map((s) => s.url)
const ssrLog = () => servers[1].log

// ---- artifact-level: per-bundle constants --------------------------------
console.log('\nartifacts (static dist/)')

await test('page chunk is a per-locale variant with inlined constants', () => {
  const [en] = findChunk(path.join(root, 'dist/en/_next'), 'Cycle status')
  const nl = en.replace(path.sep + 'en' + path.sep, path.sep + 'nl' + path.sep)
  const enSrc = fs.readFileSync(en, 'utf8')
  const nlSrc = fs.readFileSync(nl, 'utf8')
  assert.ok(nlSrc.includes('Wissel status'), 'nl variant lacks Dutch strings')
  assert.ok(!enSrc.includes('Wissel status') && !nlSrc.includes('Cycle status'), 'locales bled across variants')
})

await test('the build generated message declarations from the default-locale catalog', () => {
  const compiler = path.join(path.dirname(CLI), '..', 'src', 'compiler')
  const typegen = createRequire(import.meta.url)(path.join(compiler, 'types.cjs'))
  const { loadResolved } = createRequire(import.meta.url)(path.join(compiler, 'catalog.cjs'))
  const { messages, messagesPattern } = dialectSettings(false)
  const generated = fs.readFileSync(path.join(root, typegen.DEFAULT_OUTPUT), 'utf8')
  assert.equal(generated, typegen.renderDeclarations(loadResolved(path.join(root, messages), 'en', 'en', messagesPattern)))
  assert.ok(generated.includes('"cart.items": { params: { "count": number }; tags: never };'))
  assert.ok(generated.includes('"legal.terms": { params: { "name": string | number }; tags: "link" | "em" };'))
})

await test('compile-time fallback: nl variant carries default-locale string', () => {
  const [nl] = findChunk(path.join(root, 'dist/nl/_next'), 'Wissel status')
  assert.ok(fs.readFileSync(nl, 'utf8').includes('Pending'), 'missing baked-in en fallback for status.pending')
})

await test('lazy chunk isolation: lazy strings only in the lazy chunk', () => {
  const [lazyEn] = findChunk(path.join(root, 'dist/en/_next'), 'Lazily loaded')
  const [pageEn] = findChunk(path.join(root, 'dist/en/_next'), 'Cycle status')
  assert.notEqual(lazyEn, pageEn, 'lazy strings landed in the main page chunk')
  assert.ok(!fs.readFileSync(pageEn, 'utf8').includes('Lazily loaded'))
  const lazyNl = lazyEn.replace(path.sep + 'en' + path.sep, path.sep + 'nl' + path.sep)
  assert.ok(fs.readFileSync(lazyNl, 'utf8').includes('Lazy geladen'), 'nl lazy variant not localized')
})

await test('complex ICU messages inline as ASTs in the using chunk', () => {
  const [en] = findChunk(path.join(root, 'dist/en/_next'), 'Nobody is coming')
  const src = fs.readFileSync(en, 'utf8')
  assert.ok(src.includes('st place'), 'ordinal branches missing')
  assert.ok(src.includes('guests'), 'offset plural branches missing')
  const nl = en.replace(path.sep + 'en' + path.sep, path.sep + 'nl' + path.sep)
  const nlSrc = fs.readFileSync(nl, 'utf8')
  assert.ok(nlSrc.includes('Er komt niemand'), 'nl offset plural missing')
  assert.ok(nlSrc.includes('don'), 'hostile-chars fallback string missing from nl variant')
})

await test('t.dynamic inlines only its bounded namespace, not the catalog', () => {
  const [en] = findChunk(path.join(root, 'dist/en/_next'), 'The request timed out.')
  const src = fs.readFileSync(en, 'utf8')
  // errors.* is present (the declared bound) ...
  assert.ok(src.includes('You do not have access to that.'), 'bounded namespace missing')
  // ... while unrelated namespaces are not dragged in by t.dynamic.
  assert.ok(!src.includes('Revalidated every 5 seconds'), 't.dynamic pulled in unrelated keys')
})

await test('rich messages inline as ASTs with their tag nodes', () => {
  const [en] = findChunk(path.join(root, 'dist/en/_next'), 'privacy notice')
  const src = fs.readFileSync(en, 'utf8')
  assert.ok(/"type":8/.test(src) || src.includes('link'), 'no tag node in the inlined rich AST')
  const nl = en.replace(path.sep + 'en' + path.sep, path.sep + 'nl' + path.sep)
  assert.ok(fs.readFileSync(nl, 'utf8').includes('privacyverklaring'), 'nl rich variant missing')
})

const COMPILED_TOKEN = /(?:\\u0001|\\x01|\u0001)[@A-Za-z0-9_.$-]+(?:\\u0001|\\x01|\u0001)/

await test('bundler split: browser chunks carry tokens, server chunks carry text', () => {
  const read = (dir) => walk(path.join(root, dir)).filter((f) => f.endsWith('.js'))
  const client = read('.next/static/chunks')
  const tokenized = client.filter((f) => COMPILED_TOKEN.test(fs.readFileSync(f, 'utf8')))
  assert.ok(tokenized.length > 0, 'no browser chunk carries a compile-time token')
  for (const f of client) {
    assert.ok(!fs.readFileSync(f, 'utf8').includes('Cycle status'), `message text in browser chunk ${f}`)
  }
  for (const f of read('.next/server')) {
    assert.ok(!COMPILED_TOKEN.test(fs.readFileSync(f, 'utf8')), `token in server output ${f}`)
  }
})

await test('no global catalog: server-only strings absent from all client JS', () => {
  for (const locale of ['en', 'nl']) {
    for (const f of walk(path.join(root, `dist/${locale}/_next`))) {
      if (!f.endsWith('.js')) continue
      const src = fs.readFileSync(f, 'utf8')
      assert.ok(!src.includes('compiled to constants') && !src.includes('naar constanten'),
        `server-only string leaked into ${f}`)
    }
  }
})

await test('no token leaks anywhere in dist', () => {
  for (const f of walk(path.join(root, 'dist'))) {
    if (!/\.(js|html|txt|css)$/.test(f)) continue
    assert.ok(!TOKEN_LEAK.test(fs.readFileSync(f, 'utf8')), `token survived in ${f}`)
  }
})

// ---- static server -------------------------------------------------------
console.log('\nstatic server (dist/ via serve.mjs)')

await test('pages render locale strings', async () => {
  const en = await get(STATIC + '/en/')
  const nl = await get(STATIC + '/nl/')
  assert.ok(en.body.includes('Ship every locale'))
  assert.ok(nl.body.includes('Lever elke taal'))
  assert.ok(!TOKEN_LEAK.test(en.body) && !TOKEN_LEAK.test(nl.body))
})

await test('redirect: Accept-Language negotiation', async () => {
  const nl = await get(STATIC + '/', { headers: { 'accept-language': 'nl-BE,nl;q=0.9' } })
  assert.equal(nl.headers.get('location'), '/nl/')
  const def = await get(STATIC + '/')
  assert.equal(def.headers.get('location'), '/en/')
})

await test('redirect: sticky locale cookie wins', async () => {
  const page = await get(STATIC + '/nl/')
  assert.match(page.headers.get('set-cookie') || '', /DIALECT_LOCALE=nl/)
  const back = await get(STATIC + '/', {
    headers: { cookie: 'DIALECT_LOCALE=nl', 'accept-language': 'en' },
  })
  assert.equal(back.headers.get('location'), '/nl/')
})

// ---- localePrefix: 'as-needed' -------------------------------------------
console.log("\nlocalePrefix 'as-needed' (static + ssr)")

await test('as-needed: default locale serves at canonical un-prefixed URLs', async () => {
  const staticRoot = await get(STATIC_AN + '/')
  assert.equal(staticRoot.status, 200)
  assert.ok(staticRoot.body.includes('Ship every locale'))
  const ssrRoot = await get(SSR_AN + '/')
  assert.equal(ssrRoot.status, 200)
  assert.ok(ssrRoot.body.includes('Ship every locale'))
})

await test('as-needed: prefixed default-locale URLs canonicalize away', async () => {
  const s = await get(STATIC_AN + '/en/')
  assert.equal(s.status, 308)
  assert.equal(s.headers.get('location'), '/')
  const d = await get(SSR_AN + '/en/dynamic')
  assert.equal(d.status, 308)
  assert.equal(d.headers.get('location'), '/dynamic')
})

await test('as-needed: non-default locales stay prefixed; negotiation still redirects', async () => {
  const nl = await get(STATIC_AN + '/nl/')
  assert.equal(nl.status, 200)
  assert.ok(nl.body.includes('Lever elke taal'))
  const negotiated = await get(SSR_AN + '/', { headers: { 'accept-language': 'nl' } })
  assert.equal(negotiated.headers.get('location'), '/nl/')
  const unprefixedDynamic = await get(SSR_AN + '/dynamic')
  assert.equal(unprefixedDynamic.status, 200)
  assert.ok(unprefixedDynamic.body.includes('Rendered per request'))
})

// ---- SSR server ----------------------------------------------------------
console.log('\nssr server (server.js)')

await test('force-dynamic page renders per request', async () => {
  const a = await get(SSR + '/nl/dynamic')
  await sleep(1100)
  const b = await get(SSR + '/nl/dynamic')
  const stamp = (r) => /gerenderd om ([0-9T:.Z-]+)/.exec(r.body)?.[1]
  assert.ok(stamp(a), 'no dutch render timestamp found')
  assert.notEqual(stamp(a), stamp(b), 'timestamps identical — page is not dynamic')
  assert.ok(!TOKEN_LEAK.test(a.body))
})

await test('asset URLs: localized chunks prefixed, shared chunks left shared', async () => {
  const { body } = await get(SSR + '/nl/dynamic')
  // The chunk carrying strings is locale-scoped ...
  assert.match(body, /\/nl\/_next\/static\/chunks\//)
  // ... while framework chunks keep a single URL (one cache entry for all
  // locales). That asymmetry is the point of the proxy.
  const shared = [...body.matchAll(/"(\/_next\/static\/chunks\/[^"\\]+)/g)].map((m) => m[1])
  assert.ok(shared.some(isFrameworkChunk), 'framework chunks lost their shared URL')
  assert.ok(!TOKEN_LEAK.test(body), 'token leaked into HTML')
})

await test('proxy: only string-bearing chunks get locale-specific URLs', async () => {
  const { body } = await get(SSR + '/nl')
  const prefixed = [...body.matchAll(/\/nl\/_next\/static\/chunks\/[^"]+/g)].map((m) => m[0])
  const shared = [...body.matchAll(/"\/_next\/static\/chunks\/[^"]+/g)].map((m) => m[0])
  assert.ok(prefixed.length > 0, 'no localized chunk was locale-prefixed')
  assert.ok(shared.length > 0, 'framework chunks should keep one shared URL')
  // The big vendor/framework chunks must not be duplicated per locale.
  assert.ok(shared.some((u) => isFrameworkChunk(u.slice(1))))
})

await test('proxy: rewrites the same chunk per locale on demand', async () => {
  const { body } = await get(SSR + '/nl')
  // Exclude backslashes: the same URLs appear escaped inside the RSC payload.
  const rel = /\/nl(\/_next\/static\/chunks\/[^"\\]+)/.exec(body)[1]
  const nl = await get(SSR + '/nl' + rel)
  const en = await get(SSR + '/en' + rel)
  assert.equal(nl.status, 200)
  assert.ok(nl.body.includes('Wissel status'), 'nl chunk not localized')
  assert.ok(en.body.includes('Cycle status'), 'en chunk not localized')
  assert.ok(!nl.body.includes('Cycle status'), 'locales bled across proxy responses')
  assert.match(nl.headers.get('cache-control') || '', /immutable/)
})

await test('proxy: un-prefixed localized chunk resolves via cookie (lazy chunks)', async () => {
  const { body } = await get(SSR + '/nl')
  // Exclude backslashes: the same URLs appear escaped inside the RSC payload.
  const rel = /\/nl(\/_next\/static\/chunks\/[^"\\]+)/.exec(body)[1]
  const viaCookie = await get(SSR + rel, { headers: { cookie: 'DIALECT_LOCALE=nl' } })
  assert.equal(viaCookie.status, 200)
  assert.ok(viaCookie.body.includes('Wissel status'))
  assert.match(viaCookie.headers.get('vary') || '', /Cookie/)
  assert.equal(viaCookie.headers.get('cache-control'), 'private, no-cache')
  const etag = viaCookie.headers.get('etag')
  assert.match(etag || '', /^"nl-/)
  const revalidated = await get(SSR + rel, { headers: { cookie: 'DIALECT_LOCALE=nl', 'if-none-match': etag } })
  assert.equal(revalidated.status, 304)
  const switched = await get(SSR + rel, { headers: { cookie: 'DIALECT_LOCALE=en', 'if-none-match': etag } })
  assert.equal(switched.status, 200)
  assert.ok(switched.body.includes('Cycle status'))
  // A shared chunk is passed through to Next, not the proxy.
  const shared = [...body.matchAll(/"(\/_next\/static\/chunks\/[^"\\]+)/g)]
    .map((m) => m[1])
    .find(isFrameworkChunk)
  const sharedRes = await get(SSR + shared)
  assert.equal(sharedRes.status, 200)
  // Shared chunks must not vary by locale (Accept-Encoding is Next's own).
  assert.ok(!/cookie/i.test(sharedRes.headers.get('vary') || ''))
})

function dialectSettings(ssr) {
  const script =
    "const c = (await import('./next.config.mjs')).default[Symbol.for('next-dialect.config')];" +
    'console.log(JSON.stringify({ messages: c.messages, messagesPattern: c.messagesPattern }))'
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    env: { ...process.env, DIALECT_SSR: ssr ? '1' : '' },
    encoding: 'utf8',
  })
  return JSON.parse(run.stdout.trim().split('\n').pop())
}

await test('catalog layouts: static reads <locale>/messages.json, SSR reads flat <locale>.json, both fall back per key', async () => {
  assert.deepEqual(dialectSettings(false), { messages: './messages', messagesPattern: '{locale}/messages.json' })
  assert.deepEqual(dialectSettings(true), { messages: './.dialect/flat-messages', messagesPattern: '{locale}.json' })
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
  for (const dir of ['dist/en/_next', '.next/static']) {
    for (const f of walk(path.join(root, dir)).filter((file) => file.endsWith('.js'))) {
      assert.ok(!fs.readFileSync(f, 'utf8').includes('MISSING_MESSAGE'), f)
    }
  }
})

await test('ICU quoting and the configured time zone hold in the static export and per request', async () => {
  for (const url of [STATIC + '/en/', SSR + '/en/dynamic']) {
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
  assert.equal(nl.headers.get('location'), '/nl/dynamic')
  const page = await get(SSR + '/nl/dynamic')
  assert.match(page.headers.get('set-cookie') || '', /DIALECT_LOCALE=nl/)
  const back = await get(SSR + '/', {
    headers: { cookie: 'DIALECT_LOCALE=nl', 'accept-language': 'en' },
  })
  assert.equal(back.headers.get('location'), '/nl/')
})

await test('proxy: locale-prefixed assets never leave .next/static', async () => {
  const buildId = fs.readFileSync(path.join(root, '.next', 'BUILD_ID'), 'utf8')
  for (const [target, secret] of [['BUILD_ID', buildId], ['..%2fpackage.json', '"example-app"']]) {
    for (const up of ['..%2f', '%2e%2e%2f', '..%5c', '..%252f']) {
      const res = await getRawPath(SSR, '/en/_next/static/' + up + target)
      assert.ok(!res.body.includes(secret), `${up}${target} was served`)
      assert.equal(res.status, 404)
    }
  }
})

await test('malformed URLs answer 400 and both SSR servers keep running', async () => {
  for (const base of [SSR, SSR_AN]) {
    for (const rawPath of ['/%', '/en/_next/static/%zz.js', '//']) {
      assert.equal((await getRawPath(base, rawPath)).status, 400, rawPath)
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
