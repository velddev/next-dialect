// withDialect(nextConfig, dialectConfig): the only configuration surface.
// Publishes settings via env (read by the compiler, runtimes, proxy and CLI)
// and wires the chosen compiler front-end.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import typegen from './compiler/types.cjs'
import { productionCompileHook } from './production-compile.mjs'

const LOADER = fileURLToPath(new URL('./loader.cjs', import.meta.url))
const LOADER_DIR = path.dirname(LOADER)

export const DIALECT_CONFIG = Symbol.for('next-dialect.config')

export const TURBOPACK_GLOB = '*.{js,jsx,mjs,ts,tsx,mts}'

const APP_SOURCE = { all: [{ not: 'foreign' }, { not: { path: /node_modules/ } }] }

function compilerOptions({ messages, messagesPattern, locales, defaultLocale, localeParam, compiler }) {
  return {
    messages: path.relative(LOADER_DIR, path.resolve(messages)).split(path.sep).join('/'),
    messagesPattern,
    locales,
    defaultLocale,
    localeParam,
    ...(compiler === 'babel' && { trackOnly: true }),
  }
}

export function turbopackRules(options = {}) {
  const rule = (target, bundle) => ({
    condition: { all: [APP_SOURCE, bundle] },
    loaders: [{ loader: LOADER, options: { ...options, target } }],
  })
  return [rule('client', 'browser'), rule('server', { not: 'browser' })]
}

function withTurbopackRules(userTurbopack = {}, options) {
  const userRules = userTurbopack.rules || {}
  const existing = userRules[TURBOPACK_GLOB]
  const existingList = existing == null ? [] : Array.isArray(existing) ? existing : [existing]
  return {
    ...userTurbopack,
    rules: { ...userRules, [TURBOPACK_GLOB]: [...turbopackRules(options), ...existingList] },
  }
}

function assertTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat('en', { timeZone })
  } catch {
    throw new Error(
      `[next-dialect] withDialect: timeZone must be an IANA time zone such as 'Europe/Amsterdam' or 'UTC', got ${JSON.stringify(timeZone)}.`
    )
  }
}

export function withDialect(nextConfig = {}, dialect = {}) {
  const d = {
    locales: dialect.locales || [],
    defaultLocale: dialect.defaultLocale || (dialect.locales && dialect.locales[0]) || 'en',
    messages: dialect.messages || './messages',
    messagesPattern: dialect.messagesPattern || '{locale}.json',
    localePrefix: dialect.localePrefix || 'always', // 'always' | 'as-needed'
    localeParam: dialect.localeParam || 'locale',
    // 'loader' keeps Next on SWC (recommended); 'babel' suits projects that
    // already run Babel and want the plugin in their own pipeline.
    compiler: dialect.compiler || 'loader',
    types: dialect.types,
    timeZone: dialect.timeZone,
    localeSource: dialect.localeSource || 'cookie',
    detection: { cookie: 'DIALECT_LOCALE', acceptLanguage: true, ...(dialect.detection || {}) },
  }
  if (!d.locales.length) throw new Error('[next-dialect] withDialect: `locales` is required.')
  if (!['cookie', 'url'].includes(d.localeSource)) {
    throw new Error(`[next-dialect] withDialect: localeSource must be 'cookie' or 'url', got "${d.localeSource}".`)
  }

  if (d.timeZone !== undefined) assertTimeZone(d.timeZone)

  process.env.DIALECT_MESSAGES = path.resolve(d.messages)
  process.env.DIALECT_MESSAGES_PATTERN = d.messagesPattern
  process.env.DIALECT_DEFAULT = d.defaultLocale
  process.env.DIALECT_LOCALES = d.locales.join(',')
  process.env.DIALECT_PARAM = d.localeParam
  process.env.DIALECT_PREFIX = d.localePrefix
  process.env.DIALECT_COOKIE = d.detection.cookie
  process.env.DIALECT_LOCALE_SOURCE = d.localeSource
  process.env.DIALECT_TIME_ZONE = d.timeZone || ''
  process.env.DIALECT_DIST_DIR = path.resolve(nextConfig.distDir || '.next')
  process.env.DIALECT_ASSET_PREFIX = nextConfig.assetPrefix || nextConfig.basePath || ''
  typegen.setupTypes(d)

  // Substituting messages changes string lengths after the bundle (and its
  // map) were generated, so any client source map is stale for localized
  // chunks. Next disables browser maps in production by default; warn only
  // when a project has deliberately turned them on.
  if (nextConfig.productionBrowserSourceMaps) {
    console.warn(
      '[next-dialect] productionBrowserSourceMaps is enabled: source maps for chunks that ' +
        'contain messages will not line up, because message text is substituted after bundling.'
    )
  }

  const cfg = {
    ...nextConfig,
    transpilePackages: [...new Set([...(nextConfig.transpilePackages || []), 'next-dialect'])],
    compiler: {
      ...nextConfig.compiler,
      runAfterProductionCompile: productionCompileHook({
        localeSource: d.localeSource,
        messages: process.env.DIALECT_MESSAGES,
        locales: d.locales,
        defaultLocale: d.defaultLocale,
        timeZone: d.timeZone,
        assetPrefix: process.env.DIALECT_ASSET_PREFIX,
        runtimeDistDir: process.env.DIALECT_DIST_DIR,
        staticExport: nextConfig.output === 'export',
        userHook: nextConfig.compiler?.runAfterProductionCompile,
      }),
    },
  }

  const options = compilerOptions(d)
  const optionsInModuleRequest = JSON.stringify(options)
  const userWebpack = nextConfig.webpack
  cfg.webpack = (config, ctx) => {
    config.module.rules.push({
      test: /\.(m?[jt]sx?)$/,
      exclude: /node_modules/,
      enforce: 'pre', // run before Next's SWC loader, on original source
      use: [{ loader: LOADER, options: optionsInModuleRequest }],
    })
    return userWebpack ? userWebpack(config, ctx) : config
  }
  cfg.turbopack = withTurbopackRules(nextConfig.turbopack, options)

  cfg[DIALECT_CONFIG] = d
  return cfg
}
