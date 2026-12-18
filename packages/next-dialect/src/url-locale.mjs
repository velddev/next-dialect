import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import catalogs from './compiler/catalog.cjs'
import tokens from './compiler/tokens.cjs'

export const TABLE_GLOBAL = '__DIALECT_TABLE__'
export const URL_LOCALE_MANIFEST = 'dialect-url-locale.json'
export const TABLE_DIR = 'dialect'

export function tableLookup(key) {
  return `self.${TABLE_GLOBAL}[${JSON.stringify(key)}]`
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

export function scanTokenizedAssets(distDir) {
  const staticDir = path.join(distDir, 'static')
  const tableDir = path.join(staticDir, TABLE_DIR)
  const assets = []
  for (const file of walk(staticDir)) {
    if (file.startsWith(tableDir + path.sep) || !/\.(js|css)$/.test(file)) continue
    const content = fs.readFileSync(file, 'utf8')
    if (!tokens.hasTokens(content)) continue
    const rel = path.relative(staticDir, file).split(path.sep).join('/')
    assets.push({ file, rel, content, neutral: tokens.neutralizeTokens(content, tableLookup) })
  }
  return assets
}

export function buildTables({ keys, messages, locales, defaultLocale = locales[0], assetPrefix = '' }) {
  const prefix = assetPrefix.replace(/\/$/, '')
  const sortedKeys = [...keys].sort()
  const errors = []
  const tables = {}
  const files = []
  for (const locale of locales) {
    const catalog = catalogs.loadResolved(messages, locale, defaultLocale)
    const table = {}
    for (const key of sortedKeys) {
      const { value, error } = tokens.resolveToken(key, { catalog, locale })
      if (error) errors.push(`${locale}: ${error}`)
      else table[key] = value
    }
    const body = `self.${TABLE_GLOBAL}=${JSON.stringify(table).replace(/</g, '\\u003c')};`
    const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 16)
    const name = `${locale}.${hash}.js`
    tables[locale] = `${prefix}/_next/static/${TABLE_DIR}/${name}`
    files.push([name, body])
  }
  return { keys: sortedKeys, tables, files, errors }
}

function settingsFromEnv() {
  const locales = (process.env.DIALECT_LOCALES || '').split(',').filter(Boolean)
  return {
    distDir: path.resolve(/*turbopackIgnore: true*/ process.env.DIALECT_DIST_DIR || '.next'),
    messages: process.env.DIALECT_MESSAGES || path.join(/*turbopackIgnore: true*/ process.cwd(), 'messages'),
    locales,
    defaultLocale: process.env.DIALECT_DEFAULT || locales[0],
    assetPrefix: process.env.DIALECT_ASSET_PREFIX || '',
  }
}

export function resolveTableSources(settings = settingsFromEnv()) {
  const file = manifestPath(settings.distDir)
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')).tables
  const keys = new Set()
  for (const asset of scanTokenizedAssets(settings.distDir)) {
    for (const key of asset.neutral.keys) keys.add(key)
  }
  if (!keys.size) return null
  return buildTables({ ...settings, keys }).tables
}

let cached
function tableSources() {
  if (process.env.NODE_ENV !== 'production') return resolveTableSources()
  if (cached === undefined) cached = resolveTableSources()
  return cached
}

export function tableSrc(locale) {
  const sources = tableSources()
  return (sources && sources[locale]) || null
}

export function DialectScript({ locale }) {
  if (process.env.DIALECT_LOCALE_SOURCE !== 'url') return null
  const src = tableSrc(locale)
  return src ? createElement('script', { src }) : null
}
