const EXPORT_NAME = 'generateStaticParams'

module.exports = function checkStaticParams(t, programPath, runtimeNamespace, param, generate) {
  const checked = programPath.scope.generateUidIdentifier('dialectStaticParams')
  const check = t.memberExpression(t.cloneNode(runtimeNamespace), t.identifier('staticParams'))
  programPath.pushContainer('body', [
    t.variableDeclaration('const', [
      t.variableDeclarator(checked, t.callExpression(check, [generate, t.stringLiteral(param)])),
    ]),
    t.exportNamedDeclaration(null, [t.exportSpecifier(t.cloneNode(checked), t.identifier(EXPORT_NAME))]),
  ])
}
