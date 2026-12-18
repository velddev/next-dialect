import fs from 'node:fs'
import path from 'node:path'
import {
  buildLocaleTables,
  chunkEpilogue,
  manifestPath,
  readSegmentChunks,
  scanTokenizedChunks,
  segmentGroups,
  TABLE_DIR,
} from './url-locale.mjs'

export function emitUrlLocaleAssets({ distDir, messages, locales, defaultLocale = locales[0], assetPrefix = '' }) {
  const manifestFile = manifestPath(distDir)
  const previous = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : null
  const chunkKeys = { ...(previous ? previous.chunks : {}) }
  const errors = []
  const chunks = scanTokenizedChunks(distDir)
  for (const { rel, neutral } of chunks) {
    if (rel.endsWith('.css')) errors.push(`${rel}: message tokens in CSS cannot be looked up at runtime`)
    errors.push(...neutral.errors.map((e) => `${rel}: ${e}`))
    chunkKeys[rel] = [...neutral.keys].sort()
  }
  const groups = segmentGroups(readSegmentChunks(distDir), chunkKeys)
  const built = buildLocaleTables({ chunkKeys, groups, messages, locales, defaultLocale, assetPrefix })
  errors.push(...built.errors)
  if (errors.length) {
    throw new Error('[next-dialect] url locale build failed:\n  ' + errors.join('\n  '))
  }

  for (const { file, rel, neutral } of chunks) fs.writeFileSync(file, neutral.out + chunkEpilogue(rel))
  const staticDir = path.join(distDir, 'static')
  fs.rmSync(path.join(staticDir, TABLE_DIR), { recursive: true, force: true })
  for (const [rel, body] of built.files) {
    const file = path.join(staticDir, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body)
  }
  const state = { bases: built.bases, chunks: chunkKeys, groups }
  fs.writeFileSync(manifestFile, JSON.stringify(state, null, 2))

  return {
    neutralized: chunks.length,
    chunks: Object.keys(chunkKeys).length,
    tables: built.files.length,
    bases: built.bases,
  }
}
