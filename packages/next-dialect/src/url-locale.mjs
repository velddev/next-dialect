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

export function neutralizeChunk(rel, content) {
  const { keys } = tokens.neutralizeTokens(content, () => '0')
  return tokens.neutralizeTokens(content, chunkLookup(rel, keys))
}

export function chunkEpilogue(rel) {
  return `\n;${INIT}.push(${JSON.stringify(chunkId(rel))});\n`
}

export function tableEntry(rel, values) {
  return `[${JSON.stringify(chunkId(rel))},${JSON.stringify(values).replace(/</g, '\\u003c')}]`
}

export function tableScript(base, entries) {
  return `${INIT}.push([${JSON.stringify(base)},${entries.join(',')}]);`
}

export function neutralChunkSource(rel, neutral) {
  return tableKeys(neutral.keys).length ? neutral.out + chunkEpilogue(rel) : neutral.out
}

export function tableFile(rels) {
  return [...new Set(rels.map(chunkId))].sort().join('-') + '.js'
}

const SEGMENT_FILE = /\/(page|layout|template)(\.[a-z0-9]+)?$/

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

export function segmentGroups(segments, chunkKeys) {
  const entries = Object.keys(segments)
  const hasStrings = (rel) => chunkKeys[rel] && tableKeys(chunkKeys[rel]).length > 0
  const groups = {}
  for (const entry of entries) {
    const inherited = new Set(ancestorEntries(entries, entry).flatMap((a) => segments[a]))
    const rels = segments[entry].filter((rel) => hasStrings(rel) && !inherited.has(rel)).sort()
    if (rels.length) groups[entry] = rels
  }
  return groups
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

export function scanTokenizedChunks(distDir) {
  const staticDir = path.join(distDir, 'static')
  const tableDir = path.join(staticDir, TABLE_DIR)
  const chunks = []
  for (const file of walk(staticDir)) {
    if (file.startsWith(tableDir + path.sep) || !/\.(js|css)$/.test(file)) continue
    const content = fs.readFileSync(file, 'utf8')
    if (!tokens.hasTokens(content)) continue
    const rel = toPosix(path.relative(staticDir, file))
    chunks.push({ file, rel, content, neutral: neutralizeChunk(rel, content) })
  }
  return chunks
}

function icuInAnyLocale(keys, catalogs) {
  return new Set(
    [...keys].filter((key) => catalogs.some((catalog) => catalog[key] !== undefined && icu.analyze(catalog[key]).kind === 'icu'))
  )
}

function tableValue(key, value, catalog, icuKeys) {
  if (value === undefined || !icuKeys.has(key)) return value
  return icu.analyze(catalog[key]).ast || value
}

export function buildLocaleTables({
  chunkKeys,
  groups = {},
  messages,
  locales,
  defaultLocale = locales[0],
  assetPrefix = '',
}) {
  const prefix = assetPrefix.replace(/\/$/, '')
  const rels = Object.keys(chunkKeys)
    .filter((rel) => tableKeys(chunkKeys[rel]).length)
    .sort()
  const errors = []
  const bases = {}
  const entries = {}
  const files = []
  const localeCatalogs = Object.fromEntries(
    locales.map((locale) => [locale, catalogs.loadResolved(messages, locale, defaultLocale)])
  )
  const icuKeys = icuInAnyLocale(
    rels.flatMap((rel) => tableKeys(chunkKeys[rel])),
    Object.values(localeCatalogs)
  )
  for (const locale of locales) {
    const catalog = localeCatalogs[locale]
    const own = {}
    const hash = crypto.createHash('sha256')
    for (const rel of rels) {
      const values = tableKeys(chunkKeys[rel]).map((key) => {
        const { value, error } = tokens.resolveToken(key, { catalog, locale })
        if (error) errors.push(`${locale} ${rel}: ${error}`)
        return tableValue(key, value, catalog, icuKeys)
      })
      own[rel] = tableEntry(rel, values)
      hash.update(rel).update('\0').update(own[rel]).update('\0')
    }
    const dir = `${TABLE_DIR}/${locale}.${hash.digest('hex').slice(0, 12)}/`
    bases[locale] = `${prefix}/_next/static/${dir}`
    entries[locale] = own
    const written = new Set()
    for (const group of [...rels.map((rel) => [rel]), ...Object.values(groups)]) {
      const name = tableFile(group)
      if (written.has(name)) continue
      written.add(name)
      files.push([dir + name, tableScript(bases[locale], group.map((rel) => own[rel]))])
    }
  }
  return { bases, entries, files, errors }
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

export function matchesSegment(entry, segment) {
  return entry === '/' + segment || entry === segment || entry.endsWith('/app/' + segment)
}

export function urlLocaleState({ distDir, messages, locales, defaultLocale, assetPrefix }) {
  const file = manifestPath(distDir)
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'))
  const chunks = {}
  for (const chunk of scanTokenizedChunks(distDir)) chunks[chunk.rel] = [...chunk.neutral.keys].sort()
  if (!Object.keys(chunks).length) return null
  const groups = segmentGroups(readSegmentChunks(distDir), chunks)
  const { bases } = buildLocaleTables({ chunkKeys: chunks, groups, messages, locales, defaultLocale, assetPrefix })
  return { bases, chunks, groups }
}

export function segmentTableUrls(state, locale, segment) {
  if (!state || !state.bases[locale]) return []
  return Object.entries(state.groups)
    .filter(([entry]) => matchesSegment(entry, segment))
    .map(([, rels]) => state.bases[locale] + tableFile(rels))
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
