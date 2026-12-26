import { localeHref, t } from 'next-dialect'
import type { NextConfig } from 'next'
import { NextResponse, type NextRequest } from 'next/server'
import {
  withDialect,
  TURBOPACK_GLOB,
  turbopackRules,
} from 'next-dialect/config'
import createMiddleware from 'next-intl/middleware'
import { createDialectProxy } from 'next-dialect/proxy'
// @ts-expect-error
import { __icu } from 'next-dialect/format'
// @ts-expect-error
import { bind } from 'next-dialect/internal'
// @ts-expect-error
import { DialectProvider } from 'next-dialect/provider'
import { createUrlLocaleProxy, type UrlLocaleProxy } from 'next-dialect/url-proxy'
import { dialectJest, dialectVitest } from 'next-dialect/testing'
import { chunkId, matchesSegment, segmentTableUrls, currentUrlLocaleState } from 'next-dialect/url-locale'

const config = withDialect(
  { output: 'export', turbopack: { rules: { '*.svg': { loaders: ['@svgr/webpack'], as: '*.js' } } } },
  {
    locales: ['en', 'nl'],
    messages: './messages',
    messagesPattern: '{locale}/messages.json',
    localeSource: 'url',
    types: { output: './types/dialect-messages.d.ts' },
    timeZone: 'Europe/Amsterdam',
  }
)
const output: 'export' = config.output
const asNext: NextConfig = config
const transpiled: string[] = config.transpilePackages
const rules: NextConfig = { turbopack: { rules: { [TURBOPACK_GLOB]: turbopackRules() } } }

withDialect({}, { locales: ['en'], types: false, localeSource: 'cookie' })
// @ts-expect-error
withDialect({}, {})
// @ts-expect-error
withDialect({}, { locales: ['en'], timeZone: 60 })
// @ts-expect-error
withDialect({}, { locales: ['en'], localeSource: 'path' })
// @ts-expect-error
withDialect({}, { locales: ['en'], intlSources: ['next-intl'] })
// @ts-expect-error
withDialect({}, { locales: ['en'], types: { nextIntlAppConfig: true } })

export const proxy = createDialectProxy({ localePrefix: 'as-needed' })
// @ts-expect-error
createDialectProxy({ localePrefix: 'never' })
// @ts-expect-error
createDialectProxy({ localeSource: 'header' })
const viaDialect: UrlLocaleProxy = createDialectProxy({ localeSource: 'url', locales: ['en'] })

const urlProxy = createUrlLocaleProxy({ locales: ['en', 'nl'] })
createUrlLocaleProxy()
export async function middleware(request: NextRequest) {
  const unprefixed = createMiddleware({ locales: ['en', 'nl'], defaultLocale: 'en', localePrefix: 'never' })
  const composed: Response = urlProxy(request, unprefixed(request))
  const empty: Promise<Response> = urlProxy(request, Promise.resolve())
  const direct: Response = urlProxy(request)
  const wrapped: Response = urlProxy(request, NextResponse.rewrite(new URL('/en', request.url)))
  const awaited: Response = await urlProxy(request, Promise.resolve(NextResponse.next()))
  // @ts-expect-error
  const notAwaited: Response = urlProxy(request, Promise.resolve(NextResponse.next()))
  const locale: string | null = urlProxy.localeOf(request, wrapped)
  return [composed, await empty, direct, awaited, notAwaited, locale, viaDialect.localeOf(request)]
}
// @ts-expect-error
createUrlLocaleProxy({ locales: 'en' })

const readonlyRouting: Readonly<{ locales: readonly ['en', 'nl'] }> = { locales: ['en', 'nl'] }
const mutableLocales: string[] = ['en', 'nl']
withDialect({}, { locales: readonlyRouting.locales })
withDialect({}, { locales: mutableLocales })
createUrlLocaleProxy({ locales: readonlyRouting.locales })
createUrlLocaleProxy({ locales: mutableLocales })
createDialectProxy({ locales: readonlyRouting.locales })
createDialectProxy({ locales: mutableLocales })
createDialectProxy({ localeSource: 'url', locales: readonlyRouting.locales })
turbopackRules({ locales: readonlyRouting.locales })
turbopackRules({ locales: mutableLocales })

const id: string = chunkId('chunks/app/page.js')
const urls: string[] = segmentTableUrls(currentUrlLocaleState(), 'en', '[locale]/page')
const matches: boolean = matchesSegment('/[locale]/page', '[locale]/page')

export { output, asNext, transpiled, rules, id, urls, matches }

export { __icu, bind }

const jestConfig: () => Promise<{ testEnvironment: string }> = dialectJest(async () => ({ testEnvironment: 'jsdom' }), { dir: 'apps/web' })
dialectJest({ testEnvironment: 'jsdom' })
const vitestPlugin: { name: string } = dialectVitest()
// @ts-expect-error
dialectVitest({ locale: 'nl' })

export { jestConfig, vitestPlugin }

const locale: string = t.locale
const currentHref: string = localeHref('/shop')
const otherHref: string = localeHref(currentHref, 'nl')
export { locale, currentHref, otherHref }
