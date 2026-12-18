const dialectLoader = require('next-dialect/loader')

const LAYER = { client: 'app-pages-browser', server: 'rsc' }

module.exports = function turbopackLoaderShim(source, inputSourceMap) {
  const { target } = this.getOptions()
  return dialectLoader.call(
    Object.assign(Object.create(this), { _module: { layer: LAYER[target] } }),
    source,
    inputSourceMap
  )
}
