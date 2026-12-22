import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startTimer } from './timing.mjs'
import { allocatePort, recordTransfer, run, startServer, uncompressedResponses, waitReady } from './transfer.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.join(here, '..', '..')
const app = path.join(repo, 'benchmarks', 'large-app')
const messagesDir = path.join(app, 'messages')
const MESSAGES_PATTERN = '{locale}/messages.json'
process.env.DIALECT_MESSAGES_PATTERN = MESSAGES_PATTERN
process.env.NEXT_TELEMETRY_DISABLED = '1'

const argv = process.argv.slice(2)
const flag = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback)
const only = flag('--only', null)?.split(',')
const skipBuild = argv.includes('--skip-build')
const out = path.resolve(repo, flag('--out', path.join(here, 'results-large-app.json')))

const { generate } = await import(path.join(app, 'gen.mjs'))
const { MEASURED_LOCALES, LOCALES } = await import(path.join(app, 'locales.mjs'))
const { measureTranslationBytes, overBudget } = await import(
  path.join(repo, 'packages', 'next-dialect', 'src', 'url-locale-measure.mjs')
)

const DIALECT_PAGE_GZIP_BOUND = { cookie: 10 * 1024, url: 12 * 1024 }

const NEXT_BIN = path.join(repo, 'node_modules', 'next', 'dist', 'bin', 'next')
const DIALECT_BIN = path.join(repo, 'node_modules', 'next-dialect', 'bin', 'next-dialect.mjs')

const ALL_TARGETS = [
  { name: 'next-intl', build: NEXT_BIN, note: 'large next-intl app, full catalog in NextIntlClientProvider' },
  { name: 'next-intl-pick', build: NEXT_BIN, note: "per-route message pick: each layout/page provider gets only its client keys" },
  { name: 'dialect-cookie', build: DIALECT_BIN, note: "next-dialect native t(), cookie locale, proxy.js substitutes chunks" },
  { name: 'dialect-url', build: DIALECT_BIN, note: "next-dialect native t(), localeSource: 'url', per-segment locale tables" },
]
const TARGETS = ALL_TARGETS.filter((t) => !only || only.includes(t.name))
const COOKIE_ARTIFACTS = ALL_TARGETS.find((t) => t.name === 'dialect-cookie')

const INCREMENTAL_METHOD = {
  'next-intl': 'measured: gzip(HTML) - gzip(HTML without the provider JSON)',
  'next-intl-pick': 'measured: gzip(HTML) - gzip(HTML without the provider JSON)',
  'dialect-cookie': 'measured from the cookie build: gzip(substituted chunks) - gzip(chunks with message tokens removed)',
  'dialect-url': 'modeled from the cookie build: locale-neutral lookups + locale table files + table runtime, gzip',
}

const [PRIMARY_LOCALE, SWITCH_LOCALE] = MEASURED_LOCALES
const nextVersion = createRequire(path.join(repo, 'package.json'))('next/package.json').version

const gz = (s) => zlib.gzipSync(Buffer.isBuffer(s) ? s : Buffer.from(s), { level: 9 }).length
const bytes = (s) => ({ raw: Buffer.byteLength(s), gzip: gz(s) })

function dirSize(dir, skip = () => false) {
  if (!fs.existsSync(dir)) return { bytes: 0, files: 0 }
  let total = { bytes: 0, files: 0 }
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (skip(p)) continue
    if (e.isDirectory()) {
      const s = dirSize(p, skip)
      total = { bytes: total.bytes + s.bytes, files: total.files + s.files }
    } else total = { bytes: total.bytes + fs.statSync(p).size, files: total.files + 1 }
  }
  return total
}

function outputSize(appDir) {
  const next = path.join(appDir, '.next')
  return {
    next: dirSize(next, (p) => p === path.join(next, 'cache') || p === path.join(next, 'dev')),
    static: dirSize(path.join(next, 'static')),
    dialectTables: dirSize(path.join(next, 'static', 'dialect')),
    server: dirSize(path.join(next, 'server')),
  }
}

function flightText(html) {
  let text = ''
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) text += JSON.parse(m[1])
  return text
}

function jsonObjectAt(text, start) {
  let depth = 0
  let inString = false
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return text.slice(start, i + 1)
  }
  throw new Error('unterminated object in flight data')
}

function providerMessages(html) {
  const text = flightText(html)
  const found = []
  for (const m of text.matchAll(/"messages":\{/g)) {
    const json = jsonObjectAt(text, m.index + '"messages":'.length)
    found.push({ json, messages: JSON.parse(json) })
  }
  return found
}

const htmlEscapedFlight = (json) =>
  JSON.stringify(json)
    .slice(1, -1)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')

function leafPaths(node, prefix = '', outList = []) {
  for (const [k, v] of Object.entries(node)) {
    const p = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object') leafPaths(v, p, outList)
    else outList.push(p)
  }
  return outList
}

const getPath = (node, p) => p.split('.').reduce((n, k) => (n == null ? undefined : n[k]), node)

function withFallback(fallback, own) {
  const merged = { ...fallback }
  for (const [key, value] of Object.entries(own)) {
    merged[key] = value && typeof value === 'object' && fallback[key] ? withFallback(fallback[key], value) : value
  }
  return merged
}

const asciiEscaped = (s) => s.replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
const appears = (haystack, text) => haystack.includes(text) || haystack.includes(asciiEscaped(text))

function serve(t, port) {
  return startServer(process.execPath, [NEXT_BIN, 'start', '-p', String(port)], {
    cwd: path.join(app, t.name),
    env: { ...process.env, NODE_ENV: 'production' },
  })
}

async function openSession(browser) {
  const context = await browser.newContext()
  const page = await context.newPage()
  const recorder = await recordTransfer(context, page)
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  return { context, page, recorder, pageErrors }
}

const countBy = (list, keyOf) => list.reduce((acc, item) => ({ ...acc, [keyOf(item)]: (acc[keyOf(item)] || 0) + 1 }), {})

async function step(session, label, navigate, { readBodies = false, collectPageErrors = false } = {}) {
  session.recorder.reset()
  const response = await navigate(session.page)
  assert.equal(response?.status(), 200, label)
  await session.page.waitForTimeout(300)
  const transfer = session.recorder.snapshot()
  const finished = [...session.recorder.finished]
  const uncompressed = uncompressedResponses(finished).map((f) => `${f.url} (${f.encoding ?? 'identity'}, ${f.decodedBytes} B)`)
  assert.deepEqual(uncompressed, [], `${label}: responses sent without compression`)
  const bodies = { document: '', scripts: '', tables: '' }
  let tables = 0
  for (const f of finished) {
    if (f.kind !== 'document' && f.kind !== 'script') continue
    const isTable = f.url.includes('/_next/static/dialect/')
    if (isTable) tables += f.bytes
    if (!readBodies) continue
    const body = await session.recorder.body(f.requestId)
    assert.ok(!body.startsWith('\x1f\x8b'), `${f.url} reached the page still gzip-encoded`)
    if (f.kind === 'document') bodies.document += body
    else if (isTable) bodies.tables += body
    else bodies.scripts += body
  }
  const missingMessage = await session.page.evaluate(() => document.body.innerText.includes('MISSING_MESSAGE'))
  assert.ok(!missingMessage, `${label} rendered MISSING_MESSAGE`)
  const pageErrors = session.pageErrors.splice(0)
  if (!collectPageErrors) assert.deepEqual(pageErrors, [], `${label} threw in the browser`)
  const onWire = finished.filter((f) => !f.fromCache && f.bytes > 0)
  return {
    pageErrors,
    transfer: {
      ...transfer,
      tables,
      responses: onWire.length,
      fromCache: finished.length - onWire.length,
      encodings: countBy(onWire.filter((f) => f.decodedBytes >= 1024), (f) => `${f.kind}:${f.encoding ?? 'identity'}`),
    },
    bodies,
  }
}

async function revealHidden(page) {
  for (const toggle of await page.locator('[data-testid$="-toggle"]').all()) await toggle.click()
  await page.waitForTimeout(200)
  return page.evaluate(() => document.body.innerText)
}

const plan = generate()
const catalogs = Object.fromEntries(
  MEASURED_LOCALES.map((l) => [l, withFallback(plan.catalog.messages.en, plan.catalog.messages[l])])
)
const allLeaves = leafPaths(plan.catalog.messages.en).sort()
const expandPaths = (paths) =>
  paths.flatMap((p) => {
    const v = getPath(plan.catalog.messages.en, p)
    return v && typeof v === 'object' ? leafPaths(v, p) : [p]
  }).sort()

const plainText = (paths, locale) =>
  paths
    .filter((p) => plan.catalog.meta[p]?.kind === 'plain')
    .map((p) => getPath(catalogs[locale], p))
    .filter((s) => typeof s === 'string' && s.length >= 40 && !/[<>&'"]/.test(s))

const hiddenPaths = (components) => components.flatMap((c) => c.hidden.map((k) => `${c.group}.${k}`))
const probeText = (paths, locale) =>
  paths
    .filter((p) => plan.catalog.meta[p]?.kind === 'plain')
    .map((p) => getPath(catalogs[locale], p))
    .filter((s) => typeof s === 'string' && s.length >= 20 && !/[<>&'"]/.test(s))

const results = {
  measuredAt: new Date().toISOString(),
  environment: { node: process.version, zlib: process.versions.zlib, next: nextVersion, platform: `${process.platform}-${process.arch}` },
  scope: {
    localesBuilt: LOCALES.length,
    localesMeasured: MEASURED_LOCALES,
    visits: `cold first visit per measured locale; in one context: ${PRIMARY_LOCALE} first visit, reload, switch to ${SWITCH_LOCALE}`,
  },
  locales: LOCALES.length,
  bound: DIALECT_PAGE_GZIP_BOUND,
  incrementalMethod: Object.fromEntries(TARGETS.map((t) => [t.name, INCREMENTAL_METHOD[t.name]])),
  catalog: {},
  targets: {},
  artifactBuilds: {},
}
for (const locale of MEASURED_LOCALES) {
  results.catalog[locale] = { ...bytes(JSON.stringify(catalogs[locale])), keys: leafPaths(catalogs[locale]).length }
}
results.catalog.ownKeys = Object.fromEntries(LOCALES.map((l) => [l, leafPaths(plan.catalog.messages[l]).length]))

const needsCookieArtifacts = TARGETS.some((t) => t.name.startsWith('dialect-'))
const builds = [...TARGETS]
if (needsCookieArtifacts && !builds.includes(COOKIE_ARTIFACTS)) builds.push(COOKIE_ARTIFACTS)

for (const t of builds) {
  const dir = path.join(app, t.name)
  const measured = TARGETS.includes(t)
  const entry = measured
    ? (results.targets[t.name] = { note: t.note })
    : (results.artifactBuilds[t.name] = { reason: 'dialect per-page translation bytes are measured from the cookie build' })
  const built = fs.existsSync(path.join(dir, '.next', 'BUILD_ID'))
  if (!skipBuild || !built) {
    console.log(`  ${t.name}: building${measured ? '' : ' (artifacts only)'}…`)
    fs.rmSync(path.join(dir, '.next'), { recursive: true, force: true })
    const buildTimer = startTimer()
    const b = run(process.execPath, [t.build, 'build'], dir)
    entry.buildMs = buildTimer()
    assert.ok(b.ok, `${t.name} build failed\n${b.out.slice(-2000)}`)
  }
  entry.output = outputSize(dir)
}

if (needsCookieArtifacts) {
  const measured = await measureTranslationBytes({
    distDir: path.join(app, 'dialect-cookie', '.next'),
    messages: messagesDir,
    locales: MEASURED_LOCALES,
  })
  results.dialectArtifacts = measured
  const budget = overBudget(measured)
  assert.deepEqual(budget, [], 'url mode over its per-table/per-lookup budget')
}

const routeOf = (entry) => entry.replace(/^.*\/app\/\[locale\]\/?/, '').replace(/\/?page$/, '')
const dialectPage = (page, mode, locale) => {
  const m = results.dialectArtifacts
  const key = Object.keys(m.pages).find((e) => routeOf(e) === page.route)
  assert.ok(key, `no dialect page entry for ${page.route || '/'}`)
  return m.pages[key][locale][mode]
}

function firstVisitRecord(t, page, locale, v) {
  const providers = providerMessages(v.bodies.document)
  const everything = v.bodies.document + v.bodies.scripts + v.bodies.tables
  const unused = plainText(plan.unusedPaths, locale).slice(0, 40)
  const serverOnly = plainText(page.serverPaths, locale)
  const client = plainText([...plan.layout.clientPaths, ...page.clientPaths], locale)
  assert.ok(unused.length >= 20 && serverOnly.length >= 2 && client.length >= 10, 'too few probe strings')

  const record = { transfer: v.transfer, providers: providers.length }
  if (t.name.startsWith('next-intl')) {
    const json = providers.map((p) => p.json)
    record.providerJsonStandalone = json.reduce(
      (acc, j) => ({ raw: acc.raw + Buffer.byteLength(j), gzip: acc.gzip + gz(j) }),
      { raw: 0, gzip: 0 }
    )
    const stripped = json.reduce((html, j) => {
      const escaped = htmlEscapedFlight(j)
      assert.ok(html.includes(escaped), `${t.name}: provider messages not found verbatim in the HTML`)
      return html.replace(escaped, '')
    }, v.bodies.document)
    record.incremental = {
      raw: Buffer.byteLength(v.bodies.document) - Buffer.byteLength(stripped),
      gzip: gz(v.bodies.document) - gz(stripped),
    }
    const shipped = providers.map((p) => leafPaths(p.messages).sort())
    if (t.name === 'next-intl') {
      assert.equal(providers.length, 1, 'next-intl: one provider')
      assert.deepEqual(shipped[0], allLeaves, 'next-intl: provider carries the whole catalog')
      assert.ok(unused.every((s) => appears(v.bodies.document, s)), 'next-intl: unused messages ride along')
    } else {
      assert.equal(providers.length, 2, 'pick: a layout provider and a page provider')
      assert.deepEqual(shipped[0], expandPaths(plan.layout.clientPaths), 'pick: layout provider has exactly the layout client keys')
      assert.deepEqual(shipped[1], expandPaths(page.clientPaths), 'pick: page provider has exactly the page client keys')
      const shippedText = json.join('')
      assert.ok(serverOnly.every((s) => !appears(shippedText, s)), 'pick: server-only messages are in a provider')
      assert.ok(unused.every((s) => !appears(everything, s)), 'pick: unused messages reached the client')
    }
  } else {
    assert.equal(providers.length, 0, `${t.name}: no runtime catalog in the flight data`)
    assert.ok(unused.every((s) => !appears(everything, s)), `${t.name}: unused messages reached the client`)
    assert.ok(serverOnly.every((s) => !appears(v.bodies.scripts + v.bodies.tables, s)), `${t.name}: server-only messages are in a script`)
    const mode = t.name === 'dialect-url' ? 'url' : 'cookie'
    record.incremental = dialectPage(page, mode, locale)
    if (mode === 'url') {
      assert.ok(client.some((s) => appears(v.bodies.tables, s)), 'dialect-url: the locale tables carry the client messages')
      assert.ok(client.every((s) => !appears(v.bodies.scripts, s)), 'dialect-url: chunks are locale-neutral')
    } else {
      assert.ok(client.some((s) => appears(v.bodies.scripts, s)), 'dialect-cookie: chunks carry the substituted client messages')
    }
    assert.ok(
      record.incremental.gzip <= DIALECT_PAGE_GZIP_BOUND[mode],
      `${t.name} ${page.name} ${locale}: ${record.incremental.gzip} B gzip over the ${DIALECT_PAGE_GZIP_BOUND[mode]} B bound`
    )
  }
  return record
}

const describe = (t, page, locale, x) =>
  `- ${t.name.padEnd(15)} ${page.name.padEnd(9)} ${locale.padEnd(6)} ${x.transfer.total} B on the wire (doc ${x.transfer.doc}, js ${x.transfer.js}${x.transfer.tables ? ', tables ' + x.transfer.tables : ''}, ${x.transfer.fromCache} from cache)`

const browser = await chromium.launch()
results.environment.chromium = browser.version()
try {
  for (const t of TARGETS) {
    const entry = results.targets[t.name]
    const port = await allocatePort()
    const server = serve(t, port)
    const base = `http://localhost:${port}`
    const urlOf = (locale, page) => `${base}/${locale}${page.path ? '/' + page.path : ''}`
    try {
      const bootTimer = startTimer()
      assert.ok(await waitReady(base + '/' + PRIMARY_LOCALE), `${t.name} did not start on ${port}\n${server.output()}`)
      entry.bootMs = bootTimer()
      entry.pages = {}
      for (const page of plan.pages) {
        const visits = (entry.pages[page.name] = { first: {} })
        const label = (what) => `${t.name} ${page.name} ${what}`
        const goto = (locale) => (p) => p.goto(urlOf(locale, page), { waitUntil: 'networkidle' })

        const session = await openSession(browser)
        try {
          const first = await step(session, label(`first ${PRIMARY_LOCALE}`), goto(PRIMARY_LOCALE), { readBodies: true })
          visits.first[PRIMARY_LOCALE] = firstVisitRecord(t, page, PRIMARY_LOCALE, first)
          console.log(describe(t, page, PRIMARY_LOCALE, first))

          const warm = await step(session, label(`reload ${PRIMARY_LOCALE}`), (p) => p.reload({ waitUntil: 'networkidle' }))
          visits.warmReload = { locale: PRIMARY_LOCALE, transfer: warm.transfer }
          console.log(describe(t, page, 'reload', warm))

          const switched = await step(session, label(`switch to ${SWITCH_LOCALE}`), goto(SWITCH_LOCALE), { collectPageErrors: true })
          const hidden = hiddenPaths([...plan.layout.client, ...page.client])
          const expected = probeText(hidden, SWITCH_LOCALE)
          const stale = probeText(hidden, PRIMARY_LOCALE)
          assert.ok(expected.length >= 3, `${label('switch')}: too few hidden probe strings`)
          const text = await revealHidden(session.page)
          const clientRendered = {
            [SWITCH_LOCALE]: expected.filter((s) => text.includes(s)).length,
            [PRIMARY_LOCALE]: stale.filter((s) => text.includes(s)).length,
            probes: expected.length,
          }
          const correct = switched.pageErrors.length === 0 && clientRendered[SWITCH_LOCALE] === expected.length && clientRendered[PRIMARY_LOCALE] === 0
          visits.localeSwitch = { from: PRIMARY_LOCALE, to: SWITCH_LOCALE, correct, clientRendered, pageErrors: switched.pageErrors, transfer: switched.transfer }
          console.log(describe(t, page, `->${SWITCH_LOCALE}`, switched) + (correct ? '' : `  INCORRECT: ${JSON.stringify(clientRendered)} ${switched.pageErrors.length} page error(s)`))
        } finally {
          await session.context.close()
        }

        for (const locale of MEASURED_LOCALES.filter((l) => l !== PRIMARY_LOCALE)) {
          const cold = await openSession(browser)
          try {
            const v = await step(cold, label(`first ${locale}`), goto(locale), { readBodies: true })
            visits.first[locale] = firstVisitRecord(t, page, locale, v)
            console.log(describe(t, page, locale, v))
          } finally {
            await cold.context.close()
          }
        }
      }
    } finally {
      await server.stop()
    }
  }
} finally {
  await browser.close()
}

results.knownFailures = TARGETS.flatMap((t) =>
  Object.entries(results.targets[t.name].pages)
    .filter(([, v]) => !v.localeSwitch.correct)
    .map(([name, v]) => ({
      target: t.name,
      page: name,
      check: `locale switch ${PRIMARY_LOCALE}->${SWITCH_LOCALE} in one browser context`,
      clientRendered: v.localeSwitch.clientRendered,
      pageErrors: v.localeSwitch.pageErrors,
    }))
)
fs.writeFileSync(out, JSON.stringify(results, null, 2) + '\n')

const kb = (n) => (n / 1024).toFixed(1)
const col = (s, w = 12) => String(s).padStart(w)
const pair = (a, b) => `${kb(a)} / ${kb(b)}`
const [A, B] = MEASURED_LOCALES
console.log(`\nsynthetic catalog: en ${kb(results.catalog.en.raw)} KB raw / ${kb(results.catalog.en.gzip)} KB gzip, ar ${kb(results.catalog.ar.raw)} / ${kb(results.catalog.ar.gzip)} KB, ${results.catalog.en.keys} keys`)
console.log(`scope: ${LOCALES.length} locales built and prerendered per target; measured ${MEASURED_LOCALES.join(' and ')} only`)
console.log(`environment: node ${results.environment.node}, zlib ${results.environment.zlib}, next ${nextVersion}, chromium ${results.environment.chromium}`)

console.log(`\nincremental translation cost, gzip KB (${A} / ${B}); same in-context method for every target`)
console.log('page'.padEnd(10) + TARGETS.map((t) => col(t.name, 17)).join(''))
for (const page of plan.pages) {
  console.log(page.name.padEnd(10) + TARGETS.map((t) => {
    const f = results.targets[t.name].pages[page.name].first
    return col(pair(f[A].incremental.gzip, f[B].incremental.gzip), 17)
  }).join(''))
}
for (const t of TARGETS) console.log(`  ${t.name}: ${INCREMENTAL_METHOD[t.name]}`)

console.log(`\nbrowser transfer, KB on the wire (encoded bytes; documents and scripts asserted compressed)`)
console.log('page'.padEnd(10) + 'target'.padEnd(16) + col(`first ${A}`) + col(`first ${B}`) + col(`reload ${A}`) + col(`${A}->${B}`, 16))
for (const page of plan.pages) {
  for (const t of TARGETS) {
    const v = results.targets[t.name].pages[page.name]
    console.log(page.name.padEnd(10) + t.name.padEnd(16) + col(kb(v.first[A].transfer.total)) + col(kb(v.first[B].transfer.total)) + col(kb(v.warmReload.transfer.total)) + col(kb(v.localeSwitch.transfer.total) + (v.localeSwitch.correct ? '' : ' (wrong)'), 16))
  }
}
for (const t of TARGETS) {
  const seen = new Set()
  for (const v of Object.values(results.targets[t.name].pages)) {
    for (const x of [...Object.values(v.first), v.warmReload, v.localeSwitch]) Object.keys(x.transfer.encodings).forEach((k) => seen.add(k))
  }
  console.log(`  ${t.name} encodings: ${[...seen].sort().join(', ')}`)
}

console.log('\n' + 'target'.padEnd(16) + col('build') + col('.next') + col('static') + col('tables') + col('server'))
for (const t of TARGETS) {
  const r = results.targets[t.name]
  const mb = (n) => (n / 1048576).toFixed(1) + 'MB'
  console.log(t.name.padEnd(16) + col(r.buildMs == null ? '—' : (r.buildMs / 1000).toFixed(1) + 's') + col(mb(r.output.next.bytes)) + col(mb(r.output.static.bytes)) + col(mb(r.output.dialectTables.bytes) + ` (${r.output.dialectTables.files})`, 16) + col(mb(r.output.server.bytes)))
}
console.log(`\nlocale switch ${A}->${B} in one browser context: ${results.knownFailures.length ? 'KNOWN FAILURE on ' + results.knownFailures.length + ' page(s)' : 'correct on every page'}`)
for (const f of results.knownFailures) console.log(`  ${f.target} ${f.page}: ${JSON.stringify(f.clientRendered)}, errors: ${f.pageErrors.map((e) => e.slice(0, 60)).join(' | ') || 'none'}`)
console.log(`\ndialect per-page incremental gzip bound: cookie ${kb(DIALECT_PAGE_GZIP_BOUND.cookie)} KB, url ${kb(DIALECT_PAGE_GZIP_BOUND.url)} KB — within it on every page.`)
console.log(`wrote ${path.relative(repo, out)}`)
