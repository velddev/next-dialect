import type { NextRequest, NextResponse } from 'next/server'

export interface DialectProxyOptions {
  locales?: string[]
  defaultLocale?: string
  localePrefix?: 'always' | 'as-needed'
  cookie?: string
  acceptLanguage?: boolean
  messages?: string
  staticDir?: string
}

export type DialectProxy = (request: NextRequest) => Response | NextResponse | undefined

export declare function createDialectProxy(options?: DialectProxyOptions): DialectProxy

export default createDialectProxy
