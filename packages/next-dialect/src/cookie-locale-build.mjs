import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ANY_LOCALE, chunkForLocale } from './chunk-name.mjs'
import catalogs from './compiler/catalog.cjs'
import tokens from './compiler/tokens.cjs'
import { missingHash, renameFiles, replaceReferences, versionedName } from './url-locale-build.mjs'
import { tokenizedChunks } from './url-locale.mjs'

export function markLocalizedChunks(distDir, checked, { locales, defaultLocale }) {
  const marked = new Map()
  const errors = []
  const base = checked.get(defaultLocale)
  for (const { rel, content } of tokenizedChunks(distDir)) {
    for (const key of tokens.tokenKeys(content)) {
      if (key === tokens.LOCALE_KEY || Object.hasOwn(base, key)) continue
      for (const locale of locales) {
        if (!Object.hasOwn(checked.get(locale), key)) errors.push(`${locale} ${rel}: unknown message key "${key}"`)
      }
    }
    if (!rel.endsWith('.js') || rel.endsWith(ANY_LOCALE + '.js')) continue
    const name = versionedName(rel, content)
    if (!name) errors.push(missingHash(rel))
    else marked.set(name.token, name.token + ANY_LOCALE)
  }
  if (errors.length) throw new Error('[next-dialect] cookie locale build failed:\n  ' + errors.join('\n  '))
  if (!marked.size) return
  renameFiles(distDir, marked)
  replaceReferences(distDir, marked)
}

const INTEGRITY_MANIFEST = 'subresource-integrity-manifest.json'

export function refreshChunkIntegrity(distDir, cookieSettings) {
  const server = path.join(distDir, 'server')
  if (!fs.existsSync(path.join(server, INTEGRITY_MANIFEST))) return

  const hashes = new Map()
  let resolved
  function hashesFor(file, integrity) {
    if (hashes.has(file)) return hashes.get(file)
    const [algorithm] = integrity.split('-')
    const digest = (body) => algorithm + '-' + crypto.createHash(algorithm).update(body).digest('base64')
    const bytes = fs.readFileSync(path.join(distDir, file))
    const source = cookieSettings && bytes.toString()
    const entries = {}
    if (source && tokens.hasTokens(source)) {
      const { locales, messages, messagesPattern, timeZone, defaultLocale } = cookieSettings
      resolved ??= locales.map((locale) => ({ locale, catalog: catalogs.loadResolved(messages, locale, defaultLocale, messagesPattern) }))
      const variants = resolved.map(({ locale, catalog }) => {
        const hash = digest(tokens.replaceTokens(source, { locale, catalog, timeZone }).out)
        if (file.endsWith(ANY_LOCALE + '.js')) entries[chunkForLocale(file, locale, locales)] = hash
        return hash
      })
      entries[file] = [...new Set(variants)].join(' ')
    } else {
      entries[file] = digest(bytes)
    }
    hashes.set(file, entries)
    return entries
  }

  for (const rel of fs.readdirSync(server, { recursive: true })) {
    if (path.basename(rel) !== INTEGRITY_MANIFEST) continue
    const file = path.join(server, rel)
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const [asset, integrity] of Object.entries(manifest)) {
      if (!asset.startsWith('static/') || !/\.(js|css)$/.test(asset) || !fs.existsSync(path.join(distDir, asset))) continue
      Object.assign(manifest, hashesFor(asset, integrity))
    }
    const json = JSON.stringify(manifest, null, 2)
    fs.writeFileSync(file, json)
    const script = file.replace(/\.json$/, '.js')
    if (fs.existsSync(script)) fs.writeFileSync(script, 'self.__SUBRESOURCE_INTEGRITY_MANIFEST=' + JSON.stringify(json))
  }
}
