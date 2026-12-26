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

  function negotiate(request) {
    const fromCookie = request.cookies.get(cookieName)?.value
    if (fromCookie && locales.includes(fromCookie)) return fromCookie
    if (acceptLanguage) {
      for (const part of (request.headers.get('accept-language') || '').split(',')) {
        const code = part.split(';')[0].trim().toLowerCase()
        if (locales.includes(code)) return code
        const base = code.split('-')[0]
        if (locales.includes(base)) return base
      }
    }
    return defaultLocale
  }

  function remember(response, locale, negotiated = false) {
    if (negotiated) {
      response.headers.set('cache-control', COOKIE_VARIANT_CACHE_CONTROL)
    }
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
      const named = localeOfChunk(requested)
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
    const segments = pathname.split('/').filter(Boolean)
    const prefixed = locales.includes(segments[0]) ? segments[0] : null

    if (!prefixed) {
      const locale = negotiate(request)
      if (prefixMode === 'as-needed' && locale === defaultLocale) {
        // The default locale is canonical at un-prefixed URLs; rewrite rather
        // than redirect so the address bar keeps the short form.
        const url = request.nextUrl.clone()
        url.pathname = '/' + defaultLocale + (pathname === '/' ? '' : pathname)
        return remember(NextResponse.rewrite(url), locale, true)
      }
      const url = request.nextUrl.clone()
      url.pathname = '/' + locale + (pathname === '/' ? '' : pathname)
      return remember(NextResponse.redirect(url, 307), locale, true)
    }

    if (prefixMode === 'as-needed' && prefixed === defaultLocale) {
      const rest = '/' + segments.slice(1).join('/')
      const url = request.nextUrl.clone()
      url.pathname = rest === '/' ? '/' : rest
      const redirect = NextResponse.redirect(url, 308)
      redirect.headers.set('Cache-Control', 'private, no-store')
      return remember(redirect, prefixed)
    }

    // Already on a locale-prefixed URL: make the cookie agree, so the chunks
    // this page is about to request resolve to the same locale. This is the
    // step that replaces rewriting asset URLs into the HTML.
    return remember(NextResponse.next(), prefixed)
  }
}

export default createDialectProxy
