import type { NextRequest } from 'next/server'

export interface UrlLocaleProxyOptions {
  locales?: readonly string[]
}

export interface UrlLocaleProxy {
  (request: NextRequest, upstream?: Response | void): Response
  (request: NextRequest, upstream: Promise<Response | void>): Promise<Response>
  (request: NextRequest, upstream?: Response | void | Promise<Response | void>): Response | Promise<Response>
  localeOf(request: NextRequest, response?: Response): string | null
}

export declare function createUrlLocaleProxy(options?: UrlLocaleProxyOptions): UrlLocaleProxy

export default createUrlLocaleProxy
