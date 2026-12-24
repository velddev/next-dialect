import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import {
  compactJson,
  compareWithNoChange,
  compressedBytes,
  editedValue,
  giveCommonTexts,
  LAYOUTS,
  mean,
  orderedVisits,
  pageWithTables,
  parseTable,
  refetchAfterEdit,
  refetchWithOneHashOverAllTables,
  repeatsInCookieChunks,
  repeatsInTables,
  segmentsOfPage,
  tableAddress,
  visitCost,
} from './string-layouts.mjs'
import { run } from './transfer.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.join(here, '..', '..')
const app = path.join(repo, 'benchmarks', 'large-app')
const messagesDir = path.join(app, 'messages')
const snapshots = path.join(app, '.dialect', 'repeated-strings')
process.env.DIALECT_MESSAGES_PATTERN = '{locale}/messages.json'
process.env.NEXT_TELEMETRY_DISABLED = '1'

const argv = process.argv.slice(2)
const flag = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback)
const skipBuild = argv.includes('--skip-build')
const buildOnly = argv.includes('--build-only')
const workers = Number(flag('--workers', 4))
assert.ok(workers >= 1, '--workers takes a number of at least 1')
const out = path.resolve(repo, flag('--out', path.join(here, 'repeated-strings.json')))

const { generate } = await import(path.join(app, 'gen.mjs'))
const { MEASURED_LOCALES, LOCALES, DEFAULT_LOCALE } = await import(path.join(app, 'locales.mjs'))
const source = path.join(repo, 'packages', 'next-dialect', 'src')
const { ancestorEntries, chunkId, manifestPath, readSegmentChunks, segmentGroups, tableKeys, TABLE_DIR } = await import(path.join(source, 'url-locale.mjs'))
const { emitUrlLocaleAssets, scanTokenizedChunks } = await import(path.join(source, 'url-locale-build.mjs'))
const catalogs = createRequire(import.meta.url)(path.join(source, 'compiler', 'catalog.cjs'))

const BUNDLERS = ['turbopack', 'webpack']
const TARGETS = ['dialect-url', 'dialect-cookie']
const VISIT_LENGTHS = [2, 3, 4]
const WHOLE_VISIT = 4
const COMMON_TEXT_SHARES = [0.15, 0.3, 0.5]
const EDIT_EVERY_NTH_KEY = 8
const MEASURED = 'measured from the build'
const CALCULATED = 'calculated from built files'

const plan = isMainThread ? generate() : workerData.plan
const snapshotDir = (bundler, target) => path.join(snapshots, `${bundler}-${target}`)

async function buildAndKeep(bundler, target) {
  const dir = path.join(app, target)
  fs.rmSync(path.join(dir, '.next'), { recursive: true, force: true })
  console.log(`${target}: building with ${bundler}`)
  const next = path.join(repo, 'node_modules', 'next', 'dist', 'bin', 'next')
  const built = await run(process.execPath, [next, 'build', `--${bundler}`], dir)
  assert.ok(built.ok, `${target} build failed\n${built.out.slice(-2000)}`)
  const kept = snapshotDir(bundler, target)
  fs.rmSync(kept, { recursive: true, force: true })
  for (const part of ['static', path.join('server', 'app')]) fs.cpSync(path.join(dir, '.next', part), path.join(kept, part), { recursive: true })
  if (fs.existsSync(manifestPath(path.join(dir, '.next')))) fs.copyFileSync(manifestPath(path.join(dir, '.next')), manifestPath(kept))
}

if (isMainThread) for (const bundler of BUNDLERS) {
  for (const target of TARGETS) {
    if (!skipBuild) await buildAndKeep(bundler, target)
    assert.ok(fs.existsSync(snapshotDir(bundler, target)), `no kept ${bundler} build of ${target}; run without --skip-build`)
  }
}
if (buildOnly) process.exit(0)

function routesOf(groups, pageEntries, htmlOf) {
  return Object.fromEntries(
    plan.pages.map((page) => {
      const entry = pageEntries.find((e) => e.replace(/^.*\/?\[locale\]\/?/, '').replace(/\/?page$/, '') === page.route)
      assert.ok(entry, `no build entry for ${page.name}`)
      return [page.name, { segments: segmentsOfPage(groups, entry), html: htmlOf(page) }]
    })
  )
}

const isPage = (entry) => /\[locale\]\/(.*\/)?page$/.test(entry)

function pageReader(distDir) {
  const staticDir = path.join(distDir, 'static')
  const [buildId, ...others] = fs.readdirSync(staticDir).filter((name) => fs.existsSync(path.join(staticDir, name, '_buildManifest.js')))
  assert.ok(buildId && !others.length, 'one random build id per build')
  const sameIdInEveryBuild = 'build-id'.padEnd(buildId.length, '-')
  return (locale, page) => {
    const html = fs.readFileSync(path.join(distDir, 'server', 'app', `${locale}${page.path ? '/' + page.path : ''}.html`), 'utf8')
    assert.ok(html.includes(buildId), `${page.name} names its build id`)
    return html.replaceAll(buildId, sameIdInEveryBuild)
  }
}

function readUrlBuild(distDir) {
  const readPage = pageReader(distDir)
  const manifest = JSON.parse(fs.readFileSync(manifestPath(distDir), 'utf8'))
  const staticFile = (rel) => fs.readFileSync(path.join(distDir, 'static', rel), 'utf8')
  const bodyAt = (address) => staticFile(address.replace(/#.*$/, '').replace('/_next/static/', ''))
  assert.ok(Object.values(manifest.chunkTables).every((late) => !Object.keys(late).length), 'the generated app has no lazy string chunks')
  const chunkKeys = Object.fromEntries(Object.entries(manifest.chunks).map(([rel, keys]) => [rel, tableKeys(keys)]))
  const code = Object.fromEntries(Object.keys(chunkKeys).map((rel) => [rel, staticFile(manifest.servedAs[rel])]))
  const values = Object.fromEntries(
    LOCALES.map((locale) => {
      const own = {}
      for (const [entry, address] of Object.entries(manifest.tables[locale])) {
        const listed = parseTable(bodyAt(address))
        manifest.groups[entry].forEach((rel, i) => {
          assert.equal(listed[i][0], chunkId(rel))
          chunkKeys[rel].forEach((key, k) => (own[key] = listed[i][1][k]))
        })
      }
      return [locale, own]
    })
  )
  const htmlOf = (page) => Object.fromEntries(MEASURED_LOCALES.map((locale) => [locale, readPage(locale, page)]))
  const build = { chunkKeys, code, groups: manifest.groups, routes: routesOf(manifest.groups, Object.keys(manifest.groups).filter(isPage), htmlOf) }

  for (const locale of MEASURED_LOCALES) {
    const layout = LAYOUTS.noChange(build, values, locale)
    for (const [entry, table] of Object.entries(layout.tables)) {
      const address = manifest.tables[locale][entry]
      assert.equal(table.body, bodyAt(address), `the modelled table of ${entry} is not the built one`)
      assert.equal(tableAddress(locale, table), address)
    }
    for (const [name, route] of Object.entries(build.routes)) {
      const addresses = route.segments.map((entry) => manifest.tables[locale][entry])
      for (const address of addresses) assert.ok(route.html[locale].includes(address), `${name} does not load ${address}`)
      assert.equal(pageWithTables(route.html[locale], addresses), route.html[locale], `${name}: page references not reproduced`)
    }
  }
  return { build, values, manifest }
}

function readCookieBuild(distDir) {
  const chunks = scanTokenizedChunks(distDir)
  const chunkKeys = Object.fromEntries(chunks.map(({ rel, neutral }) => [rel, tableKeys(neutral.keys)]))
  const segments = readSegmentChunks(distDir)
  const groups = segmentGroups(segments, chunkKeys)
  return {
    chunkKeys,
    code: Object.fromEntries(chunks.map(({ rel, content }) => [rel, content])),
    groups,
    routes: routesOf(groups, Object.keys(segments).filter(isPage), () => ({})),
  }
}

const routeNames = plan.pages.map((page) => page.name)
const visitsOf = (length) => orderedVisits(routeNames, length)
const allRoutes = () => routeNames.map((route) => [route])

const perRouteAndVisit = (measure) => ({
  perRoute: Object.fromEntries(routeNames.map((route) => [route, measure([route])])),
  meanOfVisits: Object.fromEntries(VISIT_LENGTHS.map((length) => [`${length}Pages`, mean(visitsOf(length).map(measure))])),
})

const mapLayouts = (measure) => Object.fromEntries(Object.entries(LAYOUTS).map(([name, arrange]) => [name, measure(arrange, name)]))

function changedKeys(build) {
  return [...new Set(Object.values(build.chunkKeys).flat())].sort().filter((_, i) => i % EDIT_EVERY_NTH_KEY === 0)
}

function measureOptions(build, values, locale) {
  const noChange = LAYOUTS.noChange(build, values, locale)
  const keys = changedKeys(build)
  const wholeVisit = visitsOf(WHOLE_VISIT)[0]
  return mapLayouts((arrange, name) => {
    const layout = arrange(build, values, locale)
    const compared = (visit) => compareWithNoChange(visitCost(build, layout, locale, visit), visitCost(build, noChange, locale, visit))
    const invalidated = keys.map((key) => refetchAfterEdit(build, arrange, values, locale, wholeVisit, key))
    return {
      figures: name === 'noChange' ? { tables: MEASURED, unusedStrings: CALCULATED, invalidatedByOneChangedMessage: CALCULATED } : CALCULATED,
      ...perRouteAndVisit(compared),
      invalidatedByOneChangedMessage: { meanOverChangedMessages: mean(invalidated), mostTables: Math.max(...invalidated.map((r) => r.tableRequests)) },
    }
  })
}

function plainKeysOf(build, values) {
  const shipped = [...new Set(Object.values(build.chunkKeys).flat())].sort()
  return shipped.filter((key) => plan.catalog.meta[key]?.kind === 'plain' && LOCALES.every((locale) => typeof values[locale][key] === 'string'))
}

function commonTexts(localeCatalogs) {
  const candidates = plan.unusedPaths.filter((key) => plan.catalog.meta[key]?.kind === 'plain')
  const ofLength = (min, max, count) => candidates.filter((key) => {
    const { length } = localeCatalogs[DEFAULT_LOCALE][key]
    return length >= min && length <= max
  }).slice(0, count)
  const keys = [...ofLength(3, 14, 40), ...ofLength(25, 60, 15)]
  assert.equal(keys.length, 55)
  return keys.map((key) => Object.fromEntries(LOCALES.map((locale) => [locale, localeCatalogs[locale][key]])))
}

function shareOfRepeatedText(build, values, locale) {
  const keys = [...new Set(Object.values(build.chunkKeys).flat())]
  const uses = new Map()
  for (const key of keys) uses.set(JSON.stringify(values[locale][key]), (uses.get(JSON.stringify(values[locale][key])) || 0) + 1)
  return Math.round((keys.filter((key) => uses.get(JSON.stringify(values[locale][key])) > 1).length / keys.length) * 1000) / 1000
}

function measureCommonTexts(build, values, locale, texts) {
  const plainKeys = plainKeysOf(build, values)
  return Object.fromEntries(
    COMMON_TEXT_SHARES.map((share) => {
      const changed = giveCommonTexts(values, plainKeys, texts, share)
      const noChange = LAYOUTS.noChange(build, changed, locale)
      const meanOf = (visits, measure) => mean(visits.map(measure))
      return [
        share,
        {
          figures: CALCULATED,
          shareOfStringsWhoseTextIsRepeated: shareOfRepeatedText(build, changed, locale),
          repeats: {
            meanOfRoutes: meanOf(allRoutes(), (visit) => repeatsInTables(build, changed[locale], locale, visit)),
            meanOf4PageVisits: meanOf(visitsOf(WHOLE_VISIT), (visit) => repeatsInTables(build, changed[locale], locale, visit)),
          },
          options: mapLayouts((arrange) => {
            const layout = arrange(build, changed, locale)
            const compared = (visit) => compareWithNoChange(visitCost(build, layout, locale, visit), visitCost(build, noChange, locale, visit))
            return { meanOfRoutes: meanOf(allRoutes(), compared), meanOf4PageVisits: meanOf(visitsOf(WHOLE_VISIT), compared) }
          }),
        },
      ]
    })
  )
}

function measureReturningVisit(build, values, locale) {
  const keys = changedKeys(build)
  const over = (visits, refetch) => mean(visits.flatMap((visit) => keys.map((key) => refetch(visit, key))))
  const layouts = {
    oneHashPerTable: (visit, key) => refetchAfterEdit(build, LAYOUTS.noChange, values, locale, visit, key),
    oneHashOverAllTablesOfTheLocale: (visit, key) => refetchWithOneHashOverAllTables(build, values, locale, visit, key),
  }
  return Object.fromEntries(
    Object.entries(layouts).map(([name, refetch]) => [
      name,
      {
        figures: CALCULATED,
        sameRouteAgain: Object.fromEntries(routeNames.map((route) => [route, over([[route]], refetch)])),
        same4PageVisitAgain: over([routeNames], refetch),
      },
    ])
  )
}

function rerunTableStepAfterOneChange(bundler, manifest, changedMessages, key) {
  const from = snapshotDir(bundler, 'dialect-url')
  const distDir = path.join(snapshots, `${bundler}-changed`)
  fs.rmSync(distDir, { recursive: true, force: true })
  fs.cpSync(from, distDir, { recursive: true })
  const defaultMessages = path.join(DEFAULT_LOCALE, 'messages.json')
  const messages = JSON.parse(fs.readFileSync(path.join(messagesDir, defaultMessages), 'utf8'))
  const parts = key.split('.')
  const owner = parts.slice(0, -1).reduce((node, part) => node[part], messages)
  owner[parts.at(-1)] = editedValue(owner[parts.at(-1)])
  fs.writeFileSync(path.join(changedMessages, defaultMessages), JSON.stringify(messages))
  emitUrlLocaleAssets({ distDir, messages: changedMessages, locales: LOCALES, defaultLocale: DEFAULT_LOCALE })
  const after = JSON.parse(fs.readFileSync(manifestPath(distDir), 'utf8'))
  assert.deepEqual(after.servedAs, manifest.servedAs, 'a changed message renames no code chunk')
  const addresses = (tables) => Object.values(tables[DEFAULT_LOCALE])
  const changed = addresses(after.tables).filter((address) => !addresses(manifest.tables).includes(address))
  return changed.map((address) => fs.readFileSync(path.join(distDir, 'static', TABLE_DIR, path.basename(address.replace(/#.*$/, ''))), 'utf8'))
}

function checkEditModel(bundler, { build, values, manifest }) {
  const changedMessages = path.join(snapshots, `${bundler}-changed-messages`)
  fs.rmSync(changedMessages, { recursive: true, force: true })
  fs.cpSync(messagesDir, changedMessages, { recursive: true })
  const everyVisit = routeNames
  const plainKeys = plainKeysOf(build, values)
  const rels = [...new Set(Object.values(build.groups).flat())]
  const keys = rels.map((rel) => plainKeys.find((key) => build.chunkKeys[rel].includes(key)))
  return keys.map((key) => {
    const bodies = rerunTableStepAfterOneChange(bundler, manifest, changedMessages, key)
    const modelled = refetchAfterEdit(build, LAYOUTS.noChange, values, DEFAULT_LOCALE, everyVisit, key)
    const bytes = bodies.map(compressedBytes).reduce((a, b) => ({ raw: a.raw + b.raw, gzip: a.gzip + b.gzip, brotli: a.brotli + b.brotli }))
    assert.equal(bodies.length, modelled.tableRequests, `${key}: another number of tables changed`)
    assert.deepEqual(bytes, modelled.bytes)
    return { changedMessage: key, tablesWithANewAddress: bodies.length, bytes }
  })
}

const localeCatalogs = Object.fromEntries(LOCALES.map((locale) => [locale, catalogs.loadResolved(messagesDir, locale, DEFAULT_LOCALE)]))
const texts = commonTexts(localeCatalogs)

function measureShape(build) {
  const rels = Object.values(build.groups).flat()
  const keys = Object.values(build.chunkKeys).flat()
  const shippedKeys = new Set(keys).size
  return {
    figures: MEASURED,
    stringChunks: Object.keys(build.chunkKeys).length,
    chunksInSeveralTables: new Set(rels.filter((rel, i) => rels.indexOf(rel) !== i)).size,
    shippedKeys,
    keysInSeveralChunks: keys.length - shippedKeys,
  }
}

function measureRepeatedStrings(bundler, { build, values }, locale) {
  const cookie = readCookieBuild(snapshotDir(bundler, 'dialect-cookie'))
  return {
    shareOfStringsWhoseTextIsRepeated: shareOfRepeatedText(build, values, locale),
    urlTables: { figures: CALCULATED, ...perRouteAndVisit((visit) => repeatsInTables(build, values[locale], locale, visit)) },
    cookieChunks: { figures: CALCULATED, ...perRouteAndVisit((visit) => repeatsInCookieChunks(cookie, localeCatalogs[locale], locale, visit)) },
  }
}

const parts = {
  shape: (bundler, { build }) => measureShape(build),
  tableStepRerunAfterOneChange: (bundler, url) => ({ figures: 'measured by rerunning the table step of the build', changes: checkEditModel(bundler, url) }),
  repeatedStrings: measureRepeatedStrings,
  options: (bundler, { build, values }, locale) => measureOptions(build, values, locale),
  returningVisitAfterOneChangedMessage: (bundler, { build, values }, locale) => measureReturningVisit(build, values, locale),
  withCommonTexts: (bundler, { build, values }, locale) => measureCommonTexts(build, values, locale, texts),
}

if (!isMainThread) {
  const urlBuilds = {}
  parentPort.on('message', ({ bundler, part, locale }) => {
    urlBuilds[bundler] ||= readUrlBuild(snapshotDir(bundler, 'dialect-url'))
    parentPort.postMessage(parts[part](bundler, urlBuilds[bundler], locale))
  })
}

function measureInWorkers(jobs) {
  const waiting = jobs.map((job, i) => ({ job, i }))
  const measured = []
  const runWorker = () => new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { argv, workerData: { plan } })
    let current
    const next = () => {
      current = waiting.shift()
      if (current) worker.postMessage(current.job)
      else worker.terminate().then(resolve, reject)
    }
    worker.on('error', reject)
    worker.on('message', (figures) => {
      measured[current.i] = figures
      next()
    })
    next()
  })
  return Promise.all(Array.from({ length: Math.min(workers, jobs.length) }, runWorker)).then(() => measured)
}

if (isMainThread) await measureAndReport()

async function measureAndReport() {
  const nextVersion = createRequire(path.join(repo, 'package.json'))('next/package.json').version

  const results = {
    conditions: {
      app: 'benchmarks/large-app, generated text',
      next: nextVersion,
      node: process.version,
      compression: 'each file on its own, gzip level 9 and brotli quality 11',
      routes: routeNames,
      visits: 'mean over every order of 2, 3 or 4 different routes, each a page load, one browser cache',
      changedMessages: `every ${EDIT_EVERY_NTH_KEY}th shipped key in sorted order, edited in the visitor's locale`,
      gain: 'bytes saved against noChange over tables, code chunks that hold strings and page HTML; negative is a loss',
      repeatCost: 'compressed size of the files minus their size with the repeated strings left out; the upper limit of what deduplication can save',
      causeOrder: 'a repeated string counts once, under the first cause that applies in the listed order',
      buildId: 'the random build id in each page is replaced by a fixed one of the same length, so that every build gives the same figures',
    notCounted: 'extra runtime code a value pool would need, and response headers of extra requests; shared tables run on the runtime as it is',
      commonTexts: 'the named share of plain messages is replaced by one of 55 generated texts in every locale',
    },
    bundlers: {},
  }

  const PARTS_OF_A_BUILD = ['shape', 'tableStepRerunAfterOneChange']
  const PARTS_OF_A_LOCALE = ['options', 'returningVisitAfterOneChangedMessage', 'withCommonTexts', 'repeatedStrings']
  const jobs = BUNDLERS.flatMap((bundler) => [
    ...MEASURED_LOCALES.flatMap((locale) => PARTS_OF_A_LOCALE.map((part) => ({ bundler, part, locale }))),
    ...PARTS_OF_A_BUILD.map((part) => ({ bundler, part })),
  ])
  const measured = await measureInWorkers(jobs)
  const figuresOf = (bundler, part, locale) => measured[jobs.findIndex((job) => job.bundler === bundler && job.part === part && job.locale === locale)]
  for (const bundler of BUNDLERS) {
    results.bundlers[bundler] = {
      shape: figuresOf(bundler, 'shape'),
      locales: Object.fromEntries(
        MEASURED_LOCALES.map((locale) => [
          locale,
          Object.fromEntries(['repeatedStrings', 'options', 'returningVisitAfterOneChangedMessage', 'withCommonTexts'].map((part) => [part, figuresOf(bundler, part, locale)])),
        ])
      ),
      tableStepRerunAfterOneChange: figuresOf(bundler, 'tableStepRerunAfterOneChange'),
    }
  }

  fs.writeFileSync(out, compactJson(results) + '\n')

  const triple = ({ raw, gzip, brotli }) => `${raw}/${gzip}/${brotli}`
  for (const [bundler, { shape, locales }] of Object.entries(results.bundlers)) {
    console.log(`\n${bundler}: ${JSON.stringify(shape)}`)
    for (const [locale, r] of Object.entries(locales)) {
      console.log(`\n${bundler} ${locale}, raw/gzip/brotli bytes, mean over 4-page visits`)
      for (const [mode, { meanOfVisits }] of Object.entries({ url: r.repeatedStrings.urlTables, cookie: r.repeatedStrings.cookieChunks })) {
        const visit = meanOfVisits['4Pages']
        console.log(`  ${mode}: ${visit.strings} strings ${triple(visit.bytes)}`)
        for (const [cause, x] of Object.entries(visit.repeats)) console.log(`    ${cause.padEnd(30)} ${x.strings} strings ${triple(x.bytes)}`)
      }
      for (const [name, option] of Object.entries(r.options)) {
        const visit = option.meanOfVisits['4Pages']
        const first = mean(Object.values(option.perRoute))
        const changed = option.invalidatedByOneChangedMessage.meanOverChangedMessages
        const byLength = VISIT_LENGTHS.map((length) => `${length} pages ${option.meanOfVisits[`${length}Pages`].gain.brotli}`)
        const at = COMMON_TEXT_SHARES.map((share) => `${share * 100}% ${r.withCommonTexts[share].options[name].meanOf4PageVisits.gain.brotli}`)
        console.log(
          `  ${name.padEnd(44)} gain first ${triple(first.gain)} visit ${triple(visit.gain)}; visit br: ${byLength.join(', ')}; requests ${first.extraRequests}/${visit.extraRequests}; ` +
            `unused ${first.unusedStrings}/${visit.unusedStrings}; one change ${changed.tableRequests} tables + ${changed.chunkRequests} chunks ${triple(changed.bytes)}; common texts, visit br: ${at.join(', ')}`
        )
      }
      for (const [name, x] of Object.entries(r.returningVisitAfterOneChangedMessage)) {
        console.log(`  returning, ${name}: ${x.same4PageVisitAgain.tableRequests} requests ${triple(x.same4PageVisitAgain.bytes)}`)
      }
    }
  }
  console.log(`\nwrote ${path.relative(repo, out)}`)
}
