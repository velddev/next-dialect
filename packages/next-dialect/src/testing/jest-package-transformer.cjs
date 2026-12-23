const { getBabel } = require('../compiler/babel.cjs')

const NODE_SCHEME = /(['"])node:/g
const withoutNodeSchemeForJest26 = (source) => source.replace(NODE_SCHEME, '$1')

function toCommonJs(source, file) {
  return getBabel().transformSync(source, {
    filename: file,
    configFile: false,
    babelrc: false,
    plugins: [require('next/dist/compiled/babel/plugin-transform-modules-commonjs')],
  }).code
}

function process(source, file, ...options) {
  const staysEsm = options.some((option) => option && option.supportsStaticESM)
  const code = staysEsm || file.endsWith('.cjs') ? source : toCommonJs(source, file)
  return { code: withoutNodeSchemeForJest26(code) }
}

module.exports = { process }
