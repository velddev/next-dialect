#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/
const SKIP_DIRS = new Set(['node_modules', '.next', '.git', 'out', 'dist', 'build', 'coverage', '.turbo'])
const TRANSLATOR_FACTORIES = [
  'useTranslations',
  'getTranslations',
  'createTranslator',
  'getTranslator',
  'useExtracted',
  'getExtracted',
]
const TRANSLATOR_METHODS = new Set(['rich', 'raw', 'has', 'markup'])

export function walkSources(root) {
  const out = []
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) visit(path.join(dir, entry.name))
      } else if (SOURCE_EXT.test(entry.name)) {
        out.push(path.join(dir, entry.name))
      }
    }
  }
  visit(root)
  return out.sort()
}

export function lineAt(source, index) {
  let line = 1
  for (let i = 0; i < index && i < source.length; i++) if (source.charCodeAt(i) === 10) line++
  return line
}

let compiler
function typescript(root = process.cwd()) {
  if (compiler) return compiler
  const require = createRequire(import.meta.url)
  try {
    const entry = require.resolve('typescript', { paths: [path.dirname(fileURLToPath(import.meta.url)), root] })
    const local = require(entry)
    const [major, minor] = local.version.split('.').map(Number)
    if (major > 5 || (major === 5 && minor >= 4)) {
      compiler = local
      return compiler
    }
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
  }
  const entry = execFileSync(
    'npm',
    [
      'exec',
      '--yes',
      '--silent',
      '--prefer-offline',
      '--ignore-scripts',
      '--package=typescript@5.9.3',
      '--',
      'node',
      '-p',
      "require.resolve('typescript', {paths: process.env.PATH.split(require('node:path').delimiter)})",
    ],
    { encoding: 'utf8' }
  ).trim()
  compiler = require(entry)
  return compiler
}

function parseExpression(source) {
  const ts = typescript()
  return ts.createSourceFile('expression.ts', source, ts.ScriptTarget.Latest, true).statements[0]?.expression
}

export function readCallArgs(source, openParenIndex) {
  const ts = typescript()
  let call = parseExpression('f' + source.slice(openParenIndex))
  while (call.expression && !ts.isIdentifier(call.expression)) call = call.expression
  return { args: call.arguments.map((arg) => arg.getText()), end: openParenIndex + call.end - 2 }
}

export function joinKey(namespace, key) {
  return namespace ? `${namespace}.${key}` : key
}

function unwrap(ts, node) {
  while (
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isTypeAssertionExpression(node))
  )
    node = node.expression
  return node
}

function classifyNode(ts, node, namespace) {
  if (!node) return { kind: 'missing' }
  const key = unwrap(ts, node)
  if (ts.isStringLiteralLike(key)) return { kind: 'literal', key: joinKey(namespace, key.text) }
  if (ts.isConditionalExpression(key)) {
    const branches = [key.whenTrue, key.whenFalse].map((branch) => unwrap(ts, branch))
    if (branches.every(ts.isStringLiteralLike))
      return { kind: 'conditional', keys: branches.map((k) => joinKey(namespace, k.text)) }
  }
  if (ts.isTemplateExpression(key)) {
    if (key.templateSpans.length !== 1) return { kind: 'template-multi', native: key.getText() }
    const prefix = joinKey(namespace, key.head.text)
    if (!prefix) return { kind: 'unbounded', native: key.getText() }
    return { kind: 'template', prefix, suffix: key.templateSpans[0].literal.text }
  }
  return { kind: 'unbounded', expression: key.getText() }
}

export function classifyKey(keyText, namespace) {
  return classifyNode(typescript(), keyText === undefined ? undefined : parseExpression(keyText), namespace)
}

function analyze(root, sources, wrapperHooks = new Map(), followImports = false) {
  const ts = typescript(root)
  const config = ['tsconfig.json', 'jsconfig.json']
    .map((name) => ts.findConfigFile(root, ts.sys.fileExists, name))
    .find(Boolean)
  const settings =
    config &&
    ts.parseJsonConfigFileContent(
      ts.readConfigFile(config, ts.sys.readFile).config || {},
      { ...ts.sys, readDirectory: () => [] },
      path.dirname(config),
      {},
      config
    ).options
  const options = {
    ...settings,
    allowJs: true,
    allowNonTsExtensions: true,
    jsx: ts.JsxEmit.Preserve,
    noLib: true,
    types: [],
    noEmit: true,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.Latest,
  }
  const host = ts.createCompilerHost(options, true)
  const project =
    ts.findConfigFile(root, fs.existsSync, '.git') || config || ts.findConfigFile(root, ts.sys.fileExists, 'package.json')
  const boundary = project ? path.dirname(project) : path.dirname(root)
  function localSource(file) {
    if (!followImports || !SOURCE_EXT.test(file)) return false
    const relative = path.relative(boundary, file)
    return (
      !path.isAbsolute(relative) &&
      !relative.split(path.sep).includes('..') &&
      !path
        .relative(root, file)
        .split(path.sep)
        .some((part) => SKIP_DIRS.has(part))
    )
  }
  host.fileExists = (file) => sources.has(path.normalize(file)) || (localSource(file) && ts.sys.fileExists(file))
  host.readFile = (file) => sources.get(path.normalize(file)) ?? (localSource(file) ? ts.sys.readFile(file) : undefined)
  host.getSourceFile = (file) =>
    host.fileExists(file)
      ? ts.createSourceFile(
          file,
          host.readFile(file),
          options.target,
          true,
          /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.TSX
        )
      : undefined
  const program = ts.createProgram([...sources.keys()], options, host)
  const checker = program.getTypeChecker()
  const isIntl = (name) => /^next-intl(?:\/|$)/.test(name)
  const line = (node) => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1
  const member = (node) => ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
  const property = (node) =>
    ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : undefined
  const api = (source, name) => ({ source, name, factory: TRANSLATOR_FACTORIES.includes(name) })
  const cache = new Map()
  function resolve(node) {
    node = unwrap(ts, node)
    if (!node) return
    if (!cache.has(node)) {
      cache.set(node, undefined)
      cache.set(node, binding(node))
    }
    return cache.get(node)
  }

  function starSource(specifier, seen = new Set()) {
    const file = checker.getSymbolAtLocation(specifier)?.valueDeclaration
    if (!file || !ts.isSourceFile(file) || seen.has(file)) return
    seen.add(file)
    for (const statement of file.statements) {
      if (!ts.isExportDeclaration(statement) || statement.exportClause || statement.isTypeOnly) continue
      const target = statement.moduleSpecifier
      if (isIntl(target.text)) return target.text
      const source = starSource(target, seen)
      if (source) return source
    }
  }

  function declaration(node) {
    let symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node)
    const seen = new Set()
    while (symbol && !seen.has(symbol)) {
      seen.add(symbol)
      const decl = symbol.declarations?.[0]
      if (!decl || !(symbol.flags & ts.SymbolFlags.Alias)) return decl
      if (
        ts.isImportSpecifier(decl) ||
        ts.isExportSpecifier(decl) ||
        ts.isNamespaceImport(decl) ||
        ts.isImportClause(decl)
      ) {
        const statement = ts.findAncestor(decl, (n) => ts.isImportDeclaration(n) || ts.isExportDeclaration(n))
        const source = statement.moduleSpecifier?.text
        const name = ts.isNamespaceImport(decl)
          ? '*'
          : ts.isImportClause(decl)
            ? 'default'
            : (decl.propertyName || decl.name).text
        if (decl.isTypeOnly || statement.isTypeOnly || statement.importClause?.isTypeOnly) {
          if (isIntl(source) && ts.isTypeReferenceNode(node.parent)) return api(source, name)
          return
        }
        if (isIntl(source)) return api(source, name)
        if (source && wrapperHooks.has(name)) {
          const { namespace } = wrapperHooks.get(name)
          return {
            source,
            name,
            factory: true,
            wrapper: { namespace, namespaceStatus: 'literal', forward: namespace === null ? 0 : undefined },
          }
        }
        if (source && !checker.getImmediateAliasedSymbol(symbol)?.declarations) {
          const origin = starSource(statement.moduleSpecifier)
          if (origin) return api(origin, name)
        }
      }
      symbol = checker.getImmediateAliasedSymbol(symbol)
    }
  }

  function value(node) {
    node = unwrap(ts, node)
    const seen = new Set()
    while (node && ts.isIdentifier(node) && !seen.has(node)) {
      seen.add(node)
      const decl = declaration(node)
      if (!decl || !ts.isVariableDeclaration(decl) || !(decl.parent.flags & ts.NodeFlags.Const) || !decl.initializer) break
      node = unwrap(ts, decl.initializer)
    }
    return node
  }

  function returned(fn) {
    if (!fn?.body) return
    if (!ts.isBlock(fn.body)) return fn.body
    const returns = fn.body.statements.filter(ts.isReturnStatement)
    if (returns.length === 1) return returns[0].expression
  }

  function namespace(arg) {
    const options = value(arg)
    let ns = options
    let withLocale = false
    if (options && ts.isObjectLiteralExpression(options)) {
      ns = undefined
      for (const prop of options.properties) {
        if (prop.name?.text === 'locale') withLocale = true
        if (prop.name?.text === 'namespace') ns = value(prop.initializer || prop.name)
        if (ts.isSpreadAssignment(prop) || (prop.name && ts.isComputedPropertyName(prop.name))) ns = options
      }
    }
    if (!ns) return { namespace: '', namespaceStatus: 'none', withLocale }
    if (ts.isStringLiteralLike(ns)) return { namespace: ns.text, namespaceStatus: 'literal', withLocale }
    return { namespace: null, namespaceStatus: 'dynamic', withLocale, expression: ns }
  }

  function outerExpression(node) {
    const inner = unwrap(ts, node)
    while (node.parent.expression === node && unwrap(ts, node.parent) === inner) node = node.parent
    return node
  }

  function arrayBinding(node) {
    const array = node.parent
    if (!ts.isArrayLiteralExpression(array)) return
    const parent = array.parent
    const result =
      ts.isCallExpression(parent) && parent.expression.getText() === 'Promise.all' ? outerExpression(parent) : array
    if (!ts.isVariableDeclaration(result.parent) || !ts.isArrayBindingPattern(result.parent.name)) return
    return result.parent.name.elements[array.elements.indexOf(node)]
  }

  function memberBinding(base, key) {
    if (!key) return
    if (base?.modules) {
      const exports = base.modules.flatMap((mod) => checker.getExportsOfModule(mod))
      const names = exports.filter((entry) => entry.name === key).map((entry) => entry.declarations?.[0]?.name)
      return alternatives(names)
    }
    if (base?.group) return api(base.source, base.group + '.' + key)
    if (base?.name === '*') return api(base.source, key)
    if (base?.translator && TRANSLATOR_METHODS.has(key)) return { ...base, method: key }
  }

  const assignments = new Map()
  const assignedValues = new Set()
  function assignment(node) {
    return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
  }
  function assignmentTarget(node) {
    const keys = []
    while (member(node)) {
      const key = property(node)
      if (!key) return
      keys.unshift(key)
      node = node.expression
    }
    if (!ts.isIdentifier(node)) return
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node)
    if (symbol) return { symbol, path: JSON.stringify(keys) }
  }
  function recordWrite(write, left, right) {
    if (ts.isObjectLiteralExpression(left) && ts.isObjectLiteralExpression(right)) {
      for (const target of left.properties) {
        const prop = right.properties.find((p) => p.name?.text === target.name?.text)
        if (prop?.name && target.name) recordWrite(write, target.initializer || target.name, prop.initializer || prop.name)
      }
      return
    }
    const target = assignmentTarget(left)
    if (!target) return
    if (!assignments.has(target.symbol)) assignments.set(target.symbol, [])
    assignedValues.add(right)
    assignments.get(target.symbol).push({ write, right, path: target.path })
  }
  function collectAssignments(node) {
    if (assignment(node)) recordWrite(node, node.left, node.right)
    ts.forEachChild(node, collectAssignments)
  }
  for (const file of program.getSourceFiles()) collectAssignments(file)

  function possibleValues(node, initial) {
    const target = assignmentTarget(node)
    const writes = target && assignments.get(target.symbol)
    if (!writes) return [initial]
    const values = [initial]
    for (const { write, right, path } of writes) {
      if (target.path !== path || write.getSourceFile() !== node.getSourceFile() || write.end > node.pos) continue
      const statement = outerExpression(write).parent
      const block = statement.parent
      if (
        ts.isExpressionStatement(statement) &&
        (ts.isBlock(block) || ts.isSourceFile(block)) &&
        ts.findAncestor(node, (ancestor) => ancestor === block)
      )
        values.length = 0
      values.push(right)
    }
    return values
  }

  function alternatives(nodes) {
    const refs = nodes.map(resolve)
    const known = refs.find((ref) => ref?.translator) || refs.find(Boolean)
    if (!known || refs.length === 1) return known
    if (known.modules) return { modules: refs.flatMap((ref) => ref?.modules || []) }
    if (known.translator && refs.some((ref) => ref?.namespace !== known.namespace)) {
      return { ...known, namespace: null, namespaceStatus: 'dynamic', expression: undefined }
    }
    return known
  }

  function moduleNames(node, seen = new Set()) {
    node = unwrap(ts, node)
    if (!node || seen.has(node)) return [null]
    seen.add(node)
    if (ts.isStringLiteralLike(node)) return [node.text]
    if (ts.isCallExpression(node) && ['path.join', 'path.resolve'].includes(node.expression.getText())) return []
    if (member(node) && ts.isCallExpression(node.expression) && node.expression.expression.getText() === 'pathToFileURL')
      return []
    if (ts.isIdentifier(node)) {
      const decl = declaration(node)
      return possibleValues(node, decl?.initializer).flatMap((expr) => moduleNames(expr, seen))
    }
    if (
      ts.isBinaryExpression(node) &&
      [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind)
    ) {
      return [node.left, node.right].flatMap((expr) => moduleNames(expr, seen))
    }
    if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap((expr) => moduleNames(expr, seen))
    if (ts.isTemplateExpression(node)) {
      let name = node.head.text
      for (const span of node.templateSpans) {
        const part = value(span.expression)
        name += (ts.isStringLiteralLike(part) ? part.text : '*') + span.literal.text
      }
      return [name]
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = value(node.left),
        right = value(node.right)
      return [(ts.isStringLiteralLike(left) ? left.text : '*') + (ts.isStringLiteralLike(right) ? right.text : '*')]
    }
    return [null]
  }

  const loads = new Map()
  function moduleLoad(node) {
    if (loads.has(node)) return loads.get(node)
    if (node.expression.kind !== ts.SyntaxKind.ImportKeyword && !ts.isIdentifier(node.expression)) return
    const name = node.expression.getText()
    if (name !== 'import' && name !== 'require') return
    const names = new Set(moduleNames(node.arguments[0]))
    const sources = [...names].filter(isIntl)
    const modules = []
    let uncertain = sources.length > 0 && sources.length < names.size
    for (const id of names) {
      if (isIntl(id) || id?.endsWith('.json')) continue
      if (!id || id.includes('*')) {
        uncertain = true
        continue
      }
      const resolved = ts.resolveModuleName(id, node.getSourceFile().fileName, options, host).resolvedModule
      const file = resolved && program.getSourceFile(resolved.resolvedFileName)
      const symbol = file && checker.getSymbolAtLocation(file)
      if (symbol) modules.push(symbol)
      else if (id.startsWith('.') && !ts.isStringLiteralLike(node.arguments[0])) uncertain = true
    }
    const load = { name, sources, modules, uncertain }
    loads.set(node, load)
    return load
  }

  function binding(node) {
    if (ts.isConditionalExpression(node)) return alternatives([node.whenTrue, node.whenFalse])
    if (assignment(node)) return resolve(node.right)
    if (ts.isCallExpression(node)) {
      const arg = node.arguments[0]
      const load = moduleLoad(node)
      if (load?.sources.length) return api(load.sources[0], '*')
      if (load?.modules.length) return load
      const factory = resolve(node.expression)
      if (
        factory?.name === 'createNavigation' ||
        factory?.name === 'useFormatter' ||
        factory?.name === 'getFormatter' ||
        factory?.name === 'createFormatter'
      ) {
        return { source: factory.source, group: factory.name }
      }
      if (!factory?.factory) return
      const w = factory.wrapper
      const ns = !w ? namespace(arg) : w.forward !== undefined ? namespace(node.arguments[w.forward]) : w
      return {
        translator: true,
        factoryName: factory.name,
        ...ns,
        extracted: w?.extracted || ['useExtracted', 'getExtracted'].includes(factory.name),
        withLocale: !!(w?.withLocale || ns.withLocale),
      }
    }
    if (ts.isFunctionLike(node)) {
      const tr = resolve(returned(node))
      if (!tr?.translator || tr.method) return
      const name = node.name?.text || node.parent.name?.text || 'default'
      const forward = tr.expression && node.parameters.indexOf(declaration(tr.expression))
      return { name, factory: true, wrapper: { ...tr, forward: forward >= 0 ? forward : undefined } }
    }
    if (member(node)) {
      const writes = possibleValues(node)
      if (writes.length > 1 || writes[0]) return alternatives(writes)
      const field = memberBinding(resolve(node.expression), property(node))
      if (field) return field
    } else if (!ts.isIdentifier(node)) return
    const decl = declaration(node)
    if (!decl) return
    if (decl.source) return decl
    if (ts.isVariableDeclaration(decl) || ts.isParameter(decl)) return alternatives(possibleValues(node, decl.initializer))
    if (ts.isExportAssignment(decl)) return resolve(decl.expression)
    if (ts.isPropertyAssignment(decl)) return resolve(decl.initializer)
    if (ts.isFunctionDeclaration(decl)) return resolve(decl)
    if (ts.isBindingElement(decl)) {
      const init = unwrap(ts, decl.parent.parent.initializer)
      if (init && ts.isArrayBindingPattern(decl.parent)) {
        const array = ts.isCallExpression(init) && init.expression.getText() === 'Promise.all' ? init.arguments[0] : init
        if (array && ts.isArrayLiteralExpression(array)) return resolve(array.elements[decl.parent.elements.indexOf(decl)])
      }
      return memberBinding(resolve(init), (decl.propertyName || decl.name).text)
    }
  }

  function scan(sf) {
    const file = path.relative(root, sf.fileName).split(path.sep).join('/')
    const imports = [],
      translators = [],
      calls = [],
      wrappers = [],
      reviews = [],
      surface = []
    const isClient = sf.statements.some(
      (s, i) =>
        ts.isExpressionStatement(s) &&
        s.expression.text === 'use client' &&
        sf.statements.slice(0, i).every((p) => ts.isExpressionStatement(p) && ts.isStringLiteral(p.expression))
    )
    function use(node, source, name, extra = {}) {
      surface.push({ name, source, line: line(node), ...extra })
    }

    function moduleStatement(node) {
      const source = node.moduleSpecifier?.text
      const clause = node.importClause
      const bindings = clause?.namedBindings || node.exportClause
      const names = []
      if (clause?.name) names.push('default')
      if (bindings?.elements) {
        for (const spec of bindings.elements) {
          const imported = (spec.propertyName || spec.name).text
          names.push(imported)
          if (ts.isExportDeclaration(node) && !spec.isTypeOnly && !node.isTypeOnly) {
            const target = isIntl(source) ? api(source, imported) : resolve(spec.name)
            if (target?.factory)
              wrappers.push({
                name: spec.name.text,
                factory: target.name,
                namespace: target.wrapper?.namespace ?? null,
                namespaceExpression: 'caller',
                reexport: true,
                line: line(spec),
              })
          }
        }
      } else if (bindings || ts.isExportDeclaration(node)) names.push('*')
      if (isIntl(source))
        imports.push({
          source,
          names,
          line: line(node),
          ...(ts.isExportDeclaration(node) && { reexport: true }),
          ...((clause?.isTypeOnly || node.isTypeOnly) && { typeOnly: true }),
        })
    }

    function details(name, parent) {
      if (ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent)) {
        return { props: parent.attributes.properties.map((p) => p.name?.getText() || p.getText()) }
      }
      if (!ts.isCallExpression(parent)) return {}
      let object = value(parent.arguments[0])
      if (name === 'getRequestConfig') object = value(returned(object))
      if (!object || !ts.isObjectLiteralExpression(object)) return {}
      const props = object.properties.map((p) => p.name?.getText() || p.getText())
      const localeProp = object.properties.find((p) => p.name?.text === 'locales')
      const locales = value(localeProp?.initializer || localeProp?.name)
      if (name === 'defineRouting' && locales && ts.isArrayLiteralExpression(locales)) {
        return { props, locales: locales.elements.filter(ts.isStringLiteralLike).map((l) => l.text) }
      }
      return { props }
    }

    function reference(node) {
      if (assignment(node.parent) && node.parent.left === node) return
      const ref = resolve(node)
      if (!ref) return
      const outer = outerExpression(node)
      const parent = outer.parent
      const callee = ts.isCallExpression(parent) && parent.expression === outer
      if (ref.name === '*' || ref.group) return
      if (ref.factory && callee) {
        const tr = resolve(parent)
        if (!tr) return
        const result = outerExpression(parent)
        const variable = ts.isVariableDeclaration(result.parent)
          ? result.parent.name.getText()
          : assignment(result.parent)
            ? result.parent.left.getText()
            : arrayBinding(result)?.name?.getText() || null
        translators.push({
          factory: ref.name,
          variable,
          namespace: tr.namespace,
          namespaceStatus: tr.namespaceStatus,
          withLocale: tr.withLocale,
          line: line(node),
          ...details(ref.name, parent),
        })
      } else if (ref.translator) {
        if (member(parent) && parent.expression === outer && resolve(parent)?.method) return
        if (assignment(parent) && !assignmentTarget(parent.left)) {
          reviews.push({ line: line(node), reason: 'computed translator assignment', expression: parent.getText() })
        }
        if (
          ts.isVariableDeclaration(parent) ||
          ts.isExpressionStatement(parent) ||
          arrayBinding(outer) ||
          assignedValues.has(outer) ||
          ts.isConditionalExpression(parent)
        )
          return
        if (ts.isReturnStatement(parent) || ts.isArrowFunction(parent)) {
          const fn = ts.findAncestor(outer, ts.isFunctionLike)
          if (fn && resolve(fn)?.wrapper) return
        }
        const args = callee ? parent.arguments : []
        const key = !callee
          ? { kind: 'unbounded', reason: 'translator escapes as a value' }
          : ref.namespaceStatus === 'dynamic'
            ? { kind: 'unbounded', expression: args[0]?.getText(), reason: 'dynamic namespace' }
            : classifyNode(ts, args[0], ref.namespace)
        const base = member(node) ? node.expression : node
        calls.push({
          method: callee ? ref.method || 'call' : 'passed-around',
          variable: ts.isIdentifier(base) ? base.text : null,
          namespace: ref.namespace,
          key,
          ...(ref.extracted && { extracted: true }),
          ...(callee && { hasParams: args.length > 1 }),
          line: line(node),
        })
      } else if (ref.source) {
        use(node, ref.source, ref.name === 'default' ? ref.source + ' default' : ref.name, details(ref.name, parent))
      }
    }

    function visit(node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return moduleStatement(node)
      if (ts.isJsxClosingElement(node)) return
      if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
        const type = declaration(node.typeName)
        if (type?.source) use(node, type.source, type.name, { typeOnly: true })
      }
      if (ts.isImportTypeNode(node) && isIntl(node.argument.literal?.text)) {
        use(node, node.argument.literal.text, node.qualifier?.getText() || 'import type', { typeOnly: true })
      }
      if (ts.isInterfaceDeclaration(node) && ['IntlMessages', 'IntlFormats'].includes(node.name.text)) {
        use(node, 'global', node.name.text)
      }
      if (ts.isModuleDeclaration(node) && isIntl(node.name.text)) {
        const props = node.body?.statements?.flatMap((s) => s.members?.map((m) => m.name?.getText()) || [s.name?.text]) || []
        use(node, node.name.text, 'module augmentation', { props: props.filter(Boolean) })
      }
      if (ts.isCallExpression(node)) {
        const arg = node.arguments[0]
        const load = moduleLoad(node)
        if (load) {
          for (const source of load.sources) use(node, source, load.name)
          if (load.uncertain)
            reviews.push({ line: line(node), reason: 'runtime module selection', expression: node.getText() })
        }
        const source =
          arg && ts.isCallExpression(arg) && arg.expression.kind === ts.SyntaxKind.ImportKeyword
            ? arg.arguments[0]?.text
            : arg?.text
        const name = node.expression.getText()
        if (
          isIntl(source) &&
          /^(?:(?:jest|vi)\.(?:mock|doMock|unmock|requireActual|importActual|unstable_mockModule))$/.test(name)
        ) {
          use(node, source, name)
        }
      }
      if (ts.isFunctionLike(node) && node.body) {
        const fn = resolve(node)
        if (fn?.wrapper) {
          const w = fn.wrapper
          wrappers.push({
            name: fn.name,
            factory: w.factoryName,
            namespace: w.namespace,
            namespaceExpression: w.expression?.getText() || null,
            line: line(returned(node)),
          })
        }
      }
      if (
        ts.isCallExpression(node) ||
        ts.isConditionalExpression(node) ||
        member(node) ||
        (ts.isIdentifier(node) &&
          (!ts.isDeclarationName(node) || ts.isShorthandPropertyAssignment(node.parent)) &&
          !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
          !ts.isJsxAttribute(node.parent) &&
          !ts.isPartOfTypeNode(node))
      )
        reference(node)
      ts.forEachChild(node, visit)
    }
    visit(sf)
    return { file, isClient, imports, translators, calls, wrappers, surface, reviews }
  }
  return program
    .getSourceFiles()
    .map(scan)
    .sort((a, b) => a.file.localeCompare(b.file))
}

export function scanSource(source, file = '<source>', { wrapperHooks } = {}) {
  const full = path.resolve(file)
  const [result] = analyze(path.dirname(full), new Map([[full, source]]), wrapperHooks)
  return { ...result, file }
}

export function flatten(obj, prefix = '', out = Object.create(null)) {
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object') {
      out[full] = { nested: true }
      flatten(v, full, out)
    } else out[full] = String(v)
  }
  return out
}

function catalogPath(messagesDir, pattern, locale) {
  return path.join(messagesDir, ...pattern.split('{locale}').join(locale).split('/'))
}

export function loadCatalog(messagesDir, pattern, locale) {
  const file = catalogPath(messagesDir, pattern, locale)
  return flatten(JSON.parse(fs.readFileSync(file, 'utf8')))
}

export function checkAgainstCatalog(call, catalog) {
  const leaf = (k) => Object.hasOwn(catalog, k) && typeof catalog[k] === 'string'
  if (call.extracted) return 'unchecked'
  const { key } = call
  if (key.kind === 'literal') {
    if (call.method === 'raw' && Object.hasOwn(catalog, key.key) && !leaf(key.key)) return 'raw-object'
    if (call.method === 'has') return Object.hasOwn(catalog, key.key) ? 'has-true' : 'has-false'
    return leaf(key.key) ? 'ok' : Object.hasOwn(catalog, key.key) ? 'non-message' : 'unknown-key'
  }
  if (key.kind === 'conditional') return key.keys.every(leaf) ? 'ok' : 'unknown-key'
  if (key.kind === 'template') {
    const matches = Object.keys(catalog).filter(
      (k) =>
        leaf(k) && k.startsWith(key.prefix) && k.endsWith(key.suffix) && k.length > key.prefix.length + key.suffix.length
    )
    key.matches = matches.length
    return matches.length ? 'ok' : 'no-matches'
  }
  return 'unchecked'
}

export function verdict(call, isClient) {
  if (call.extracted) return 'restructure: replace extracted messages with catalog keys'
  if (Object.values(call.catalogByLocale || [call.catalog]).includes('non-message'))
    return 'restructure: select a message leaf'
  if (call.method === 'markup') return 'restructure: no native t.markup; use t.rich, or render HTML from a server component'
  if (call.method === 'passed-around') return 'restructure: import t from next-dialect where the call happens'
  if (call.method === 'raw') return 'restructure: no native t.raw'
  if (call.method === 'has') return 'restructure: no native t.has; resolve at build time from the catalog'
  switch (call.key.kind) {
    case 'literal':
      return 'mechanical'
    case 'conditional':
      return 'mechanical: split into one t() per branch'
    case 'template':
      return 'mechanical: template key bounded by its prefix'
    case 'template-multi':
      return 'restructure: native templates allow exactly one ${...}'
    default:
      return isClient
        ? 'restructure: unbounded key fails the client build; use a literal map, a template prefix, or t.dynamic(key, params, prefix)'
        : 'review: unbounded key works at runtime on the server, but fails typecheck with generated types'
  }
}

export function scanProject(root, { messages, pattern = '{locale}.json', locale = 'en' } = {}) {
  root = path.resolve(root)
  const sources = new Map(walkSources(root).map((file) => [file, fs.readFileSync(file, 'utf8')]))
  const files = analyze(root, sources, new Map(), true).filter(
    (f) =>
      f.imports.length || f.calls.length || f.wrappers.length || f.surface.length || f.translators.length || f.reviews.length
  )
  const missingLocales = []
  const calls = files.flatMap((f) => f.calls)
  if (messages) {
    const locales = new Set([locale, ...files.flatMap((f) => f.surface.flatMap((s) => s.locales || []))])
    for (const call of calls) call.catalogByLocale = Object.create(null)
    for (const name of locales) {
      let catalog
      try {
        catalog = loadCatalog(messages, pattern, name)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        missingLocales.push(name)
      }
      for (const call of calls) {
        const target = name === locale ? call : { ...call, key: { ...call.key } }
        const status = catalog ? checkAgainstCatalog(target, catalog) : 'missing-catalog'
        call.catalogByLocale[name] = status
        if (name === locale) call.catalog = status
      }
    }
  }
  for (const result of files) {
    for (const call of result.calls) call.verdict = verdict(call, result.isClient)
  }
  return { root, files, summary: { ...summarize(files), missingLocales } }
}

export function summarize(files) {
  const count = (pred) => files.reduce((n, f) => n + f.calls.filter(pred).length, 0)
  const surfaceCount = Object.create(null)
  for (const f of files) for (const s of f.surface) surfaceCount[s.name] = (surfaceCount[s.name] || 0) + 1
  return {
    files: files.length,
    clientFiles: files.filter((f) => f.isClient).length,
    translators: files.reduce((n, f) => n + f.translators.length, 0),
    calls: count(() => true),
    byMethod: Object.fromEntries(
      ['call', 'rich', 'raw', 'has', 'markup', 'passed-around'].map((m) => [m, count((c) => c.method === m)])
    ),
    byKeyKind: Object.fromEntries(
      ['literal', 'conditional', 'template', 'template-multi', 'unbounded', 'missing'].map((k) => [
        k,
        count((c) => c.key.kind === k),
      ])
    ),
    unknownKeys: count((c) =>
      Object.values(c.catalogByLocale || [c.catalog]).some((status) =>
        ['unknown-key', 'no-matches', 'non-message'].includes(status)
      )
    ),
    restructure: count((c) => c.verdict && c.verdict.startsWith('restructure')),
    wrappers: files.flatMap((f) => f.wrappers.map((w) => `${f.file}:${w.line} ${w.name || '(anonymous)'}`)),
    surface: { ...surfaceCount },
    reviews: files.reduce((total, f) => total + (f.reviews?.length || 0), 0),
  }
}

function formatText(report) {
  const lines = []
  for (const f of report.files) {
    lines.push(`${f.file}${f.isClient ? ' [client]' : ''}`)
    for (const imp of f.imports)
      lines.push(
        `  ${f.file}:${imp.line} ${imp.reexport ? 'exports' : 'imports'} ${imp.names.join(', ')} from ${imp.source}`
      )
    for (const tr of f.translators) {
      lines.push(
        `  ${f.file}:${tr.line} ${tr.factory}(${tr.namespaceStatus === 'dynamic' ? '<dynamic>' : JSON.stringify(tr.namespace)})${tr.withLocale ? ' with explicit locale' : ''}`
      )
    }
    for (const c of f.calls) {
      const k = c.key
      const keyText =
        k.kind === 'literal'
          ? k.key
          : k.kind === 'template'
            ? `${k.prefix}*${k.suffix}`
            : k.kind === 'conditional'
              ? k.keys.join(' | ')
              : k.expression || k.native || k.reason || k.kind
      const checks = Object.entries(c.catalogByLocale || {}).map(([locale, status]) => `${locale}: ${status}`)
      lines.push(
        `  ${f.file}:${c.line} ${c.method} ${k.kind} ${keyText}${checks.length ? ` [${checks.join(', ')}]` : ''} -> ${c.verdict}`
      )
    }
    for (const r of f.reviews) lines.push(`  ${f.file}:${r.line} review ${r.reason} ${r.expression}`)
    for (const w of f.wrappers) lines.push(`  ${f.file}:${w.line} wrapper ${w.name || '(anonymous)'} around ${w.factory}`)
    for (const s of f.surface)
      lines.push(`  ${f.file}:${s.line} uses ${s.name} (${s.source})${s.props?.length ? ' ' + s.props.join(', ') : ''}`)
  }
  lines.push('', JSON.stringify(report.summary, null, 2))
  return lines.join('\n')
}

function parseArgv(argv) {
  const opts = { root: '.', json: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json') opts.json = true
    else if (a === '--messages') opts.messages = argv[++i]
    else if (a === '--pattern') opts.pattern = argv[++i]
    else if (a === '--locale') opts.locale = argv[++i]
    else opts.root = a
  }
  return opts
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const opts = parseArgv(process.argv.slice(2))
  const report = scanProject(path.resolve(opts.root), opts)
  process.stdout.write((opts.json ? JSON.stringify(report, null, 2) : formatText(report)) + '\n')
}
