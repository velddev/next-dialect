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
import { createDialectServer, type DialectServerOptions } from 'next-dialect/server'
import { createBundleProxy, type BundleProxy } from 'next-dialect/bundle-proxy'
// @ts-expect-error
import { __icu } from 'next-dialect/format'
// @ts-expect-error
import { bind } from 'next-dialect/internal'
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
const resolved: ResolvedDialectOptions = config[DIALECT_CONFIG]
const source: 'cookie' | 'url' = resolved.localeSource
const timeZone: string | undefined = resolved.timeZone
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

export { output, asNext, source, timeZone, transpiled, rules, id, urls, matches }

const serverOptions: DialectServerOptions = { port: 3000, dialect: { locales: ['en', 'nl'], defaultLocale: 'en' } }
const server: Promise<import('node:http').Server> = createDialectServer(serverOptions)
// @ts-expect-error
createDialectServer({ dialect: { locales: ['en'] } })
const bundleProxy: BundleProxy = createBundleProxy({
  staticDir: 'dist',
  messagesDir: 'messages',
  locales: ['en', 'nl'],
  defaultLocale: 'en',
})
const localized: Set<string> = bundleProxy.localized
const html: string = bundleProxy.rewriteHtml('<html></html>', 'nl')
// @ts-expect-error
createBundleProxy({ staticDir: 'dist', locales: ['en'], defaultLocale: 'en' })

export { server, localized, html, __icu, bind }

const jestConfig: () => Promise<{ testEnvironment: string }> = dialectJest(async () => ({ testEnvironment: 'jsdom' }), { dir: 'apps/web' })
dialectJest({ testEnvironment: 'jsdom' })
const vitestPlugin: { name: string } = dialectVitest()
// @ts-expect-error
dialectVitest({ locale: 'nl' })

export { jestConfig, vitestPlugin }
