import { NextResponse } from 'next/server'

function envLocales() {
  return (process.env.DIALECT_LOCALES || '').split(',').filter(Boolean)
}

export function createUrlLocaleProxy(options = {}) {
  const locales = options.locales || envLocales()
  if (!locales.length) {
    throw new Error(
      '[next-dialect] createUrlLocaleProxy: no locales. Pass { locales } or load next.config ' +
        'through withDialect so DIALECT_LOCALES is published.'
    )
  }

  function localeOfPath(pathname) {
    const first = pathname.split('/')[1]
    return locales.find((locale) => locale.toLowerCase() === first?.toLowerCase()) ?? null
  }

  function localeOf(request, response) {
    const rewrite = response && response.headers.get('x-middleware-rewrite')
    if (rewrite) {
      let { pathname } = new URL(rewrite, request.url)
      const { basePath, buildId } = request.nextUrl
      if (basePath && pathname.startsWith(basePath + '/')) pathname = pathname.slice(basePath.length)
      const dataPath = '/_next/data/' + buildId + '/'
      if (buildId && pathname.startsWith(dataPath) && pathname.endsWith('.json')) {
        pathname = pathname.slice(dataPath.length - 1, -5)
      }
      const rewritten = localeOfPath(pathname)
      if (rewritten) return rewritten
    }
    return localeOfPath(request.nextUrl.pathname)
  }

  const isResponse = (value) =>
    value instanceof Response || Boolean(value && value.headers && typeof value.headers.get === 'function')

  function apply(request, upstream) {
    const response = isResponse(upstream) ? upstream : NextResponse.next()
    if (response.headers.has('location') || response.headers.has('content-language')) return response
    const locale = localeOf(request, response)
    if (!locale) return response
    try {
      response.headers.set('content-language', locale)
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      const copy = new Response(response.body, response)
      copy.headers.set('content-language', locale)
      return copy
    }
    return response
  }

  function proxy(request, upstream) {
    if (upstream && typeof upstream.then === 'function') {
      return upstream.then((resolved) => apply(request, resolved))
    }
    return apply(request, upstream)
  }
  proxy.localeOf = localeOf
  return proxy
}

export default createUrlLocaleProxy
