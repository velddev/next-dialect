const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { getBabel } = require('../compiler/babel.cjs')
const { compilerFingerprint } = require('../compiler/fingerprint.cjs')
const { TOKEN_CHAR } = require('../compiler/tokens.cjs')
const createDialectTransform = require('../compiler/transform.cjs')

const siblingModule = (name) => path.join(__dirname, name).split(path.sep).join('/')
const MESSAGES_MODULE = siblingModule('messages.cjs')
const TRANSLATOR_MODULE = siblingModule('translator.js')
const SOURCE_FILE = /\.[cm]?[jt]sx?$/
const DIALECT_IMPORT = /['"]next-dialect['"]/
const FINGERPRINT = compilerFingerprint()

const usesDialect = (source, file) => SOURCE_FILE.test(file) && DIALECT_IMPORT.test(source)

const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')

const versions = new Map()

function catalogVersion(settings) {
  const stamp = createDialectTransform.catalogStamp(settings)
  if (!versions.has(stamp)) {
    const contents = createDialectTransform.catalogFiles(settings).map((file) => fs.readFileSync(file, 'utf8'))
    versions.set(stamp, digest([FINGERPRINT, contents]))
  }
  return versions.get(stamp)
}

const compilationKey = (settings) => digest([settings, catalogVersion(settings)])

const serialize = (settings) => JSON.stringify({ ...settings, version: catalogVersion(settings) })

function readMessagesAtRuntime({ types: t }, { settings }) {
  const isToken = (value) => value.startsWith(TOKEN_CHAR) && value.endsWith(TOKEN_CHAR)
  return {
    visitor: {
      Program: {
        exit(program) {
          const read = program.scope.generateUidIdentifier('readMessage')
          const message = program.scope.generateUidIdentifier('message')
          let found = false
          program.traverse({
            StringLiteral(literal) {
              const { value } = literal.node
              if (!isToken(value)) return
              found = true
              literal.replaceWith(t.callExpression(t.cloneNode(message), [t.stringLiteral(value.slice(1, -1))]))
            },
          })
          if (!found) return
          const key = t.identifier('key')
          program.unshiftContainer('body', [
            t.importDeclaration([t.importSpecifier(read, t.identifier('readMessage'))], t.stringLiteral(MESSAGES_MODULE)),
            t.functionDeclaration(
              message,
              [key],
              t.blockStatement([
                t.returnStatement(t.callExpression(t.cloneNode(read), [t.cloneNode(key), t.stringLiteral(serialize(settings))])),
              ])
            ),
          ])
        },
      },
    },
  }
}

function translateAtRuntime({ types: t }, { settings }) {
  const importsT = ({ imported }) => imported && (imported.name || imported.value) === 't'
  return {
    visitor: {
      Program(program) {
        for (const statement of program.get('body')) {
          if (!statement.isImportDeclaration() || statement.node.source.value !== 'next-dialect') continue
          const translators = statement.node.specifiers.filter(importsT)
          if (!translators.length) continue
          const create = program.scope.generateUidIdentifier('createTranslator')
          statement.node.specifiers = statement.node.specifiers.filter((specifier) => !translators.includes(specifier))
          statement.insertBefore(
            t.importDeclaration(
              [t.importSpecifier(create, t.identifier('createTranslator'))],
              t.stringLiteral(TRANSLATOR_MODULE)
            )
          )
          statement.insertAfter(
            translators.map(({ local }) =>
              t.variableDeclaration('const', [
                t.variableDeclarator(
                  t.cloneNode(local),
                  t.callExpression(t.cloneNode(create), [t.stringLiteral(serialize(settings))])
                ),
              ])
            )
          )
          if (!statement.node.specifiers.length) statement.remove()
        }
      },
    },
  }
}

function translateRequires({ types: t }, { settings }) {
  return {
    visitor: {
      CallExpression(call) {
        const { callee, arguments: args } = call.node
        if (!t.isIdentifier(callee, { name: 'require' })) return
        if (args.length !== 1 || !t.isStringLiteral(args[0], { value: 'next-dialect' })) return
        if (call.scope.getBinding('require')) return
        const translator = t.callExpression(callee, [t.stringLiteral(TRANSLATOR_MODULE)])
        const create = t.memberExpression(translator, t.identifier('createTranslator'))
        const value = t.callExpression(create, [t.stringLiteral(serialize(settings))])
        call.replaceWith(t.objectExpression([t.objectProperty(t.identifier('t'), value)]))
      },
    },
  }
}

function transformWith(plugins, source, file, settings) {
  const isTypeScript = /\.[cm]?tsx?$/.test(file)
  const allowsJsx = !isTypeScript || file.endsWith('x')
  const { code, map, ast } = getBabel().transformSync(source, {
    filename: file,
    configFile: false,
    babelrc: false,
    ast: true,
    compact: false,
    retainLines: true,
    sourceMaps: true,
    parserOpts: {
      sourceType: 'module',
      plugins: [...(isTypeScript ? ['typescript'] : []), ...(allowsJsx ? ['jsx'] : [])],
    },
    generatorOpts: { jsescOption: { minimal: true } },
    plugins: [...plugins, [translateRequires, { settings }]],
  })
  return { code, map, isClientModule: ast.program.directives.some(({ value }) => value.value === 'use client') }
}

const asClientBundle = (settings, file) => [
  (api) =>
    createDialectTransform(api, {
      isServer: false,
      isProduction: true,
      reportsInlinedCatalog: false,
      filename: file,
      settings,
    }),
  [readMessagesAtRuntime, { settings }],
]

function compileForTests(source, file, settings) {
  try {
    const { code, map } = transformWith(asClientBundle(settings, file), source, file, settings)
    return { code, map }
  } catch (clientError) {
    const { code, map, isClientModule } = transformWith([[translateAtRuntime, { settings }]], source, file, settings)
    if (isClientModule) throw clientError
    return { code, map }
  }
}

module.exports = { usesDialect, digest, compilationKey, compileForTests }
