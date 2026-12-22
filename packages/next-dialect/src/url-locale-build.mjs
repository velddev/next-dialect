import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  buildLocaleTables,
  chunkLookup,
  manifestPath,
  neutralChunkSource,
  readSegmentChunks,
  segmentGroups,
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
const MIN_TOKEN = 8
const REFERENCING_FILES = /\.(js|cjs|mjs|json|html|rsc|txt|meta|body|map)$/

export function versionedName(rel, content) {
  const dir = path.posix.dirname(rel)
  const stem = path.posix.basename(rel, '.js')
  const digest = crypto.createHash('sha256').update(REWRITE_VERSION).update('\0').update(content).digest()
  const webpack = stem.match(WEBPACK_HASH)
  const token = webpack ? webpack[2] : stem
  if (token.length < MIN_TOKEN) return null
  const next = webpack
    ? digest.toString('hex').slice(0, token.length)
    : BigInt('0x' + digest.toString('hex')).toString(36).padStart(token.length, '0').slice(0, token.length)
  const file = (webpack ? webpack[1] : '') + next + '.js'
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

function replaceReferences(distDir, renames) {
  if (!renames.length) return 0
  const pattern = new RegExp(renames.map((r) => r.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
  const next = Object.fromEntries(renames.map((r) => [r.token, r.next]))
  const skip = [path.join(distDir, 'cache'), path.join(distDir, 'static', TABLE_DIR)]
  let touched = 0
  for (const file of walk(distDir, skip)) {
    if (!REFERENCING_FILES.test(file)) continue
    const content = fs.readFileSync(file, 'utf8')
    pattern.lastIndex = 0
    if (!pattern.test(content)) continue
    fs.writeFileSync(file, content.replace(pattern, (token) => next[token]))
    touched++
  }
  return touched
}

function originalSegments(distDir, servedAs) {
  const original = Object.fromEntries(Object.entries(servedAs).map(([from, to]) => [to, from]))
  return Object.fromEntries(
    Object.entries(readSegmentChunks(distDir)).map(([entry, rels]) => [entry, rels.map((rel) => original[rel] || rel)])
  )
}

export function emitUrlLocaleAssets({ distDir, messages, locales, defaultLocale = locales[0], assetPrefix = '' }) {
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
  const renames = chunks.map(({ rel, neutral }) => {
    const source = neutralChunkSource(rel, neutral)
    const name = versionedName(rel, source)
    if (!name) errors.push(`${rel}: chunk name has no content hash to version`)
    return { from: rel, to: name && name.rel, token: name && name.token, next: name && name.next, source }
  })
  const groups = segmentGroups(originalSegments(distDir, servedAs), chunkKeys)
  const built = buildLocaleTables({ chunkKeys, groups, messages, locales, defaultLocale, assetPrefix })
  errors.push(...built.errors)
  if (errors.length) {
    throw new Error('[next-dialect] url locale build failed:\n  ' + errors.join('\n  '))
  }

  const staticDir = path.join(distDir, 'static')
  for (const { from, to, source } of renames) {
    fs.writeFileSync(path.join(staticDir, to), source)
    if (to !== from) fs.rmSync(path.join(staticDir, from))
    servedAs[from] = to
  }
  const references = replaceReferences(distDir, renames)
  fs.rmSync(path.join(staticDir, TABLE_DIR), { recursive: true, force: true })
  for (const [rel, body] of built.files) {
    const file = path.join(staticDir, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body)
  }
  const state = { version: REWRITE_VERSION, bases: built.bases, chunks: chunkKeys, groups, servedAs }
  fs.writeFileSync(manifestFile, JSON.stringify(state, null, 2))

  return {
    neutralized: chunks.length,
    chunks: Object.keys(chunkKeys).length,
    tables: built.files.length,
    references,
    bases: built.bases,
  }
}
