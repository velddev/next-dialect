import type { NextRequest, NextResponse } from 'next/server'
import type { UrlLocaleProxy } from 'next-dialect/url-proxy'

export interface DialectProxyOptions {
  locales?: readonly string[]
  defaultLocale?: string
  localePrefix?: 'always' | 'as-needed'
  cookie?: string
  acceptLanguage?: boolean
  messages?: string
  staticDir?: string
  localeSource?: 'cookie' | 'url'
}

export type DialectProxy = (request: NextRequest) => Response | NextResponse | undefined

export declare function createDialectProxy(
  options: DialectProxyOptions & { localeSource: 'url' }
): UrlLocaleProxy
export declare function createDialectProxy(options?: DialectProxyOptions): DialectProxy | UrlLocaleProxy

export default createDialectProxy
