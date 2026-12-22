const EXPORT_NAME = 'generateStaticParams'

function detachExport(t, programPath) {
  for (const path of programPath.get('body')) {
    if (!path.isExportNamedDeclaration()) continue
    const { declaration, specifiers, source } = path.node
    if (declaration) {
      const names = Object.keys(t.getBindingIdentifiers(declaration, false, true))
      if (!names.includes(EXPORT_NAME)) continue
      const others = names
        .filter((name) => name !== EXPORT_NAME)
        .map((name) => t.exportSpecifier(t.identifier(name), t.identifier(name)))
      path.replaceWithMultiple([declaration, ...(others.length ? [t.exportNamedDeclaration(null, others)] : [])])
      return t.identifier(EXPORT_NAME)
    }
    const specifier = specifiers.find((s) => t.isExportSpecifier(s) && s.exported.name === EXPORT_NAME)
    if (!specifier) continue
    let local = t.cloneNode(specifier.local)
    if (source) {
      local = programPath.scope.generateUidIdentifier('dialectParamsSource')
      programPath.unshiftContainer(
        'body',
        t.importDeclaration([t.importSpecifier(t.cloneNode(local), specifier.local)], t.cloneNode(source))
      )
    }
    path.node.specifiers = specifiers.filter((s) => s !== specifier)
    if (!path.node.specifiers.length) path.remove()
    return local
  }
  return null
}

module.exports = function checkStaticParams(t, programPath, runtimeNamespace, param) {
  const generate = detachExport(t, programPath)
  if (!generate) return
  const checked = programPath.scope.generateUidIdentifier('dialectStaticParams')
  const check = t.memberExpression(t.cloneNode(runtimeNamespace), t.identifier('staticParams'))
  programPath.pushContainer('body', [
    t.variableDeclaration('const', [
      t.variableDeclarator(checked, t.callExpression(check, [generate, t.stringLiteral(param)])),
    ]),
    t.exportNamedDeclaration(null, [t.exportSpecifier(t.cloneNode(checked), t.identifier(EXPORT_NAME))]),
  ])
}
