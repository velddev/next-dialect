// Babel front-end for the next-dialect transform.
//
// Requires a .babelrc, which disables Next's SWC pipeline for the whole app.
// Prefer the loader front-end (compiler: 'loader' in withDialect) unless you
// already run Babel for other reasons; both share src/compiler/transform.cjs.
const createDialectTransform = require('./compiler/transform.cjs')
const { stampedTarget, removePluginGuard } = require('./compiler/babel-stamp.cjs')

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

const PHASES = ['enter', 'exit']

function visitorPhase(visitor, nodeType, phase) {
  const visit = visitor[nodeType]
  return typeof visit === 'function' ? phase === 'enter' && visit : visit && visit[phase]
}

function dispatchByTarget(transforms) {
  const nodeTypes = new Set(Object.values(transforms).flatMap(({ visitor }) => Object.keys(visitor)))
  const dispatch = (nodeType, phase) => (nodePath, state) => {
    const transform = transforms[state.dialectTarget]
    const visit = transform && visitorPhase(transform.visitor, nodeType, phase)
    if (visit) visit.call(state, nodePath, state)
  }
  return Object.fromEntries(
    [...nodeTypes].map((nodeType) => [
      nodeType,
      Object.fromEntries(
        PHASES.filter((phase) => Object.values(transforms).some(({ visitor }) => visitorPhase(visitor, nodeType, phase))).map(
          (phase) => [phase, dispatch(nodeType, phase)]
        )
      ),
    ])
  )
}

function perFileTargetPlugin(api) {
  const transforms = {
    client: createDialectTransform(api, { isServer: false }),
    server: createDialectTransform(api, { isServer: true }),
  }
  return {
    name: PKG,
    pre(file) {
      this.dialectTarget = bundleTarget(file)
      removePluginGuard(file.path)
      transforms[this.dialectTarget]?.pre?.call(this, file)
    },
    visitor: dispatchByTarget(transforms),
    post(file) {
      transforms[this.dialectTarget]?.post?.call(this, file)
    },
  }
}

module.exports = function nextDialectBabelPlugin(api) {
  const isTurbopack = api.caller(
    (caller) => !!caller && caller.name === 'next-babel-turbo-loader' && caller.isServer === undefined
  )
  if (isTurbopack) return perFileTargetPlugin(api)
  const transform = createDialectTransform(api)
  return {
    ...transform,
    pre(file) {
      removePluginGuard(file.path)
      transform.pre?.call(this, file)
    },
  }
}
