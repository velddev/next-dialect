// next-dialect/proxy — the whole server story as a Next Proxy handler, so a
// deployment needs no custom server at all. Mount it from the project root:
//
//   // proxy.ts
//   import { createDialectProxy } from 'next-dialect/proxy'
//
//   export const proxy = createDialectProxy()
//   export const config = { matcher: '/((?!_next/image|favicon.ico).*)' }
//
// Then `next build && next start` is the whole deployment, and it works on
// platforms that do not run custom servers.
//
// Requires the Node.js runtime, which Proxy in Next 16 uses by default.
import fs from 'node:fs'
import path from 'node:path'
import { NextResponse } from 'next/server'
import { createUrlLocaleProxy } from './url-proxy.mjs'
import { decodePath } from './asset-path.mjs'
import catalogs from './compiler/catalog.cjs'
import tokens from './compiler/tokens.cjs'
import { chunkForAnyLocale, localeOfChunk } from './chunk-name.mjs'
import { COOKIE_VARIANT_CACHE_CONTROL, cookieVariantEtag, matchesEtag } from './cookie-variant.mjs'

const { hasTokens, replaceTokens, jsEscape } = tokens

const PREFIX = '/_next/static/'
const TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
}
const COOKIE_MAX_AGE = 31536000

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.isFile()) out.push(p)
  }
  return out
}

/**
 * @param {object} [options] Overrides for what `withDialect` publishes to the
 *   environment. Supply these when the settings cannot be read at runtime —
 *   a platform that evaluates next.config only at build time, for instance.
 * @param {string[]} [options.locales]
 * @param {string} [options.defaultLocale]
 * @param {'always'|'as-needed'} [options.localePrefix]
 * @param {string} [options.cookie]
 * @param {boolean} [options.acceptLanguage]
 * @param {string} [options.messages]  Catalog directory.
 * @param {string} [options.staticDir] Defaults to `.next/static`.
 */
export function createDialectProxy(options = {}) {
  if ((options.localeSource || process.env.DIALECT_LOCALE_SOURCE) === 'url') {
    return createUrlLocaleProxy(options)
  }
  const locales =
    options.locales || (process.env.DIALECT_LOCALES || '').split(',').filter(Boolean)
  const defaultLocale = options.defaultLocale || process.env.DIALECT_DEFAULT || locales[0]
  const prefixMode =
    options.localePrefix || process.env.DIALECT_PREFIX_OVERRIDE || process.env.DIALECT_PREFIX || 'always'
  const cookieName = options.cookie || process.env.DIALECT_COOKIE || 'DIALECT_LOCALE'
  const acceptLanguage = options.acceptLanguage ?? process.env.DIALECT_ACCEPT_LANGUAGE !== '0'
  const assetPrefix = process.env.DIALECT_ASSET_PREFIX || ''
  const messagesDir =
    options.messages || process.env.DIALECT_MESSAGES || path.join(process.cwd(), 'messages')
  const staticDir =
    options.staticDir || path.resolve(/*turbopackIgnore: true*/ process.env.DIALECT_DIST_DIR || '.next', 'static')

  if (!locales.length) {
    throw new Error(
      '[next-dialect] createDialectProxy: no locales. withDialect publishes them via ' +
        'DIALECT_LOCALES when next.config is evaluated; if that does not happen in your ' +
        'runtime, pass { locales, defaultLocale } explicitly.'
    )
  }

  // Which emitted files carry message tokens. Scanned once, on the first
  // request rather than at module load, so importing this file stays cheap
  // and a missing build directory is not a startup crash.
  let localized = null
  function getLocalized() {
    if (localized) return localized
    localized = new Set()
    for (const file of walk(staticDir)) {
      if (!/\.(js|css)$/.test(file)) continue
      if (hasTokens(fs.readFileSync(file, 'utf8'))) {
        localized.add(path.relative(staticDir, file).split(path.sep).join('/'))
      }
    }
    return localized
  }

  const catalogCache = new Map()
  function catalogFor(locale) {
    if (!catalogCache.has(locale)) {
      catalogCache.set(locale, catalogs.loadResolved(messagesDir, locale, defaultLocale))
    }
    return catalogCache.get(locale)
  }

  // Substituted chunks are immutable for a (locale, file) pair, so they are
  // worth keeping after the first hit.
  const rendered = new Map()
  function render(locale, rel) {
    const key = locale + ':' + rel
    const hit = rendered.get(key)
    if (hit) return hit
    const file = path.join(/*turbopackIgnore: true*/ staticDir, rel)
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null
    if (fs.realpathSync(file) !== path.join(fs.realpathSync(staticDir), rel)) return null
    const { out, errors } = replaceTokens(fs.readFileSync(file, 'utf8'), {
      catalog: catalogFor(locale),
      locale,
      escape: jsEscape,
    })
    if (errors.length) console.error(`[next-dialect] ${rel} (${locale}): ${errors.join('; ')}`)
    const body = Buffer.from(out)
    const entry = { body, etag: cookieVariantEtag(locale, body) }
    rendered.set(key, entry)
    return entry
  }

  function cookieLocale(request) {
    const value = request.cookies.get(cookieName)?.value
    return value && locales.includes(value) ? value : defaultLocale
  }

  const urlLocale = createUrlLocaleProxy({ locales })
  const languages = new Map(locales.map((locale) => [locale.toLowerCase(), locale]))
  function likelyLocale(code) {
    try {
      return new Intl.Locale(code).maximize()
    } catch {
      return null
    }
  }

  const candidates = locales.map((locale) => ({ locale, likely: likelyLocale(locale) }))
  const languageRange = /^([a-z]{1,8}(?:-[a-z0-9]{1,8})*|\*)(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/

  function negotiate(request) {
    const fromCookie = request.cookies.get(cookieName)?.value
    if (fromCookie && locales.includes(fromCookie)) return fromCookie
    if (!acceptLanguage) return defaultLocale

    const preferences = new Map()
    for (const part of (request.headers.get('accept-language') || '').toLowerCase().split(',')) {
      const match = languageRange.exec(part.trim())
      if (match) preferences.set(match[1], Number(match[2] ?? 1))
    }
    for (const [range, quality] of [...preferences].sort((a, b) => b[1] - a[1])) {
      if (!quality) break
      if (range === '*') {
        const available = [defaultLocale, ...locales].find((locale) => {
          const language = locale.toLowerCase()
          return !preferences.has(language) && !preferences.has(language.split('-')[0])
        })
        if (available) return available
        continue
      }
      const base = range.split('-')[0]
      if (languages.has(range)) return languages.get(range)
      if (preferences.get(base) === 0) continue
      const requested = likelyLocale(range)
      if (!requested) continue
      let best
      let bestScore = -1
      for (const { locale, likely } of candidates) {
        if (likely?.language !== requested.language || preferences.get(locale.toLowerCase()) === 0) continue
        const score = (likely.script === requested.script ? 2 : 0) + (likely.region === requested.region ? 1 : 0)
        if (score > bestScore) {
          best = locale
          bestScore = score
        }
      }
      if (best) return best
    }
    return defaultLocale
  }

  function isFetchOrPrefetch(request) {
    return (
      request.headers.get('sec-fetch-dest') === 'empty' ||
      request.headers.has('next-router-segment-prefetch') ||
      request.headers.has('next-router-prefetch') ||
      request.headers.get('purpose') === 'prefetch' ||
      request.headers.get('sec-purpose')?.includes('prefetch')
    )
  }

  function remember(request, response, locale, negotiated = false) {
    if (negotiated) {
      response.headers.set('cache-control', COOKIE_VARIANT_CACHE_CONTROL)
      response.headers.append('vary', acceptLanguage ? 'Cookie, Accept-Language' : 'Cookie')
    }
    if (isFetchOrPrefetch(request)) return response
    response.cookies.set(cookieName, locale, {
      path: '/',
      maxAge: COOKIE_MAX_AGE,
      sameSite: 'lax',
    })
    return response
  }

  function assetPath({ basePath, pathname }) {
    if (pathname.startsWith(PREFIX)) return pathname.slice(PREFIX.length)
    const prefixed = assetPrefix.replace(/\/$/, '') + PREFIX
    const address = basePath + pathname
    return assetPrefix.startsWith('/') && address.startsWith(prefixed) ? address.slice(prefixed.length) : null
  }

  return function proxy(request) {
    // Cloning nextUrl carries the query string along, so redirects and
    // rewrites below only ever have to touch the pathname.
    const { pathname } = request.nextUrl

    // ---- assets -----------------------------------------------------------
    const asset = assetPath(request.nextUrl)
    if (asset !== null) {
      const requested = decodePath(asset)
      if (requested === null) return new Response(null, { status: 400 })
      const named = localeOfChunk(requested, locales)
      const inUrl = locales.includes(named) ? named : null
      const rel = inUrl ? chunkForAnyLocale(requested) : requested
      // A chunk with no messages in it is the same file for every locale;
      // let Next serve it, with one cache entry for all of them.
      if (!getLocalized().has(rel)) return
      const entry = render(inUrl || cookieLocale(request), rel)
      if (!entry) return

      const headers = {
        'content-type': TYPES[path.extname(rel)] || 'application/octet-stream',
        'cache-control': COOKIE_VARIANT_CACHE_CONTROL,
        etag: entry.etag,
        vary: inUrl ? 'Accept-Encoding' : 'Accept-Encoding, Cookie',
      }
      if (matchesEtag(request.headers.get('if-none-match'), entry.etag)) {
        return new Response(null, { status: 304, headers })
      }
      return new Response(entry.body, { headers })
    }

    // ---- pages ------------------------------------------------------------
    if (/^\/(?:api|_next)(?:\/|$)/.test(pathname)) return
    const prefixed = urlLocale.localeOf(request)

    if (!prefixed) {
      const locale = negotiate(request)
      const url = request.nextUrl.clone()
      url.pathname = '/' + locale + (pathname === '/' ? '' : pathname)
      if (prefixMode === 'as-needed' && locale === defaultLocale) {
        // The default locale is canonical at un-prefixed URLs; rewrite rather
        // than redirect so the address bar keeps the short form.
        return remember(request, NextResponse.rewrite(url), locale, true)
      }
      return remember(request, NextResponse.redirect(url, 307), locale, true)
    }

    const segments = pathname.split('/').filter(Boolean)
    const stripDefault = prefixMode === 'as-needed' && prefixed === defaultLocale && !languages.has(segments[1]?.toLowerCase())
    if (stripDefault) {
      const url = request.nextUrl.clone()
      let response
      if (isFetchOrPrefetch(request)) {
        url.pathname = '/' + [prefixed, ...segments.slice(1)].join('/')
        response = segments[0] === prefixed ? NextResponse.next() : NextResponse.rewrite(url)
      } else {
        url.pathname = '/' + segments.slice(1).join('/')
        response = NextResponse.redirect(url, 308)
      }
      response.headers.set('Cache-Control', 'private, no-store')
      return remember(request, response, prefixed)
    }
    if (segments[0] !== prefixed) {
      const url = request.nextUrl.clone()
      url.pathname = '/' + [prefixed, ...segments.slice(1)].join('/')
      return remember(request, NextResponse.redirect(url, 307), prefixed)
    }

    // Already on a locale-prefixed URL: make the cookie agree, so the chunks
    // this page is about to request resolve to the same locale. This is the
    // step that replaces rewriting asset URLs into the HTML.
    const response = NextResponse.next()
    if (prefixMode === 'as-needed' && request.headers.get('sec-fetch-dest') === 'document' && cookieLocale(request) !== prefixed) {
      response.headers.set('Cache-Control', 'private, no-store')
    }
    return remember(request, response, prefixed)
  }
}

export default createDialectProxy
