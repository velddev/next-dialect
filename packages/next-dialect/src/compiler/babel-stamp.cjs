const STAMP = /^ next-dialect (?:(client|server) )?[0-9a-f]{16} $/
const PLUGIN_MISSING =
  'next-dialect/babel is missing from the plugins in your Babel config: add it there, ' +
  "or remove compiler: 'babel' from withDialect to use the default compiler"

function babelStamp(hash, target) {
  const stamp = `\n/* next-dialect ${target ? target + ' ' : ''}${hash.slice(0, 16)} */\n`
  return target ? `\n;require(${JSON.stringify(PLUGIN_MISSING)})` + stamp : stamp
}

function stampedTarget(comments) {
  return (comments || []).map(({ value }) => STAMP.exec(value)?.[1]).findLast(Boolean)
}

function isUnresolvedPluginGuard({ type, expression }) {
  return (
    type === 'ExpressionStatement' &&
    expression.type === 'CallExpression' &&
    expression.callee.name === 'require' &&
    expression.arguments[0]?.value === PLUGIN_MISSING
  )
}

module.exports = { babelStamp, stampedTarget, isUnresolvedPluginGuard, PLUGIN_MISSING }
