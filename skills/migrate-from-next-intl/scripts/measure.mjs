#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { loadCatalog } from './scan.mjs'

const MIN_MESSAGE_LENGTH = 12
export const PROVIDER_PAYLOAD = /NextIntlClientProvider|\\*"messages\\*":\{/
const gzipSize = (text) => zlib.gzipSync(Buffer.from(text), { level: 9 }).length

export function scriptUrls(html, pageUrl) {
  const urls = new Set()
  for (const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) urls.add(new URL(m[1].replace(/&amp;/g, '&'), pageUrl).href)
  for (const m of html.matchAll(/<link\b[^>]*\brel="(?:modulepreload|preload)"[^>]*\bhref="([^"]+\.js[^"]*)"/g)) {
    urls.add(new URL(m[1].replace(/&amp;/g, '&'), pageUrl).href)
  }
  return [...urls]
}

function spellings(text) {
  const json = JSON.stringify(text).slice(1, -1)
  return [...new Set([text, json, json.replace(/"/g, '\\\\\\"'), text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')])]
}

export function messagesIn(text, catalog) {
  const found = []
  for (const [key, value] of Object.entries(catalog)) {
    if (typeof value !== 'string' || value.length < MIN_MESSAGE_LENGTH) continue
    if (spellings(value).some((s) => text.includes(s))) found.push(key)
  }
  return found
}

const leafCount = (catalog) => Object.values(catalog).filter((v) => typeof v === 'string').length || 1
const bytesOf = (catalog, keys) => keys.reduce((n, k) => n + Buffer.byteLength(catalog[k]), 0)

export async function measurePage(pageUrl, catalog, { headers = {} } = {}) {
  const get = async (url) => {
    const res = await fetch(url, { headers: { 'accept-encoding': 'identity', ...headers } })
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
    return res.text()
  }
  const html = await get(pageUrl)
  const scripts = await Promise.all(scriptUrls(html, pageUrl).map(async (url) => ({ url, text: await get(url) })))
  const scriptText = scripts.map((s) => s.text).join('\n')
  const inHtml = messagesIn(html, catalog)
  const inScripts = messagesIn(scriptText, catalog)
  return {
    url: pageUrl,
    html: { raw: Buffer.byteLength(html), gzip: gzipSize(html), messages: inHtml.length, messageBytes: bytesOf(catalog, inHtml) },
    scripts: {
      count: scripts.length,
      raw: Buffer.byteLength(scriptText),
      gzip: scripts.reduce((n, s) => n + gzipSize(s.text), 0),
      messages: inScripts.length,
      messageBytes: bytesOf(catalog, inScripts),
    },
    nextIntlProviderPayload: PROVIDER_PAYLOAD.test(html),
    catalogShare: Number((new Set([...inHtml, ...inScripts]).size / leafCount(catalog)).toFixed(3)),
  }
}

function parseArgv(argv) {
  const opts = { urls: [], pattern: '{locale}.json', locale: 'en', headers: {} }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--messages') opts.messages = argv[++i]
    else if (a === '--pattern') opts.pattern = argv[++i]
    else if (a === '--locale') opts.locale = argv[++i]
    else if (a === '--cookie') opts.headers.cookie = argv[++i]
    else if (a === '--out') opts.out = argv[++i]
    else opts.urls.push(a)
  }
  if (!opts.messages || !opts.urls.length) {
    throw new Error('usage: measure.mjs --messages <dir> [--pattern "{locale}/messages.json"] [--locale en] [--cookie k=v] [--out file.json] <url>...')
  }
  return opts
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const opts = parseArgv(process.argv.slice(2))
  const catalog = loadCatalog(path.resolve(opts.messages), opts.pattern, opts.locale)
  const results = []
  for (const url of opts.urls) results.push(await measurePage(url, catalog, { headers: opts.headers }))
  const text = JSON.stringify({ locale: opts.locale, results }, null, 2)
  if (opts.out) fs.writeFileSync(opts.out, text + '\n')
  process.stdout.write(text + '\n')
}
