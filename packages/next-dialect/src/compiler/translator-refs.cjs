const PKG = 'next-dialect'
const COMPILED_METHODS = new Set(['rich', 'dynamic'])
const HOOK_NAME = /^use[A-Z]/
const REACT_DEPENDENCY_HOOKS = new Set([
  'useCallback',
  'useEffect',
  'useImperativeHandle',
  'useInsertionEffect',
  'useLayoutEffect',
  'useMemo',
])

module.exports = function createTranslatorRefs(t) {
  const isCast = (path) =>
    path.isTSAsExpression() ||
    path.isTSSatisfiesExpression() ||
    path.isTSNonNullExpression() ||
    path.isTSTypeAssertion() ||
    path.isParenthesizedExpression()

  const outermostCast = (path) =>
    path.key === 'expression' && isCast(path.parentPath) ? outermostCast(path.parentPath) : path

  const uncast = (path) => (isCast(path) ? uncast(path.get('expression')) : path)

  const isMember = (path) => path.isMemberExpression() || path.isOptionalMemberExpression()
  const memberName = ({ property, computed }) =>
    !computed && t.isIdentifier(property) ? property.name : t.isStringLiteral(property) ? property.value : null

  const isErased = (path) =>
    !!path.findParent((p) =>
      p.node.exportKind === 'type' || p.isTSTypeQuery() || p.isTSInterfaceDeclaration() || p.isTSTypeAliasDeclaration()
    )

  function functionBinding(fn) {
    if (fn.isFunctionDeclaration()) return fn.node.id && fn.parentPath.scope.getBinding(fn.node.id.name)
    const holder = outermostCast(fn).parentPath
    if (!holder.isVariableDeclarator() || !t.isIdentifier(holder.node.id)) return null
    return holder.scope.getBinding(holder.node.id.name)
  }

  function everyCall(fn) {
    const binding = functionBinding(fn)
    if (!binding || !binding.constant) return null
    const calls = []
    for (const ref of binding.referencePaths) {
      if (isErased(ref)) continue
      const callee = outermostCast(ref)
      if (callee.key !== 'callee' || !callee.parentPath.isCallExpression()) return null
      calls.push(callee.parentPath)
    }
    return calls
  }

  function argumentsPassedTo(binding) {
    if (!binding || !binding.constant || binding.kind !== 'param' || !binding.path.isIdentifier()) return null
    const fn = binding.path.parentPath
    if (!fn.isFunction() || binding.path.listKey !== 'params') return null
    const calls = everyCall(fn)
    if (!calls || !calls.length) return null
    const index = binding.path.key
    const passed = []
    for (const call of calls) {
      const args = call.get('arguments').slice(0, index + 1)
      if (args.length <= index || args.some((arg) => !arg.isExpression())) return null
      passed.push(args[index])
    }
    return passed
  }

  function calledFunctionParam(argument) {
    const callee = argument.parentPath.get('callee')
    if (!callee.isIdentifier()) return null
    const target = callee.scope.getBinding(callee.node.name)
    if (!target) return null
    const fn = target.path.isVariableDeclarator() ? target.path.get('init') : target.path
    if (!fn.isFunction()) return null
    const param = fn.get('params')[argument.key]
    return param && param.isIdentifier() ? fn.scope.getOwnBinding(param.node.name) : null
  }

  function aliasBinding(value) {
    const declarator = value.parentPath
    if (value.key !== 'init' || !declarator.isVariableDeclarator() || !t.isIdentifier(declarator.node.id)) return null
    const binding = declarator.scope.getBinding(declarator.node.id.name)
    return binding && binding.constant ? binding : null
  }

  const isArgument = (value) => value.listKey === 'arguments' && value.parentPath.isCallExpression()

  const isTranslatorName = (node) => (node.name || node.value) === 't'

  function checkModuleLoad(source) {
    if (!source.node) return
    const { confident, value } = uncast(source).evaluate()
    if (!confident || value !== PKG) return
    const error = source.buildCodeFrameError(
      "[next-dialect] Cannot compile this 'next-dialect' import in a browser bundle. " +
        "Use a static import such as import { t } from 'next-dialect' in the module that calls it."
    )
    error.code = 'NEXT_DIALECT_MODULE_LOAD'
    throw error
  }

  function reexportError(path) {
    return path.buildCodeFrameError(
      "[next-dialect] Cannot re-export `t` from 'next-dialect' in a browser bundle. " +
        "Use import { t } from 'next-dialect' in the module that calls it so its messages can be compiled."
    )
  }

  function importedReferences(programPath) {
    const direct = []
    const viaNamespace = []
    const strayNamespaces = []
    for (const declaration of programPath.get('body')) {
      if (declaration.node.source?.value !== PKG || declaration.node.exportKind === 'type') continue
      if (declaration.isExportAllDeclaration()) throw reexportError(declaration)
      if (declaration.isExportNamedDeclaration()) {
        for (const specifier of declaration.get('specifiers')) {
          if (specifier.node.exportKind === 'type') continue
          if (specifier.isExportNamespaceSpecifier() || (specifier.isExportSpecifier() && isTranslatorName(specifier.node.local))) {
            throw reexportError(specifier)
          }
        }
        continue
      }
      if (!declaration.isImportDeclaration()) continue
      if (declaration.node.importKind === 'type') continue
      for (const specifier of declaration.get('specifiers')) {
        if (specifier.node.importKind === 'type') continue
        const refs = programPath.scope
          .getBinding(specifier.node.local.name)
          .referencePaths.filter((ref) => !isErased(ref))
        if (specifier.isImportSpecifier()) {
          const { imported } = specifier.node
          if (isTranslatorName(imported)) direct.push(...refs)
        } else if (specifier.isImportNamespaceSpecifier()) {
          for (const ref of refs) {
            const member = ref.parentPath
            if (member.isExportSpecifier() || member.isExportDefaultDeclaration()) throw reexportError(ref)
            const name = isMember(member) && ref.key === 'object' ? memberName(member.node) : null
            if (name === null) strayNamespaces.push(ref)
            else if (name === 't') viaNamespace.push(member)
          }
        }
      }
    }
    return { direct, viaNamespace, strayNamespaces }
  }

  function localTranslators(roots) {
    const bindings = new Map()
    const queue = [...roots]
    const visited = new Set()
    while (queue.length) {
      const ref = queue.pop()
      if (visited.has(ref.node)) continue
      visited.add(ref.node)
      const value = outermostCast(ref)
      const binding = isArgument(value) ? calledFunctionParam(value) : aliasBinding(value)
      if (!binding || bindings.has(binding)) continue
      bindings.set(binding, isArgument(value) ? argumentsPassedTo(binding) : [value])
      queue.push(...binding.referencePaths.filter((r) => !isErased(r)))
    }

    const rootNodes = new Set(roots.map((ref) => ref.node))
    const isTranslator = (path) => {
      const value = uncast(path)
      if (rootNodes.has(value.node)) return true
      return value.isIdentifier() && bindings.has(value.scope.getBinding(value.node.name))
    }
    for (let settled = false; !settled; ) {
      settled = true
      for (const [binding, sources] of bindings) {
        if (sources && sources.every(isTranslator)) continue
        bindings.delete(binding)
        settled = false
      }
    }
    return bindings
  }

  function isHookDependency(value) {
    const list = value.parentPath
    if (value.listKey !== 'elements' || !list.isArrayExpression()) return false
    if (list.listKey !== 'arguments' || list.key === 0 || !list.parentPath.isCallExpression()) return false
    const { callee, arguments: args } = list.parentPath.node
    const name = t.isIdentifier(callee) ? callee.name : t.isMemberExpression(callee) ? memberName(callee) : null
    return REACT_DEPENDENCY_HOOKS.has(name) || (HOOK_NAME.test(name || '') && t.isFunction(args[list.key - 1]))
  }

  function destructuresOnlyLocale(value) {
    const { id } = value.parentPath.node
    return (
      value.key === 'init' &&
      t.isObjectPattern(id) &&
      id.properties.every((p) => t.isObjectProperty(p) && memberName({ property: p.key, computed: p.computed }) === 'locale')
    )
  }

  function valueUseError(ref) {
    const line = ref.node.loc ? ` on line ${ref.node.loc.start.line}` : ''
    return ref.buildCodeFrameError(
      `[next-dialect] \`t\` is used as a value${line}, in a module that runs in the browser. ` +
        "Messages are compiled into each t('key') call, so a `t` that is passed around has no messages to look up. " +
        "Call it here and pass the text instead, e.g. label(t('your.key')), or import { t } from 'next-dialect' " +
        "in the module that needs the text and call t('your.key') there. " +
        'A module that only runs on the server may pass `t`: keep it out of client components.'
    )
  }

  function normalize(programPath) {
    const { direct, viaNamespace, strayNamespaces } = importedReferences(programPath)
    if (strayNamespaces.length) throw valueUseError(strayNamespaces[0])
    const roots = [...direct, ...viaNamespace]
    if (!roots.length) return

    const local = localTranslators(roots)
    const localRefs = [...local.keys()].flatMap((b) => b.referencePaths.filter((r) => !isErased(r)))
    const indirect = new Set([...viaNamespace, ...localRefs])
    const edits = []
    let canonical = null
    const callImportedT = (ref, value) => {
      if (!indirect.has(ref) && value === ref) return
      canonical = canonical || programPath.scope.generateUidIdentifier('t')
      edits.push(() => value.replaceWith(t.cloneNode(canonical)))
    }

    for (const ref of new Set([...roots, ...localRefs])) {
      const value = outermostCast(ref)
      const parent = value.parentPath
      if (value.key === 'callee' && parent.isCallExpression()) {
        callImportedT(ref, value)
      } else if (value.key === 'object' && isMember(parent)) {
        const name = memberName(parent.node)
        const method = outermostCast(parent)
        const isCalled = method.key === 'callee' && method.parentPath.isCallExpression()
        if (name === 'locale' && !(method.parentPath.isAssignmentExpression() && method.key === 'left')) {
          callImportedT(ref, value)
          if (parent.node.computed || parent.isOptionalMemberExpression()) {
            edits.push(() => parent.replaceWith(t.memberExpression(parent.node.object, t.identifier('locale'))))
          }
        } else if (COMPILED_METHODS.has(name) && isCalled && !parent.isOptionalMemberExpression()) {
          callImportedT(ref, value)
          if (parent.node.computed || method !== parent) {
            edits.push(() => method.replaceWith(t.memberExpression(parent.node.object, t.identifier(name))))
          }
        } else {
          throw valueUseError(ref)
        }
      } else if (isArgument(value) && local.has(calledFunctionParam(value))) {
        edits.push(() => value.replaceWith(t.unaryExpression('void', t.numericLiteral(0))))
      } else if (local.has(aliasBinding(value))) {
        edits.push(() => parent.remove())
      } else if (isHookDependency(value)) {
        edits.push(() => {
          parent.node.elements = parent.node.elements.filter((element) => element !== value.node)
        })
      } else if (destructuresOnlyLocale(value)) {
        edits.push(() => {
          canonical = canonical || programPath.scope.generateUidIdentifier('t')
          const locale = t.memberExpression(t.cloneNode(canonical), t.identifier('locale'))
          value.replaceWith(t.objectExpression([t.objectProperty(t.identifier('locale'), locale)]))
        })
      } else if (parent.isExportSpecifier() || parent.isExportDefaultDeclaration()) {
        throw reexportError(ref)
      } else {
        throw valueUseError(ref)
      }
    }

    for (const edit of edits) edit()
    if (canonical) {
      const [importPath] = programPath.unshiftContainer(
        'body',
        t.importDeclaration([t.importSpecifier(canonical, t.identifier('t'))], t.stringLiteral(PKG))
      )
      programPath.scope.registerDeclaration(importPath)
    }
  }

  function literalArguments(identifierPath) {
    const passed = argumentsPassedTo(identifierPath.scope.getBinding(identifierPath.node.name))?.map(uncast)
    if (!passed || !passed.every((arg) => arg.isStringLiteral())) return null
    return passed
  }

  return { normalize, literalArguments, uncast, isTranslatorName, checkModuleLoad }
}
