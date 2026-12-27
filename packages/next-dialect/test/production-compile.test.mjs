import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withDialect } from '../src/config.mjs'
import catalogs from '../src/compiler/catalog.cjs'
import icu from '../src/compiler/icu.cjs'
import literals from '../src/compiler/token-literals.cjs'
import { chunkForLocale } from '../src/chunk-name.mjs'
import { hasTokens, replaceTokens } from '../src/compiler/tokens.cjs'
import { scratchParent } from './scratch.mjs'

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
const SCRATCH = scratchParent()
const CHUNK = 'static/chunks/0aaaaaaaaaaa1.js'
const TOKENIZED = `x("\\x01plain\\x01","\\x01@locale\\x01")`
const PAGE_MANIFEST = 'server/app/[locale]/page_client-reference-manifest.js'

const dialect = (localeSource) => ({ locales: ['en', 'nl'], messages: FIXTURES, types: false, localeSource })

function compiledDist(t, chunk = TOKENIZED) {
  fs.mkdirSync(SCRATCH, { recursive: true })
  const distDir = fs.mkdtempSync(path.join(SCRATCH, 'hook-'))
  t.after(() => fs.rmSync(distDir, { recursive: true, force: true }))
  const entry = { entryJSFiles: { '[project]/app/[locale]/page': [CHUNK] } }
  const files = {
    [CHUNK]: chunk,
    [PAGE_MANIFEST]: `globalThis.__RSC_MANIFEST={"/[locale]/page":${JSON.stringify(entry)}}`,
  }
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(distDir, rel)), { recursive: true })
    fs.writeFileSync(path.join(distDir, rel), content)
  }
  return distDir
}

function snapshot(distDir) {
  const files = fs.readdirSync(distDir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  return Object.fromEntries(
    files
      .map((e) => path.join(e.parentPath, e.name))
      .sort()
      .map((file) => [path.relative(distDir, file), fs.readFileSync(file, 'utf8')])
  )
}

async function runHook(t, config, distDir) {
  const log = t.mock.method(console, 'log', () => {})
  try {
    await config.compiler.runAfterProductionCompile({ projectDir: FIXTURES, distDir })
    return log.mock.calls.map((call) => call.arguments.join(' '))
  } finally {
    log.mock.restore()
  }
}

const missingReports = (lines) => lines.filter((line) => /nl is missing 1 key\(s\), using en: onlyInEn$/.test(line))

test('cookie mode: reports missing keys once and only marks the chunk with messages in its name and references', async (t) => {
  const distDir = compiledDist(t)
  const before = snapshot(distDir)
  const lines = await runHook(t, withDialect({}, dialect('cookie')), distDir)
  assert.equal(missingReports(lines).length, 1)
  assert.equal(lines.length, 1)
  const name = CHUNK.split('/').pop().replace('.js', '')
  const mark = (text) => text.replaceAll(name, name + '~locale')
  const marked = Object.entries(before).map(([file, content]) => [mark(file), file === CHUNK ? content : mark(content)])
  assert.deepEqual(snapshot(distDir), Object.fromEntries(marked))
})

test('url mode: reports missing keys and leaves neutral chunks, tables and manifest', async (t) => {
  const distDir = compiledDist(t)
  const lines = await runHook(t, withDialect({ distDir }, dialect('url')), distDir)
  assert.equal(missingReports(lines).length, 1)
  const files = snapshot(distDir)
  const manifest = JSON.parse(files['dialect-url-locale.json'])
  const served = manifest.servedAs[CHUNK.replace('static/', '')]
  assert.ok(files['static/' + served].includes('self.__DIALECT__.g('))
  assert.ok(files[PAGE_MANIFEST].includes(served))
  assert.equal(files[CHUNK], undefined)
  for (const [file, content] of Object.entries(files)) assert.ok(!hasTokens(content), file)
  for (const base of Object.values(manifest.bases)) {
    assert.ok(Object.keys(files).some((file) => ('/_next/' + file).startsWith(base)), base)
  }
  const written = Object.keys(files).filter((file) => !file.startsWith('static/')).sort()
  assert.deepEqual(written, ['dialect-url-locale.json', PAGE_MANIFEST])
})

test('url mode parses each chunk once and loads no more catalogs for more chunks', async (t) => {
  const neutralize = t.mock.method(literals, 'neutralizeTokens')
  const load = t.mock.method(catalogs, 'loadResolved')
  const work = async (extraChunks) => {
    const distDir = compiledDist(t)
    const contents = [TOKENIZED, ...Array.from({ length: extraChunks }, (_, i) => `${TOKENIZED};${i}`)]
    contents.slice(1).forEach((content, i) => fs.writeFileSync(path.join(distDir, `static/chunks/0bbbbbbbbbbb${i}.js`), content))
    neutralize.mock.resetCalls()
    load.mock.resetCalls()
    await runHook(t, withDialect({ distDir }, dialect('url')), distDir)
    const parsed = neutralize.mock.calls.map((call) => call.arguments[0])
    assert.deepEqual(parsed.sort(), contents.sort())
    return load.mock.callCount()
  }
  assert.equal(await work(5), await work(0))
})

test("the app's own hook runs after dialect, on the files that ship, with Next's metadata", async (t) => {
  const distDir = compiledDist(t)
  const seen = []
  const userHook = async (metadata) => seen.push({ metadata, files: snapshot(metadata.distDir) })
  const userCompiler = { removeConsole: true, runAfterProductionCompile: userHook }
  const config = withDialect({ distDir, compiler: userCompiler }, dialect('url'))
  assert.equal(config.compiler.removeConsole, true)
  assert.equal(userCompiler.runAfterProductionCompile, userHook)
  await runHook(t, config, distDir)
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].metadata, { projectDir: FIXTURES, distDir })
  assert.deepEqual(seen[0].files, snapshot(distDir))
  assert.ok(seen[0].files['dialect-url-locale.json'])
})

test("a failure in the app's own hook fails the build", async (t) => {
  const compiler = { runAfterProductionCompile: async () => { throw new Error('upload failed') } }
  await assert.rejects(runHook(t, withDialect({ compiler }, dialect('cookie')), compiledDist(t)), /upload failed/)
})

test("an emit error rejects before the app's own hook and leaves the chunks as built", async (t) => {
  const broken = 'tag`pre \\x01plain\\x01`'
  const distDir = compiledDist(t, broken)
  let userRan = false
  const compiler = { runAfterProductionCompile: async () => { userRan = true } }
  await assert.rejects(runHook(t, withDialect({ distDir, compiler }, dialect('url')), distDir), /url locale build failed[\s\S]*tagged template/)
  assert.equal(userRan, false)
  assert.equal(snapshot(distDir)[CHUNK], broken)
})

function compiledApp(t) {
  const app = fs.mkdtempSync(path.join(SCRATCH, 'app-'))
  t.after(() => fs.rmSync(app, { recursive: true, force: true }))
  const distDir = path.join(app, '.next')
  fs.cpSync(compiledDist(t), distDir, { recursive: true })
  const configure = (run) => {
    const cwd = t.mock.method(process, 'cwd', () => app)
    try {
      return run()
    } finally {
      cwd.mock.restore()
    }
  }
  return { distDir, configure }
}

for (const localeSource of [undefined, 'cookie', 'url']) {
  test(`static export under plain next build, localeSource ${localeSource}: tables for every locale, whatever distDir names`, async (t) => {
    const { distDir, configure } = compiledApp(t)
    const config = configure(() => withDialect({ output: 'export', distDir: 'site', basePath: '/docs' }, dialect(localeSource)))
    assert.equal(process.env.DIALECT_LOCALE_SOURCE, 'url')
    assert.equal(process.env.DIALECT_STATIC_EXPORT, '1')
    assert.equal(process.env.DIALECT_DIST_DIR, distDir)
    const lines = await runHook(t, config, distDir)
    assert.equal(missingReports(lines).length, 1)
    assert.doesNotMatch(lines.join('\n'), /next start/)
    const files = snapshot(distDir)
    const { bases } = JSON.parse(files['dialect-url-locale.json'])
    assert.deepEqual(Object.keys(bases), ['en', 'nl'])
    for (const [file, content] of Object.entries(files)) assert.ok(!hasTokens(content), file)
    for (const base of Object.values(bases)) {
      assert.ok(base.startsWith('/docs/_next/static/dialect/'), base)
      assert.ok(Object.keys(files).some((file) => ('/docs/_next/' + file).startsWith(base)), base)
    }
  })
}

test('the hook keeps its settings when a plugin rebuilds the config without symbol keys', async (t) => {
  const withPlugin = (config) => Object.fromEntries(Object.entries({ ...config, env: { PLUGIN: '1' } }))
  const distDir = compiledDist(t)
  const config = withPlugin(withDialect({ distDir }, dialect('url')))
  assert.deepEqual(Object.getOwnPropertySymbols(config), [])
  await runHook(t, config, distDir)
  assert.ok(snapshot(distDir)['dialect-url-locale.json'])
})

test('url mode fails the build when the runtime would look for the tables in another folder', async (t) => {
  const distDir = compiledDist(t)
  const before = snapshot(distDir)
  await assert.rejects(runHook(t, withDialect({}, dialect('url')), distDir), /Run next from the app folder/)
  assert.deepEqual(snapshot(distDir), before)
})

const PAGE_TRACE = 'server/app/[locale]/page.js.nft.json'
const ROUTE_TRACE = 'server/app/feed/route.js.nft.json'
const PROXY_TRACE = 'server/middleware.js.nft.json'
const TRACED = { version: 1, files: ['../chunks/runtime.js'], fileHashes: ['abc'] }

function tracedDist(t, traces) {
  const distDir = compiledDist(t)
  for (const rel of traces) {
    fs.mkdirSync(path.dirname(path.join(distDir, rel)), { recursive: true })
    fs.writeFileSync(path.join(distDir, rel), JSON.stringify(TRACED))
  }
  return distDir
}

function tracedFiles(distDir, rel) {
  const trace = path.join(distDir, rel)
  const { files, ...rest } = JSON.parse(fs.readFileSync(trace, 'utf8'))
  assert.deepEqual(rest, { version: 1, fileHashes: ['abc'] })
  assert.equal(files[0], TRACED.files[0])
  return files.slice(1).map((file) => path.resolve(path.dirname(trace), file))
}

const CATALOGS = ['en.json', 'nl.json'].map((name) => path.join(FIXTURES, name))

async function runFromApp(t, output, localeSource, distDir) {
  const cwd = t.mock.method(process, 'cwd', () => FIXTURES)
  try {
    return await runHook(t, withDialect({ output, distDir }, dialect(localeSource)), distDir)
  } finally {
    cwd.mock.restore()
  }
}

test('every page, route handler and proxy trace lists the catalogs, and no static file outside standalone', async (t) => {
  const traces = [PAGE_TRACE, ROUTE_TRACE, PROXY_TRACE]
  const distDir = tracedDist(t, traces)
  await runFromApp(t, undefined, 'cookie', distDir)
  for (const rel of traces) assert.deepEqual(tracedFiles(distDir, rel), CATALOGS, rel)
})

test('url mode traces also list the manifest', async (t) => {
  const distDir = tracedDist(t, [PAGE_TRACE])
  await runFromApp(t, undefined, 'url', distDir)
  assert.deepEqual(tracedFiles(distDir, PAGE_TRACE), [...CATALOGS, path.join(distDir, 'dialect-url-locale.json')])
})

for (const localeSource of ['cookie', 'url']) {
  test(`standalone, ${localeSource} mode: one trace lists every static file that ships`, async (t) => {
    const distDir = tracedDist(t, [PAGE_TRACE, PROXY_TRACE])
    await runFromApp(t, 'standalone', localeSource, distDir)
    const shipped = Object.keys(snapshot(path.join(distDir, 'static'))).map((rel) => path.join(distDir, 'static', rel))
    const listed = (rel) => tracedFiles(distDir, rel).filter((file) => file.startsWith(path.join(distDir, 'static')))
    assert.deepEqual(listed(PROXY_TRACE).sort(), shipped.sort())
    assert.deepEqual(listed(PAGE_TRACE), [])
  })
}

test('standalone, url mode: pages sharing a content hash are traced under their new names only', async (t) => {
  const HASH = '94e866c009073027'
  const page = (dir) => `static/chunks/app/[locale]/${dir}page-${HASH}.js`
  const shared = {
    [page('')]: TOKENIZED,
    [page('feed/')]: TOKENIZED + ';2',
    [`static/chunks/56-${HASH}.js`]: 'plain()',
    [`static/chunks/56-${HASH}.js.map`]: '{}',
  }
  const distDir = tracedDist(t, [PAGE_TRACE, PROXY_TRACE])
  for (const [rel, content] of Object.entries(shared)) {
    fs.mkdirSync(path.dirname(path.join(distDir, rel)), { recursive: true })
    fs.writeFileSync(path.join(distDir, rel), content)
  }
  const alreadyTraced = path.posix.relative(path.posix.dirname(PAGE_TRACE), page('feed/'))
  fs.writeFileSync(path.join(distDir, PAGE_TRACE), JSON.stringify({ ...TRACED, files: [...TRACED.files, alreadyTraced] }))
  await runFromApp(t, 'standalone', 'url', distDir)
  const { servedAs } = JSON.parse(fs.readFileSync(path.join(distDir, 'dialect-url-locale.json'), 'utf8'))
  const served = (rel) => path.join(distDir, 'static', servedAs[rel.replace('static/', '')])
  const listed = tracedFiles(distDir, PROXY_TRACE)
  assert.notEqual(served(page('')), path.join(distDir, page('')))
  for (const rel of [page(''), page('feed/')]) assert.ok(listed.includes(served(rel)), rel)
  assert.ok(tracedFiles(distDir, PAGE_TRACE).includes(served(page('feed/'))))
  for (const file of [...listed, ...tracedFiles(distDir, PAGE_TRACE)]) {
    assert.ok(!file.includes(HASH), file)
    assert.ok(fs.existsSync(file), file)
  }
  assert.equal(listed.filter((file) => /56-[0-9a-f]{16}\.js(\.map)?$/.test(file)).length, 2)
})

test('running the hook again on its own output adds nothing twice', async (t) => {
  const distDir = tracedDist(t, [PAGE_TRACE])
  await runFromApp(t, 'standalone', 'cookie', distDir)
  const once = tracedFiles(distDir, PAGE_TRACE)
  await runFromApp(t, 'standalone', 'cookie', distDir)
  assert.deepEqual(tracedFiles(distDir, PAGE_TRACE), once)
})

test('standalone fails the build when next runs from outside the app folder', async (t) => {
  const distDir = tracedDist(t, [PAGE_TRACE])
  const before = snapshot(distDir)
  await assert.rejects(runHook(t, withDialect({ output: 'standalone' }, dialect('cookie')), distDir), /standalone server starts in the app folder/)
  assert.deepEqual(snapshot(distDir), before)
})

for (const output of [undefined, 'export']) {
  test(`${output || 'server'} build: fails once, naming every broken message with its key, locale, file and problem`, async (t) => {
    const messages = savedMessages(t, 'broken-', {
      en: { fine: '{n, plural, other {#}}', gone: 'Bye {', nested: { title: 'Hi {two words}' } },
      nl: { fine: '{n, plural, one {# appel} other {# appels}' },
    })
    const distDir = compiledDist(t)
    const before = snapshot(distDir)
    const config = withDialect({ output }, { ...dialect('url'), messages })
    await assert.rejects(runHook(t, config, distDir), ({ message }) => {
      const lines = message.split('\n').filter((line) => line.startsWith('  '))
      assert.equal(lines.length, 3, message)
      assert.match(lines[0], /en\.json \(en\) "gone": a "\{" has no matching "\}" at character 5 in "Bye \{"$/)
      assert.match(lines[1], /en\.json \(en\) "nested\.title": "\{" is not followed by an argument name at character 4 /)
      assert.match(lines[2], /nl\.json \(nl\) "fine": a "\{" has no matching "\}" at character 1 /)
      return true
    })
    assert.deepEqual(snapshot(distDir), before)
  })
}

function savedMessages(t, prefix, catalogs) {
  fs.mkdirSync(SCRATCH, { recursive: true })
  const messages = fs.mkdtempSync(path.join(SCRATCH, prefix))
  t.after(() => fs.rmSync(messages, { recursive: true, force: true }))
  for (const [locale, catalog] of Object.entries(catalogs)) fs.writeFileSync(path.join(messages, `${locale}.json`), JSON.stringify(catalog))
  return messages
}

function warnings(t) {
  const warn = t.mock.method(console, 'warn', () => {})
  return () => warn.mock.calls.map((call) => call.arguments.join(' ')).filter((line) => line.includes('`timeZone`'))
}

function datedMessages(t) {
  return savedMessages(t, 'dated-', {
    en: { plain: 'Text', opened: '{n, plural, other {<b>{at, time}</b>}}', closed: 'Closed {at}' },
    nl: { plain: 'Tekst', closed: 'Dicht {at,\n\u200e date}' },
  })
}

for (const output of [undefined, 'export']) {
  test(`${output || 'server'} build: date messages without a timeZone are reported in one warning`, async (t) => {
    const lines = warnings(t)
    const { distDir, configure } = compiledApp(t)
    const config = configure(() => withDialect({ output }, { ...dialect('cookie'), messages: datedMessages(t) }))
    assert.deepEqual(lines(), [])
    await runHook(t, config, distDir)
    assert.equal(lines().length, 1)
    assert.match(lines()[0], /2 message\(s\).*Affected: opened, closed$/)
  })
}

test('the time zone check parses only messages that can hold a date or time', async (t) => {
  const lines = warnings(t)
  const analyze = t.mock.method(icu, 'analyze')
  const loadResolved = t.mock.method(catalogs, 'loadResolved')
  await runHook(t, withDialect({}, { ...dialect('cookie'), messages: datedMessages(t) }), compiledDist(t))
  assert.equal(loadResolved.mock.callCount(), 0)
  assert.equal(lines().length, 1)
  const parsed = analyze.mock.calls.map((call) => call.arguments[0])
  assert.equal(parsed.length, 3)
  assert.ok(!parsed.includes('Text') && !parsed.includes('Closed {at}'))
})

test('the time zone check visits a translated date even when the default has no dates', async (t) => {
  const lines = warnings(t)
  const messages = savedMessages(t, 'translated-date-', {
    en: { plain: 'Text', opened: 'Open' },
    nl: { opened: 'Open sinds {at, date}' },
  })
  const analyze = t.mock.method(icu, 'analyze')
  await runHook(t, withDialect({}, { ...dialect('cookie'), messages }), compiledDist(t))
  assert.equal(analyze.mock.callCount(), 1)
  assert.match(lines()[0], /Affected: opened$/)
})

test('no time zone warning when one is set, or when no message formats a date', async (t) => {
  const lines = warnings(t)
  const messages = datedMessages(t)
  await runHook(t, withDialect({}, { ...dialect('cookie'), messages, timeZone: 'UTC' }), compiledDist(t))
  await runHook(t, withDialect({}, dialect('cookie')), compiledDist(t))
  assert.deepEqual(lines(), [])
})

test('every build rejects a message holding the sentinel, in the default locale or another', async (t) => {
  const clean = { hi: 'Hi' }
  const poisoned = { hi: 'Hi \u0001' }
  for (const localeSource of ['cookie', 'url']) {
    for (const [locale, catalogsByLocale] of [['en', { en: poisoned, nl: clean }], ['nl', { en: clean, nl: poisoned }]]) {
      const distDir = compiledDist(t)
      const messages = path.join(distDir, 'messages')
      fs.mkdirSync(messages)
      for (const [name, content] of Object.entries(catalogsByLocale)) fs.writeFileSync(path.join(messages, name + '.json'), JSON.stringify(content))
      const config = withDialect({ distDir }, { ...dialect(localeSource), messages, timeZone: 'UTC' })
      await assert.rejects(runHook(t, config, distDir), new RegExp(`${locale}: message "hi" contains the compiler sentinel`))
    }
  }
})

test('the checks after compiling load each catalog once and share it', async (t) => {
  const messages = path.join(compiledDist(t), 'messages')
  fs.mkdirSync(messages)
  const locales = ['en', 'nl', 'de', 'fr']
  for (const locale of locales) fs.writeFileSync(path.join(messages, locale + '.json'), '{"plain":"Hi"}')
  const load = t.mock.method(catalogs, 'loadLocale')
  const loadResolved = t.mock.method(catalogs, 'loadResolved')
  await runHook(t, withDialect({}, { ...dialect('cookie'), locales, messages, timeZone: 'UTC' }), compiledDist(t))
  assert.deepEqual(load.mock.calls.map((call) => call.arguments[1]), locales)
  assert.equal(loadResolved.mock.callCount(), 0)
})

for (const mode of ['cookie', 'url']) {
  test(`${mode} rejects a custom name before rewriting unrelated code`, async (t) => {
    const distDir = compiledDist(t)
    fs.writeFileSync(path.join(distDir, 'static/chunks/dashboard.js'), TOKENIZED)
    fs.writeFileSync(path.join(distDir, 'static/chunks/shared.js'), 'const dashboard = 1')
    const before = snapshot(distDir)
    await assert.rejects(runHook(t, withDialect({ distDir }, dialect(mode)), distDir), /dashboard\.js: .*include a content hash/)
    assert.deepEqual(snapshot(distDir), before)
  })

  test(`${mode} keeps its catalog pattern and time zone after another configuration`, async (t) => {
    const distDir = tracedDist(t, [PAGE_TRACE])
    const messages = savedMessages(t, 'custom-', { 'app-en': { plain: '{at, date}' }, 'app-nl': {} })
    const integrity = 'server/subresource-integrity-manifest.json'
    fs.writeFileSync(path.join(distDir, integrity), JSON.stringify({ [CHUNK]: 'sha256-old' }))
    const config = withDialect({ distDir }, {
      ...dialect(mode), messages, messagesPattern: 'app-{locale}.json', timeZone: 'UTC',
    })
    withDialect({}, { ...dialect(mode), timeZone: 'Europe/Amsterdam' })
    await runHook(t, config, distDir)
    assert.deepEqual(tracedFiles(distDir, PAGE_TRACE).slice(0, 2), ['app-en', 'app-nl'].map((name) => path.join(messages, name + '.json')))
    const files = snapshot(distDir)
    if (mode === 'url') {
      const tables = Object.entries(files).filter(([file]) => file.startsWith('static/') && file.endsWith('.js'))
      assert.ok(tables.some(([, content]) => content.includes('UTC')))
      assert.ok(tables.every(([, content]) => !content.includes('Europe/Amsterdam')))
    } else {
      const digest = JSON.parse(files[integrity])[CHUNK.replace('.js', '~nl.js')]
      const { out } = replaceTokens(TOKENIZED, { catalog: { plain: '{at, date}' }, locale: 'nl', timeZone: 'UTC' })
      assert.match(out, /UTC/)
      assert.equal(digest, 'sha256-' + createHash('sha256').update(out).digest('base64'))
    }
  })
}

test('cookie rejects unknown tokens before marking any chunk', async (t) => {
  const distDir = compiledDist(t)
  fs.writeFileSync(path.join(distDir, 'static/chunks/73f4ece36f61b1be.js'), TOKENIZED.replace('plain', 'missing.key'))
  const before = snapshot(distDir)
  await assert.rejects(runHook(t, withDialect({}, dialect('cookie')), distDir), /en chunks\/73f4ece36f61b1be.js: unknown message key "missing.key"/)
  assert.deepEqual(snapshot(distDir), before)
})

test('cookie preserves tildes in webpack names when marking and switching locales', async (t) => {
  const distDir = compiledDist(t)
  const name = 'vendors~common-1234567890abcdef'
  fs.writeFileSync(path.join(distDir, `static/chunks/${name}.js`), TOKENIZED.replace('plain', 'onlyInEn'))
  await runHook(t, withDialect({}, dialect('cookie')), distDir)
  assert.equal(snapshot(distDir)[`static/chunks/${name}~locale.js`], TOKENIZED.replace('plain', 'onlyInEn'))
  assert.equal(chunkForLocale(name + '.js', 'nl'), name + '.js')
  assert.equal(chunkForLocale(name + '~fr.js', 'nl'), name + '~fr.js')
  assert.equal(chunkForLocale(name + '~en.js?v=1', 'nl'), name + '~nl.js?v=1')
})

test('URL tables leave dates without a time zone when only the next config sets one', async (t) => {
  const distDir = compiledDist(t)
  const messages = savedMessages(t, 'date-', { en: { plain: '{at, date}' }, nl: {} })
  const config = withDialect({ distDir }, { ...dialect('url'), messages })
  withDialect({}, { ...dialect('url'), timeZone: 'Europe/Amsterdam' })
  const lines = warnings(t)
  await runHook(t, config, distDir)
  assert.equal(lines().length, 1)
  assert.doesNotMatch(Object.values(snapshot(distDir)).join('\n'), /Europe\/Amsterdam/)
})
