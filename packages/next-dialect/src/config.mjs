// withDialect(nextConfig, dialectConfig): the only configuration surface.
// Publishes settings via env (read by the compiler, runtimes and proxy)
// and wires the chosen compiler front-end.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compilerFingerprint } from './compiler/fingerprint.cjs'
import typegen from './compiler/types.cjs'
import { productionCompileHook } from './production-compile.mjs'

const LOADER = fileURLToPath(new URL('./loader.cjs', import.meta.url))
const LOADER_DIR = path.dirname(LOADER)

export const TURBOPACK_GLOB = '*.{js,jsx,mjs,ts,tsx,mts}'

const APP_SOURCE = { all: [{ not: 'foreign' }, { not: { path: /node_modules/ } }] }

function compilerOptions({ messages, messagesPattern, locales, defaultLocale, localeParam, compiler }) {
  return {
    messages: path.relative(LOADER_DIR, path.resolve(messages)).split(path.sep).join('/'),
    messagesPattern,
    locales,
    defaultLocale,
    localeParam,
    compilerFingerprint: compilerFingerprint(),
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

const fromWorkingDir = (dir) => path.relative(process.cwd(), dir).split(path.sep).join('/') || '.'

function compiledSettings({ DIALECT_MESSAGES, DIALECT_DIST_DIR, ...settings }) {
  const relocatable = {
    ...settings,
    DIALECT_MESSAGES: fromWorkingDir(DIALECT_MESSAGES),
    DIALECT_DIST_DIR: fromWorkingDir(DIALECT_DIST_DIR),
  }
  return Object.fromEntries(Object.entries(relocatable).map(([name, value]) => [`process.env.${name}`, value]))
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
  const staticExport = nextConfig.output === 'export'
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

  if (staticExport) d.localeSource = 'url'
  if (d.timeZone !== undefined) assertTimeZone(d.timeZone)

  const settings = {
    DIALECT_MESSAGES: path.resolve(d.messages),
    DIALECT_MESSAGES_PATTERN: d.messagesPattern,
    DIALECT_DEFAULT: d.defaultLocale,
    DIALECT_LOCALES: d.locales.join(','),
    DIALECT_PARAM: d.localeParam,
    DIALECT_PREFIX: d.localePrefix,
    DIALECT_COOKIE: d.detection.cookie,
    DIALECT_ACCEPT_LANGUAGE: d.detection.acceptLanguage === false ? '0' : '1',
    DIALECT_LOCALE_SOURCE: d.localeSource,
    DIALECT_TIME_ZONE: d.timeZone || '',
    DIALECT_DIST_DIR: path.resolve((!staticExport && nextConfig.distDir) || '.next'),
    DIALECT_STATIC_EXPORT: staticExport ? '1' : '',
    DIALECT_ASSET_PREFIX: nextConfig.assetPrefix || nextConfig.basePath || '',
  }
  Object.assign(process.env, settings)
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
      define: {
        ...nextConfig.compiler?.define,
        'process.env.DIALECT_CHUNK_LOCALES': settings.DIALECT_LOCALES,
        'process.env.DIALECT_PATH_LOCALES': d.localePrefix === 'never' ? '' : settings.DIALECT_LOCALES,
        'process.env.DIALECT_UNPREFIXED': d.localePrefix === 'as-needed' ? d.defaultLocale : '',
        'process.env.DIALECT_TURBOPACK_CHUNKS': nextConfig.turbopack?.chunkLoadingGlobal || 'TURBOPACK',
        'process.env.DIALECT_URL_TABLES': d.localeSource === 'url' ? '1' : '',
      },
      defineServer: { ...nextConfig.compiler?.defineServer, ...compiledSettings(settings) },
      runAfterProductionCompile: productionCompileHook({
        localeSource: d.localeSource,
        messages: settings.DIALECT_MESSAGES,
        messagesPattern: settings.DIALECT_MESSAGES_PATTERN,
        locales: d.locales,
        defaultLocale: d.defaultLocale,
        timeZone: settings.DIALECT_TIME_ZONE,
        assetPrefix: settings.DIALECT_ASSET_PREFIX,
        runtimeDistDir: settings.DIALECT_DIST_DIR,
        staticExport,
        standalone: nextConfig.output === 'standalone',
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

  return cfg
}
