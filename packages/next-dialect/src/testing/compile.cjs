const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { getBabel } = require('../compiler/babel.cjs')
const { compilerFingerprint } = require('../compiler/fingerprint.cjs')
const { TOKEN_CHAR } = require('../compiler/tokens.cjs')
const createDialectTransform = require('../compiler/transform.cjs')

const MESSAGES_MODULE = path.join(__dirname, 'messages.cjs').split(path.sep).join('/')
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
          const serialized = JSON.stringify({ ...settings, version: catalogVersion(settings) })
          program.unshiftContainer('body', [
            t.importDeclaration([t.importSpecifier(read, t.identifier('readMessage'))], t.stringLiteral(MESSAGES_MODULE)),
            t.functionDeclaration(
              message,
              [key],
              t.blockStatement([
                t.returnStatement(t.callExpression(t.cloneNode(read), [t.cloneNode(key), t.stringLiteral(serialized)])),
              ])
            ),
          ])
        },
      },
    },
  }
}

function compileForTests(source, file, settings) {
  const isTypeScript = /\.[cm]?tsx?$/.test(file)
  const allowsJsx = !isTypeScript || file.endsWith('x')
  const { code, map } = getBabel().transformSync(source, {
    filename: file,
    configFile: false,
    babelrc: false,
    compact: false,
    retainLines: true,
    sourceMaps: true,
    parserOpts: {
      sourceType: 'module',
      plugins: [...(isTypeScript ? ['typescript'] : []), ...(allowsJsx ? ['jsx'] : [])],
    },
    generatorOpts: { jsescOption: { minimal: true } },
    plugins: [
      (api) => createDialectTransform(api, { isServer: false, isProduction: true, filename: file, settings }),
      [readMessagesAtRuntime, { settings }],
    ],
  })
  return { code, map }
}

module.exports = { MESSAGES_MODULE, usesDialect, digest, compilationKey, compileForTests }
