import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { parseSync, traverse, types: t } = createRequire(import.meta.url)('next/dist/compiled/babel/core')

const STRING_TABLE_ID = /"[0-9a-f]{10}"/g
const WEBPACK_RUNTIME = /(?:^|\/)webpack-(?:api-)?runtime\.js$/
const REQUIRE_PARAMETER = 2
const ID_ARGUMENT = { t: 0, e: 0, O: 1, X: 1 }

const isFunctionProperty = (property) => t.isObjectMethod(property) || t.isFunction(property.value)
const isModuleTable = (node) =>
  t.isObjectExpression(node) &&
  node.properties.length > 0 &&
  node.properties.every((property) => t.isNumericLiteral(property.key) && isFunctionProperty(property))

const memberName = (node) => (t.isMemberExpression(node) && !node.computed ? node.property.name : undefined)

function numbersIn(node) {
  if (t.isNumericLiteral(node)) return [node]
  return t.isArrayExpression(node) ? node.elements.filter((element) => t.isNumericLiteral(element)) : []
}

function idsInCall(callee, position) {
  const { parent } = callee
  if (callee.key === 'callee') return numbersIn(parent.arguments[position])
  const isBound = callee.key === 'object' && memberName(parent) === 'bind' && callee.parentPath.key === 'callee'
  return isBound ? numbersIn(callee.parentPath.parent.arguments[position + 1]) : []
}

function idsPassedToRequire(reference) {
  const { parentPath: member } = reference
  const name = reference.key === 'object' ? memberName(member.node) : undefined
  if (name === undefined || name === 'bind') return idsInCall(reference, 0)
  if (name === 's' && member.key === 'left') return numbersIn(member.parent.right)
  return name in ID_ARGUMENT ? idsInCall(member, ID_ARGUMENT[name]) : []
}

function idsUsedThrough(functionPath, parameter) {
  const name = functionPath.node.params[parameter]?.name
  return name ? functionPath.scope.getOwnBinding(name).referencePaths.flatMap(idsPassedToRequire) : []
}

const isWebpackRuntime = (node) =>
  t.isCallExpression(node) &&
  t.isIdentifier(node.callee, { name: 'require' }) &&
  t.isStringLiteral(node.arguments[0]) &&
  WEBPACK_RUNTIME.test(node.arguments[0].value)

function webpackIds(script) {
  const ids = new Set()
  const add = (nodes) => nodes.forEach((node) => ids.add(node))
  let modules = 0
  traverse(parseSync(script, { configFile: false, babelrc: false, sourceType: 'script' }), {
    ObjectExpression(table) {
      const { parentPath: parent } = table
      const isServerTable = table.key === 'right' && memberName(parent.node.left) === 'modules'
      const isPushedTable = table.key === 1 && parent.isArrayExpression() && memberName(parent.parent.callee) === 'push'
      if (!(isServerTable || isPushedTable) || !isModuleTable(table.node)) return
      modules += table.node.properties.length
      for (const property of table.get('properties')) {
        add([property.node.key])
        add(idsUsedThrough(property.isObjectMethod() ? property : property.get('value'), REQUIRE_PARAMETER))
      }
      if (!isPushedTable) return
      add(numbersIn(parent.node.elements[0]))
      const entry = parent.get('elements.2')
      if (entry?.isFunction()) add(idsUsedThrough(entry, 0))
    },
    AssignmentExpression({ node, scope }) {
      const name = memberName(node.left)
      if (name !== 'id' && name !== 'ids') return
      const exported = scope.getBinding(node.left.object.name)
      const holdsModules = exported?.referencePaths.some(
        ({ parent, parentPath }) => memberName(parent) === 'modules' && isModuleTable(parentPath.parent.right)
      )
      if (holdsModules) add(numbersIn(node.right))
    },
    VariableDeclarator({ node, scope }) {
      if (isWebpackRuntime(node.init)) add(scope.getBinding(node.id.name).referencePaths.flatMap(idsPassedToRequire))
    },
  })
  assert.ok(modules, 'a webpack script defines modules')
  return [...ids].sort((a, b) => a.start - b.start)
}

export function withoutWebpackIds(script) {
  let end = 0
  const kept = webpackIds(script).map((id) => {
    const before = script.slice(end, id.start)
    end = id.end
    return before + 'WEBPACK_ID'
  })
  return (kept.join('') + script.slice(end)).replace(STRING_TABLE_ID, 'STRING_TABLE')
}

export const codeInAnyModuleOrder = (script) =>
  withoutWebpackIds(script)
    .split(/(?<=[,;{}])/)
    .sort()

function onlyInFirst(fragments, others) {
  const unmatched = new Map()
  for (const fragment of others) unmatched.set(fragment, (unmatched.get(fragment) || 0) + 1)
  return fragments.filter((fragment) => {
    const left = unmatched.get(fragment) || 0
    unmatched.set(fragment, left - 1)
    return left <= 0
  })
}

export const codeChanges = (before, after) => ({ added: onlyInFirst(after, before), removed: onlyInFirst(before, after) })
