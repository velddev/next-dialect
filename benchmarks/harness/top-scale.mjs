import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { freePort, recordTransfer, run, sleep, waitReady } from './transfer.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.join(here, '..', '..')
const top = path.join(repo, 'benchmarks', 'top')
const messagesDir = path.join(top, 'messages')
const MESSAGES_PATTERN = '{locale}/messages.json'
process.env.DIALECT_MESSAGES_PATTERN = MESSAGES_PATTERN
process.env.NEXT_TELEMETRY_DISABLED = '1'

const argv = process.argv.slice(2)
const flag = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback)
const only = flag('--only', null)?.split(',')
const skipBuild = argv.includes('--skip-build')
const out = path.resolve(repo, flag('--out', path.join(here, 'results-top.json')))

const { generate } = await import(path.join(top, 'gen.mjs'))
const { MEASURED_LOCALES, LOCALES } = await import(path.join(top, 'locales.mjs'))
const { measureTranslationBytes, overBudget } = await import(
  path.join(repo, 'packages', 'next-dialect', 'src', 'url-locale-measure.mjs')
)

const APPS_TOP = {
  today: { en: { raw: 148 * 1024, gzip: 44 * 1024 }, ar: { gzip: 56 * 1024 } },
  interimGzip: [6 * 1024, 8 * 1024],
}

const DIALECT_PAGE_GZIP_BOUND = { cookie: 10 * 1024, url: 12 * 1024 }

const NEXT_BIN = path.join(repo, 'node_modules', 'next', 'dist', 'bin', 'next')
const DIALECT_BIN = path.join(repo, 'node_modules', 'next-dialect', 'bin', 'next-dialect.mjs')

const TARGETS = [
  { name: 'next-intl', port: 4840, build: NEXT_BIN, note: 'full catalog in NextIntlClientProvider (apps/top today)' },
  { name: 'next-intl-pick', port: 4841, build: NEXT_BIN, note: "per-layout/page provider with only that route's client keys" },
  { name: 'dialect-cookie', port: 4842, build: DIALECT_BIN, note: 'next-dialect, cookie locale, proxy.js substitutes chunks' },
  { name: 'dialect-url', port: 4843, build: DIALECT_BIN, note: "next-dialect localeSource: 'url', per-segment locale tables" },
].filter((t) => !only || only.includes(t.name))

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

function serve(t) {
  freePort(t.port)
  const dir = path.join(top, t.name)
  const server = spawn(process.execPath, [NEXT_BIN, 'start', '-p', String(t.port)], {
    cwd: dir,
    env: { ...process.env, NODE_ENV: 'production' },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  return server
}

async function visit(browser, url) {
  const context = await browser.newContext()
  const page = await context.newPage()
  const recorder = await recordTransfer(context, page)
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  const response = await page.goto(url, { waitUntil: 'networkidle' })
  assert.equal(response.status(), 200, url)
  await page.waitForTimeout(300)
  const transfer = recorder.snapshot()
  const bodies = { document: '', scripts: '', tables: '' }
  let tables = 0
  for (const f of recorder.finished) {
    if (f.kind !== 'document' && f.kind !== 'script') continue
    const body = await recorder.body(f.requestId)
    assert.ok(!body.startsWith('\x1f\x8b'), `${f.url} reached the page still gzip-encoded`)
    if (f.kind === 'document') bodies.document += body
    else if (f.url.includes('/_next/static/dialect/')) {
      tables += f.bytes
      bodies.tables += body
    } else bodies.scripts += body
  }
  const pageError = await page.evaluate(() => document.body.innerText.includes('MISSING_MESSAGE'))
  await context.close()
  assert.deepEqual(pageErrors, [], `${url} threw in the browser`)
  return { transfer: { ...transfer, tables }, bodies, missingMessage: pageError }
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

const results = { measuredAt: new Date().toISOString(), locales: LOCALES.length, appsTop: APPS_TOP, bound: DIALECT_PAGE_GZIP_BOUND, catalog: {}, targets: {} }
for (const locale of MEASURED_LOCALES) {
  results.catalog[locale] = { ...bytes(JSON.stringify(catalogs[locale])), keys: leafPaths(catalogs[locale]).length }
}
results.catalog.ownKeys = Object.fromEntries(LOCALES.map((l) => [l, leafPaths(plan.catalog.messages[l]).length]))

for (const t of TARGETS) {
  const dir = path.join(top, t.name)
  const entry = { note: t.note }
  results.targets[t.name] = entry
  if (!skipBuild) {
    console.log(`  ${t.name}: building…`)
    fs.rmSync(path.join(dir, '.next'), { recursive: true, force: true })
    const started = Date.now()
    const b = run(process.execPath, [t.build, 'build'], dir)
    entry.buildMs = Date.now() - started
    assert.ok(b.ok, `${t.name} build failed\n${b.out.slice(-2000)}`)
  }
  entry.output = outputSize(dir)
}

if (results.targets['dialect-cookie']) {
  const measured = measureTranslationBytes({
    distDir: path.join(top, 'dialect-cookie', '.next'),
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

const browser = await chromium.launch()
try {
  for (const t of TARGETS) {
    const entry = results.targets[t.name]
    const server = serve(t)
    const base = `http://localhost:${t.port}`
    try {
      const bootStart = Date.now()
      assert.ok(await waitReady(base + '/en'), `${t.name} did not start`)
      entry.bootMs = Date.now() - bootStart
      entry.pages = {}
      for (const page of plan.pages) {
        entry.pages[page.name] = {}
        for (const locale of MEASURED_LOCALES) {
          const url = `${base}/${locale}${page.path ? '/' + page.path : ''}`
          const v = await visit(browser, url)
          assert.ok(!v.missingMessage, `${t.name} ${url} rendered MISSING_MESSAGE`)
          const providers = providerMessages(v.bodies.document)
          const everything = v.bodies.document + v.bodies.scripts + v.bodies.tables
          const unused = plainText(plan.unusedPaths, locale).slice(0, 40)
          const serverOnly = plainText(page.serverPaths, locale)
          const client = plainText([...plan.layout.clientPaths, ...page.clientPaths], locale)
          assert.ok(unused.length >= 20 && serverOnly.length >= 2 && client.length >= 10, 'too few probe strings')

          const record = { transfer: v.transfer, providers: providers.length }
          if (t.name.startsWith('next-intl')) {
            const json = providers.map((p) => p.json)
            record.translation = json.reduce(
              (acc, j) => ({ raw: acc.raw + Buffer.byteLength(j), gzip: acc.gzip + gz(j) }),
              { raw: 0, gzip: 0 }
            )
            const stripped = json.reduce((html, j) => {
              const escaped = htmlEscapedFlight(j)
              assert.ok(html.includes(escaped), `${t.name}: provider messages not found verbatim in the HTML`)
              return html.replace(escaped, '')
            }, v.bodies.document)
            record.translationInHtml = {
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
            record.translation = dialectPage(page, mode, locale)
            if (mode === 'url') {
              assert.ok(client.some((s) => appears(v.bodies.tables, s)), 'dialect-url: the locale tables carry the client messages')
              assert.ok(client.every((s) => !appears(v.bodies.scripts, s)), 'dialect-url: chunks are locale-neutral')
            } else {
              assert.ok(client.some((s) => appears(v.bodies.scripts, s)), 'dialect-cookie: chunks carry the substituted client messages')
            }
            assert.ok(
              record.translation.gzip <= DIALECT_PAGE_GZIP_BOUND[mode],
              `${t.name} ${page.name} ${locale}: ${record.translation.gzip} B gzip over the ${DIALECT_PAGE_GZIP_BOUND[mode]} B bound`
            )
          }
          entry.pages[page.name][locale] = record
          console.log(
            `- ${t.name.padEnd(15)} ${page.name.padEnd(9)} ${locale}  translations ${record.translation.raw}/${record.translation.gzip} B  first visit ${v.transfer.total} B (doc ${v.transfer.doc}, js ${v.transfer.js}${v.transfer.tables ? ', tables ' + v.transfer.tables : ''})`
          )
        }
      }
    } finally {
      server.kill()
      freePort(t.port)
      await sleep(500)
    }
  }
} finally {
  await browser.close()
}

fs.writeFileSync(out, JSON.stringify(results, null, 2) + '\n')

const kb = (n) => (n / 1024).toFixed(1)
const col = (s, w = 12) => String(s).padStart(w)
console.log(`\nsynthetic catalog: en ${kb(results.catalog.en.raw)} KB raw / ${kb(results.catalog.en.gzip)} KB gzip, ar ${kb(results.catalog.ar.raw)} / ${kb(results.catalog.ar.gzip)} KB (apps/top: 148/44, ar gzip 56)`)
for (const page of plan.pages) {
  for (const locale of MEASURED_LOCALES) {
    console.log(`\n${page.name} /${locale}${page.path ? '/' + page.path : ''}  (${plan.layout.clientPaths.length + page.clientPaths.length} client key paths)`)
    console.log('target'.padEnd(16) + col('i18n gzip') + col('i18n raw') + col('first gzip') + col('first doc') + col('first js'))
    for (const t of TARGETS) {
      const r = results.targets[t.name].pages[page.name][locale]
      console.log(t.name.padEnd(16) + col(kb(r.translation.gzip)) + col(kb(r.translation.raw)) + col(kb(r.transfer.total)) + col(kb(r.transfer.doc)) + col(kb(r.transfer.js)))
    }
  }
}
console.log('\n' + 'target'.padEnd(16) + col('build') + col('.next') + col('static') + col('tables') + col('server'))
for (const t of TARGETS) {
  const r = results.targets[t.name]
  const mb = (n) => (n / 1048576).toFixed(1) + 'MB'
  console.log(t.name.padEnd(16) + col(r.buildMs == null ? '—' : (r.buildMs / 1000).toFixed(1) + 's') + col(mb(r.output.next.bytes)) + col(mb(r.output.static.bytes)) + col(mb(r.output.dialectTables.bytes) + ` (${r.output.dialectTables.files})`, 16) + col(mb(r.output.server.bytes)))
}
console.log(`\nKB. i18n = translation bytes a page ships (next-intl: provider JSON; dialect: chunk/table bytes measured from the build).`)
console.log(`dialect per-page gzip bound: cookie ${kb(DIALECT_PAGE_GZIP_BOUND.cookie)} KB, url ${kb(DIALECT_PAGE_GZIP_BOUND.url)} KB — within it on every page.`)
console.log(`wrote ${path.relative(repo, out)}`)
