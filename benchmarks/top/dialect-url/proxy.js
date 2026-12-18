import createMiddleware from 'next-intl/middleware'
import { createUrlLocaleProxy } from 'next-dialect/url-proxy'
import { LOCALES, DEFAULT_LOCALE } from '../locales.mjs'

const intl = createMiddleware({ locales: LOCALES, defaultLocale: DEFAULT_LOCALE, localePrefix: 'always' })
const dialect = createUrlLocaleProxy({ locales: LOCALES })

export function proxy(request) {
  return dialect(request, intl(request))
}

export const config = { matcher: ['/((?!_next|favicon.ico).*)'] }
