import type { NextConfig } from 'next'

export interface DialectTypesOptions {
  output?: string
}

export interface DialectOptions {
  locales: readonly string[]
  defaultLocale?: string
  messages?: string
  messagesPattern?: string
  localePrefix?: 'always' | 'as-needed'
  localeParam?: string
  compiler?: 'loader' | 'babel'
  localeSource?: 'cookie' | 'url'
  detection?: {
    cookie?: string
    acceptLanguage?: boolean
  }
  types?: DialectTypesOptions | false
  timeZone?: string
}

export declare const TURBOPACK_GLOB: '*.{js,jsx,mjs,ts,tsx,mts}'

type TurbopackRules = NonNullable<NonNullable<NextConfig['turbopack']>['rules']>

export type TurbopackRule = Exclude<TurbopackRules[string], unknown[]>

export interface DialectLoaderOptions {
  messages?: string
  messagesPattern?: string
  locales?: readonly string[]
  defaultLocale?: string
  localeParam?: string
  trackOnly?: boolean
}

export declare function turbopackRules(options?: DialectLoaderOptions): TurbopackRule[]

type CompilerOptions = NonNullable<NextConfig['compiler']>

export type DialectNextConfig<C extends NextConfig> = C &
  Required<Pick<NextConfig, 'transpilePackages'>> & {
    compiler: Required<Pick<CompilerOptions, 'runAfterProductionCompile'>>
  }

export declare function withDialect<C extends NextConfig>(
  nextConfig: C,
  dialect: DialectOptions
): DialectNextConfig<C>
