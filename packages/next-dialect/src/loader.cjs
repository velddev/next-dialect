// Webpack/Turbopack-style loader front-end for the next-dialect transform.
//
// Runs as an `enforce: 'pre'` loader on app source only, so Next keeps using
// SWC for the actual compile — unlike the Babel plugin, which forces the
// whole project onto Babel. Files that never mention next-dialect are passed
// through untouched, so the parse cost lands on a handful of modules.
//
// The client/server split comes from the webpack layer Next assigns:
// 'app-pages-browser' is the browser bundle; 'rsc'/'ssr' are server layers.
const path = require('node:path')
const createDialectTransform = require('./compiler/transform.cjs')

let babel = null
function getBabel() {
  if (!babel) {
    try {
      babel = require('next/dist/compiled/babel/core')
    } catch {
      babel = require('@babel/core')
    }
  }
  return babel
}

const BROWSER_LAYERS = new Set(['app-pages-browser', 'client', 'pages-dir-browser'])

function loaderSettings({ target, messages, ...settings }) {
  if (messages === undefined) return createDialectTransform.settingsFromEnv()
  return { ...settings, messages: path.resolve(__dirname, messages) }
}

function isInside(dir, file) {
  const rel = path.relative(dir, file)
  return !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..'
}

async function assertTurbopackCanTrack(loaderContext, files) {
  const outsideApp = files.filter((file) => !isInside(loaderContext.rootContext, file))
  if (!outsideApp.length) return
  const resolve = loaderContext.getResolve({})
  for (const file of outsideApp) {
    try {
      await resolve(path.dirname(loaderContext.resourcePath), file)
    } catch {
      throw new Error(
        `[next-dialect] Cannot read the message catalog ${file}: it does not exist, or it lies outside ` +
          'the Turbopack root (`turbopack.root` in next.config).'
      )
    }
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
  if (options.target) await assertTurbopackCanTrack(loaderContext, catalogs)
  for (const catalog of catalogs) loaderContext.addDependency(catalog)
  const isTs = /\.[cm]?tsx?$/.test(file)
  const isJsx = /x$/.test(file) || /\.[cm]?jsx?$/.test(file)

  const parserPlugins = []
  if (isTs) parserPlugins.push('typescript')
  if (isJsx || /\.tsx$/.test(file)) parserPlugins.push('jsx')

  const result = getBabel().transformSync(source, {
    filename: file,
    configFile: false,
    babelrc: false,
    compact: false,
    sourceMaps: false,
    // No presets: syntax is preserved and handed to SWC afterwards; this
    // pass only rewrites t(...) call sites and wraps [locale] entries.
    parserOpts: { sourceType: 'module', plugins: parserPlugins },
    generatorOpts: { jsescOption: { minimal: true } },
    plugins: [
      function dialectPlugin(api) {
        return createDialectTransform(api, { isServer, filename: file, settings })
      },
    ],
  })
  const code = result && result.code != null ? result.code : source
  return code + devCatalogStamp(isServer, file, settings)
}
