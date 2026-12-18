import type { NextConfig } from 'next'

export interface DialectTypesOptions {
  output?: string
  nextIntlAppConfig?: boolean
}

export interface DialectOptions {
  locales: string[]
  defaultLocale?: string
  messages?: string
  messagesPattern?: string
  intlSources?: string[]
  localePrefix?: 'always' | 'as-needed'
  localeParam?: string
  compiler?: 'loader' | 'babel'
  detection?: {
    cookie?: string
    acceptLanguage?: boolean
  }
  types?: DialectTypesOptions | false
}

export declare function withDialect<C extends NextConfig>(nextConfig: C, dialect: DialectOptions): C
