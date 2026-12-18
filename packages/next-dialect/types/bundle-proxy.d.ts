import type { IncomingMessage, ServerResponse } from 'node:http'

export interface BundleProxyOptions {
  staticDir: string
  messagesDir: string
  locales: string[]
  defaultLocale: string
  cookieName?: string
}

export interface BundleProxy {
  readonly localized: Set<string>
  rewriteHtml(html: string, locale: string): string
  handle(req: IncomingMessage, res: ServerResponse, pathname: string): boolean
}

export declare function createBundleProxy(options: BundleProxyOptions): BundleProxy
