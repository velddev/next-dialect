import createIntlMiddleware from 'next-intl/middleware'
import { createUrlLocaleProxy } from 'next-dialect/url-proxy'

const locales = ['en', 'nl']

const intl = createIntlMiddleware({
  locales,
  defaultLocale: 'en',
  localePrefix: 'always',
  localeCookie: false,
  alternateLinks: false,
})

const dialect = createUrlLocaleProxy({ locales })

export function proxy(request) {
  return dialect(request, intl(request))
}

export const config = { matcher: ['/((?!_next|favicon.ico).*)'] }
