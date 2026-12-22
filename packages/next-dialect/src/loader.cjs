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
  const fromEnv = createDialectTransform.settingsFromEnv()
  return {
    ...fromEnv,
    ...settings,
    messages: messages === undefined ? fromEnv.messages : path.resolve(__dirname, messages),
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
  const options = (this.getOptions && this.getOptions()) || {}
  const settings = loaderSettings(options)
  if (!createDialectTransform.mayNeedTransform(source, this.resourcePath || '', settings)) {
    return callback(null, source, inputSourceMap)
  }

  const isServer = bundleTarget(this, options) === 'server'
  for (const file of createDialectTransform.catalogFiles(settings)) this.addDependency(file)
  const file = this.resourcePath || ''
  const isTs = /\.[cm]?tsx?$/.test(file)
  const isJsx = /x$/.test(file) || /\.[cm]?jsx?$/.test(file)

  const parserPlugins = []
  if (isTs) parserPlugins.push('typescript')
  if (isJsx || /\.tsx$/.test(file)) parserPlugins.push('jsx')

  try {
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
    callback(null, code + devCatalogStamp(isServer, file, settings), inputSourceMap)
  } catch (err) {
    callback(err)
  }
}
