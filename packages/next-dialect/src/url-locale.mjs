import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import catalogs from './compiler/catalog.cjs'
import tokens from './compiler/tokens.cjs'
import icu from './compiler/icu.cjs'

export const DIALECT_GLOBAL = '__DIALECT__'
export const URL_LOCALE_MANIFEST = 'dialect-url-locale.json'
export const TABLE_DIR = 'dialect'
export const TABLE_FORMAT = 'table-2'

const GLOBAL = `self.${DIALECT_GLOBAL}`
const INIT = `(${GLOBAL}=${GLOBAL}||[])`

export function chunkId(rel) {
  return crypto.createHash('sha256').update(rel).digest('hex').slice(0, 10)
}

export function tableKeys(keys) {
  return [...keys].filter((k) => k !== tokens.LOCALE_KEY).sort()
}

export function chunkLookup(rel, keys) {
  const id = JSON.stringify(chunkId(rel))
  const index = new Map(tableKeys(keys).map((key, i) => [key, i]))
  return (key) => (key === tokens.LOCALE_KEY ? `${GLOBAL}.L()` : `${GLOBAL}.g(${id},${index.get(key)})`)
}

export function chunkEpilogue(rel) {
  return `\n;${INIT}.push(${JSON.stringify(chunkId(rel))});\n`
}

export function tableEntry(rel, values) {
  return `[${JSON.stringify(chunkId(rel))},${JSON.stringify(values).replace(/</g, '\\u003c')}]`
}

export function tableScript(locale, entries) {
  return `${INIT}.push([${JSON.stringify(locale)},${entries.join(',')}]);`
}

function tableHash(content, format) {
  return crypto.createHash('sha256').update(format).update('\0').update(content).digest('hex').slice(0, 12)
}

export function neutralChunkSource(rel, neutral) {
  return tableKeys(neutral.keys).length ? neutral.out + chunkEpilogue(rel) : neutral.out
}

const SEGMENT_FILE = /\/(page|layout|template)(\.[a-z0-9]+)?$/

export function tableFile(rels) {
  return [...new Set(rels.map(chunkId))].sort().join('-') + '.js'
}

export function segmentDir(entry) {
  return entry.replace(SEGMENT_FILE, '')
}

export function ancestorEntries(entries, entry) {
  const dir = segmentDir(entry)
  return entries.filter((other) => {
    if (other === entry || !/\/(layout|template)(\.[a-z0-9]+)?$/.test(other)) return false
    const otherDir = segmentDir(other)
    return dir === otherDir ? !/\/(layout|template)(\.[a-z0-9]+)?$/.test(entry) : dir.startsWith(otherDir + '/')
  })
}

const stringChunks = (rels, chunkKeys) => rels.filter((rel) => chunkKeys[rel] && tableKeys(chunkKeys[rel]).length > 0)

export function segmentGroups(segments, chunkKeys) {
  const entries = Object.keys(segments)
  const groups = {}
  for (const entry of entries) {
    const inherited = new Set(ancestorEntries(entries, entry).flatMap((a) => segments[a]))
    const rels = stringChunks(segments[entry], chunkKeys).filter((rel) => !inherited.has(rel)).sort()
    if (rels.length) groups[entry] = rels
  }
  return groups
}

function reachableChunks(rels, imports) {
  const reached = new Set(rels)
  for (const rel of reached) for (const imported of imports[rel] || []) reached.add(imported)
  return reached
}

export function segmentLateChunks(segments, imports, groups, chunkKeys) {
  const entries = Object.keys(segments)
  const boundaries = entries.filter((entry) => !SEGMENT_FILE.test(entry))
  const reachedFrom = (entry) => {
    const above = boundaries.filter((boundary) => (segmentDir(entry) + '/').startsWith(path.posix.dirname(boundary) + '/'))
    return reachableChunks([entry, ...above].flatMap((e) => segments[e]), imports)
  }
  const late = {}
  for (const entry of Object.keys(groups).filter((e) => SEGMENT_FILE.test(e))) {
    const listed = new Set(segments[entry])
    for (const ancestor of ancestorEntries(entries, entry)) {
      for (const rel of groups[ancestor] ? reachedFrom(ancestor) : segments[ancestor]) listed.add(rel)
    }
    const rels = stringChunks([...reachedFrom(entry)], chunkKeys).filter((rel) => !listed.has(rel)).sort()
    if (rels.length) late[entry] = rels
  }
  return late
}

export function manifestPath(distDir) {
  return path.join(distDir, URL_LOCALE_MANIFEST)
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    e.isDirectory() ? walk(p, out) : out.push(p)
  }
  return out
}

const toPosix = (p) => p.split(path.sep).join('/')

export function tokenizedChunks(distDir) {
  const staticDir = path.join(distDir, 'static')
  const tableDir = path.join(staticDir, TABLE_DIR)
  const chunks = []
  for (const file of walk(staticDir)) {
    if (file.startsWith(tableDir + path.sep) || !/\.(js|css)$/.test(file)) continue
    const content = fs.readFileSync(file, 'utf8')
    if (!tokens.hasTokens(content)) continue
    const rel = toPosix(path.relative(staticDir, file))
    chunks.push({ file, rel, content })
  }
  return chunks
}

function icuInAnyLocale(keys, localeCatalogs, timeZone) {
  const catalogs = Object.entries(localeCatalogs)
  return new Set(
    [...new Set(keys)].filter((key) =>
      catalogs.some(([locale, catalog]) => catalog[key] !== undefined && icu.analyze(catalog[key], locale, timeZone).kind === 'icu')
    )
  )
}

function tableValue(key, value, catalog, icuKeys, locale, timeZone) {
  if (value === undefined || !icuKeys.has(key)) return value
  return icu.analyze(catalog[key], locale, timeZone).ast || value
}

export function buildLocaleTables({
  chunkKeys,
  groups = {},
  late = {},
  messages,
  messagesPattern,
  timeZone,
  locales,
  defaultLocale = locales[0],
  assetPrefix = '',
  tableFormat = TABLE_FORMAT,
}) {
  const prefix = assetPrefix.replace(/\/$/, '')
  const rels = stringChunks(Object.keys(chunkKeys), chunkKeys).sort()
  const lateRels = [...new Set(Object.values(late).flat())].sort()
  const errors = []
  const localeMap = () => Object.fromEntries(locales.map((locale) => [locale, undefined]))
  const bases = localeMap()
  const entries = localeMap()
  const tables = localeMap()
  const chunkTables = localeMap()
  const files = new Map()
  const localeCatalogs = Object.fromEntries(
    locales.map((locale) => [locale, catalogs.loadResolved(messages, locale, defaultLocale, messagesPattern)])
  )
  const icuKeys = icuInAnyLocale(
    rels.flatMap((rel) => tableKeys(chunkKeys[rel])),
    localeCatalogs,
    timeZone
  )
  for (const locale of locales) {
    const catalog = localeCatalogs[locale]
    const own = {}
    for (const rel of rels) {
      const values = tableKeys(chunkKeys[rel]).map((key) => {
        const { value, error } = tokens.resolveToken(key, { catalog, locale, timeZone })
        if (error) errors.push(`${locale} ${rel}: ${error}`)
        return tableValue(key, value, catalog, icuKeys, locale, timeZone)
      })
      own[rel] = tableEntry(rel, values)
    }
    entries[locale] = own
    const publicDir = `${prefix}/_next/static/${TABLE_DIR}/`
    const fallbackDir = `${locale}.${tableHash(rels.map((rel) => own[rel]).join('\n'), tableFormat)}/`
    bases[locale] = publicDir + fallbackDir
    for (const rel of rels) files.set(`${TABLE_DIR}/${fallbackDir}${tableFile([rel])}`, tableScript(locale, [own[rel]]))

    const addHashedTable = (tableEntries) => {
      const body = tableScript(locale, tableEntries)
      const name = `${locale}.${tableHash(body, tableFormat)}`
      files.set(`${TABLE_DIR}/${name}.js`, body)
      return name
    }
    const lateNames = Object.fromEntries(lateRels.map((rel) => [rel, addHashedTable([own[rel]])]))
    chunkTables[locale] = Object.fromEntries(lateRels.map((rel) => [rel, `${publicDir}${lateNames[rel]}.js`]))
    tables[locale] = Object.fromEntries(
      Object.entries(groups).map(([entry, group]) => {
        const lateGroup = late[entry] || []
        const pointers = lateGroup.map((rel) => JSON.stringify([chunkId(rel), `../${lateNames[rel]}`]))
        const name = addHashedTable([...group.map((rel) => own[rel]), ...pointers])
        return [entry, `${publicDir}${name}.js#${[...group, ...lateGroup].map(chunkId).join('-')}`]
      })
    )
  }
  return { bases, tables, chunkTables, entries, files: [...files], errors }
}

function loadClientReferenceManifests(serverAppDir) {
  const manifests = []
  for (const file of walk(serverAppDir)) {
    if (!file.endsWith('_client-reference-manifest.js')) continue
    const sandbox = { globalThis: {} }
    sandbox.self = sandbox.globalThis
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox)
    manifests.push(...Object.values(sandbox.globalThis.__RSC_MANIFEST || {}))
  }
  return manifests
}

const chunkRel = (file) =>
  decodeURI(file.replace(/[?#].*$/, '')).replace(/^(?:.*\/)?_next\//, '').replace(/^\/?static\//, '')

const WEBPACK_ENTRY_CHUNK = /^chunks\/app\/(.+)-[0-9a-f]+\.js$/

function webpackChunkGroups(manifest) {
  const groups = []
  for (const { chunks = [] } of Object.values(manifest.clientModules || {})) {
    const files = chunks.filter((c) => typeof c === 'string').map(chunkRel).filter((rel) => rel.endsWith('.js'))
    const entry = files.map((f) => f.match(WEBPACK_ENTRY_CHUNK)).find(Boolean)
    if (entry) groups.push(['/' + entry[1], files])
  }
  return groups
}

export function readSegmentChunks(distDir) {
  const segments = {}
  const add = (entry, files) => {
    const list = (segments[entry] = segments[entry] || [])
    for (const f of files) {
      const rel = chunkRel(f)
      if (rel.endsWith('.js') && !list.includes(rel)) list.push(rel)
    }
  }
  for (const manifest of loadClientReferenceManifests(path.join(distDir, 'server', 'app'))) {
    for (const [entry, files] of Object.entries(manifest.entryJSFiles || {})) add(entry, files)
    for (const [entry, files] of webpackChunkGroups(manifest)) add(entry, files)
  }
  return segments
}

const WEBPACK_CHUNK_IDS = /\.push\(\[\[([^\]]*)\]/
const WEBPACK_IMPORT = /\.e\((\d[\de]*|"[^"]*")\)/g
const TURBOPACK_IMPORT = /["']((?:[^"'\s]*\/)?static\/chunks\/[^"'\s]+\.js)["']/g

export function readChunkImports(distDir) {
  const staticDir = path.join(distDir, 'static')
  const tableDir = path.join(staticDir, TABLE_DIR)
  const sources = {}
  for (const file of walk(staticDir)) {
    if (file.startsWith(tableDir + path.sep) || !file.endsWith('.js')) continue
    sources[toPosix(path.relative(staticDir, file))] = fs.readFileSync(file, 'utf8')
  }
  const chunkOfId = new Map()
  for (const [rel, source] of Object.entries(sources)) {
    const ids = source.match(WEBPACK_CHUNK_IDS)
    for (const id of ids ? ids[1].split(',') : []) chunkOfId.set(id.replace(/"/g, ''), rel)
  }
  return Object.fromEntries(
    Object.entries(sources).map(([rel, source]) => {
      const byPath = [...source.matchAll(TURBOPACK_IMPORT)].map(([, url]) => chunkRel(url))
      const byId = [...source.matchAll(WEBPACK_IMPORT)].map(([, id]) => chunkOfId.get(id.replace(/"/g, '')))
      return [rel, [...new Set([...byPath, ...byId])].filter((imported) => imported !== rel && imported in sources)]
    })
  )
}

export function matchesSegment(entry, segment) {
  return entry === '/' + segment || entry === segment || entry.endsWith('/app/' + segment)
}

export function urlLocaleState({ distDir, messages, locales, defaultLocale, assetPrefix }) {
  const file = manifestPath(distDir)
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'))
  const chunks = {}
  for (const { rel, content } of tokenizedChunks(distDir)) chunks[rel] = [...tokens.tokenKeys(content)].sort()
  if (!Object.keys(chunks).length) return null
  const segments = readSegmentChunks(distDir)
  const groups = segmentGroups(segments, chunks)
  const late = segmentLateChunks(segments, readChunkImports(distDir), groups, chunks)
  const built = buildLocaleTables({ chunkKeys: chunks, groups, late, messages, locales, defaultLocale, assetPrefix })
  return { bases: built.bases, tables: built.tables, chunkTables: built.chunkTables, chunks, groups }
}

export function segmentTableUrls(state, locale, segment) {
  if (!state || !state.tables[locale]) return []
  return Object.entries(state.tables[locale])
    .filter(([entry]) => matchesSegment(entry, segment))
    .map(([, url]) => url)
}

function settingsFromEnv() {
  const locales = (process.env.DIALECT_LOCALES || '').split(',').filter(Boolean)
  return {
    distDir: path.resolve(/*turbopackIgnore: true*/ process.env.DIALECT_DIST_DIR || '.next'),
    messages:
      process.env.DIALECT_MESSAGES || path.join(/*turbopackIgnore: true*/ process.cwd(), 'messages'),
    locales,
    defaultLocale: process.env.DIALECT_DEFAULT || locales[0],
    assetPrefix: process.env.DIALECT_ASSET_PREFIX || '',
  }
}

let cached
export function currentUrlLocaleState() {
  if (process.env.NODE_ENV !== 'production') return urlLocaleState(settingsFromEnv())
  if (cached === undefined) cached = urlLocaleState(settingsFromEnv())
  return cached
}
