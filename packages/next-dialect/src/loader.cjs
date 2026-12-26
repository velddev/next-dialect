// Webpack/Turbopack-style loader front-end for the next-dialect transform.
//
// Runs as an `enforce: 'pre'` loader on app source only, so Next keeps using
// SWC for the actual compile — unlike the Babel plugin, which forces the
// whole project onto Babel. Files that never mention next-dialect are passed
// through untouched, so the parse cost lands on a handful of modules.
//
// The client/server split comes from the webpack layer Next assigns:
// 'app-pages-browser' is the browser bundle; 'rsc'/'ssr' are server layers.
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { getBabel } = require('./compiler/babel.cjs')
const createDialectTransform = require('./compiler/transform.cjs')
const { babelStamp } = require('./compiler/babel-stamp.cjs')

const BROWSER_LAYERS = new Set(['app-pages-browser', 'client', 'pages-dir-browser'])

function serverGenerator() {
  try {
    return require('next/dist/compiled/babel/generator').default
  } catch {
    return null
  }
}

function loaderSettings({ target, trackOnly, compilerFingerprint, messages, ...settings }) {
  if (messages === undefined) return createDialectTransform.settingsFromEnv()
  return { ...settings, messages: path.resolve(__dirname, messages) }
}

function isInside(dir, file) {
  const rel = path.relative(dir, file)
  return !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..'
}

async function trackableByTurbopack(loaderContext, file) {
  if (isInside(loaderContext.rootContext, file)) return true
  try {
    await loaderContext.getResolve({})(path.dirname(loaderContext.resourcePath), file)
    return true
  } catch {
    if (!fs.existsSync(file)) return false
    throw new Error(
      `[next-dialect] The message catalog ${file} lies outside the Turbopack root. ` +
        'Set `turbopack.root` in next.config to a folder that contains it.'
    )
  }
}

function bundleTarget(loaderContext, { target }) {
  if (target === 'client' || target === 'server') return target
  const layer = (loaderContext._module && loaderContext._module.layer) || ''
  return BROWSER_LAYERS.has(layer) ? 'client' : 'server'
}

function devCatalogStamp(isServer, file, settings) {
  if (process.env.NODE_ENV === 'production' || !isServer || !createDialectTransform.isSegmentEntry(file, settings)) return ''
  return '\n;' + JSON.stringify('next-dialect catalogs ' + createDialectTransform.catalogStamp(settings)) + '\n'
}

function babelCacheStamp(options, catalogs) {
  const hash = crypto.createHash('sha256').update(JSON.stringify(options))
  for (const file of catalogs) hash.update('\0').update(fs.existsSync(file) ? fs.readFileSync(file) : 'missing')
  return babelStamp(hash.digest('hex'), options.target)
}

module.exports = function dialectLoader(source, inputSourceMap) {
  const callback = this.async()
  compile(this, source).then((code) => callback(null, code, inputSourceMap), callback)
}

async function compile(loaderContext, source) {
  const options = (loaderContext.getOptions && loaderContext.getOptions()) || {}
  const settings = loaderSettings(options)
  const file = loaderContext.resourcePath || ''
  if (!createDialectTransform.mayNeedTransform(source, file, settings)) return source

  const isServer = bundleTarget(loaderContext, options) === 'server'
  const catalogs = createDialectTransform.catalogFiles(settings)
  for (const catalog of catalogs) {
    if (!options.target || (await trackableByTurbopack(loaderContext, catalog))) loaderContext.addDependency(catalog)
  }
  if (options.trackOnly) return source + babelCacheStamp(options, catalogs)

  const isTs = /\.[cm]?tsx?$/.test(file)
  const isJsx = /x$/.test(file) || /\.[cm]?jsx?$/.test(file)

  const parserPlugins = []
  if (isTs) parserPlugins.push('typescript')
  if (isJsx || /\.tsx$/.test(file)) parserPlugins.push('jsx')

  const babel = getBabel()
  const babelOptions = {
    filename: file,
    configFile: false,
    babelrc: false,
    compact: false,
    sourceMaps: false,
    // No presets: syntax is preserved and handed to SWC afterwards; this
    // pass only rewrites t(...) call sites and wraps [locale] entries.
    parserOpts: { sourceType: 'module', plugins: parserPlugins },
    generatorOpts: { jsescOption: { minimal: true } },
  }
  if (isServer && !createDialectTransform.isServerEntry(file, settings) && !source.includes('sourceMappingURL')) {
    const generate = serverGenerator()
    if (generate) return generate(babel.parseSync(source, babelOptions), babelOptions.generatorOpts, source).code
  }
  const result = babel.transformSync(source, {
    ...babelOptions,
    plugins: [
      function dialectPlugin(api) {
        return createDialectTransform(api, { isServer, filename: file, settings })
      },
    ],
  })
  const code = result && result.code != null ? result.code : source
  return code + devCatalogStamp(isServer, file, settings)
}
