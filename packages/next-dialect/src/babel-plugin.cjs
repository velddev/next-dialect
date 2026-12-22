// Babel front-end for the next-dialect transform.
//
// Requires a .babelrc, which disables Next's SWC pipeline for the whole app.
// Prefer the loader front-end (compiler: 'loader' in withDialect) unless you
// already run Babel for other reasons; both share src/compiler/transform.cjs.
const createDialectTransform = require('./compiler/transform.cjs')
const { stampedTarget, isUnresolvedPluginGuard } = require('./compiler/babel-stamp.cjs')

const PKG = 'next-dialect'

const importsT = (node) =>
  node.type === 'ImportDeclaration' &&
  node.source.value === PKG &&
  node.specifiers.some(({ imported }) => imported && (imported.name || imported.value) === 't')

function bundleTarget(file) {
  const target = stampedTarget(file.ast.comments)
  if (target) return target
  const { body } = file.ast.program
  const { filename } = file.opts
  const affected = body.find(importsT) || (createDialectTransform.isSegmentEntry(filename) && body[0])
  if (!affected) return null
  throw file.buildCodeFrameError(
    affected,
    `[next-dialect] The "next-dialect/babel" plugin cannot tell whether Turbopack is compiling ${filename} for the server or the browser. ` +
      "Set `compiler: 'babel'` in withDialect, or remove the plugin from your Babel config to use the default `compiler: 'loader'`."
  )
}

function perFileTargetPlugin(api) {
  const client = createDialectTransform(api, { isServer: false }).visitor
  const server = createDialectTransform(api, { isServer: true }).visitor
  const onClient = (visit) => (nodePath, state) => {
    if (state.dialectTarget === 'client') visit(nodePath, state)
  }
  return {
    name: PKG,
    pre(file) {
      this.dialectTarget = bundleTarget(file)
      for (const statement of file.path.get('body')) {
        if (isUnresolvedPluginGuard(statement.node)) statement.remove()
      }
    },
    visitor: {
      Program: {
        exit(programPath, state) {
          if (state.dialectTarget === 'server') server.Program.exit(programPath, state)
        },
      },
      MemberExpression: onClient(client.MemberExpression),
      CallExpression: onClient(client.CallExpression),
    },
  }
}

module.exports = function nextDialectBabelPlugin(api) {
  const isTurbopack = api.caller(
    (caller) => !!caller && caller.name === 'next-babel-turbo-loader' && caller.isServer === undefined
  )
  return isTurbopack ? perFileTargetPlugin(api) : createDialectTransform(api)
}
