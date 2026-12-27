import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  buildLocaleTables,
  chunkLookup,
  manifestPath,
  neutralChunkSource,
  readChunkImports,
  readSegmentChunks,
  segmentGroups,
  segmentLateChunks,
  TABLE_DIR,
  tokenizedChunks,
} from './url-locale.mjs'
import { createKeyLocator } from './token-sources.mjs'
import literals from './compiler/token-literals.cjs'
import tokens from './compiler/tokens.cjs'

export const REWRITE_VERSION = 'url-locale-1'

export function neutralizeChunk(rel, content) {
  if (rel.endsWith('.css')) {
    return { out: content, keys: new Set(), errors: [...tokens.tokenKeys(content)].map((key) => ({ key, reason: 'is in CSS' })) }
  }
  return literals.neutralizeTokens(content, (keys) => chunkLookup(rel, keys))
}

export function scanTokenizedChunks(distDir) {
  return tokenizedChunks(distDir).map((chunk) => ({ ...chunk, neutral: neutralizeChunk(chunk.rel, chunk.content) }))
}

function describeError(rel, { key, reason }, locateKey) {
  if (!key) return `${rel}: ${reason}`
  const sources = locateKey(key)
  const origin = sources.length ? `used in ${sources.join(', ')}` : 'source file not found'
  return `${rel}: token "${key}" (${origin}) ${reason} and cannot become a lookup`
}

const WEBPACK_HASH = /^(.*[-.])([0-9a-f]{16,})$/
const TURBOPACK_HASH = /^(?:turbopack-)?([0-9a-f]{16}|[0-9][a-z0-9_-]{12})$/

export const missingHash = (rel) => `${rel}: chunk name has no generated hash, include a content hash in the chunk name.`

const REFERENCING_FILES = /\.(js|cjs|mjs|json|html|rsc|txt|meta|body|map)$/

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const anyOf = (strings) => `(?:${strings.map(escapeRegExp).join('|')})`
const toPosix = (p) => p.split(path.sep).join('/')

export function versionedName(rel, content) {
  const dir = path.posix.dirname(rel)
  const stem = path.posix.basename(rel, '.js')
  const digest = crypto.createHash('sha256').update(REWRITE_VERSION).update('\0').update(content).digest()
  const webpack = stem.match(WEBPACK_HASH)
  const token = webpack?.[2] ?? stem.match(TURBOPACK_HASH)?.[1]
  if (!token) return null
  const next = token.length >= 16
    ? digest.toString('hex').slice(0, token.length)
    : BigInt('0x' + digest.toString('hex')).toString(36).padStart(token.length, '0').slice(0, token.length)
  const file = stem.slice(0, -token.length) + next + '.js'
  return { token, next, rel: dir === '.' ? file : `${dir}/${file}` }
}

function walk(dir, skip, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (skip.includes(p)) continue
    e.isDirectory() ? walk(p, skip, out) : out.push(p)
  }
  return out
}

function versionTokens(rewritten) {
  const sharingToken = new Map()
  for (const chunk of [...rewritten].sort((a, b) => (a.rel < b.rel ? -1 : 1))) {
    const { token } = versionedName(chunk.rel, chunk.source)
    sharingToken.set(token, [...(sharingToken.get(token) || []), chunk])
  }
  return new Map(
    [...sharingToken].map(([token, chunks]) => {
      const [{ rel, source }] = chunks
      const content = chunks.length === 1 ? source : JSON.stringify(chunks.map((c) => [c.rel, c.source]))
      return [token, versionedName(rel, content).next]
    })
  )
}

function staticFiles(distDir) {
  const staticDir = path.join(distDir, 'static')
  return walk(staticDir, [path.join(staticDir, TABLE_DIR)]).map((file) => toPosix(path.relative(staticDir, file)))
}

export function renameFiles(distDir, versions) {
  const pattern = new RegExp(anyOf([...versions.keys()]), 'g')
  const renamed = {}
  for (const from of staticFiles(distDir)) {
    const name = path.posix.basename(from).replace(pattern, (token) => versions.get(token))
    const to = path.posix.join(path.posix.dirname(from), name)
    if (to === from) continue
    fs.renameSync(path.join(distDir, 'static', from), path.join(distDir, 'static', to))
    renamed[from] = to
  }
  return renamed
}

function decodedPath(url) {
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

function danglingReferenceFinder(distDir, versions) {
  const shipped = new Set(staticFiles(distDir))
  const names = anyOf([...versions.values()])
  const assetPath = new RegExp(`static/[^"'\`\\\\\\s?#<>]*?${names}[^"'\`\\\\\\s?#<>/]*?\\.(?:js|css)(?:\\.map)?`, 'g')
  const chunkMapEntry = new RegExp(`(?:"([^"]+)"|(?<![\\w$])([\\w$]+)):["'](${names})["']`, 'g')
  const chunkSuffix = new RegExp(`["'](?:[-.]?)(${names}\\.js)["']`, 'g')
  const isShipped = (url) => {
    const parts = url.split('static/')
    return parts.some((_, i) => i > 0 && shipped.has(parts.slice(i).join('static/')))
  }
  const shippedChunk = (name, hash) =>
    ['-', '.'].some((separator) => shipped.has(`chunks/${name}${separator}${hash}.js`))

  return (file, content) => {
    const dangling = [...content.matchAll(assetPath)]
      .map(([url]) => url)
      .filter((url) => !isShipped(url) && !isShipped(decodedPath(url)))
    if (!file.endsWith('.js')) return dangling
    for (const [, quoted, bare, hash] of content.matchAll(chunkMapEntry)) {
      const id = quoted || bare
      const aliases = [...content.matchAll(new RegExp(`(?<![\\w$])["']?${escapeRegExp(id)}["']?:["']([^"']+)["']`, 'g'))]
      if (![id, ...aliases.map(([, alias]) => alias)].some((name) => shippedChunk(name, hash))) {
        dangling.push(`chunk ${id} with hash ${hash}`)
      }
    }
    for (const [, suffix] of content.matchAll(chunkSuffix)) {
      if (![...shipped].some((rel) => rel.endsWith(suffix))) dangling.push(`chunk name ending in ${suffix}`)
    }
    return dangling
  }
}

export function replaceReferences(distDir, versions) {
  const pattern = new RegExp(anyOf([...versions.keys()]), 'g')
  const findDangling = danglingReferenceFinder(distDir, versions)
  const writtenLater = path.join(distDir, 'diagnostics')
  const skip = [path.join(distDir, 'cache'), writtenLater, path.join(distDir, 'static', TABLE_DIR)]
  const dangling = []
  let touched = 0
  for (const file of walk(distDir, skip)) {
    if (!REFERENCING_FILES.test(file)) continue
    const content = fs.readFileSync(file, 'utf8')
    const replaced = content.replace(pattern, (token) => versions.get(token))
    if (replaced === content) continue
    fs.writeFileSync(file, replaced)
    touched++
    for (const reference of new Set(findDangling(file, replaced))) {
      dangling.push(`${toPosix(path.relative(distDir, file))}: ${reference} does not exist`)
    }
  }
  if (dangling.length) {
    throw new Error('[next-dialect] renamed chunks left dangling references:\n  ' + dangling.join('\n  '))
  }
  return touched
}

function originalNames(servedAs) {
  const original = Object.fromEntries(Object.entries(servedAs).map(([from, to]) => [to, from]))
  return (rel) => original[rel] || rel
}

export function emitUrlLocaleAssets({ distDir, messages, messagesPattern, timeZone, locales, defaultLocale = locales[0], assetPrefix = '' }) {
  const manifestFile = manifestPath(distDir)
  const previous = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : null
  const chunkKeys = { ...(previous ? previous.chunks : {}) }
  const servedAs = { ...(previous ? previous.servedAs : {}) }
  const errors = []
  const chunks = scanTokenizedChunks(distDir)
  const locateKey = createKeyLocator(distDir)
  for (const { rel, neutral } of chunks) {
    errors.push(...neutral.errors.map((error) => describeError(rel, error, locateKey)))
    chunkKeys[rel] = [...neutral.keys].sort()
  }
  const rewritten = chunks.map(({ rel, neutral }) => {
    const source = neutralChunkSource(rel, neutral)
    if (!versionedName(rel, source)) errors.push(missingHash(rel))
    return { rel, source }
  })
  const original = originalNames(servedAs)
  const segments = Object.fromEntries(
    Object.entries(readSegmentChunks(distDir)).map(([entry, rels]) => [entry, rels.map(original)])
  )
  const imports = Object.fromEntries(
    Object.entries(readChunkImports(distDir)).map(([rel, imported]) => [original(rel), imported.map(original)])
  )
  const groups = segmentGroups(segments, chunkKeys)
  const late = segmentLateChunks(segments, imports, groups, chunkKeys)
  const built = buildLocaleTables({ chunkKeys, groups, late, messages, messagesPattern, timeZone, locales, defaultLocale, assetPrefix })
  errors.push(...built.errors)
  if (errors.length) {
    throw new Error('[next-dialect] url locale build failed:\n  ' + errors.join('\n  '))
  }

  const staticDir = path.join(distDir, 'static')
  let references = 0
  if (rewritten.length) {
    for (const { rel, source } of rewritten) fs.writeFileSync(path.join(staticDir, rel), source)
    const versions = versionTokens(rewritten)
    const renamed = renameFiles(distDir, versions)
    for (const { rel } of rewritten) servedAs[rel] = renamed[rel]
    references = replaceReferences(distDir, versions)
  }
  fs.rmSync(path.join(staticDir, TABLE_DIR), { recursive: true, force: true })
  for (const [rel, body] of built.files) {
    const file = path.join(staticDir, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body)
  }
  const { bases, tables, chunkTables } = built
  const state = { version: REWRITE_VERSION, bases, tables, chunkTables, chunks: chunkKeys, groups, servedAs }
  fs.writeFileSync(manifestFile, JSON.stringify(state, null, 2))

  return {
    neutralized: chunks.length,
    chunks: Object.keys(chunkKeys).length,
    tables: built.files.length,
    references,
    bases: built.bases,
  }
}
