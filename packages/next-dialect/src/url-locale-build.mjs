import fs from 'node:fs'
import path from 'node:path'
import { buildTables, manifestPath, scanTokenizedAssets, TABLE_DIR } from './url-locale.mjs'

export function emitUrlLocaleAssets({ distDir, messages, locales, defaultLocale = locales[0], assetPrefix = '' }) {
  const manifestFile = manifestPath(distDir)
  const keys = new Set(
    fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')).keys : []
  )
  const errors = []
  const assets = scanTokenizedAssets(distDir)
  for (const { rel, neutral } of assets) {
    if (rel.endsWith('.css')) errors.push(`${rel}: message tokens in CSS cannot be looked up at runtime`)
    errors.push(...neutral.errors.map((e) => `${rel}: ${e}`))
    for (const key of neutral.keys) keys.add(key)
  }
  const built = buildTables({ keys, messages, locales, defaultLocale, assetPrefix })
  errors.push(...built.errors)
  if (errors.length) {
    throw new Error('[next-dialect] url locale build failed:\n  ' + errors.join('\n  '))
  }

  for (const { file, neutral } of assets) fs.writeFileSync(file, neutral.out)
  const tableDir = path.join(distDir, 'static', TABLE_DIR)
  fs.rmSync(tableDir, { recursive: true, force: true })
  fs.mkdirSync(tableDir, { recursive: true })
  for (const [name, body] of built.files) fs.writeFileSync(path.join(tableDir, name), body)
  fs.writeFileSync(manifestFile, JSON.stringify({ keys: built.keys, tables: built.tables }, null, 2))

  return {
    neutralized: assets.length,
    keys: built.keys.length,
    tables: built.tables,
    tableBytes: Object.fromEntries(built.files.map(([name, body]) => [name, Buffer.byteLength(body)])),
  }
}
