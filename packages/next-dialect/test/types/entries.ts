import type { NextConfig } from 'next'
import { NextResponse, type NextRequest } from 'next/server'
import {
  withDialect,
  DIALECT_CONFIG,
  TURBOPACK_GLOB,
  turbopackRules,
  type ResolvedDialectOptions,
} from 'next-dialect/config'
import { createDialectProxy } from 'next-dialect/proxy'
import { createUrlLocaleProxy, type UrlLocaleProxy } from 'next-dialect/url-proxy'
import { chunkId, matchesSegment, segmentTableUrls, currentUrlLocaleState } from 'next-dialect/url-locale'

const config = withDialect(
  { output: 'export', turbopack: { rules: { '*.svg': { loaders: ['@svgr/webpack'], as: '*.js' } } } },
  {
    locales: ['en', 'nl'],
    messages: './messages',
    messagesPattern: '{locale}/messages.json',
    intlSources: ['next-intl', '@/i18n/translations'],
    localeSource: 'url',
    types: { output: './types/dialect-messages.d.ts', nextIntlAppConfig: true },
  }
)
const output: 'export' = config.output
const asNext: NextConfig = config
const resolved: ResolvedDialectOptions = config[DIALECT_CONFIG]
const source: 'cookie' | 'url' = resolved.localeSource
const transpiled: string[] = config.transpilePackages
const rules: NextConfig = { turbopack: { rules: { [TURBOPACK_GLOB]: turbopackRules() } } }

withDialect({}, { locales: ['en'], types: false, localeSource: 'cookie' })
// @ts-expect-error
withDialect({}, {})
// @ts-expect-error
withDialect({}, { locales: ['en'], localeSource: 'path' })

export const proxy = createDialectProxy({ localePrefix: 'as-needed' })
// @ts-expect-error
createDialectProxy({ localePrefix: 'never' })
// @ts-expect-error
createDialectProxy({ localeSource: 'header' })
const viaDialect: UrlLocaleProxy = createDialectProxy({ localeSource: 'url', locales: ['en'] })

const urlProxy = createUrlLocaleProxy({ locales: ['en', 'nl'] })
createUrlLocaleProxy()
export async function middleware(request: NextRequest) {
  const direct: Response = urlProxy(request)
  const wrapped: Response = urlProxy(request, NextResponse.rewrite(new URL('/en', request.url)))
  const awaited: Response = await urlProxy(request, Promise.resolve(NextResponse.next()))
  // @ts-expect-error
  const notAwaited: Response = urlProxy(request, Promise.resolve(NextResponse.next()))
  const locale: string | null = urlProxy.localeOf(request, wrapped)
  return [direct, awaited, notAwaited, locale, viaDialect.localeOf(request)]
}
// @ts-expect-error
createUrlLocaleProxy({ locales: 'en' })

const id: string = chunkId('chunks/app/page.js')
const urls: string[] = segmentTableUrls(currentUrlLocaleState(), 'en', '[locale]/page')
const matches: boolean = matchesSegment('/[locale]/page', '[locale]/page')

export { output, asNext, source, transpiled, rules, id, urls, matches }
