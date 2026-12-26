import crypto from 'node:crypto'
import fs from 'node:fs'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import {
  ancestorEntries,
  buildLocaleTables,
  TABLE_DIR,
  neutralChunkSource,
  readChunkImports,
  readSegmentChunks,
  segmentGroups,
  segmentLateChunks,
  tableFile,
  tableKeys,
} from './url-locale.mjs'
import { scanTokenizedChunks } from './url-locale-build.mjs'

const require_ = createRequire(import.meta.url)
const catalogs = require_('./compiler/catalog.cjs')
const { TOKEN_RE, replaceTokens } = require_('./compiler/tokens.cjs')

const gz = (s) => zlib.gzipSync(Buffer.isBuffer(s) ? s : Buffer.from(s), { level: 9 }).length
const len = (s) => Buffer.byteLength(s)
const EMPTY_GZIP = gz('')
const zero = () => ({ raw: 0, gzip: 0 })
const add = (a, b) => ({ raw: a.raw + b.raw, gzip: a.gzip + b.gzip })

async function minify(source) {
  try {
    const { minify: terser } = createRequire(process.cwd() + '/')('next/dist/compiled/terser')
    return (await terser(source, { module: true, compress: true, mangle: true })).code
  } catch {
    return source
  }
}

export async function measureRuntimeBytes() {
  const source = fs.readFileSync(fileURLToPath(new URL('./runtime/url-tables.js', import.meta.url)), 'utf8')
  const runtime = await minify(source)
  return { raw: len(runtime), gzip: gz(runtime) }
}

const isPage = (entry) => /(^|\/)page(\.[a-z0-9]+)?$/.test(entry)

export async function measureTranslationBytes({ distDir, messages, locales, defaultLocale = locales[0], assetPrefix = '' }) {
  const runtime = await measureRuntimeBytes()
  const chunks = scanTokenizedChunks(distDir)
  const chunkKeys = Object.fromEntries(chunks.map((c) => [c.rel, [...c.neutral.keys].sort()]))
  const localeOnly = new Set(Object.keys(chunkKeys).filter((rel) => !tableKeys(chunkKeys[rel]).length))
  const segments = readSegmentChunks(distDir)
  const groups = segmentGroups(segments, chunkKeys)
  const late = segmentLateChunks(segments, readChunkImports(distDir), groups, chunkKeys)
  const built = buildLocaleTables({ chunkKeys, groups, late, messages, locales, defaultLocale, assetPrefix })
  const tableBodies = new Map(built.files)
  const segmentTable = (locale, entry) => built.tables[locale][entry]
  const chunkTable = (locale, rel) => built.chunkTables[locale][rel] || built.bases[locale] + tableFile([rel])

  const localeCatalogs = locales.map((locale) => [locale, catalogs.loadResolved(messages, locale, defaultLocale)])
  const code = {}
  const files = { chunks: {}, tables: {} }
  const predict = (body) => ({
    sha256: crypto.createHash('sha256').update(body).digest('hex'),
    raw: len(body),
    gzip: gz(body),
  })
  for (const { rel, content, neutral } of chunks) {
    const stripped = content.replace(TOKEN_RE, '')
    const base = { raw: len(stripped), gzip: gz(stripped) }
    const neutralCode = neutralChunkSource(rel, neutral)
    files.chunks[rel] = predict(neutralCode)
    code[rel] = {
      lookups: (neutral.out.match(/__DIALECT__\.[gL]\(/g) || []).length,
      url: { raw: len(neutralCode) - base.raw, gzip: gz(neutralCode) - base.gzip },
    }
    for (const [locale, catalog] of localeCatalogs) {
      const substituted = replaceTokens(content, { catalog, locale }).out
      code[rel][locale] = { raw: len(substituted) - base.raw, gzip: gz(substituted) - base.gzip }
    }
  }

  const tableCost = (url) => {
    const [address] = url.split('#')
    const body = tableBodies.get(address.slice(address.lastIndexOf(`/${TABLE_DIR}/`) + 1))
    files.tables[address] = predict(body)
    const reference = `<script src="${url}" async=""></script>:HL["${url}","script"]`
    return { raw: len(body) + len(reference), gzip: gz(body) + gz(reference) - EMPTY_GZIP }
  }

  const measure = (locale, rels, tableUrls) => ({
    chunks: rels.length,
    localeOnlyChunks: rels.filter((rel) => localeOnly.has(rel)).length,
    tables: tableUrls.length,
    lookups: rels.reduce((n, rel) => n + code[rel].lookups, 0),
    cookie: rels.reduce((acc, rel) => add(acc, code[rel][locale]), zero()),
    url: tableUrls.reduce(
      (acc, url) => add(acc, tableCost(url)),
      rels.reduce((acc, rel) => add(acc, code[rel].url), zero())
    ),
  })

  const entries = Object.keys(segments)
  const pages = {}
  for (const entry of entries.filter(isPage)) {
    const route = [...ancestorEntries(entries, entry), entry]
    const rels = [...new Set(route.flatMap((e) => segments[e]))].filter((rel) => code[rel])
    const tabled = route.filter((e) => groups[e])
    pages[entry] = {}
    for (const locale of locales) {
      const m = measure(locale, rels, tabled.map((e) => segmentTable(locale, e)))
      pages[entry][locale] = { ...m, url: add(m.url, runtime) }
    }
  }

  const grouped = new Set(Object.values(groups).flat())
  const lazy = Object.keys(code).filter((rel) => !grouped.has(rel) && !localeOnly.has(rel))
  const total = {}
  for (const locale of locales) {
    const m = measure(locale, Object.keys(code), [
      ...new Set(Object.keys(groups).map((entry) => segmentTable(locale, entry))),
      ...lazy.map((rel) => chunkTable(locale, rel)),
    ])
    total[locale] = { ...m, url: add(m.url, runtime) }
  }
  const lazyChunks = Object.fromEntries(
    lazy.map((rel) => [rel, Object.fromEntries(locales.map((locale) => [locale, measure(locale, [rel], [chunkTable(locale, rel)])]))])
  )
  const routes = Object.fromEntries(
    entries.filter(isPage).map((entry) => {
      const route = [...ancestorEntries(entries, entry), entry]
      return [entry, {
        chunks: [...new Set(route.flatMap((e) => segments[e]))].filter((rel) => code[rel]),
        tables: Object.fromEntries(locales.map((locale) => [locale, route.filter((e) => groups[e]).map((e) => segmentTable(locale, e))])),
      }]
    })
  )
  return { estimate: ESTIMATE, pages, total, runtime, lazy, lazyChunks, routes, files }
}

export const ESTIMATE = 'url mode modelled from a cookie-mode (tokenized) build, gzip level 9'

export const URL_MODE_BUDGET = { perTableGzip: 288, perLocaleOnlyChunkGzip: 20, perLookupGzip: 3, runtimeGzip: 1200 }

export function urlModeOverhead(m, runtime) {
  return m.url.gzip - m.cookie.gzip - runtime.gzip
}

export function urlModeAllowance(m, budget = URL_MODE_BUDGET) {
  const localeOnly = (budget.perLocaleOnlyChunkGzip ?? 0) * (m.localeOnlyChunks ?? 0)
  return budget.perTableGzip * m.tables + localeOnly + budget.perLookupGzip * m.lookups
}

export function overBudget(measured, budget = URL_MODE_BUDGET) {
  const failures = []
  for (const [page, byLocale] of Object.entries(measured.pages)) {
    for (const [locale, m] of Object.entries(byLocale)) {
      const overhead = urlModeOverhead(m, measured.runtime)
      const allowance = urlModeAllowance(m, budget)
      if (overhead > allowance) {
        failures.push(
          `${page} ${locale}: url mode costs ${overhead} B gzip over cookie mode, allowance ${allowance} B ` +
            `(${m.tables} table file(s), ${m.lookups} lookup(s))`
        )
      }
    }
  }
  for (const [rel, byLocale] of Object.entries(measured.lazyChunks || {})) {
    for (const [locale, m] of Object.entries(byLocale)) {
      const overhead = m.url.gzip - m.cookie.gzip
      const allowance = urlModeAllowance(m, budget)
      if (overhead > allowance) {
        failures.push(
          `lazy ${rel} ${locale}: url mode costs ${overhead} B gzip over cookie mode, allowance ${allowance} B ` +
            `(${m.tables} table file(s), ${m.lookups} lookup(s))`
        )
      }
    }
  }
  if (measured.runtime.gzip > budget.runtimeGzip) {
    failures.push(`runtime is ${measured.runtime.gzip} B gzip, budget ${budget.runtimeGzip} B`)
  }
  return failures
}
